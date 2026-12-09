import type { ActionDraft, PolicyDecision } from './policy'

export const AUDIT_RECEIPT_SCHEMA = 'intentproof.audit-receipt.v1' as const

export type X402PaymentAction = {
  amount: string
  asset: string
  kind: 'x402-payment'
  network: string
  payTo: string
  resource: string
}

export type ReceiptAction = ActionDraft | X402PaymentAction
export type AuditDecision = PolicyDecision['decision'] | 'DENY' | 'HOLD'
export type AuditStatus = 'approved' | 'blocked' | 'failed' | 'settled' | 'submitted'

export type SolanaTransferEvidence = {
  kind: 'solana-transfer'
  network: string
  transactionSignature: string
}

export type X402PaymentEvidence = {
  amount: string
  asset: string
  digests: {
    paymentPayload?: string
    paymentRequired: string
    settlementResponse?: string
  }
  facilitator?: {
    id: string
    url?: string
  }
  kind: 'x402-payment'
  network: string
  payTo: string
  protocolVersion: 1 | 2
  resource: string
  scheme: string
  settlement?: {
    settledAt?: string
    success: boolean
    transactionHash?: string
  }
}

export type AuditReceipt = {
  action: ReceiptAction
  agentId: string
  decision: AuditDecision
  evidence?: SolanaTransferEvidence | X402PaymentEvidence
  hash: string
  id: string
  previousHash: string | null
  reason: string
  schema: typeof AUDIT_RECEIPT_SCHEMA
  status: AuditStatus
  timestamp: string
  transactionSignature?: string
}

export type AuditReceiptInput = Omit<AuditReceipt, 'hash' | 'id' | 'schema' | 'timestamp'>

export function isX402PaymentAction(action: ReceiptAction): action is X402PaymentAction {
  return 'kind' in action && action.kind === 'x402-payment'
}

export function receiptBindingIssues(
  receipt: Pick<AuditReceipt, 'action' | 'evidence' | 'status' | 'transactionSignature'>,
): string[] {
  const issues: string[] = []

  if (!receipt.evidence) {
    if (receipt.status === 'settled') {
      issues.push('A settled receipt must include settlement evidence.')
    }
    return issues
  }

  if (isX402PaymentAction(receipt.action) && receipt.evidence.kind !== 'x402-payment') {
    issues.push('An x402 action cannot be bound to Solana transfer evidence.')
    return issues
  }

  if (!isX402PaymentAction(receipt.action) && receipt.evidence.kind !== 'solana-transfer') {
    issues.push('A Solana action cannot be bound to x402 payment evidence.')
    return issues
  }

  if (isX402PaymentAction(receipt.action) && receipt.evidence.kind === 'x402-payment') {
    const action = receipt.action
    const evidence = receipt.evidence
    if (
      action.amount !== evidence.amount
      || action.asset !== evidence.asset
      || action.network !== evidence.network
      || action.payTo !== evidence.payTo
      || action.resource !== evidence.resource
    ) {
      issues.push('The x402 action fields do not match the attached payment evidence.')
    }
    if (receipt.status === 'settled' && evidence.settlement?.success !== true) {
      issues.push('A settled x402 receipt must include a successful settlement result.')
    }
  }

  if (!isX402PaymentAction(receipt.action) && receipt.evidence.kind === 'solana-transfer') {
    if (receipt.action.network !== receipt.evidence.network) {
      issues.push('The Solana action network does not match its evidence.')
    }
    if (
      receipt.transactionSignature
      && receipt.transactionSignature !== receipt.evidence.transactionSignature
    ) {
      issues.push('The Solana transaction signature does not match its evidence.')
    }
  }

  return issues
}

function normalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(normalizeJson)
  }

  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter((entry) => entry[1] !== undefined)
        .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
        .map(([key, entryValue]) => [key, normalizeJson(entryValue)]),
    )
  }

  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new TypeError('IntentProof evidence cannot contain non-finite numbers.')
  }

  if (typeof value === 'bigint') {
    throw new TypeError('IntentProof evidence must encode bigint values as decimal strings.')
  }

  return value
}

export function canonicalJson(value: unknown): string {
  const json = JSON.stringify(normalizeJson(value))
  if (json === undefined) {
    throw new TypeError('IntentProof evidence must contain a JSON value.')
  }
  return json
}

export async function sha256(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function calculateReceiptHash(receipt: Omit<AuditReceipt, 'hash'>): Promise<string> {
  return sha256(canonicalJson(receipt))
}

export async function createReceipt(input: AuditReceiptInput): Promise<AuditReceipt> {
  const bindingIssues = receiptBindingIssues(input)
  if (bindingIssues.length > 0) {
    throw new TypeError(bindingIssues.join(' '))
  }

  const timestamp = new Date().toISOString()
  const id = crypto.randomUUID()
  const receipt = {
    ...input,
    id,
    schema: AUDIT_RECEIPT_SCHEMA,
    timestamp,
  }

  return {
    ...receipt,
    hash: await calculateReceiptHash(receipt),
  }
}

export function shortHash(hash: string | null | undefined): string {
  if (!hash) return 'Genesis'
  return `${hash.slice(0, 8)}...${hash.slice(-6)}`
}

/**
 * Why a chain failed. `index` is the first receipt that did not verify, so a
 * caller can point at the record instead of rescanning the list.
 */
export type ReceiptChainVerificationResult =
  | { invalidIndex: number; reason: string; valid: false }
  | { valid: true }

/**
 * Deterministically verify an exported receipt chain.
 *
 * Recomputes every hash from the same fields `createReceipt` hashes, so editing
 * an action, decision, timestamp, status or signature is detected even when the
 * `previousHash` links still look right. An empty chain is valid: there is
 * nothing that could have been altered.
 *
 * Ordinary invalid input never throws; it comes back as `{ valid: false }`.
 */
export async function verifyReceiptChain(
  receipts: readonly AuditReceipt[],
): Promise<ReceiptChainVerificationResult> {
  if (receipts.length === 0) {
    return { valid: true }
  }

  const seenHashes = new Set<string>()
  const seenIds = new Set<string>()

  for (const [index, receipt] of receipts.entries()) {
    const expectedPreviousHash = index === 0 ? null : receipts[index - 1].hash
    if (receipt.previousHash !== expectedPreviousHash) {
      return {
        invalidIndex: index,
        reason: index === 0
          ? 'The first receipt must have a null previousHash.'
          : `Receipt ${index} does not link to the immediately preceding receipt.`,
        valid: false,
      }
    }

    if (receipt.schema !== AUDIT_RECEIPT_SCHEMA) {
      return { invalidIndex: index, reason: `Receipt ${index} uses an unsupported schema.`, valid: false }
    }

    const bindingIssues = receiptBindingIssues(receipt)
    if (bindingIssues.length > 0) {
      return { invalidIndex: index, reason: bindingIssues.join(' '), valid: false }
    }

    if (seenIds.has(receipt.id)) {
      return { invalidIndex: index, reason: `Receipt ${index} reuses an earlier receipt id.`, valid: false }
    }
    seenIds.add(receipt.id)

    if (seenHashes.has(receipt.hash)) {
      return { invalidIndex: index, reason: `Receipt ${index} reuses an earlier receipt hash.`, valid: false }
    }
    seenHashes.add(receipt.hash)

    const { hash: claimedHash, ...hashableReceipt } = receipt
    const calculatedHash = await calculateReceiptHash(hashableReceipt)
    if (claimedHash !== calculatedHash) {
      return {
        invalidIndex: index,
        reason: `Receipt ${index} content does not match its claimed hash.`,
        valid: false,
      }
    }
  }

  return { valid: true }
}
