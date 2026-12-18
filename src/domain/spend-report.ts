import { verifyReceiptLedgerBundle, type ReceiptLedgerBundle } from './receipt-ledger'
import { isX402PaymentAction } from './receipt'

type Bucket = { network: string; asset: string; amount: string; count: number }
type Exception = { index: number; reason: 'ambiguous_reference' | 'missing_reference' | 'invalid_payment' }
type Payment = { index: number; network: string; asset: string; amount: string }

/** Summarize recorded settlements, without querying a wallet, chain or facilitator. */
export async function x402SpendReport(input: ReceiptLedgerBundle) {
  // Verification is asynchronous. Keep the report bound to exactly the bytes reviewed.
  const bundle = structuredClone(input)
  const verification = await verifyReceiptLedgerBundle(bundle)
  if (!verification.valid) return { valid: false as const, issues: verification.issues }

  const references = new Map<string, Payment[]>()
  const exceptions: Exception[] = []
  let skipped = 0
  bundle.receipts.forEach(({ action, evidence, status, decision }, index) => {
    if (!isX402PaymentAction(action) || status !== 'settled') {
      skipped++
      return
    }
    const settlement = evidence?.kind === 'x402-payment' ? evidence.settlement : undefined
    const ref = settlement?.transactionHash
    if (typeof ref !== 'string' || !ref.trim() || ref !== ref.trim()) {
      exceptions.push({ index, reason: 'missing_reference' })
      return
    }
    const { network, asset, amount } = action
    if (typeof network !== 'string' || !network.trim() || network !== network.trim()) {
      exceptions.push({ index, reason: 'invalid_payment' })
      return
    }
    // A transaction can settle several payments. Never guess which row to keep.
    const normalized = network.startsWith('eip155:') && /^0x[0-9a-f]+$/i.test(ref)
      ? ref.toLowerCase() : ref
    const key = JSON.stringify([network, normalized])
    const rows = references.get(key) ?? []
    rows.push({ index, network, asset,
      amount: decision === 'ALLOW' && settlement?.success === true ? amount : '' })
    references.set(key, rows)
  })

  const totals = new Map<string, Bucket>()
  for (const rows of references.values()) {
    if (rows.length !== 1) {
      for (const { index } of rows) exceptions.push({ index, reason: 'ambiguous_reference' })
      continue
    }
    const { index, network, asset, amount } = rows[0]
    if (typeof amount !== 'string' || !/^[1-9][0-9]{0,77}$/.test(amount)
      || typeof asset !== 'string' || !asset.trim() || asset !== asset.trim()) {
      exceptions.push({ index, reason: 'invalid_payment' })
      continue
    }
    const key = JSON.stringify([network, asset])
    const bucket = totals.get(key) ?? { network, asset, amount: '0', count: 0 }
    bucket.amount = String(BigInt(bucket.amount) + BigInt(amount))
    bucket.count++
    totals.set(key, bucket)
  }
  return {
    valid: true as const,
    tipHash: verification.tipHash,
    complete: exceptions.length === 0,
    skipped,
    totals: [...totals.values()],
    exceptions: exceptions.sort((a, b) => a.index - b.index),
  }
}
