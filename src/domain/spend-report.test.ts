import { expect, it } from 'vitest'
import { createReceipt, type AuditReceipt } from './receipt'
import { createReceiptLedgerBundle } from './receipt-ledger'
import { createX402PaymentEvidence } from './x402-evidence'
import { x402SpendReport } from './spend-report'

async function ledger(...entries: [string, string?, string?, string?, boolean?][]) {
  const receipts: AuditReceipt[] = []
  for (const [amount, transactionHash, network = 'eip155:8453', asset = 'USD', failed] of entries) {
    const fields = { network, asset, amount, payTo: 'private-payee', resource: 'https://example.org' }
    receipts.push(await createReceipt({
      action: { ...fields, kind: 'x402-payment' },
      evidence: await createX402PaymentEvidence({
        ...fields, scheme: 'exact', protocolVersion: 2, paymentRequired: fields,
        settlement: { success: !failed, transactionHash },
      }),
      agentId: 'private-agent', status: failed ? 'failed' : 'settled',
      decision: 'ALLOW', reason: 'fixture', previousHash: receipts.at(-1)?.hash ?? null,
    }))
  }
  return createReceiptLedgerBundle(receipts)
}

it('keeps exact per-network and per-asset totals without disclosing payment details', async () => {
  const bundle = await ledger(['9007199254740993', 'a'], ['2', 'b'], ['4', 'a', 'other'], ['1', 'c', 'other', 'B'])
  const result = await x402SpendReport(bundle)
  expect(result).toMatchObject({ valid: true, complete: true, totals: [
    { network: 'eip155:8453', asset: 'USD', amount: '9007199254740995', count: 2 },
    { network: 'other', asset: 'USD', amount: '4', count: 1 },
    { network: 'other', asset: 'B', amount: '1', count: 1 },
  ] })
  expect(JSON.stringify(result)).not.toMatch(/private-|example.org/)
})

it('excludes every ambiguous row, absent reference and fractional atomic amount', async () => {
  const bundle = await ledger(['4', '0xAb'], ['5'], ['6', '0xab'], ['1.5', 'x'], ['9', 'f', 'net', 'USD', true])
  expect(await x402SpendReport(bundle)).toMatchObject({
    valid: true, complete: false, skipped: 1, totals: [], exceptions: [
      { index: 0, reason: 'ambiguous_reference' }, { index: 1, reason: 'missing_reference' },
      { index: 2, reason: 'ambiguous_reference' }, { index: 3, reason: 'invalid_payment' },
    ],
  })
})

it('rejects altered receipts and metadata without returning any subtotal', async () => {
  for (const metadata of [false, true]) {
    const bundle = await ledger(['1', 'reference'])
    if (metadata) bundle.chain.receiptCount++
    else bundle.receipts[0].reason = 'edited'
    const result = await x402SpendReport(bundle)
    expect(result.valid).toBe(false)
    expect(result).not.toHaveProperty('totals')
  }
})

it('uses a stable snapshot even if a caller mutates during verification', async () => {
  const bundle = await ledger(['12', 'ref'])
  const report = x402SpendReport(bundle)
  bundle.receipts.length = 0
  expect(await report).toMatchObject({ valid: true, totals: [{ amount: '12' }] })
  expect(await x402SpendReport(await ledger())).toMatchObject({ valid: true, totals: [] })
})
