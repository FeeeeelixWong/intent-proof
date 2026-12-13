import bs58 from 'bs58'
import { describe, expect, it } from 'vitest'
import { NETWORK_IDS } from './chain-registry'
import {
  AUDIT_RECEIPT_SCHEMA,
  calculateReceiptHash,
  type AuditReceipt,
  type AuditReceiptInput,
} from './receipt'
import { createReceiptLedgerBundle } from './receipt-ledger'
import { reviewTransactionReferences as review } from './reference-review'

const timestamp = '2026-01-01T00:00:00.000Z'
const recipient = bs58.encode(new Uint8Array(32).fill(3))
const signature = bs58.encode(new Uint8Array(64).fill(7))
const network = NETWORK_IDS.solanaDevnet
const base = {
  action: { network, recipient, amountSol: 1, intentNote: 'Synthetic invoice' },
  agentId: 'example',
  decision: 'ALLOW',
  reason: 'Test only',
  status: 'submitted',
  transactionSignature: signature,
} as const

async function ledger(...entries: Partial<AuditReceiptInput>[]) {
  const receipts: AuditReceipt[] = []
  for (const entry of entries) {
    const receipt = {
      ...base,
      ...entry,
      id: String(receipts.length + 1),
      previousHash: receipts.at(-1)?.hash ?? null,
      schema: AUDIT_RECEIPT_SCHEMA,
      timestamp,
    }
    receipts.push({ ...receipt, hash: await calculateReceiptHash(receipt) })
  }
  return createReceiptLedgerBundle(receipts, timestamp)
}

function x402(chain: string, hash?: string): Partial<AuditReceiptInput> {
  const address = chain.startsWith('solana:') ? recipient : '0x' + 'ab'.repeat(20)
  const action = {
    kind: 'x402-payment' as const, network: chain, asset: address, payTo: address,
    amount: '25', resource: 'https://example.org/report',
  }
  return {
    action, status: 'settled', transactionSignature: undefined,
    evidence: {
      ...action, protocolVersion: 2, scheme: 'exact',
      digests: { paymentRequired: 'a'.repeat(64) },
      settlement: { success: true, transactionHash: hash },
    },
  }
}

describe('transaction reference review', () => {
  it('collapses an identical prefix but retains every distinct claim at its first position', async () => {
    const monday = await ledger({})
    const tuesday = await ledger({}, {
      transactionSignature: undefined,
      evidence: { kind: 'solana-transfer', network, transactionSignature: signature },
    })
    const third = await ledger(x402(network, signature))
    expect(await review([monday, tuesday, third, monday])).toEqual({
      outcome: 'review', rows: 5, repeats: 2, excluded: 0, distinctReferences: 1,
      shared: [[{ file: 1, row: 1 }, { file: 2, row: 2 }, { file: 3, row: 1 }]],
      missing: [],
    })
  })

  it('does not flag an identical export or treat a receipt id as globally unique', async () => {
    const first = await ledger({})
    const second = await ledger({ transactionSignature: bs58.encode(new Uint8Array(64).fill(2)) })
    expect(await review([first, first, second])).toMatchObject({
      outcome: 'no_overlap', repeats: 1, distinctReferences: 2,
    })
  })

  it('normalizes EVM hex case and whitespace, with separate keys per network', async () => {
    const hash = '0x' + 'AB'.repeat(32)
    const exportFile = await ledger(
      x402(NETWORK_IDS.baseMainnet, hash),
      x402(NETWORK_IDS.baseSepolia, hash),
      x402(NETWORK_IDS.baseMainnet, ' ' + hash.toLowerCase() + ' '),
    )
    expect(await review([exportFile])).toMatchObject({
      distinctReferences: 2, shared: [[{ file: 1, row: 1 }, { file: 1, row: 3 }]],
    })
  })

  it('preserves case for Solana and separates mainnet from Devnet', async () => {
    const lower = signature.slice(0, -1) + 'a'
    const upper = signature.slice(0, -1) + 'A'
    const file = await ledger(
      { transactionSignature: lower },
      { transactionSignature: upper },
      x402(NETWORK_IDS.solanaMainnet, upper),
    )
    expect(await review([file])).toMatchObject({ outcome: 'no_overlap', distinctReferences: 3 })
  })

  it('reports unreferenced claims separately and counts other events as excluded', async () => {
    const file = await ledger(
      { status: 'approved' }, { status: 'blocked' }, { status: 'failed' },
      { transactionSignature: undefined }, x402(NETWORK_IDS.baseMainnet),
    )
    expect(await review([file, file])).toEqual({
      outcome: 'review', rows: 10, repeats: 5, excluded: 3, distinctReferences: 0,
      missing: [{ file: 1, row: 4 }, { file: 1, row: 5 }], shared: [],
    })
  })

  it('withholds even a completed group when a later file is tampered with', async () => {
    const good = await ledger({}, {})
    const bad = structuredClone(good)
    bad.receipts[1].reason = 'Do not echo this'
    expect(await review([good, bad])).toEqual({
      outcome: 'invalid', code: 'hash_mismatch', file: 2, row: 2,
    })
  })

  it('validates metadata and registry bindings even on repeated inputs', async () => {
    const good = await ledger({})
    const bad = structuredClone(good)
    bad.chain.receiptCount++
    expect(await review([good, bad])).toMatchObject({
      outcome: 'invalid', file: 2, code: 'invalid_ledger_metadata',
    })
    const wrong = await ledger(x402(NETWORK_IDS.baseMainnet, signature))
    expect(await review([wrong])).toMatchObject({ outcome: 'invalid', code: 'adapter_validation_failed' })
  })

  it('rejects malformed legacy signatures and ambiguous x402 references', async () => {
    for (const entry of [
      { transactionSignature: 'bad' },
      { ...x402(network, signature), transactionSignature: signature },
    ]) {
      expect(await review([await ledger(entry)])).toEqual({
        outcome: 'invalid', file: 1, row: 1, code: 'invalid_reference',
      })
    }
  })

  it('distinguishes no inputs, malformed data and a verified empty export', async () => {
    expect(await review([])).toMatchObject({ outcome: 'invalid', code: 'no_input' })
    expect(await review([JSON.parse('{"receipts":[null]}')])).toMatchObject({ outcome: 'invalid' })
    expect(await review([await ledger()])).toMatchObject({ outcome: 'no_overlap', rows: 0 })
  })

  it('fails closed on an unknown status even with a matching hash', async () => {
    const input = await ledger({ status: 'pending' as AuditReceipt['status'] })
    expect(await review([input])).toEqual({
      outcome: 'invalid', file: 1, row: 1, code: 'invalid_status',
    })
  })

  it('checks nested evidence before grouping a Solana receipt', async () => {
    const input = await ledger({
      evidence: { kind: 'solana-transfer', network, transactionSignature: '1'.repeat(64) },
    })
    expect(await review([input])).toEqual({
      outcome: 'invalid', file: 1, row: 1, code: 'invalid_evidence_binding',
    })
  })

  it('takes a snapshot before the first asynchronous hash check', async () => {
    const later = await ledger({ agentId: 'other' })
    const pending = review([await ledger({}), later])
    later.receipts[0].transactionSignature = 'changed'
    expect(await pending).toMatchObject({ outcome: 'review', distinctReferences: 1 })
  })
})
