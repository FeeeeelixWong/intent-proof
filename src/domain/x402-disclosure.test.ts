/// <reference types="node" />
import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createReceipt } from './receipt'
import { createReceiptLedgerBundle } from './receipt-ledger'
import { createX402PaymentEvidence } from './x402-evidence'
import { verifyX402Disclosure } from './x402-disclosure'

const payment = {
  amount: '25000', asset: '0x' + '1'.repeat(40), network: 'eip155:8453',
  payTo: '0x' + '2'.repeat(40), resource: 'https://example.org/report',
}
const required = { terms: { currency: 'USD', amount: '0.025' }, versions: [1, 2] }
const payload = 'test-only authorization\n'

async function fixture() {
  const receipt = await createReceipt({
    action: { kind: 'x402-payment', ...payment },
    agentId: 'fixture', decision: 'ALLOW', previousHash: null, reason: 'example', status: 'approved',
    evidence: await createX402PaymentEvidence({
      ...payment, protocolVersion: 2, scheme: 'exact',
      paymentRequired: required, paymentPayload: payload,
    }),
  })
  return { id: receipt.id, bundle: createReceiptLedgerBundle([receipt]) }
}

describe('local x402 document disclosures', () => {
  it('uses canonical object hashing, exact string hashing, and the selected role', async () => {
    const { id, bundle } = await fixture()
    const reordered = { versions: [1, 2], terms: { amount: '0.025', currency: 'USD' } }
    expect(await verifyX402Disclosure(bundle, id, 'paymentRequired', reordered)).toBe('matched')
    expect(await verifyX402Disclosure(bundle, id, 'paymentRequired', { ...reordered, versions: [2, 1] })).toBe('digest_mismatch')
    expect(await verifyX402Disclosure(bundle, id, 'paymentPayload', payload)).toBe('matched')
    expect(await verifyX402Disclosure(bundle, id, 'paymentPayload', payload.trimEnd())).toBe('digest_mismatch')
    expect(await verifyX402Disclosure(bundle, id, 'paymentRequired', payload)).toBe('digest_mismatch')
    expect(await verifyX402Disclosure(bundle, id, 'settlementResponse', {})).toBe('digest_not_recorded')
  })

  it('checks the selected receipt and the entire ledger before accepting a match', async () => {
    const { bundle, id } = await fixture()
    const other = await createReceipt({
      action: { amountSol: 0.01, recipient: '11111111111111111111111111111111', intentNote: 'demo', network: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1' },
      agentId: 'demo', decision: 'ALLOW', previousHash: bundle.chain.tipHash, reason: 'demo', status: 'approved',
    })
    const full = createReceiptLedgerBundle([...bundle.receipts, other])
    expect(await verifyX402Disclosure(full, 'missing', 'paymentRequired', required)).toBe('receipt_not_found')
    expect(await verifyX402Disclosure(full, other.id, 'paymentRequired', required)).toBe('not_x402')
    full.receipts[1].reason += ' modified'
    expect(await verifyX402Disclosure(full, id, 'paymentRequired', required)).toBe('invalid_ledger')
  })

  it('runs from local files and keeps document contents out of the command output', async () => {
    const { bundle, id } = await fixture()
    const dir = mkdtempSync(join(tmpdir(), 'intentproof-disclosure-'))
    const ledger = join(dir, 'ledger.json')
    const file = join(dir, 'document')
    function run(role: string, format: string) {
      return spawnSync(process.execPath, ['--experimental-strip-types', 'scripts/verify-x402-disclosure.mjs', ledger, id, role, format, file], { encoding: 'utf8' })
    }
    try {
      writeFileSync(ledger, JSON.stringify(bundle))
      writeFileSync(file, JSON.stringify(required, null, 2))
      expect(run('paymentRequired', 'json')).toMatchObject({ status: 0, stdout: 'matched\n' })
      writeFileSync(file, '\uFEFF' + JSON.stringify(required))
      expect(run('paymentRequired', 'json')).toMatchObject({ status: 0, stdout: 'matched\n' })
      writeFileSync(ledger, '\uFEFF' + JSON.stringify(bundle))
      writeFileSync(file, payload)
      expect(run('paymentPayload', 'text')).toMatchObject({ status: 0, stdout: 'matched\n' })
      expect(run('paymentRequired', 'text')).toMatchObject({ status: 1, stdout: 'digest_mismatch\n' })
      const bad = run('paymentPayload', 'json')
      expect(bad.status).toBe(2)
      expect(bad.stdout + bad.stderr).not.toContain(payload.trim())
      writeFileSync(file, '\uFEFF' + payload)
      expect(run('paymentPayload', 'text')).toMatchObject({ status: 1, stdout: 'digest_mismatch\n' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
