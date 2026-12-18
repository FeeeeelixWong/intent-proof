import bs58 from 'bs58'
import { describe, expect, it } from 'vitest'
import {
  createReceipt, createReceiptLedgerBundle, NETWORK_IDS, traceDevnetApprovals,
  type AuditReceipt, type AuditReceiptInput,
} from './index'

const network = NETWORK_IDS.solanaDevnet
const address = (byte: number) => bs58.encode(new Uint8Array(32).fill(byte))
const action = { amountSol: 0.25, recipient: address(1), intentNote: 'Review local invoice', network }
const approval = { status: 'approved' } as const

function submit(byte: number) {
  const transactionSignature = bs58.encode(new Uint8Array(64).fill(byte))
  return {
    status: 'submitted',
    evidence: { kind: 'solana-transfer', network, transactionSignature },
  } as const
}

type Event = Partial<AuditReceiptInput> & Pick<AuditReceiptInput, 'status'>

async function ledger(...events: Event[]) {
  const receipts: AuditReceipt[] = []
  for (const event of events) {
    receipts.push(await createReceipt({
      action, agentId: 'agent-a', decision: 'ALLOW', reason: 'Synthetic example',
      ...event, previousHash: receipts.at(-1)?.hash ?? null,
    }))
  }
  return createReceiptLedgerBundle(receipts)
}

const trace = async (...events: Event[]) => traceDevnetApprovals(await ledger(...events))

describe('Devnet approval trace', () => {
  it('matches once per agent, uses the app fingerprint and returns only indices and outcomes', async () => {
    const first = submit(1)
    const bundle = await ledger(
      approval,
      { ...approval, agentId: 'agent-b' },
      { ...first, transactionSignature: first.evidence.transactionSignature,
        action: { ...action, intentNote: '  Review local invoice  ' } },
      submit(2),
      { ...submit(3), agentId: 'agent-b' },
    )
    const before = structuredClone(bundle)
    expect(await traceDevnetApprovals(bundle)).toEqual({
      state: 'reviewed', superseded: [], skipped: [],
      submissions: [
        { index: 2, approvalIndex: 0, outcome: 'matched' },
        { index: 3, approvalIndex: null, outcome: 'missing' },
        { index: 4, approvalIndex: 1, outcome: 'matched' },
      ],
    })
    expect(bundle).toEqual(before)
  })

  it.each([{ amountSol: 0.5 }, { recipient: address(2) }, { intentNote: 'Another local invoice' }])(
    'consumes the approval even after a mismatch in %o', async (change) => {
      const result = await trace(approval, { ...submit(1), action: { ...action, ...change } }, submit(2))
      expect(result).toMatchObject({ submissions: [
        { index: 1, approvalIndex: 0, outcome: 'mismatch' },
        { index: 2, approvalIndex: null, outcome: 'missing' },
      ] })
    },
  )

  it('never searches past a newer assessment or a block', async () => {
    const result = await trace(
      approval, { ...approval, action: { ...action, amountSol: 1 } }, submit(1),
      approval, { status: 'blocked', decision: 'BLOCK' }, submit(2),
    )
    expect(result).toMatchObject({
      superseded: [0, 3],
      submissions: [{ approvalIndex: 1, outcome: 'mismatch' }, { approvalIndex: null, outcome: 'missing' }],
    })
  })

  it('reports repeated signatures across agents even with distinct approvals', async () => {
    const result = await trace(
      approval, submit(1), { ...approval, agentId: 'agent-b' }, { ...submit(1), agentId: 'agent-b' },
    )
    expect(result).toMatchObject({ submissions: [{ outcome: 'matched' }, { outcome: 'duplicate-signature' }] })
  })

  it('rejects missing evidence and non-ALLOW submissions and consumes pending approvals', async () => {
    const result = await trace(
      approval, { status: 'submitted', transactionSignature: submit(1).evidence.transactionSignature },
      submit(2), approval, { ...submit(3), decision: 'BLOCK' },
    )
    expect(result).toMatchObject({ submissions: [
      { outcome: 'invalid-submission' }, { outcome: 'missing' }, { outcome: 'invalid-submission' },
    ] })
  })

  it('accounts for unrelated receipts without letting them replace a Devnet approval', async () => {
    const result = await trace(
      approval,
      { ...approval, action: { ...action, network: NETWORK_IDS.solanaMainnet } },
      { ...approval, action: {
        kind: 'x402-payment', network, amount: '1', asset: address(2), payTo: address(3),
        resource: 'https://example.invalid/invoice',
      } },
      submit(1), approval, { status: 'failed' }, submit(2),
    )
    expect(result).toMatchObject({
      skipped: [1, 2, 5],
      submissions: [{ index: 3, approvalIndex: 0, outcome: 'matched' }, { index: 6, outcome: 'missing' }],
    })
  })

  it('withholds all results on later tampering, inconsistent metadata or invalid address', async () => {
    const bundle = await ledger(approval, submit(1), approval)
    const tampered = structuredClone(bundle)
    tampered.receipts[2].reason = 'Different reason'
    const invalid = { state: 'invalid-ledger' }
    expect(await traceDevnetApprovals(tampered)).toEqual(invalid)
    bundle.chain.receiptCount++
    expect(await traceDevnetApprovals(bundle)).toEqual(invalid)
    expect(await trace({ ...approval, action: { ...action, recipient: '?' } })).toEqual(invalid)
  })

  it('rejects malformed data even in a hash-consistent ledger', async () => {
    const invalid = { state: 'invalid-ledger' }
    expect(await trace({ ...approval, agentId: '  ' })).toEqual(invalid)
    const imported = JSON.parse(JSON.stringify({ ...action, intentNote: undefined }))
    expect(await trace({ ...approval, action: imported })).toEqual(invalid)
    expect(await trace({ ...approval, decision: 'BLOCK' })).toEqual(invalid)
    expect(await trace({ ...approval, action: { ...action, amountSol: 0 } })).toEqual(invalid)
  })

  it('snapshots the export before awaiting verification', async () => {
    const bundle = await ledger(approval, submit(1))
    const report = traceDevnetApprovals(bundle)
    bundle.receipts[1].agentId = 'another-agent'
    expect(await report).toMatchObject({ submissions: [{ outcome: 'matched' }] })
    expect(await traceDevnetApprovals(bundle)).toEqual({ state: 'invalid-ledger' })
  })

  it('distinguishes empty coverage from a matched submission', async () => {
    expect(await trace()).toEqual({ state: 'reviewed', submissions: [], superseded: [], skipped: [] })
  })
})
