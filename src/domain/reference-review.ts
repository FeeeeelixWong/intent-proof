import {
  parseNetworkId,
  solanaChainAdapter,
  validateReceiptWithDefaultRegistry,
} from './chain-registry.ts'
import { isX402PaymentAction, type AuditReceipt } from './receipt.ts'
import { verifyReceiptLedgerBundle, type ReceiptLedgerBundle } from './receipt-ledger.ts'

type Position = { file: number, row: number }

export type ReferenceReview =
  | { outcome: 'invalid', file: number, row?: number, code: string }
  | {
      outcome: 'review' | 'no_overlap'
      rows: number
      repeats: number
      excluded: number
      distinctReferences: number
      shared: Position[][]
      missing: Position[]
    }

// The default registry validates nested evidence. Older Solana exports
// can also carry the signature only on the receipt itself.
function referenceOf(receipt: AuditReceipt): string | undefined {
  const { action, evidence, transactionSignature } = receipt
  const namespace = parseNetworkId(action.network)?.namespace
  if (isX402PaymentAction(action)) {
    if (transactionSignature !== undefined) throw new TypeError('Ambiguous x402 reference')
    const tx = evidence?.kind === 'x402-payment' ? evidence.settlement?.transactionHash : undefined
    if (tx === undefined) return undefined
    if (typeof tx !== 'string' || !tx.trim()) throw new TypeError('Invalid transaction hash')
    return namespace === 'eip155' ? tx.trim().toLowerCase() : tx.trim()
  }

  const signature = evidence?.kind === 'solana-transfer'
    ? evidence.transactionSignature
    : transactionSignature
  if ('kind' in action || namespace !== 'solana') throw new TypeError('Expected a Solana action')
  if (transactionSignature !== undefined && transactionSignature !== signature) {
    throw new TypeError('Conflicting signature fields')
  }
  if (signature === undefined && !evidence) return undefined
  if (typeof signature !== 'string' || !solanaChainAdapter.validateTransactionId(signature)) {
    throw new TypeError('Invalid Solana signature')
  }
  return signature.trim()
}

/** Positions are one-based. A shared reference warrants inspection, even for a legitimate batch. */
export async function reviewTransactionReferences(
  bundles: readonly ReceiptLedgerBundle[],
): Promise<ReferenceReview> {
  if (bundles.length === 0) return { outcome: 'invalid', file: 0, code: 'no_input' }

  const seen = new Set<string>()
  const groups = new Map<string, Position[]>()
  const missing: Position[] = []
  let rows = 0
  let excluded = 0

  // Keep the rows being grouped identical to those hashed across asynchronous calls.
  const snapshots = structuredClone(bundles)
  for (const [index, bundle] of snapshots.entries()) {
    const file = index + 1
    try {
      if (!Array.isArray(bundle.receipts)) return { outcome: 'invalid', file, code: 'invalid_input' }
      const check = await verifyReceiptLedgerBundle(bundle, [validateReceiptWithDefaultRegistry])
      if (!check.valid) {
        const issue = check.issues[0]
        const row = issue.index < 0 ? undefined : issue.index + 1
        return { outcome: 'invalid', file, row, code: issue.code }
      }
    } catch {
      return { outcome: 'invalid', file, code: 'invalid_input' }
    }

    for (const [i, receipt] of bundle.receipts.entries()) {
      rows++
      if (seen.has(receipt.hash)) continue
      seen.add(receipt.hash)
      const position = { file, row: i + 1 }

      if (['approved', 'blocked', 'failed'].includes(receipt.status)) {
        excluded++
        continue
      }
      if (receipt.status !== 'submitted' && receipt.status !== 'settled') {
        return { outcome: 'invalid', ...position, code: 'invalid_status' }
      }

      let tx: string | undefined
      try {
        tx = referenceOf(receipt)
      } catch {
        return { outcome: 'invalid', ...position, code: 'invalid_reference' }
      }
      if (tx === undefined) {
        missing.push(position)
        continue
      }

      const key = JSON.stringify([receipt.action.network, tx])
      const group = groups.get(key)
      if (group) group.push(position)
      else groups.set(key, [position])
    }
  }

  const shared = [...groups.values()].filter(group => group.length > 1)
  return {
    outcome: shared.length || missing.length ? 'review' : 'no_overlap',
    rows,
    repeats: rows - seen.size,
    excluded,
    distinctReferences: groups.size,
    shared,
    missing,
  }
}
