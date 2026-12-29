import { validateReceiptWithDefaultRegistry } from './chain-registry.ts'
import { isX402PaymentAction } from './receipt.ts'
import { verifyReceiptLedgerBundle, type ReceiptLedgerBundle } from './receipt-ledger.ts'
import { digestDocument, type EvidenceDocument } from './x402-evidence.ts'

export const disclosureRoles = ['paymentRequired', 'paymentPayload', 'settlementResponse'] as const
export type DisclosureRole = (typeof disclosureRoles)[number]
export type DisclosureResult =
  | 'matched' | 'digest_mismatch' | 'digest_not_recorded' | 'invalid_ledger'
  | 'receipt_not_found' | 'not_x402'

export type X402DisclosureRequest = {
  receiptId: string
  role: DisclosureRole
  document: EvidenceDocument
}

export type X402DisclosureEntry = {
  receiptId: string
  role: DisclosureRole
  result: DisclosureResult
}

export type X402DisclosureSummary = {
  valid: boolean
  matched: number
  total: number
  entries: X402DisclosureEntry[]
}

const isDigest = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)

async function ledgerIsValid(bundle: ReceiptLedgerBundle): Promise<boolean> {
  // A typed caller can still pass malformed data deserialized from a file.
  try {
    const check = await verifyReceiptLedgerBundle(bundle, [validateReceiptWithDefaultRegistry])
    return check.valid
  } catch {
    return false
  }
}

async function checkDisclosure(
  bundle: ReceiptLedgerBundle,
  receiptId: string,
  role: DisclosureRole,
  document: EvidenceDocument,
): Promise<DisclosureResult> {
  const receipt = bundle.receipts.find((entry) => entry.id === receiptId)
  if (!receipt) return 'receipt_not_found'
  if (!isX402PaymentAction(receipt.action)) return 'not_x402'
  if (!receipt.evidence) return 'digest_not_recorded'
  if (receipt.evidence.kind !== 'x402-payment') return 'invalid_ledger'

  const digests = receipt.evidence.digests
  if (!isDigest(digests?.paymentRequired)) return 'invalid_ledger'
  const expected = digests[role]
  if (expected === undefined) return 'digest_not_recorded'
  if (!isDigest(expected)) return 'invalid_ledger'
  return (await digestDocument(document)) === expected ? 'matched' : 'digest_mismatch'
}

export async function verifyX402Disclosure(
  bundle: ReceiptLedgerBundle,
  receiptId: string,
  role: DisclosureRole,
  document: EvidenceDocument,
): Promise<DisclosureResult> {
  if (!(await ledgerIsValid(bundle))) return 'invalid_ledger'
  return checkDisclosure(bundle, receiptId, role, document)
}

/**
 * Check several disclosed x402 documents against one ledger bundle.
 *
 * The ledger is verified once, then each disclosure is checked against the
 * selected receipt and role. The summary is `valid` only when the ledger is
 * valid and every requested disclosure matched; otherwise the per-entry results
 * carry the same codes as `verifyX402Disclosure`.
 */
export async function verifyX402Disclosures(
  bundle: ReceiptLedgerBundle,
  disclosures: X402DisclosureRequest[],
): Promise<X402DisclosureSummary> {
  if (!(await ledgerIsValid(bundle))) {
    return {
      valid: false,
      matched: 0,
      total: disclosures.length,
      entries: disclosures.map((d) => ({ receiptId: d.receiptId, role: d.role, result: 'invalid_ledger' })),
    }
  }
  const entries: X402DisclosureEntry[] = []
  for (const { receiptId, role, document } of disclosures) {
    entries.push({ receiptId, role, result: await checkDisclosure(bundle, receiptId, role, document) })
  }
  const matched = entries.filter((entry) => entry.result === 'matched').length
  return { valid: matched === entries.length, matched, total: entries.length, entries }
}
