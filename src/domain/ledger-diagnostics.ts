import { validateReceiptWithDefaultRegistry } from './chain-registry'
import { verifyReceiptLedgerBundle, type ReceiptChainIssue } from './receipt-ledger'

const schema = 'intentproof.ledger-diagnostics.v1' as const
const sampleLimit = 5

// Expose the verifier's fixed codes only. Even a validator message can contain
// user input (for example an unregistered network identifier).
export async function diagnoseLedgerJson(json: string) {
  try {
    const bundle = JSON.parse(json)
    if (!Array.isArray(bundle?.receipts) || !bundle.chain) {
      return { schema, result: 'unreadable' } as const
    }
    const verification = await verifyReceiptLedgerBundle(bundle, [validateReceiptWithDefaultRegistry])
    type Group = { code: ReceiptChainIssue['code'], count: number, sampleIndices: number[] }
    const groups = new Map<Group['code'], Group>()
    for (const { code, index } of verification.issues) {
      const group = groups.get(code) ?? { code, count: 0, sampleIndices: [] }
      group.count++
      if (index >= 0 && group.sampleIndices.length < sampleLimit) group.sampleIndices.push(index)
      groups.set(code, group)
    }
    return {
      schema,
      result: verification.valid ? 'checks_passed' : 'issues_found',
      receiptCount: verification.receiptCount,
      issues: [...groups.values()],
    } as const
  } catch {
    // JSON parser and adapter exceptions can also quote the input.
    return { schema, result: 'unreadable' } as const
  }
}
