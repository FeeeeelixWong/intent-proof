import { describe, expect, it, vi } from 'vitest'
import { NETWORK_IDS } from './chain-registry'
import { inspectLedger, maxBytes, maxReceipts } from './inspect-ledger'
import { createReceipt } from './receipt'
import { createReceiptLedgerBundle } from './receipt-ledger'
import { createX402PaymentEvidence } from './x402-evidence'

const input = {
  action: {
    amountSol: 0.03, intentNote: 'Local example only',
    network: NETWORK_IDS.solanaDevnet, recipient: '11111111111111111111111111111111',
  },
  agentId: 'demo', decision: 'ALLOW', previousHash: null, reason: 'Private note', status: 'approved',
} as const

const inspect = (v: unknown) => inspectLedger(new Blob([JSON.stringify(v)]))

describe('local ledger inspector', () => {
  it('checks both action types without returning receipt contents', async () => {
    const first = await createReceipt(input)
    const action = {
      kind: 'x402-payment', network: NETWORK_IDS.baseMainnet, amount: '100',
      asset: '0x' + '1'.repeat(40), payTo: '0x' + '2'.repeat(40), resource: 'https://example.org/',
    } as const
    const evidence = await createX402PaymentEvidence({
      ...action, protocolVersion: 2, paymentRequired: {}, scheme: 'exact', settlement: { success: true },
    })
    const second = await createReceipt({ ...input, action, evidence, previousHash: first.hash, status: 'settled' })
    const bundle = createReceiptLedgerBundle([first, second])
    expect(await inspect(bundle)).toEqual({ state: 'consistent', count: 2 })
    second.reason = 'edited'
    expect(await inspect(bundle)).toEqual({ state: 'invalid', issues: [{ code: 'hash_mismatch', index: 1 }] })
    evidence.digests.paymentRequired = 'wrong format'
    expect(await inspect(bundle)).toEqual({ state: 'malformed' })
  })

  it('keeps a blocked draft with an empty recipient reviewable', async () => {
    const row = await createReceipt({
      ...input, action: { ...input.action, recipient: '' }, decision: 'BLOCK', status: 'blocked',
    })
    expect(await inspect(createReceiptLedgerBundle([row]))).toEqual({ state: 'consistent', count: 1 })
  })

  it('redacts network text from adapter failures', async () => {
    const row = await createReceipt({ ...input, action: { ...input.action, network: 'private:my-secret' } })
    expect(await inspect(createReceiptLedgerBundle([row]))).toEqual({
      state: 'invalid', issues: [{ code: 'adapter_validation_failed', index: 0 }],
    })
  })

  it('distinguishes empty exports and metadata errors', async () => {
    const bundle = createReceiptLedgerBundle([])
    expect(await inspect(bundle)).toEqual({ state: 'empty' })
    bundle.chain.receiptCount = 1
    expect(await inspect(bundle)).toEqual({ state: 'invalid', issues: [{ code: 'invalid_ledger_metadata', index: -1 }] })
  })

  it('rejects malformed JSON, invalid UTF-8, nested shape errors and unknown schemas', async () => {
    const bundle = createReceiptLedgerBundle([await createReceipt(input)])
    for (const bad of [null, [], { ...bundle, schema: 'v2' }, { ...bundle, receipts: [null] },
      { ...bundle, receipts: [{ ...bundle.receipts[0], action: {} }] }]) {
      expect(await inspect(bad)).toEqual({ state: 'malformed' })
    }
    expect(await inspectLedger(new Blob(['{']))).toEqual({ state: 'malformed' })
    expect(await inspectLedger(new Blob([new Uint8Array([255])]))).toEqual({ state: 'malformed' })
  })

  it('enforces byte limits before reading and count limits before hashing', async () => {
    const large = new Blob([new Uint8Array(maxBytes + 1)])
    const read = vi.spyOn(large, 'arrayBuffer')
    expect(await inspectLedger(large)).toEqual({ state: 'limit' })
    expect(read).not.toHaveBeenCalled()
    expect(await inspect({ receipts: Array(maxReceipts + 1).fill(null) })).toEqual({ state: 'limit' })
  })

  it('separates read failures and unavailable verification from negative verdicts', async () => {
    const file = new Blob()
    vi.spyOn(file, 'arrayBuffer').mockRejectedValueOnce(new Error('private file path'))
    expect(await inspectLedger(file)).toEqual({ state: 'unreadable' })
    const bundle = createReceiptLedgerBundle([await createReceipt(input)])
    const digest = vi.spyOn(crypto.subtle, 'digest').mockRejectedValueOnce(new Error('unavailable'))
    try {
      expect(await inspect(bundle)).toEqual({ state: 'unavailable' })
    } finally {
      digest.mockRestore()
    }
  })
})
