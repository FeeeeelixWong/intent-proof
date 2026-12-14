import { describe, expect, it } from 'vitest'
import { AUDIT_RECEIPT_SCHEMA, calculateReceiptHash, type AuditReceipt } from './receipt'
import { createReceiptLedgerBundle } from './receipt-ledger'
import { verifyLedgerContinuation } from './ledger-continuity'

const genesis = { receiptCount: 0, tipHash: null }

async function receipt(id: string, previousHash: string | null): Promise<AuditReceipt> {
  const record: Omit<AuditReceipt, 'hash'> = {
    id, previousHash, schema: AUDIT_RECEIPT_SCHEMA, timestamp: '2026-07-30T00:00:00.000Z',
    agentId: 'audit-fixture', status: 'approved', decision: 'ALLOW', reason: 'Invoice approved.',
    action: {
      network: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', amountSol: 0.1,
      recipient: 'Recipient111', intentNote: 'Pay the invoice.',
    },
  }
  return { ...record, hash: await calculateReceiptHash(record) }
}

describe('continuity between exported ledgers', () => {
  it('handles an empty ledger, repeat delivery and successive extensions', async () => {
    expect(await verifyLedgerContinuation(createReceiptLedgerBundle([]), genesis))
      .toEqual({ valid: true, appended: 0, checkpoint: genesis })
    const first = await receipt('one', null)
    const second = await receipt('two', first.hash)
    const checkpoint = { receiptCount: 1, tipHash: first.hash }
    const next = { receiptCount: 2, tipHash: second.hash }
    const prefix = createReceiptLedgerBundle([first])
    const longer = createReceiptLedgerBundle([first, second])
    expect(await verifyLedgerContinuation(prefix, genesis)).toEqual({ valid: true, appended: 1, checkpoint })
    expect(await verifyLedgerContinuation(longer, checkpoint)).toEqual({ valid: true, appended: 1, checkpoint: next })
    expect(await verifyLedgerContinuation(longer, next)).toEqual({ valid: true, appended: 0, checkpoint: next })
    expect(await verifyLedgerContinuation(prefix, next)).toEqual({ valid: false, reason: 'shorter_than_checkpoint' })
  })

  it('compares the tip at the saved position, including on longer sibling histories', async () => {
    const first = await receipt('one', null)
    const saved = await receipt('two', first.hash)
    const sibling = await receipt('sibling', first.hash)
    const third = await receipt('three', sibling.hash)
    const checkpoint = { receiptCount: 2, tipHash: saved.hash }
    for (const history of [[first, sibling], [first, sibling, third]]) {
      expect(await verifyLedgerContinuation(createReceiptLedgerBundle(history), checkpoint))
        .toEqual({ valid: false, reason: 'different_history' })
    }
  })

  it('requires valid content, metadata and adapter evidence even after a matching prefix', async () => {
    const first = await receipt('one', null)
    const second = await receipt('two', first.hash)
    const checkpoint = { receiptCount: 1, tipHash: first.hash }
    const bundle = createReceiptLedgerBundle([first, second])
    const rejected = await verifyLedgerContinuation(bundle, checkpoint, [
      row => row.id === 'two' ? ['Rejected by the adapter.'] : [],
    ])
    expect(rejected).toMatchObject({
      valid: false, reason: 'invalid_bundle', issues: [{ code: 'adapter_validation_failed', index: 1 }],
    })
    bundle.chain.tipHash = first.hash
    bundle.receipts[0] = { ...first, reason: 'Changed' }
    expect(await verifyLedgerContinuation(bundle, checkpoint)).toMatchObject({
      valid: false, reason: 'invalid_bundle', issues: [
        { code: 'hash_mismatch', index: 0 }, { code: 'invalid_ledger_metadata' },
      ],
    })
  })

  it('finishes checking the original export when the caller refreshes its view', async () => {
    const first = await receipt('one', null)
    const second = await receipt('two', first.hash)
    const current = createReceiptLedgerBundle([first])
    const next = createReceiptLedgerBundle([first, second])
    const checkpoint = { receiptCount: 1, tipHash: first.hash }

    const pending = verifyLedgerContinuation(current, checkpoint)
    Object.assign(current, next)
    expect(await pending).toEqual({ valid: true, appended: 0, checkpoint })
    expect(await verifyLedgerContinuation(current, checkpoint)).toEqual({
      valid: true, appended: 1, checkpoint: { receiptCount: 2, tipHash: second.hash },
    })
  })

  it('uses the original receipt values and validator list for every row', async () => {
    const first = await receipt('one', null)
    const second = await receipt('two', first.hash)
    const bundle = createReceiptLedgerBundle([first, second])
    const calls: string[] = []
    const validators = [(row: AuditReceipt) => {
      calls.push(row.reason)
      return []
    }]

    const pending = verifyLedgerContinuation(bundle, genesis, validators)
    validators.length = 0
    second.reason = 'Updated in the next view.'
    expect(await pending).toMatchObject({ valid: true, appended: 2 })
    expect(calls).toEqual(['Invoice approved.', 'Invoice approved.'])
  })

  it('rejects inconsistent or malformed checkpoint pairs', async () => {
    const hash = 'ab'.repeat(32)
    for (const invalid of [
      { receiptCount: 0, tipHash: hash }, { receiptCount: -1, tipHash: hash },
      { receiptCount: 0.5, tipHash: hash }, { receiptCount: 2 ** 53, tipHash: hash },
      { receiptCount: 1, tipHash: null }, { receiptCount: 1, tipHash: hash.toUpperCase() },
      { receiptCount: 1, tipHash: hash.slice(1) }, { receiptCount: 1, tipHash: 'z'.repeat(64) },
    ]) {
      expect(await verifyLedgerContinuation(createReceiptLedgerBundle([]), invalid))
        .toEqual({ valid: false, reason: 'invalid_checkpoint' })
    }
  })
})
