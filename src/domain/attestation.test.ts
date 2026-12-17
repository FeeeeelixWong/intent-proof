import { expect, it, vi } from 'vitest'
import { attestLedger, verifyAttestedLedger } from './attestation'
import { createReceipt } from './receipt'
import { createReceiptLedgerBundle } from './receipt-ledger'

function hex(bytes: ArrayBuffer) {
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

async function keys() {
  const pair = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify'])
  return {
    key: pair.publicKey,
    sign: (bytes: Uint8Array<ArrayBuffer>) => crypto.subtle.sign('Ed25519', pair.privateKey, bytes),
  }
}

it('binds the export including its timestamp to an independent public key', async () => {
  const { key, sign } = await keys()
  const receipt = await createReceipt({
    action: {
      amountSol: 0.025,
      network: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
      recipient: '11111111111111111111111111111111',
      intentNote: 'Test invoice',
    },
    agentId: 'test', decision: 'ALLOW', previousHash: null, reason: 'OK', status: 'approved',
  })
  const bundle = createReceiptLedgerBundle([receipt])
  const json = JSON.stringify(bundle)
  const signature = await attestLedger(json, sign)
  expect(await verifyAttestedLedger(json, signature, key)).toEqual({
    valid: true, bundle: JSON.parse(json),
  })
  const rejected = { valid: false, reason: 'invalid_signature' }
  expect(await verifyAttestedLedger(json, signature, (await keys()).key)).toEqual(rejected)
  expect(await verifyAttestedLedger(json, 'zz'.repeat(64), key)).toEqual(rejected)
  const changed = JSON.stringify({ ...bundle, exportedAt: '2026-01-01T00:00:00Z' })
  expect(await verifyAttestedLedger(changed, signature, key)).toEqual(rejected)
  const altered = json.replace('Test invoice', 'Other invoice')
  const signed = await sign(new TextEncoder().encode('intentproof.receipt-ledger.ed25519.v1\0' + altered))
  expect(await verifyAttestedLedger(altered, hex(signed), key)).toEqual({
    valid: false, reason: 'invalid_ledger',
  })
  const raw = await sign(new TextEncoder().encode(json))
  expect(await verifyAttestedLedger(json, hex(raw), key)).toEqual(rejected)
})

it('rejects invalid ledgers before signing and after independent signing', async () => {
  const { key, sign } = await keys()
  const signer = vi.fn(sign)
  const broken = createReceiptLedgerBundle([])
  broken.chain.receiptCount = 1
  for (const json of ['{', 'null', JSON.stringify(broken)]) {
    await expect(attestLedger(json, signer)).rejects.toThrow('Invalid receipt ledger')
    const bytes = new TextEncoder().encode('intentproof.receipt-ledger.ed25519.v1\0' + json)
    const signature = hex(await sign(bytes))
    expect(await verifyAttestedLedger(json, signature, key)).toEqual({
      valid: false, reason: 'invalid_ledger',
    })
  }
  expect(signer).not.toHaveBeenCalled()
})
