import { describe, expect, it, vi } from 'vitest'
import { createReceiptAppender } from './receipt-chain'
import { actionFingerprint } from './policy'
import type { AuditReceipt } from './receipt'
import {
  createSubmissionController,
  type SignatureObservation,
  type SubmissionInput,
  type SubmissionState,
} from './submission'

const input: SubmissionInput = {
  action: {
    amountSol: 0.025,
    intentNote: 'Pay the assessed Devnet invoice',
    network: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
    recipient: '11111111111111111111111111111111',
  },
  agentId: 'test-agent',
  payer: 'original-payer',
}
const broadcast = { signature: 'original-signature', blockhash: 'original-blockhash', lastValidBlockHeight: 123 }

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, reject, resolve }
}

function fixture(onChange: (state: SubmissionState) => void = () => {}) {
  const receipts: AuditReceipt[] = []
  let approval = true
  const append = createReceiptAppender(receipt => { receipts.push(receipt) })
  const appendReceipt = vi.fn(append)
  const retireApproval = vi.fn(() => { approval = false })
  const io = {
    broadcast: vi.fn(async () => {
      expect(approval).toBe(false)
      return broadcast
    }),
    confirm: vi.fn(async () => ({ err: null as unknown })),
    readStatus: vi.fn(async (): Promise<SignatureObservation | null> => ({ confirmationStatus: 'confirmed', err: null })),
  }
  const controller = createSubmissionController({ appendReceipt, onChange, retireApproval })
  return { append, appendReceipt, controller, io, receipts, retireApproval }
}

async function unknownSubmission() {
  const f = fixture()
  f.io.confirm.mockRejectedValueOnce(new Error('confirmation RPC unavailable'))
  await f.controller.submit(input, f.io)
  return f
}

describe('submission recovery', () => {
  it('retires approval before signing and records a normal confirmation exactly once', async () => {
    const f = fixture()
    await f.controller.submit(input, f.io)
    await f.controller.recheck()
    await f.controller.recheck()

    expect(f.retireApproval).toHaveBeenCalledOnce()
    expect(f.io.broadcast).toHaveBeenCalledOnce()
    expect(f.io.confirm).toHaveBeenCalledWith(broadcast)
    expect(f.io.readStatus).not.toHaveBeenCalled()
    expect(f.appendReceipt).toHaveBeenCalledOnce()
    expect(f.receipts).toHaveLength(1)
    expect(f.receipts[0]).toMatchObject({ status: 'submitted', transactionSignature: broadcast.signature, action: input.action })
    expect(f.controller.getState().status).toBe('confirmed')
    expect(f.controller.isBlocked()).toBe(false)
  })

  it('keeps the signature after confirmation throws, prevents another signer, and recovers by reading it', async () => {
    const f = await unknownSubmission()
    expect(f.controller.getState()).toMatchObject({ status: 'unconfirmed', broadcast, snapshot: input })
    expect(f.controller.isBlocked()).toBe(true)
    expect(f.receipts).toEqual([])
    await expect(f.controller.submit(input, f.io)).rejects.toThrow(/Resolve the current transfer/)

    await f.controller.recheck()
    expect(f.io.readStatus).toHaveBeenCalledWith(broadcast)
    expect(f.io.broadcast).toHaveBeenCalledOnce()
    expect(f.receipts).toHaveLength(1)
    expect(f.receipts[0].transactionSignature).toBe(broadcast.signature)
    expect(f.controller.getState().status).toBe('confirmed')
  })

  it.each([
    null,
    { confirmationStatus: 'processed' as const, err: null },
    { confirmationStatus: 'processed' as const, err: { InstructionError: [0, 'Custom'] } },
    { confirmationStatus: null, err: null },
    { err: null },
    { confirmationStatus: 'unknown', err: null },
    { confirmationStatus: 'confirmed' as const, err: undefined },
  ])('keeps an insufficient status unresolved: %j', async observation => {
    const f = await unknownSubmission()
    f.io.readStatus.mockResolvedValueOnce(observation)
    await f.controller.recheck()
    expect(f.controller.getState()).toMatchObject({ status: 'unconfirmed', broadcast, outcome: null })
    expect(f.controller.isBlocked()).toBe(true)
    expect(f.io.broadcast).toHaveBeenCalledOnce()
    expect(f.appendReceipt).not.toHaveBeenCalled()
  })

  it('keeps RPC errors unresolved and never treats missing history as proof of failure', async () => {
    const f = await unknownSubmission()
    f.io.readStatus.mockRejectedValueOnce(new Error('history unavailable'))
    await f.controller.recheck()
    expect(f.controller.getState()).toMatchObject({ status: 'unconfirmed', error: 'history unavailable', broadcast })
    expect(f.controller.isBlocked()).toBe(true)
    expect(f.receipts).toEqual([])
  })

  it('records an execution failure from the initial confirmation as failed, never submitted', async () => {
    const f = fixture()
    f.io.confirm.mockResolvedValueOnce({ err: { InstructionError: [0, 'Custom'] } })
    await f.controller.submit(input, f.io)
    expect(f.receipts).toHaveLength(1)
    expect(f.receipts[0]).toMatchObject({ status: 'failed', transactionSignature: broadcast.signature })
    expect(f.controller.getState().status).toBe('failed')
    expect(f.controller.isBlocked()).toBe(false)
  })

  it('records a confirmed execution failure on recheck without signing again', async () => {
    const f = await unknownSubmission()
    f.io.readStatus.mockResolvedValueOnce({ confirmationStatus: 'finalized', err: { InstructionError: [0, 'Custom'] } })
    await f.controller.recheck()
    await f.controller.recheck()
    expect(f.receipts).toHaveLength(1)
    expect(f.receipts[0].status).toBe('failed')
    expect(f.io.broadcast).toHaveBeenCalledOnce()
    expect(f.appendReceipt).toHaveBeenCalledOnce()
  })

  it('retains the outcome and signing lock when an append fails, then retries only that append', async () => {
    const f = fixture()
    f.appendReceipt.mockRejectedValueOnce(new Error('receipt storage unavailable'))
    await f.controller.submit(input, f.io)
    expect(f.controller.getState()).toMatchObject({ status: 'recording', outcome: 'confirmed', broadcast })
    expect(f.controller.isBlocked()).toBe(true)
    await expect(f.controller.submit(input, f.io)).rejects.toThrow(/Resolve/)
    expect(f.receipts).toEqual([])

    await f.controller.recheck()
    await f.controller.recheck()
    expect(f.io.readStatus).not.toHaveBeenCalled()
    expect(f.io.confirm).toHaveBeenCalledOnce()
    expect(f.io.broadcast).toHaveBeenCalledOnce()
    expect(f.receipts).toHaveLength(1)
    expect(f.controller.getState().status).toBe('confirmed')
  })

  it('also retains a failed execution outcome if its receipt cannot be committed', async () => {
    const f = fixture()
    f.io.confirm.mockResolvedValueOnce({ err: 'execution failed' })
    f.appendReceipt.mockImplementationOnce(() => { throw new Error('synchronous append failure') })
    await f.controller.submit(input, f.io)
    expect(f.controller.getState()).toMatchObject({ status: 'recording', outcome: 'failed', broadcast })
    expect(f.controller.isBlocked()).toBe(true)
    await f.controller.recheck()
    expect(f.receipts).toHaveLength(1)
    expect(f.receipts[0].status).toBe('failed')
    expect(f.io.readStatus).not.toHaveBeenCalled()
  })

  it('allows only one status read and one append across concurrent rechecks', async () => {
    const f = await unknownSubmission()
    const reading = deferred<SignatureObservation>()
    f.io.readStatus.mockReturnValueOnce(reading.promise)
    const first = f.controller.recheck()
    const second = f.controller.recheck()
    await Promise.resolve()
    expect(f.io.readStatus).toHaveBeenCalledOnce()
    expect(f.controller.isBlocked()).toBe(true)
    reading.resolve({ confirmationStatus: 'confirmed', err: null })
    await Promise.all([first, second])
    expect(f.appendReceipt).toHaveBeenCalledOnce()
    expect(f.receipts).toHaveLength(1)
  })

  it('holds the lock during an asynchronous receipt append as well as during the RPC', async () => {
    const f = await unknownSubmission()
    const committing = deferred<void>()
    f.appendReceipt.mockImplementationOnce(async receipt => { await committing.promise; return f.append(receipt) })
    const first = f.controller.recheck()
    await vi.waitFor(() => expect(f.appendReceipt).toHaveBeenCalledOnce())
    const second = f.controller.recheck()
    await expect(f.controller.submit(input, f.io)).rejects.toThrow(/Resolve/)
    expect(f.controller.isBlocked()).toBe(true)
    committing.resolve()
    await Promise.all([first, second])
    expect(f.receipts).toHaveLength(1)
    expect(f.appendReceipt).toHaveBeenCalledOnce()
  })

  it('ignores synchronous reentrant checks from observers and appenders without deadlocking', async () => {
    const checks: Promise<void>[] = []
    let controller: ReturnType<typeof createSubmissionController>
    const f = fixture(() => { checks.push(controller.recheck()) })
    controller = f.controller
    f.appendReceipt.mockImplementationOnce(async receipt => {
      await controller.recheck()
      return f.append(receipt)
    })
    await controller.submit(input, f.io)
    await Promise.all(checks)
    expect(f.io.broadcast).toHaveBeenCalledOnce()
    expect(f.io.readStatus).not.toHaveBeenCalled()
    expect(f.receipts).toHaveLength(1)
    expect(controller.isBlocked()).toBe(false)
  })

  it('locks synchronously before a second submission or a view callback can request a signer', async () => {
    const f = fixture()
    const first = f.controller.submit(input, f.io)
    await expect(f.controller.submit(input, f.io)).rejects.toThrow(/Resolve/)
    await first
    expect(f.io.broadcast).toHaveBeenCalledOnce()
  })

  it('preserves the original action, payer and broadcast even if the caller changes them before recovery', async () => {
    const f = fixture()
    const mutable = { ...input, action: { ...input.action } }
    const sent = { ...broadcast }
    f.io.broadcast.mockResolvedValueOnce(sent)
    f.io.confirm.mockRejectedValueOnce(new Error('timeout'))
    const submitting = f.controller.submit(mutable, f.io)
    mutable.action.recipient = 'different-recipient'
    mutable.action.amountSol = 0.04
    mutable.payer = 'different-payer'
    await submitting
    sent.signature = 'different-signature'
    await f.controller.recheck()

    expect(f.controller.getState().snapshot).toEqual({ ...input, fingerprint: actionFingerprint(input.action) })
    expect(f.receipts[0]).toMatchObject({ action: input.action, transactionSignature: broadcast.signature })
    expect(f.io.readStatus).toHaveBeenCalledWith(broadcast)
  })

  it('retires approval even when preparation or the wallet returns no signature', async () => {
    const f = fixture()
    f.io.broadcast.mockRejectedValueOnce(new Error('blockhash request failed'))
    await f.controller.submit(input, f.io)
    expect(f.retireApproval).toHaveBeenCalledOnce()
    expect(f.controller.getState()).toMatchObject({ status: 'no_signature', broadcast: null })
    expect(f.io.confirm).not.toHaveBeenCalled()
    expect(f.receipts).toEqual([])
    expect(f.controller.isBlocked()).toBe(false)
  })

  it('does not lose a confirmed broadcast if a view observer throws', async () => {
    const f = fixture(() => { throw new Error('view unavailable') })
    await f.controller.submit(input, f.io)
    expect(f.receipts).toHaveLength(1)
    expect(f.controller.getState()).toMatchObject({ status: 'confirmed', broadcast, busy: false })
    expect(f.controller.isBlocked()).toBe(false)
  })
})
