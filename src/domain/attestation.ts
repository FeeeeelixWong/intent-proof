import { validateReceiptWithDefaultRegistry } from './chain-registry'
import { verifyReceiptLedgerBundle, type ReceiptLedgerBundle } from './receipt-ledger'

const context = 'intentproof.receipt-ledger.ed25519.v1\0'

function payload(json: string) {
  // TextEncoder otherwise replaces unpaired surrogates with U+FFFD.
  if (typeof json !== 'string' || /[\uD800-\uDFFF]/u.test(json)) {
    throw new TypeError('Expected well-formed Unicode JSON')
  }
  return new TextEncoder().encode(context + json)
}

async function checkedLedger(json: string): Promise<ReceiptLedgerBundle | null> {
  try {
    const bundle = JSON.parse(json)
    if (!Array.isArray(bundle?.receipts) || typeof bundle.exportedAt !== 'string') return null
    const result = await verifyReceiptLedgerBundle(bundle, [validateReceiptWithDefaultRegistry])
    return result.valid ? bundle : null
  } catch {
    // Malformed nested evidence can also fail inside a domain validator.
    return null
  }
}

/** Sign the exact exported JSON text without passing key material into the domain. */
export async function attestLedger(
  json: string,
  sign: (message: Uint8Array<ArrayBuffer>) => Promise<ArrayBuffer>,
): Promise<string> {
  if (!await checkedLedger(json)) throw new Error('Invalid receipt ledger')
  const signature = new Uint8Array(await sign(payload(json)))
  if (signature.length !== 64) throw new Error('Expected a 64-byte Ed25519 signature')
  return Array.from(signature, byte => byte.toString(16).padStart(2, '0')).join('')
}

export type AttestationResult =
  | { valid: true; bundle: ReceiptLedgerBundle }
  | { valid: false; reason: 'invalid_signature' | 'invalid_ledger' }

/** The caller must obtain the trusted key independently of the export. */
export async function verifyAttestedLedger(
  json: string,
  signature: string,
  trustedKey: CryptoKey,
): Promise<AttestationResult> {
  const rejected = { valid: false, reason: 'invalid_signature' } as const
  if (typeof signature !== 'string' || !/^[a-f0-9]{128}$/.test(signature)) return rejected
  const bytes = Uint8Array.from({ length: 64 }, (_, i) =>
    Number.parseInt(signature.slice(i * 2, i * 2 + 2), 16))
  try {
    if (!await crypto.subtle.verify('Ed25519', trustedKey, bytes, payload(json))) return rejected
  } catch {
    return rejected
  }

  const bundle = await checkedLedger(json)
  return bundle ? { valid: true, bundle } : { valid: false, reason: 'invalid_ledger' }
}
