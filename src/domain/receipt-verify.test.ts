import { describe, expect, it } from 'vitest'
import {
  calculateReceiptHash,
  createReceipt,
  type AuditReceipt,
  type AuditReceiptInput,
} from './receipt'
import { verifyReceiptChain } from './receipt'

const baseInput: Omit<AuditReceiptInput, 'previousHash'> = {
  action: {
    amountSol: 0.025,
    intentNote: 'Pay approved devnet invoice',
    network: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
    recipient: 'Recipient111',
  },
  agentId: 'audit-agent.local',
  decision: 'ALLOW',
  reason: 'All local safeguards passed.',
  status: 'approved',
}

async function chainOf(length: number): Promise<AuditReceipt[]> {
  const receipts: AuditReceipt[] = []
  for (let index = 0; index < length; index += 1) {
    receipts.push(await createReceipt({
      ...baseInput,
      previousHash: receipts.at(-1)?.hash ?? null,
      status: index === 0 ? 'approved' : 'submitted',
    }))
  }
  return receipts
}

/** Re-hash a mutated receipt so only the field under test is inconsistent. */
async function withRecomputedHash(receipt: AuditReceipt): Promise<AuditReceipt> {
  const { hash: _claimed, ...hashable } = receipt
  return { ...receipt, hash: await calculateReceiptHash(hashable) }
}

describe('verifyReceiptChain', () => {
  it('accepts an intact chain', async () => {
    await expect(verifyReceiptChain(await chainOf(3))).resolves.toEqual({ valid: true })
  })

  it('documents and accepts an empty chain', async () => {
    await expect(verifyReceiptChain([])).resolves.toEqual({ valid: true })
  })

  it('rejects a chain whose first receipt has a previousHash', async () => {
    const [first, second] = await chainOf(2)
    const result = await verifyReceiptChain([
      await withRecomputedHash({ ...first, previousHash: second.hash }),
      second,
    ])

    expect(result.valid).toBe(false)
    expect(result).toMatchObject({ invalidIndex: 0 })
  })

  it('rejects a broken previousHash link', async () => {
    const [first, second] = await chainOf(2)
    const result = await verifyReceiptChain([
      first,
      await withRecomputedHash({ ...second, previousHash: 'not-the-first-hash' }),
    ])

    expect(result).toMatchObject({ invalidIndex: 1, valid: false })
  })

  it.each([
    ['action', (receipt: AuditReceipt) => ({ ...receipt, action: { ...receipt.action, amountSol: 9.999 } })],
    ['decision', (receipt: AuditReceipt) => ({ ...receipt, decision: 'BLOCK' as const })],
    ['timestamp', (receipt: AuditReceipt) => ({ ...receipt, timestamp: '2026-01-01T00:00:00.000Z' })],
    ['status', (receipt: AuditReceipt) => ({ ...receipt, status: 'failed' as const })],
    ['transaction signature', (receipt: AuditReceipt) => ({ ...receipt, transactionSignature: 'other-signature' })],
  ])('detects tampering with %s even when the links are intact', async (_label, mutate) => {
    const [first, second] = await chainOf(2)
    const tampered = mutate(second) as AuditReceipt

    const result = await verifyReceiptChain([first, tampered])

    expect(result.valid).toBe(false)
    expect(result).toMatchObject({ invalidIndex: 1 })
  })

  it('rejects a chain that reuses an earlier hash', async () => {
    const [first, second] = await chainOf(2)
    // Same content and same claimed hash as the first receipt, so the duplicate
    // is caught by the hash check rather than by a content mismatch.
    const duplicate = { ...second, hash: first.hash }
    const result = await verifyReceiptChain([first, duplicate])

    expect(result).toMatchObject({ invalidIndex: 1, valid: false })
  })

  it('rejects a receipt whose schema is not the audit receipt schema', async () => {
    const [first] = await chainOf(1)
    const result = await verifyReceiptChain([
      await withRecomputedHash({ ...first, schema: 'intentproof.audit-receipt.v0' as typeof first.schema }),
    ])

    expect(result).toMatchObject({ invalidIndex: 0, valid: false })
  })

  it('rejects evidence that does not bind to its action', async () => {
    const [first] = await chainOf(1)
    const result = await verifyReceiptChain([{
      ...first,
      evidence: { kind: 'solana-transfer', network: 'solana:other', transactionSignature: 'sig' },
      status: 'settled',
    }])

    expect(result).toMatchObject({ invalidIndex: 0, valid: false })
  })
})
