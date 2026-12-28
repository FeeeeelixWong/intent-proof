import type { Buffer } from 'buffer'
import { PACKET_DATA_SIZE, PublicKey, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js'
import { describe, expect, it } from 'vitest'
import { checkDevnetWire, MEMO_PROGRAM_ADDRESS } from './devnet-wire'
import { NETWORK_IDS } from './domain/chain-registry'
import { actionFingerprint } from './domain/policy'

const key = (byte: number) => new PublicKey(new Uint8Array(32).fill(byte))

function fixture(note = 'Invoice 42 – café 💳') {
  const payer = key(1)
  const recipient = key(2)
  const blockhash = key(3).toBase58()
  const action = {
    network: NETWORK_IDS.solanaDevnet, recipient: recipient.toBase58(),
    intentNote: note, amountSol: 0.025,
  }
  const tx = new Transaction({ feePayer: payer, recentBlockhash: blockhash }).add(
    SystemProgram.transfer({ fromPubkey: payer, toPubkey: recipient, lamports: 25_000_000 }),
    new TransactionInstruction({
      keys: [], programId: new PublicKey(MEMO_PROGRAM_ADDRESS),
      data: new TextEncoder().encode('IntentProof:' + note.trim()) as unknown as Buffer,
    }),
  )
  const expected = { action, approval: actionFingerprint(action), payer: payer.toBase58(), blockhash }
  return { tx, expected, check: () => checkDevnetWire(tx, expected) }
}

describe('Devnet wallet handoff', () => {
  it('accepts the exact trimmed Unicode memo and preserves the unsigned message', () => {
    const { tx, check } = fixture('  Invoice 42 – café 💳  ')
    const before = tx.serializeMessage()
    expect(check()).toBe(before.length + 65)
    expect(tx.serializeMessage()).toEqual(before)
    expect(tx.signature).toBeNull()
  })

  it('includes signature space and rejects one byte over the packet limit', () => {
    // Keep both memo lengths above the compact length encoding transition.
    const seed = 'a'.repeat(200)
    const full = seed + 'b'.repeat(PACKET_DATA_SIZE - fixture(seed).check())
    expect(fixture(full).check()).toBe(PACKET_DATA_SIZE)
    expect(fixture(full + 'c').check).toThrow(/Shorten/)
    expect(fixture('💳'.repeat(400)).check).toThrow(/Shorten/)
  })

  it('rejects approval invalidated while awaiting the blockhash', () => {
    const { tx, expected } = fixture()
    expect(() => checkDevnetWire(tx, { ...expected, approval: null })).toThrow(/approval/)
    expected.action.intentNote = 'Different invoice'
    expect(() => checkDevnetWire(tx, expected)).toThrow(/approval/)
  })

  it('rejects wrong network even with a matching fingerprint', () => {
    const { tx, expected } = fixture()
    const action = { ...expected.action, network: NETWORK_IDS.solanaMainnet }
    expect(() => checkDevnetWire(tx, { ...expected, action, approval: actionFingerprint(action) })).toThrow(/approval/)
  })

  it.each([0, 0.0250000001, Number.NaN, Infinity])('rejects unrepresentable amount %s', amountSol => {
    const { expected, check } = fixture()
    expected.action.amountSol = amountSol
    expected.approval = actionFingerprint(expected.action)
    expect(check).toThrow(/lamports/)
  })

  const changes: Record<string, (tx: Transaction) => void> = {
    payer: tx => { tx.feePayer = key(4) },
    blockhash: tx => { tx.recentBlockhash = key(4).toBase58() },
    recipient: tx => { tx.instructions[0].keys[1].pubkey = key(4) },
    amount: tx => { tx.instructions[0].data[4] ^= 1 },
    opcode: tx => { tx.instructions[0].data[0] = 3 },
    permissions: tx => { tx.instructions[0].keys[1].isWritable = false },
    signer: tx => { tx.instructions[0].keys[1].isSigner = true },
    memo: tx => { tx.instructions[1].data[0] ^= 1 },
    program: tx => { tx.instructions[1].programId = key(4) },
    accounts: tx => { tx.instructions[1].keys.push(tx.instructions[0].keys[0]) },
    extra: tx => { tx.add(tx.instructions[0]) },
    order: tx => { tx.instructions.reverse() },
    missing: tx => { tx.instructions.pop() },
  }
  for (const [name, change] of Object.entries(changes)) {
    it('stops a changed transaction before handoff – ' + name, () => {
      const { tx, check } = fixture()
      change(tx)
      expect(check).toThrow(/differs/)
    })
  }
})
