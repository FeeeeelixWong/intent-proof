import { validateReceiptWithDefaultRegistry } from './chain-registry.ts'
import { isX402PaymentAction } from './receipt.ts'
import { verifyReceiptLedgerBundle, type ReceiptLedgerBundle } from './receipt-ledger.ts'
import { digestDocument, type EvidenceDocument } from './x402-evidence.ts'

export const disclosureRoles = ['paymentRequired', 'paymentPayload', 'settlementResponse'] as const
export type DisclosureRole = (typeof disclosureRoles)[number]
export type DisclosureResult =
  | 'matched' | 'digest_mismatch' | 'digest_not_recorded' | 'invalid_ledger'
  | 'receipt_not_found' | 'not_x402'

const isDigest = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)

export async function verifyX402Disclosure(
  bundle: ReceiptLedgerBundle,
  receiptId: string,
  role: DisclosureRole,
  document: EvidenceDocument,
): Promise<DisclosureResult> {
  // A typed caller can still pass malformed data deserialized from a file.
  try {
    const check = await verifyReceiptLedgerBundle(bundle, [validateReceiptWithDefaultRegistry])
    if (!check.valid) return 'invalid_ledger'
  } catch {
    return 'invalid_ledger'
  }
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
