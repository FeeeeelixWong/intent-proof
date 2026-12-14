import { describe, expect, it, vi } from 'vitest'
import bs58 from 'bs58'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { NETWORK_IDS } from '../src/domain/chain-registry.ts'
import { createReceipt } from '../src/domain/receipt.ts'
import { createReceiptLedgerBundle } from '../src/domain/receipt-ledger.ts'
import { reconcileDevnetReceipt } from './devnet-receipt.mjs'

const network = NETWORK_IDS.solanaDevnet
const genesis = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'
const signature = bs58.encode(new Uint8Array(64).fill(7))
const source = bs58.encode(new Uint8Array(32).fill(2))
const recipient = bs58.encode(new Uint8Array(32).fill(3))
const system = '11111111111111111111111111111111'
const memo = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'

async function fixture(overrides = {}) {
  const receipt = await createReceipt({
    action: { amountSol: 0.0025, network, recipient, intentNote: ' Invoice 41 ' },
    evidence: { kind: 'solana-transfer', network, transactionSignature: signature },
    previousHash: null, agentId: 'fixture', decision: 'ALLOW', status: 'submitted',
    transactionSignature: signature, reason: 'Test submission', ...overrides,
  })
  const bundle = createReceiptLedgerBundle([receipt])
  const transaction = {
    slot: 1234, meta: { err: null },
    transaction: {
      signatures: [signature],
      message: {
        accountKeys: [{ pubkey: source, signer: true, writable: true }],
        instructions: [
          { programId: system, parsed: { type: 'transfer', info: { source, destination: recipient, lamports: 2500000 } } },
          { programId: memo, parsed: 'IntentProof:Invoice 41' },
        ],
      },
    },
  }
  const rpc = vi.fn(async method => method === 'getGenesisHash' ? genesis : transaction)
  const run = () => reconcileDevnetReceipt(bundle, receipt.id, rpc)
  return { bundle, transaction, rpc, run }
}

describe('reconciling an exported Devnet receipt', () => {
  it('loads the real Node entry point and prints its usage', () => {
    const cli = fileURLToPath(new URL('./check-devnet-receipt.mjs', import.meta.url))
    const result = spawnSync(process.execPath, [cli], { encoding: 'utf8' })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Usage: npm run receipt:devnet')
  })

  it('asks only for genesis and finalized public transaction data', async () => {
    const { run, rpc, transaction } = await fixture()
    transaction.transaction.message.instructions.unshift({ programId: 'ComputeBudget111111111111111111111111111111' })
    expect(await run()).toEqual({ status: 'matched', signature, lamports: 2500000, slot: 1234 })
    expect(rpc.mock.calls).toEqual([['getGenesisHash', []], ['getTransaction', [signature, {
      commitment: 'finalized', encoding: 'jsonParsed', maxSupportedTransactionVersion: 1,
    }]]])
  })

  it.each(['legacy', 0, 1])('reconciles a parsed %s transaction', async version => {
    const { run, rpc, transaction } = await fixture()
    transaction.version = version
    rpc.mockImplementation(async (method, params) => {
      if (method === 'getGenesisHash') return genesis
      if (typeof version === 'number' && params[1].maxSupportedTransactionVersion < version) {
        throw new Error('RPC -32015: unsupported transaction version')
      }
      return transaction
    })
    expect((await run()).status).toBe('matched')
    transaction.transaction.message.instructions[1].parsed = 'Different memo'
    expect((await run()).status).toBe('mismatch')
  })

  it.each([
    ['recipient', tx => { tx.transaction.message.instructions[0].parsed.info.destination = source }],
    ['lamports', tx => { tx.transaction.message.instructions[0].parsed.info.lamports++ }],
    ['memo text', tx => { tx.transaction.message.instructions[1].parsed = 'Invoice 41' }],
    ['memo program', tx => { tx.transaction.message.instructions[1].programId = system }],
    ['transfer source', tx => { tx.transaction.message.instructions[0].parsed.info.source = recipient }],
    ['signer', tx => { tx.transaction.message.accountKeys[0].signer = false }],
    ['transaction signature', tx => { tx.transaction.signatures[0] = 'another' }],
    ['failed execution', tx => { tx.meta.err = { InstructionError: [0, 'InvalidArgument'] } }],
    ['extra transfer', tx => { tx.transaction.message.instructions.push(tx.transaction.message.instructions[0]) }],
  ])('rejects a discrepancy in %s', async (_, change) => {
    const { run, transaction } = await fixture()
    change(transaction)
    expect((await run()).status).toBe('mismatch')
  })

  it('looks up only the signature from the export supplied at the start of verification', async () => {
    const { run, bundle, rpc } = await fixture()
    const pending = run()
    const row = bundle.receipts[0]
    row.transactionSignature = bs58.encode(new Uint8Array(64).fill(8))
    row.evidence.transactionSignature = row.transactionSignature
    expect((await pending).status).toBe('matched')
    expect(rpc.mock.calls[1][1][0]).toBe(signature)
    rpc.mockClear()
    expect((await run()).status).toBe('invalid')
    expect(rpc).not.toHaveBeenCalled()
  })

  it('keeps the verified intent when a caller updates the view during the lookup', async () => {
    const { run, bundle, rpc } = await fixture()
    rpc.mockImplementationOnce(async () => {
      bundle.receipts[0].action.intentNote = 'Invoice 42'
      return genesis
    })
    expect((await run()).status).toBe('matched')
  })

  it('reports unavailable when the RPC is on a different cluster', async () => {
    const { run, rpc } = await fixture()
    rpc.mockResolvedValueOnce('other')
    expect((await run()).status).toBe('unavailable')
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it.each([null, { meta: null }, { transaction: {}, slot: 123 }])('reports missing finalized data', async tx => {
    const { run, rpc } = await fixture()
    rpc.mockResolvedValueOnce(genesis).mockResolvedValueOnce(tx)
    expect((await run()).status).toBe('unavailable')
  })

  it('reports an unavailable RPC separately from a mismatched transaction', async () => {
    const { run, rpc } = await fixture()
    rpc.mockRejectedValueOnce(new Error('timeout'))
    expect((await run()).status).toBe('unavailable')
  })

  it('also reconciles legacy submitted receipts carrying just a top-level signature', async () => {
    const { run } = await fixture({ evidence: undefined })
    expect((await run()).status).toBe('matched')
  })

  it('rejects a malformed legacy signature before contacting the RPC', async () => {
    const { run, rpc } = await fixture({ evidence: undefined, transactionSignature: 'bad' })
    expect((await run()).status).toBe('invalid')
    expect(rpc).not.toHaveBeenCalled()
  })

  it('rejects a tampered bundle before contacting the RPC', async () => {
    const { run, bundle, rpc } = await fixture()
    bundle.receipts[0].action.amountSol = 0.04
    expect((await run()).status).toBe('invalid')
    expect(rpc).not.toHaveBeenCalled()
  })

  it('rejects an unknown id and a non-submitted receipt before contacting the RPC', async () => {
    const { run, bundle, rpc } = await fixture({ status: 'approved' })
    expect((await reconcileDevnetReceipt(bundle, 'missing', rpc)).status).toBe('invalid')
    expect((await run()).status).toBe('invalid')
    expect(rpc).not.toHaveBeenCalled()
  })
})
