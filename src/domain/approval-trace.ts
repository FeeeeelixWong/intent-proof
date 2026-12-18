import {
  NETWORK_IDS,
  solanaChainAdapter,
  validateReceiptWithDefaultRegistry,
} from './chain-registry'
import { actionFingerprint } from './policy'
import { isX402PaymentAction } from './receipt'
import { verifyReceiptLedgerBundle, type ReceiptLedgerBundle } from './receipt-ledger'

export type SubmissionTrace = {
  index: number
  approvalIndex: number | null
  outcome: 'matched' | 'missing' | 'mismatch' | 'invalid-submission' | 'duplicate-signature'
}

export type ApprovalTrace =
  | { state: 'invalid-ledger' }
  | { state: 'reviewed'; submissions: SubmissionTrace[]; superseded: number[]; skipped: number[] }

const invalid = Object.freeze({ state: 'invalid-ledger' } as const)

/**
 * Pair recorded Devnet submissions with single-use approvals in append order.
 * This does not authenticate the exporter or establish on-chain settlement.
 */
export async function traceDevnetApprovals(bundle: ReceiptLedgerBundle): Promise<ApprovalTrace> {
  let snapshot: ReceiptLedgerBundle
  try {
    // Do not read mutable caller data after the asynchronous hash checks.
    snapshot = structuredClone(bundle)
    if (!Array.isArray(snapshot.receipts)) return invalid
    const verification = await verifyReceiptLedgerBundle(snapshot, [validateReceiptWithDefaultRegistry])
    if (!verification.valid) return invalid
  } catch {
    // A malformed imported object can also fail during canonicalization or validation.
    return invalid
  }

  const pending = new Map<string, { index: number; fingerprint: string }>()
  const signatures = new Set<string>()
  const submissions: SubmissionTrace[] = []
  const superseded: number[] = []
  const skipped: number[] = []

  for (const [index, receipt] of snapshot.receipts.entries()) {
    const { action, agentId, decision, evidence, status } = receipt
    if (isX402PaymentAction(action) || action.network !== NETWORK_IDS.solanaDevnet) {
      skipped.push(index)
      continue
    }

    if (
      typeof agentId !== 'string' || !agentId.trim()
      || 'kind' in action || typeof action.recipient !== 'string'
      || typeof action.intentNote !== 'string' || !Number.isFinite(action.amountSol)
    ) return invalid

    const approval = pending.get(agentId)
    // Every in-scope event closes the prior slot, even an unmatched attempt.
    pending.delete(agentId)
    if (status !== 'submitted' && approval) superseded.push(approval.index)

    if (status === 'approved' || status === 'blocked') {
      if (evidence !== undefined || receipt.transactionSignature !== undefined) return invalid
      if (status === 'approved') {
        if (decision !== 'ALLOW' || action.amountSol <= 0) return invalid
        pending.set(agentId, { index, fingerprint: actionFingerprint(action) })
      } else if (decision !== 'BLOCK') return invalid
      continue
    }

    if (status === 'failed' || status === 'settled') {
      skipped.push(index)
      continue
    }
    if (status !== 'submitted') return invalid

    const signature = evidence?.kind === 'solana-transfer' ? evidence.transactionSignature : undefined
    let outcome: SubmissionTrace['outcome']
    if (
      decision !== 'ALLOW' || action.amountSol <= 0
      || typeof signature !== 'string' || !solanaChainAdapter.validateTransactionId(signature)
      || (receipt.transactionSignature !== undefined && receipt.transactionSignature !== signature)
    ) {
      outcome = 'invalid-submission'
    } else if (signatures.has(signature.trim())) {
      outcome = 'duplicate-signature'
    } else {
      signatures.add(signature.trim())
      if (!approval) outcome = 'missing'
      else if (approval.fingerprint !== actionFingerprint(action)) outcome = 'mismatch'
      else outcome = 'matched'
    }
    submissions.push({ index, approvalIndex: approval?.index ?? null, outcome })
  }

  return { state: 'reviewed', submissions, superseded, skipped }
}
