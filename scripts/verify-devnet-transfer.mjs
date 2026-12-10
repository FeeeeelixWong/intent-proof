import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { promisify } from 'node:util'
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

const rpcUrl = process.env.SOLANA_RPC_URL ?? 'https://api.devnet.solana.com'
const proofPath = process.env.INTENT_PROOF_PATH ?? 'docs/devnet-transaction-proof.json'
const memoProgram = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')
const execFileAsync = promisify(execFile)
const payer = Keypair.generate()
const recipient = Keypair.generate().publicKey

async function rpc(method, params) {
  const body = JSON.stringify({ id: 1, jsonrpc: '2.0', method, params })
  const { stdout } = await execFileAsync('curl', [
    '--connect-timeout', '10',
    '--max-time', '30',
    '--silent',
    '--show-error',
    '--header', 'content-type: application/json',
    '--data', body,
    rpcUrl,
  ])
  const response = JSON.parse(stdout)
  if (response.error) throw new Error(`${method}: ${response.error.message}`)
  return response.result
}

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

async function main() {
  if (await rpc('getGenesisHash', []) !== 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG') {
    throw new Error('Expected a Solana Devnet RPC endpoint.')
  }
  const action = {
    amountSol: 0.001, network: NETWORK_IDS.solanaDevnet,
    recipient: recipient.toBase58(), intentNote: 'automated Devnet transfer verification',
  }
  const transferLamports = Math.round(action.amountSol * LAMPORTS_PER_SOL)
  const memo = solanaTransferMemo(action.intentNote)
  const airdropSignature = await rpc('requestAirdrop', [payer.publicKey.toBase58(), 0.02 * LAMPORTS_PER_SOL])
  await waitForConfirmation(airdropSignature)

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
  transaction.feePayer = payer.publicKey
  transaction.recentBlockhash = latestBlockhash.value.blockhash
  transaction.sign(payer)

  const signature = await rpc('sendTransaction', [transaction.serialize().toString('base64'), {
    encoding: 'base64',
    preflightCommitment: 'confirmed',
  }])
  await waitForConfirmation(signature)
  const receipt = await createReceipt({
    action, agentId: 'intentproof.devnet-verifier', decision: 'ALLOW', status: 'submitted',
    previousHash: null, reason: 'Automated Devnet fixture with two ephemeral accounts.',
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
    rpcUrl,
    signature,
    transferLamports,
    verifiedAt: new Date().toISOString(),
  }

  await mkdir(dirname(proofPath), { recursive: true })
  await writeFile(ledgerPath, JSON.stringify(createReceiptLedgerBundle([receipt]), null, 2) + '\n')
  await writeFile(proofPath, `${JSON.stringify(proof, null, 2)}\n`)
  console.log(JSON.stringify(proof, null, 2))
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
