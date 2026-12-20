import { validateReceiptWithDefaultRegistry } from './chain-registry'
import { AUDIT_RECEIPT_SCHEMA } from './receipt'
import {
  RECEIPT_LEDGER_SCHEMA, verifyReceiptLedgerBundle,
  type ReceiptChainIssue, type ReceiptLedgerBundle,
} from './receipt-ledger'

export const maxBytes = 2 * 1024 * 1024
export const maxReceipts = 1000

type Location = Pick<ReceiptChainIssue, 'code' | 'index'>
export type Inspection =
  | { state: 'limit' | 'unreadable' | 'malformed' | 'unavailable' | 'empty' }
  | { state: 'consistent'; count: number }
  | { state: 'invalid'; issues: Location[] }

type Fields = Record<string, unknown>
const object = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v: unknown): v is string => typeof v === 'string'
const optionalText = (v: unknown) => v === undefined || text(v)
const identifier = (v: unknown) => text(v) && v.length <= 256
const digest = (v: unknown) => text(v) && /^[a-f0-9]{64}$/.test(v)
const maybeDigest = (v: unknown) => v === null || digest(v)
const date = (v: unknown) => text(v) && v.length <= 64 && Number.isFinite(Date.parse(v))

function payment(v: Fields) {
  return v.kind === 'x402-payment' && identifier(v.network) && identifier(v.payTo)
    && identifier(v.asset) && text(v.resource) && text(v.amount)
}

function evidence(v: unknown) {
  if (!object(v)) return false
  if (v.kind === 'solana-transfer') return identifier(v.network) && identifier(v.transactionSignature)
  const { digests, settlement, facilitator } = v
  return payment(v) && text(v.scheme) && (v.protocolVersion === 1 || v.protocolVersion === 2)
    && object(digests) && digest(digests.paymentRequired)
    && (digests.paymentPayload === undefined || digest(digests.paymentPayload))
    && (digests.settlementResponse === undefined || digest(digests.settlementResponse))
    && (facilitator === undefined || (object(facilitator) && text(facilitator.id) && optionalText(facilitator.url)))
    && (settlement === undefined || (object(settlement) && typeof settlement.success === 'boolean'
      && (settlement.settledAt === undefined || date(settlement.settledAt))
      && (settlement.transactionHash === undefined || identifier(settlement.transactionHash))))
}

function receipt(v: unknown) {
  if (!object(v) || !object(v.action)) return false
  const a = v.action
  const transfer = a.kind === undefined && Number.isFinite(a.amountSol)
    && text(a.intentNote) && identifier(a.network) && identifier(a.recipient)
  return (transfer || payment(a)) && v.schema === AUDIT_RECEIPT_SCHEMA
    && text(v.id) && v.id.length > 0 && text(v.agentId) && text(v.reason) && date(v.timestamp)
    && digest(v.hash) && maybeDigest(v.previousHash)
    && text(v.status) && ['approved', 'blocked', 'failed', 'settled', 'submitted'].includes(v.status)
    && text(v.decision) && ['ALLOW', 'BLOCK', 'DENY', 'HOLD'].includes(v.decision)
    && (v.transactionSignature === undefined || identifier(v.transactionSignature))
    && (v.evidence === undefined || evidence(v.evidence))
}

// Bound any extension fields before passing them to the recursive canonicalizer.
function bounded(v: unknown, depth = 0): boolean {
  if (depth > 12) return false
  if (typeof v === 'number') return Number.isFinite(v)
  return v === null || typeof v !== 'object' || Object.values(v).every(child => bounded(child, depth + 1))
}

function bundle(v: unknown): v is ReceiptLedgerBundle {
  return object(v) && v.schema === RECEIPT_LEDGER_SCHEMA && date(v.exportedAt)
    && object(v.chain) && v.chain.algorithm === 'SHA-256' && Number.isSafeInteger(v.chain.receiptCount)
    && maybeDigest(v.chain.genesisHash) && maybeDigest(v.chain.tipHash)
    && Array.isArray(v.receipts) && v.receipts.every(receipt) && bounded(v)
}

export async function inspectLedger(file: Blob): Promise<Inspection> {
  if (file.size > maxBytes) return { state: 'limit' }
  let bytes: ArrayBuffer
  try {
    bytes = await file.arrayBuffer()
  } catch {
    return { state: 'unreadable' }
  }
  let value: unknown
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return { state: 'malformed' }
  }
  if (object(value) && Array.isArray(value.receipts) && value.receipts.length > maxReceipts) {
    return { state: 'limit' }
  }
  if (!bundle(value)) return { state: 'malformed' }
  try {
    const result = await verifyReceiptLedgerBundle(value, [validateReceiptWithDefaultRegistry])
    if (!result.valid) {
      // Adapter messages can include arbitrary file contents. Return only safe coordinates.
      return { state: 'invalid', issues: result.issues.map(({ code, index }) => ({ code, index })) }
    }
    return result.receiptCount === 0 ? { state: 'empty' } : { state: 'consistent', count: result.receiptCount }
  } catch {
    return { state: 'unavailable' }
  }
}
