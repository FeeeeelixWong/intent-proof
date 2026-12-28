import { describe, expect, it } from 'vitest'
import { createReceipt, type AuditReceipt } from './receipt'
import { createReceiptLedgerBundle } from './receipt-ledger'
import { createX402PaymentEvidence } from './x402-evidence'
import { checkX402Budget } from './x402-budget'

const rule = { network: 'eip155:8453', asset: '0x' + 'a'.repeat(40), limit: '10' }
type Entry = {
  amount?: string
  network?: string
  asset?: string
  tx?: string
  status?: 'settled' | 'approved' | 'failed'
  success?: boolean
  scheme?: string
}

async function ledger(...entries: Entry[]) {
  const receipts: AuditReceipt[] = []
  for (const [index, entry] of entries.entries()) {
    const action = {
      kind: 'x402-payment' as const,
      network: entry.network ?? rule.network,
      amount: entry.amount ?? '6',
      asset: entry.asset ?? rule.asset,
      resource: 'https://example.org/private',
      payTo: '0x' + 'b'.repeat(40),
    }
    const evidence = await createX402PaymentEvidence({
      ...action, protocolVersion: 2, scheme: entry.scheme ?? 'exact',
      paymentRequired: { accepts: [action] },
      settlement: {
        success: entry.success ?? true,
        transactionHash: entry.tx ?? '0x' + String(index).padStart(64, '0'),
      },
    })
    receipts.push(await createReceipt({
      action, evidence, previousHash: receipts.at(-1)?.hash ?? null,
      decision: 'ALLOW', status: entry.status ?? 'settled', agentId: 'local', reason: 'fixture',
    }))
  }
  return createReceiptLedgerBundle(receipts)
}

describe('offline x402 budgets', () => {
  it('combines split payments across EVM case variants and omits private details', async () => {
    const input = await ledger({}, { asset: '0x' + 'A'.repeat(40) }, { status: 'failed', success: false })
    const report = await checkX402Budget(input, [rule])
    expect(report).toEqual({
      status: 'exceeded', settled: 2, excluded: 1,
      totals: [{ ...rule, count: 2, spent: '12', exceeded: true }],
    })
  })

  it('keeps assets and networks independent, even with matching transaction IDs across chains', async () => {
    const other = { ...rule, network: 'eip155:84532' }
    const token = { ...rule, asset: '0x' + 'c'.repeat(40) }
    const tx = '0x' + 'd'.repeat(64)
    const input = await ledger({ tx }, { tx, network: other.network }, { asset: token.asset })
    const report = await checkX402Budget(input, [rule, other, token])
    expect(report.status).toBe('within')
  })

  it('compares at and one unit above the limit beyond safe integer precision', async () => {
    const input = await ledger({ amount: '9007199254740992' }, { amount: '1' })
    for (const [limit, status] of [['9007199254740993', 'within'], ['9007199254740992', 'exceeded']]) {
      expect((await checkX402Budget(input, [{ ...rule, limit }])).status).toBe(status)
    }
  })

  it('rejects repeated references even with different casing', async () => {
    const input = await ledger({ tx: '0x' + 'a'.repeat(64) }, { tx: '0x' + 'A'.repeat(64) })
    expect(await checkX402Budget(input, [rule])).toEqual({
      status: 'invalid', reason: 'repeated_transaction', index: 1,
    })
  })

  it.each(['0', '01', '1e2', '-1', '2.5', '9'.repeat(79)])('rejects ambiguous amounts (%s)', async amount => {
    expect((await checkX402Budget(await ledger({ amount }), [rule])).status).toBe('invalid')
  })

  it('cannot issue a pass for incomplete, conflicting or unsupported evidence', async () => {
    for (const input of [
      await ledger(), await ledger({ tx: '' }), await ledger({ status: 'approved' }),
      await ledger({ scheme: 'upto' }), await ledger({ status: 'failed', success: false }),
      await ledger({ network: 'eip155:84532' }),
    ]) {
      expect((await checkX402Budget(input, [rule])).status).toBe('invalid')
    }
  })

  it('rejects missing, duplicate or malformed limits', async () => {
    const input = await ledger({})
    for (const limits of [[], [rule, { ...rule, asset: '0x' + 'A'.repeat(40) }],
      [{ ...rule, limit: '-1' }], [{ ...rule, network: 'unknown' }]]) {
      expect((await checkX402Budget(input, limits)).status).toBe('invalid')
    }
  })

  it('takes a snapshot and withholds totals for tampered input', async () => {
    const input = await ledger({})
    const pending = checkX402Budget(input, [rule])
    input.receipts[0].reason = 'edited'
    expect((await pending).status).toBe('within')
    expect(await checkX402Budget(input, [rule])).toMatchObject({ status: 'invalid', reason: 'invalid_ledger' })
  })
})
