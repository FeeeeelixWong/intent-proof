import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import bs58 from 'bs58'
import { devnetGenesis, devnetRpc as rpc, publicDevnetRpc } from './devnet-rpc.mjs'
import { evaluateAction } from '../src/domain/policy.ts'
import { createReceipt, solanaTransferMemo } from '../src/domain/receipt.ts'
import { createReceiptLedgerBundle } from '../src/domain/receipt-ledger.ts'
import { NETWORK_IDS } from '../src/domain/chain-registry.ts'
import {
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js'

const proofPath = process.env.INTENT_PROOF_PATH ?? 'docs/devnet-transaction-proof.json'
const memoProgram = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')
const payer = Keypair.generate()
const recipient = Keypair.generate().publicKey

async function waitForConfirmation(signature) {
  for (let attempt = 0; attempt < 24; attempt += 1) {
    const result = await rpc('getSignatureStatuses', [[signature], { searchTransactionHistory: true }])
    const status = result.value[0]
    if (status?.err) throw new Error(`Transaction ${signature} failed: ${JSON.stringify(status.err)}`)
    if (status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized') return
    await new Promise((resolve) => setTimeout(resolve, 1_250))
  }
  throw new Error(`Timed out waiting for ${signature} to reach confirmed status.`)
}

async function fundPayer(waitForFunding) {
  const address = payer.publicKey.toBase58()
  if (!waitForFunding) {
    const signature = await rpc('requestAirdrop', [address, 0.02 * LAMPORTS_PER_SOL])
    await waitForConfirmation(signature)
    return signature
  }
  // Keep only the public address on stderr. Stdout stays machine-readable.
  console.error(`Devnet only. Send at least 0.002 test SOL within five minutes to ${address}`)
  const deadline = Date.now() + 300_000
  while (Date.now() < deadline) {
    const { value } = await rpc('getBalance', [address, { commitment: 'confirmed' }])
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid Devnet balance.')
    if (value >= 0.002 * LAMPORTS_PER_SOL) return undefined
    await new Promise(resolve => setTimeout(resolve, 3_000))
  }
  throw new Error('Timed out waiting for Devnet test SOL. Discard this temporary address.')
}

async function main(args) {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--wait-for-funding')) {
    throw new Error('Usage: node scripts/verify-devnet-transfer.mjs [--wait-for-funding]')
  }
  if (await rpc('getGenesisHash', []) !== devnetGenesis) {
    throw new Error('Expected a Solana Devnet RPC endpoint.')
  }
  const action = {
    amountSol: 0.001, network: NETWORK_IDS.solanaDevnet,
    recipient: recipient.toBase58(), intentNote: 'automated Devnet transfer verification',
  }
  const transferLamports = Math.round(action.amountSol * LAMPORTS_PER_SOL)
  const memo = solanaTransferMemo(action.intentNote)
  const assessment = evaluateAction(action, {
    allowedRecipients: [recipient.toBase58()], maxAmountSol: 0.001,
    dailyLimitSol: 0.001, requireIntentNote: true,
  }, 0)
  if (assessment.decision !== 'ALLOW') throw new Error(assessment.reason)
  const airdropSignature = await fundPayer(args[0] === '--wait-for-funding')

  const transaction = new Transaction().add(
    SystemProgram.transfer({
      fromPubkey: payer.publicKey,
      lamports: transferLamports,
      toPubkey: recipient,
    }),
    new TransactionInstruction({
      data: Buffer.from(memo),
      keys: [],
      programId: memoProgram,
    }),
  )
  const latestBlockhash = await rpc('getLatestBlockhash', [{ commitment: 'confirmed' }])
  if (await rpc('getGenesisHash', []) !== devnetGenesis) {
    throw new Error('Expected a Solana Devnet RPC endpoint before signing.')
  }
  transaction.feePayer = payer.publicKey
  transaction.recentBlockhash = latestBlockhash.value.blockhash
  transaction.sign(payer)

  const signature = await rpc('sendTransaction', [transaction.serialize().toString('base64'), {
    encoding: 'base64',
    preflightCommitment: 'confirmed',
  }])
  if (signature !== bs58.encode(transaction.signature)) throw new Error('Unexpected Devnet signature.')
  await waitForConfirmation(signature)
  const receipt = await createReceipt({
    action, agentId: 'intentproof.devnet-verifier', decision: assessment.decision, status: 'submitted',
    previousHash: null, reason: assessment.reason,
    transactionSignature: signature,
    evidence: { kind: 'solana-transfer', network: action.network, transactionSignature: signature },
  })
  const ledgerPath = proofPath + '.ledger.json'
  const proof = {
    airdropSignature,
    commitment: 'confirmed',
    explorerUrl: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
    memo,
    ledgerPath,
    receiptId: receipt.id,
    payer: payer.publicKey.toBase58(),
    recipient: recipient.toBase58(),
    clusterGenesisHash: devnetGenesis,
    rpcUrl: (process.env.SOLANA_RPC_URL ?? publicDevnetRpc) === publicDevnetRpc ? publicDevnetRpc : undefined,
    signature,
    transferLamports,
    verifiedAt: new Date().toISOString(),
  }

  await mkdir(dirname(proofPath), { recursive: true })
  await writeFile(ledgerPath, JSON.stringify(createReceiptLedgerBundle([receipt]), null, 2) + '\n')
  await writeFile(proofPath, `${JSON.stringify(proof, null, 2)}\n`)
  console.log(JSON.stringify(proof, null, 2))
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
