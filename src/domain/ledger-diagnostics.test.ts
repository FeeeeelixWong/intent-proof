import { describe, expect, it } from 'vitest'
import { NETWORK_IDS } from './chain-registry'
import { diagnoseLedgerJson } from './ledger-diagnostics'
import { createReceipt } from './receipt'
import { createReceiptLedgerBundle } from './receipt-ledger'

const schema = 'intentproof.ledger-diagnostics.v1'

async function fixture(network: string = NETWORK_IDS.solanaDevnet) {
  const receipt = await createReceipt({
    action: {
      network,
      amountSol: 0.123456,
      recipient: '11111111111111111111111111111111',
      intentNote: 'private invoice',
    },
    agentId: 'private agent',
    decision: 'ALLOW',
    previousHash: null,
    reason: 'private reason',
    status: 'approved',
  })
  return createReceiptLedgerBundle([receipt])
}

describe('local ledger diagnostics', () => {
  it('only emits the fixed summary for an intact bundle', async () => {
    const bundle = await fixture()
    expect(await diagnoseLedgerJson(JSON.stringify(bundle))).toEqual({
      schema, result: 'checks_passed', receiptCount: 1, issues: [],
    })
  })

  it('never forwards registry messages, identifiers or claimed metadata', async () => {
    const bundle = await fixture('private-network-value')
    bundle.chain.receiptCount = 128
    bundle.receipts[0].reason = 'edited private memo'
    expect(await diagnoseLedgerJson(JSON.stringify(bundle))).toEqual({
      schema, result: 'issues_found', receiptCount: 1,
      issues: [
        { code: 'adapter_validation_failed', count: 1, sampleIndices: [0] },
        { code: 'hash_mismatch', count: 1, sampleIndices: [0] },
        { code: 'invalid_ledger_metadata', count: 1, sampleIndices: [] },
      ],
    })
  })

  it('counts all occurrences while bounding the positions disclosed per code', async () => {
    const bundle = await fixture()
    bundle.receipts = Array(8).fill(bundle.receipts[0])
    const report = await diagnoseLedgerJson(JSON.stringify(bundle))
    expect(report.issues).toContainEqual({
      code: 'duplicate_id', count: 7, sampleIndices: [1, 2, 3, 4, 5],
    })
  })

  it.each(['{"secret":', 'null', '{}', '{"chain":{},"receipts":[null]}'])(
    'does not echo parser or verification exceptions (%#)', async (text) => {
      expect(await diagnoseLedgerJson(text)).toEqual({ schema, result: 'unreadable' })
    },
  )
})
