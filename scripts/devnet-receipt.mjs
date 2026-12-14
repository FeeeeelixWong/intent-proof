import { verifyReceiptLedgerBundle } from '../src/domain/receipt-ledger.ts'
import { solanaTransferMemo } from '../src/domain/receipt.ts'
import { NETWORK_IDS, solanaChainAdapter, validateReceiptWithDefaultRegistry } from '../src/domain/chain-registry.ts'
import { devnetGenesis } from './devnet-rpc.mjs'

const systemProgram = '11111111111111111111111111111111'
const memoProgram = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'
const computeBudget = 'ComputeBudget111111111111111111111111111111'

const unavailable = reason => ({ status: 'unavailable', reason })
const mismatch = reason => ({ status: 'mismatch', reason })

export async function reconcileDevnetReceipt(input, receiptId, rpc) {
  let bundle
  let verification
  try {
    // Both hashing and RPC calls yield. Read one export throughout the check.
    bundle = structuredClone(input)
    verification = await verifyReceiptLedgerBundle(bundle, [validateReceiptWithDefaultRegistry])
  } catch {
    return { status: 'invalid', reason: 'Malformed receipt ledger.' }
  }
  if (!verification.valid) return { status: 'invalid', reason: verification.issues[0].message }

  const receipt = bundle.receipts.find(row => row.id === receiptId)
  if (receipt?.status !== 'submitted' || receipt.decision !== 'ALLOW'
    || receipt.action.network !== NETWORK_IDS.solanaDevnet || 'kind' in receipt.action
    || (receipt.evidence && receipt.evidence.kind !== 'solana-transfer')) {
    return { status: 'invalid', reason: 'Select a submitted, allowed Solana Devnet transfer receipt with evidence.' }
  }
  const action = receipt.action
  // Use the same lamport conversion as the transaction builder in App.tsx.
  const lamports = Math.round(action.amountSol * 1_000_000_000)
  if (typeof action.amountSol !== 'number' || !Number.isSafeInteger(lamports) || lamports <= 0
    || typeof action.intentNote !== 'string') {
    return { status: 'invalid', reason: 'Invalid transfer amount or intent note.' }
  }
  const signature = receipt.evidence?.transactionSignature ?? receipt.transactionSignature
  if (typeof signature !== 'string' || signature !== signature.trim() || !solanaChainAdapter.validateTransactionId(signature)) {
    return { status: 'invalid', reason: 'Missing or malformed transaction signature.' }
  }
  let result
  try {
    if (await rpc('getGenesisHash', []) !== devnetGenesis) return unavailable('RPC is not Solana Devnet.')
    result = await rpc('getTransaction', [signature, {
      commitment: 'finalized', encoding: 'jsonParsed', maxSupportedTransactionVersion: 1,
    }])
  } catch {
    return unavailable('Devnet RPC request failed.')
  }
  if (result == null) return unavailable('No finalized transaction available at this RPC.')
  const signatures = result.transaction?.signatures
  const meta = result.meta
  const message = result.transaction?.message
  if (!Array.isArray(signatures) || !meta || meta.err === undefined
    || !Number.isSafeInteger(result.slot) || result.slot < 0) return unavailable('Incomplete transaction record.')
  if (signatures[0] !== signature) return mismatch('Transaction signature differs.')
  if (meta.err !== null) return mismatch('Finalized transaction failed.')
  if (!Array.isArray(message?.instructions) || !Array.isArray(message?.accountKeys)) {
    return unavailable('Missing parsed instructions or account keys.')
  }
  // Wallets may prepend compute-budget instructions to the two application instructions.
  const start = message.instructions.findIndex(ix => ix?.programId !== computeBudget)
  const ops = message.instructions.slice(start)
  if (ops.length !== 2 || ops[0]?.programId !== systemProgram || ops[0]?.parsed?.type !== 'transfer'
    || ops[1]?.programId !== memoProgram) return mismatch('Unexpected transfer and memo instruction sequence.')
  const payer = message.accountKeys[0]
  const transfer = ops[0].parsed.info
  if (!payer?.signer || !payer.writable || !payer.pubkey || transfer?.source !== payer.pubkey) {
    return mismatch('Transfer source is not the signing fee payer.')
  }
  if (transfer.destination !== action.recipient.trim() || transfer.lamports !== lamports) {
    return mismatch('Transfer recipient or lamport amount differs.')
  }
  if (ops[1].parsed !== solanaTransferMemo(action.intentNote)) return mismatch('Intent memo differs.')
  return { status: 'matched', slot: result.slot, signature, lamports }
}
