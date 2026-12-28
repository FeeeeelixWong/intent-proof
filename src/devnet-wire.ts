import { LAMPORTS_PER_SOL, Message, PACKET_DATA_SIZE, SystemProgram, type Transaction } from '@solana/web3.js'
import { NETWORK_IDS } from './domain/chain-registry'
import { actionFingerprint, type ActionDraft } from './domain/policy'

export const MEMO_PROGRAM_ADDRESS = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'

type ExpectedTransfer = {
  action: ActionDraft
  approval: string | null
  payer: string
  blockhash: string
}

function requireMatch(matches: boolean) {
  if (!matches) throw new Error('Prepared Devnet transaction differs from the approved transfer. Reassess the draft.')
}

/**
 * Last synchronous check before Phantom. Parse the serialized legacy message
 * independently of the instruction builder. No signing or RPC is involved.
 */
export function checkDevnetWire(transaction: Transaction, expected: ExpectedTransfer) {
  const { action, approval, payer, blockhash } = expected
  if (action.network !== NETWORK_IDS.solanaDevnet || approval !== actionFingerprint(action)) {
    throw new Error('Devnet approval changed during preparation. Reassess the draft.')
  }
  const lamports = Math.round(action.amountSol * LAMPORTS_PER_SOL)
  if (!Number.isSafeInteger(lamports) || lamports <= 0 || lamports / LAMPORTS_PER_SOL !== action.amountSol) {
    throw new Error('Use a positive amount in whole lamports and reassess the draft.')
  }

  let wire: Uint8Array
  try {
    // The SDK enforces packet size including the reserved signature slots.
    wire = transaction.serialize({ requireAllSignatures: false, verifySignatures: false })
  } catch {
    throw new Error('Cannot encode this Devnet transfer. Shorten the intent note and reassess the draft.')
  }
  // Exactly one signature means a one-byte compact length and a 64-byte placeholder.
  requireMatch(wire.length <= PACKET_DATA_SIZE && wire[0] === 1 && wire.subarray(1, 65).every(b => b === 0))
  const message = Message.from(wire.subarray(65))
  const keys = message.accountKeys.map(key => key.toBase58())
  const recipient = action.recipient.trim()
  const system = SystemProgram.programId.toBase58()
  const expectedKeys = new Set([payer, recipient, system, MEMO_PROGRAM_ADDRESS])
  requireMatch(message.recentBlockhash === blockhash && keys[0] === payer)
  requireMatch(keys.length === expectedKeys.size && new Set(keys).size === keys.length)
  keys.forEach((key, index) => {
    requireMatch(expectedKeys.has(key) && message.isAccountSigner(index) === (index === 0))
    const writable = key === payer || key === recipient
    requireMatch(message.isAccountWritable(index) === writable)
    requireMatch(!writable || (key !== system && key !== MEMO_PROGRAM_ADDRESS))
  })

  const instructions = message.compiledInstructions
  requireMatch(instructions.length === 2)
  const [transfer, memo] = instructions
  const accounts = transfer.accountKeyIndexes
  requireMatch(keys[transfer.programIdIndex] === system && accounts.length === 2
    && accounts[0] === 0 && keys[accounts[1]] === recipient)
  // SystemInstruction::Transfer = u32 discriminator 2 followed by u64 lamports.
  const data = new DataView(transfer.data.buffer, transfer.data.byteOffset, transfer.data.byteLength)
  requireMatch(data.byteLength === 12 && data.getUint32(0, true) === 2
    && data.getBigUint64(4, true) === BigInt(lamports))
  requireMatch(keys[memo.programIdIndex] === MEMO_PROGRAM_ADDRESS && memo.accountKeyIndexes.length === 0)
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(memo.data)
  requireMatch(text === 'IntentProof:' + action.intentNote.trim())
  return wire.length
}
