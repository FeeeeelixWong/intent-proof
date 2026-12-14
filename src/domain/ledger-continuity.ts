import {
  verifyReceiptLedgerBundle,
  type ReceiptChainIssue,
  type ReceiptLedgerBundle,
  type ReceiptValidator,
} from './receipt-ledger.ts'

/** Retain this pair outside the bundle being checked, scoped to a single ledger. */
export type LedgerCheckpoint = Readonly<{
  receiptCount: number
  tipHash: string | null
}>

export type LedgerContinuation =
  | { valid: true; appended: number; checkpoint: LedgerCheckpoint }
  | { valid: false; reason: 'invalid_checkpoint' | 'shorter_than_checkpoint' | 'different_history' }
  | { valid: false; reason: 'invalid_bundle'; issues: ReceiptChainIssue[] }

export async function verifyLedgerContinuation(
  bundle: ReceiptLedgerBundle,
  checkpoint: LedgerCheckpoint,
  validators: readonly ReceiptValidator[] = [],
): Promise<LedgerContinuation> {
  if (!checkpoint || !Number.isSafeInteger(checkpoint.receiptCount) || checkpoint.receiptCount < 0) {
    return { valid: false, reason: 'invalid_checkpoint' }
  }
  const { receiptCount, tipHash } = checkpoint
  const validTip = receiptCount === 0
    ? tipHash === null
    : typeof tipHash === 'string' && tipHash.length === 64 && /^[0-9a-f]+$/.test(tipHash)
  if (!validTip) return { valid: false, reason: 'invalid_checkpoint' }

  // Hashing yields between receipts. A refresh must not mix two exports in one check.
  const snapshot = structuredClone(bundle)
  const verified = await verifyReceiptLedgerBundle(snapshot, [...validators])
  if (!verified.valid) return { valid: false, reason: 'invalid_bundle', issues: verified.issues }
  if (verified.receiptCount < receiptCount) return { valid: false, reason: 'shorter_than_checkpoint' }

  // The verified links commit this one receipt to the entire earlier prefix.
  if (receiptCount > 0 && snapshot.receipts[receiptCount - 1].hash !== tipHash) {
    return { valid: false, reason: 'different_history' }
  }

  return {
    valid: true,
    appended: verified.receiptCount - receiptCount,
    checkpoint: { receiptCount: verified.receiptCount, tipHash: verified.tipHash },
  }
}
