import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, rmdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { SystemInstruction, Transaction } from '@solana/web3.js'
import bs58 from 'bs58'
import { expect, it } from 'vitest'
import { reconcileDevnetReceipt } from './devnet-receipt.mjs'

const exec = promisify(execFile)
const generator = fileURLToPath(new URL('./verify-devnet-transfer.mjs', import.meta.url))
const genesis = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'

it('reconciles the ledger with the instructions signed by the Devnet proof generator', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'intentproof-ledger-'))
  const proofPath = join(directory, 'proof.json')
  let parsed
  let cluster = 'wrong cluster'
  const calls = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const { method, params, id } = JSON.parse(Buffer.concat(chunks))
    calls.push(method)
    let result
    if (method === 'getGenesisHash') result = cluster
    else if (method === 'requestAirdrop') result = 'fixture-airdrop'
    else if (method === 'getLatestBlockhash') result = { value: { blockhash: '11111111111111111111111111111111' } }
    else if (method === 'getSignatureStatuses') result = { value: [{ err: null, confirmationStatus: 'confirmed' }] }
    else if (method === 'sendTransaction') {
      const tx = Transaction.from(Buffer.from(params[0], 'base64'))
      const [payment, memo] = tx.instructions
      const transfer = SystemInstruction.decodeTransfer(payment)
      result = bs58.encode(tx.signature)
      parsed = {
        signature: result, signed: tx.verifySignatures(), instructionCount: tx.instructions.length,
        accountKeys: [{ pubkey: tx.feePayer.toBase58(), signer: true, writable: true }],
        instructions: [
          { programId: payment.programId.toBase58(), parsed: { type: 'transfer', info: {
            source: transfer.fromPubkey.toBase58(), destination: transfer.toPubkey.toBase58(),
            lamports: Number(transfer.lamports),
          } } },
          { programId: memo.programId.toBase58(), parsed: memo.data.toString('utf8') },
        ],
      }
    }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ jsonrpc: '2.0', id, result }))
  })
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const env = { ...process.env, SOLANA_RPC_URL: 'http://127.0.0.1:' + server.address().port, INTENT_PROOF_PATH: proofPath }
    await expect(exec(process.execPath, [generator], { env })).rejects.toThrow('Expected a Solana Devnet')
    expect(calls).toEqual(['getGenesisHash'])
    cluster = genesis
    await exec(process.execPath, [generator], { env })
    const proof = JSON.parse(await readFile(proofPath, 'utf8'))
    const bundle = JSON.parse(await readFile(proof.ledgerPath, 'utf8'))
    expect(parsed.signed).toBe(true)
    expect(parsed.instructionCount).toBe(2)
    expect(proof.memo).toBe('IntentProof:automated Devnet transfer verification')
    expect(parsed.instructions[1].parsed).toBe(proof.memo)
    const rpc = async (method, params) => {
      if (method === 'getGenesisHash') return genesis
      expect(method).toBe('getTransaction')
      expect(params[0]).toBe(parsed.signature)
      expect(params[1].commitment).toBe('finalized')
      return { slot: 1234, meta: { err: null }, transaction: {
        signatures: [parsed.signature], message: parsed,
      } }
    }
    const matched = await reconcileDevnetReceipt(bundle, proof.receiptId, rpc)
    expect(matched).toEqual({ status: 'matched', slot: 1234, signature: proof.signature, lamports: 1000000 })
  } finally {
    await new Promise(resolve => server.close(resolve))
    await rm(proofPath, { force: true })
    await rm(proofPath + '.ledger.json', { force: true })
    await rmdir(directory)
  }
}, 20000)
