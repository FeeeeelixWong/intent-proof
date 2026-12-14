import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { SystemInstruction, Transaction } from '@solana/web3.js'
import bs58 from 'bs58'
import { expect, it } from 'vitest'

const exec = promisify(execFile)
const generator = fileURLToPath(new URL('./verify-devnet-transfer.mjs', import.meta.url))
const checker = fileURLToPath(new URL('./check-devnet-receipt.mjs', import.meta.url))
const genesis = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'

it.each(['rpc', 'external'])('reconciles signed instructions using %s Devnet funding', async funding => {
  const directory = await mkdtemp(join(tmpdir(), 'intentproof-ledger-'))
  const proofPath = join(directory, 'proof.json')
  let parsed
  let finalized = false
  let transactionRequest
  let cluster = 'wrong cluster'
  let balanceAddress
  let balance = 2_000_000
  let changeCluster = false
  let replaceSignature = false
  const calls = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const { method, params, id } = JSON.parse(Buffer.concat(chunks))
    calls.push(method)
    let result
    if (method === 'getGenesisHash') result = cluster
    else if (method === 'requestAirdrop') result = 'fixture-airdrop'
    else if (method === 'getBalance') {
      balanceAddress = params[0]
      result = { value: balance }
    } else if (method === 'getLatestBlockhash') {
      if (changeCluster) cluster = 'wrong cluster'
      result = { value: { blockhash: '11111111111111111111111111111111' } }
    }
    else if (method === 'getSignatureStatuses') result = { value: [{ err: null, confirmationStatus: 'confirmed' }] }
    else if (method === 'sendTransaction') {
      const tx = Transaction.from(Buffer.from(params[0], 'base64'))
      const [payment, memo] = tx.instructions
      const transfer = SystemInstruction.decodeTransfer(payment)
      result = bs58.encode(tx.signature)
      if (replaceSignature) result = 'unexpected'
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
    if (method === 'getTransaction') {
      transactionRequest = params
      result = finalized ? { slot: 1234, meta: { err: null }, transaction: {
        signatures: [parsed.signature], message: parsed,
      } } : null
    }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ jsonrpc: '2.0', id, result }))
  })
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const env = { ...process.env, SOLANA_RPC_URL: 'http://127.0.0.1:' + server.address().port + '/?token=test-only', INTENT_PROOF_PATH: proofPath }
    const args = funding === 'external' ? [generator, '--wait-for-funding'] : [generator]
    const generate = () => exec(process.execPath, args, { env })
    await expect(generate()).rejects.toThrow('Expected a Solana Devnet')
    expect(calls).toEqual(['getGenesisHash'])
    cluster = genesis
    if (funding === 'external') {
      balance = '2000000'
      await expect(generate()).rejects.toThrow('Invalid Devnet balance')
      balance = 2_000_000
      changeCluster = true
      await expect(generate()).rejects.toThrow('before signing')
      expect(calls).not.toContain('sendTransaction')
      changeCluster = false
      cluster = genesis
    } else {
      replaceSignature = true
      await expect(generate()).rejects.toThrow('Unexpected Devnet signature')
      replaceSignature = false
    }
    await expect(readFile(proofPath)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(proofPath + '.ledger.json')).rejects.toMatchObject({ code: 'ENOENT' })
    const generated = await generate()
    const proof = JSON.parse(await readFile(proofPath, 'utf8'))
    expect(JSON.parse(generated.stdout)).toEqual(proof)
    if (funding === 'external') {
      expect(calls).not.toContain('requestAirdrop')
      expect(generated.stderr).toContain(proof.payer)
      expect(balanceAddress).toBe(proof.payer)
      expect(proof).not.toHaveProperty('airdropSignature')
    } else {
      expect(calls).not.toContain('getBalance')
      expect(proof.airdropSignature).toBe('fixture-airdrop')
    }
    expect(generated.stdout).not.toContain('test-only')
    expect(proof.clusterGenesisHash).toBe(genesis)
    expect(proof).not.toHaveProperty('rpcUrl')
    expect(parsed.signed).toBe(true)
    expect(parsed.instructionCount).toBe(2)
    expect(proof.memo).toBe('IntentProof:automated Devnet transfer verification')
    expect(parsed.instructions[1].parsed).toBe(proof.memo)
    const check = () => exec(process.execPath, [checker, proof.ledgerPath, proof.receiptId], { env })
    cluster = 'wrong cluster'
    calls.length = 0
    await expect(check()).rejects.toMatchObject({ code: 2, stdout: expect.stringContaining('not Solana Devnet') })
    expect(calls).toEqual(['getGenesisHash'])
    cluster = genesis
    await expect(check()).rejects.toMatchObject({ code: 2, stdout: expect.stringContaining('No finalized transaction') })
    finalized = true
    const ledger = await readFile(proof.ledgerPath, 'utf8')
    if (funding === 'external') {
      // Editors on Windows can add a UTF-8 byte order mark.
      await writeFile(proof.ledgerPath, '\uFEFF' + ledger)
    }
    const matched = JSON.parse((await check()).stdout)
    expect(transactionRequest).toEqual([parsed.signature, { commitment: 'finalized', encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }])
    expect(matched).toEqual({ status: 'matched', slot: 1234, signature: proof.signature, lamports: 1000000 })
    if (funding === 'rpc') {
      // Plain JSON.parse would silently keep the original amount and match.
      const ambiguous = ledger.replace('"amountSol":', '"amount\\u0053ol":9,"amountSol":')
      expect(ambiguous).not.toBe(ledger)
      expect(JSON.parse(ambiguous)).toEqual(JSON.parse(ledger))
      await writeFile(proof.ledgerPath, ambiguous)
      calls.length = 0
      await expect(check()).rejects.toMatchObject({ code: 1, stdout: expect.stringContaining('"invalid"') })
      expect(calls).toEqual([])

      // exportedAt is outside the receipt hash. A lossy decoder could silently replace this byte.
      const damaged = Buffer.from(ledger)
      const offset = damaged.indexOf(JSON.stringify(JSON.parse(ledger).exportedAt))
      expect(offset).toBeGreaterThan(0)
      damaged[offset + 1] = 0xff
      await writeFile(proof.ledgerPath, damaged)
      calls.length = 0
      await expect(check()).rejects.toMatchObject({ code: 1, stdout: expect.stringContaining('"invalid"') })
      expect(calls).toEqual([])
    }
  } finally {
    await new Promise(resolve => server.close(resolve))
    await rm(proofPath, { force: true })
    await rm(proofPath + '.ledger.json', { force: true })
    await rmdir(directory)
  }
}, 20000)
