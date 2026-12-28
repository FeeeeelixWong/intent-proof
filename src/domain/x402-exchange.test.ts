import bs58 from 'bs58'
import { describe, expect, it } from 'vitest'
import {
  ChainRegistry,
  NETWORK_IDS,
  captureX402ExactExchange,
  createReceiptAppender,
  createReceiptLedgerBundle,
  createX402PaymentEvidence,
  validateReceiptWithDefaultRegistry,
  verifyReceiptLedgerBundle,
  type AuditReceipt,
} from './index'

function exchange(terms: Record<string, unknown> = {}) {
  const url = 'https://shop.example/catalog'
  const selected = {
    scheme: 'exact',
    amount: '9007199254740993',
    network: NETWORK_IDS.baseSepolia,
    asset: `0x${'ab'.repeat(20)}`,
    payTo: `0x${'cd'.repeat(20)}`,
    maxTimeoutSeconds: 60,
    extra: { name: 'Example', version: '2' },
    ...terms,
  }
  return {
    publicResource: url,
    paymentRequired: {
      x402Version: 2,
      resource: { url, description: 'private description' },
      accepts: [{ ...selected, amount: '11000' }, selected],
    },
    paymentPayload: {
      x402Version: 2,
      resource: { url },
      accepted: structuredClone(selected),
      payload: { marker: 'private payload' },
    },
    settlementResponse: {
      success: true,
      transaction: `0x${'ef'.repeat(32)}`,
      network: selected.network,
      amount: selected.amount,
      extensions: { reference: 'private reference' },
    },
  }
}

describe('captureX402ExactExchange', () => {
  it('captures the second offer losslessly and exports only public terms and digests', async () => {
    const input = exchange()
    const { paymentRequired, paymentPayload, settlementResponse } = input
    paymentPayload.accepted.extra = { version: '2', name: 'Example' }
    const captured = await captureX402ExactExchange(input)
    const { action, evidence } = captured
    const { amount, network, asset, payTo } = paymentRequired.accepts[1]
    expect(action).toEqual({
      kind: 'x402-payment', amount, network, asset, payTo, resource: input.publicResource,
    })
    expect(evidence).toEqual(await createX402PaymentEvidence({
      ...action, protocolVersion: 2, scheme: 'exact', paymentRequired, paymentPayload,
      settlement: {
        response: settlementResponse, transactionHash: settlementResponse.transaction, success: true,
      },
    }))

    const receipts: AuditReceipt[] = []
    const append = createReceiptAppender((receipt) => { receipts.push(receipt) })
    await append({
      ...captured, agentId: 'router', decision: 'ALLOW', status: 'settled', reason: 'Fixture',
    })
    const json = JSON.stringify(createReceiptLedgerBundle(receipts))
    expect(json).not.toContain('private')
    await expect(verifyReceiptLedgerBundle(JSON.parse(json), [validateReceiptWithDefaultRegistry]))
      .resolves.toMatchObject({ valid: true, receiptCount: 1 })
  })

  it('takes a consistent snapshot before hashing begins', async () => {
    const input = exchange()
    const expected = await captureX402ExactExchange(input)
    const result = captureX402ExactExchange(input)
    input.paymentRequired.accepts.reverse()
    input.paymentPayload.payload.marker = 'changed'
    input.settlementResponse.transaction = ''
    await expect(result).resolves.toEqual(expected)
  })

  it('binds equal prices to one recipient and asset and rejects a mix of both offers', async () => {
    const input = exchange()
    const [first, selected] = input.paymentRequired.accepts
    first.amount = selected.amount
    first.payTo = `0x${'12'.repeat(20)}`
    first.asset = `0x${'34'.repeat(20)}`
    const { action } = await captureX402ExactExchange(input)
    expect(action).toMatchObject({ payTo: selected.payTo, asset: selected.asset })
    input.paymentPayload.accepted.asset = first.asset
    await expect(captureX402ExactExchange(input)).rejects.toThrow('exactly one')
  })

  it('supports a Solana offer without optional payload resource or settlement amount', async () => {
    const input = exchange({
      network: NETWORK_IDS.solanaDevnet,
      asset: bs58.encode(new Uint8Array(32).fill(1)),
      payTo: bs58.encode(new Uint8Array(32).fill(2)),
    })
    const { resource: _resource, ...paymentPayload } = input.paymentPayload
    const { amount: _amount, ...response } = input.settlementResponse
    const transaction = bs58.encode(new Uint8Array(64).fill(3))
    const captured = await captureX402ExactExchange({
      ...input, paymentPayload, settlementResponse: { ...response, transaction },
    })
    expect(captured.evidence.settlement?.transactionHash).toBe(transaction)
    expect(captured.action.network).toBe(NETWORK_IDS.solanaDevnet)
  })

  it('requires one complete match including timeout and scheme-specific fields', async () => {
    const input = exchange()
    const offers = input.paymentRequired.accepts
    offers.push(structuredClone(offers[1]))
    await expect(captureX402ExactExchange(input)).rejects.toThrow('exactly one')
    offers.pop()
    offers[1].extra.version = '3'
    await expect(captureX402ExactExchange(input)).rejects.toThrow('exactly one')
    offers[1].extra.version = '2'
    offers[1].maxTimeoutSeconds++
    await expect(captureX402ExactExchange(input)).rejects.toThrow('exactly one')
  })

  it.each([
    { amount: 100 }, { amount: '01' }, { amount: '0' }, { amount: '1e3' },
    { scheme: 'upto' }, { maxTimeoutSeconds: 0 }, { extra: [] },
    { asset: 'invalid' }, { payTo: 'invalid' }, { network: 'eip155:999999' },
  ])('rejects invalid or unsupported terms %j even when echoed', async (terms) => {
    await expect(captureX402ExactExchange(exchange(terms))).rejects.toThrow(TypeError)
  })

  it.each([
    { success: false }, { success: 'true' }, { errorReason: 'settlement_pending' },
    { errorMessage: 'private message' }, { network: NETWORK_IDS.baseMainnet },
    { amount: '11000' }, { transaction: '' }, { transaction: 'unknown' },
  ])('rejects an inconsistent or incomplete settlement %j', async (change) => {
    const input = exchange()
    const settlementResponse = { ...input.settlementResponse, ...change }
    await expect(captureX402ExactExchange({ ...input, settlementResponse })).rejects.toThrow(TypeError)
  })

  it('checks both versions, the opaque payload envelope and the caller registry', async () => {
    const input = exchange()
    await expect(captureX402ExactExchange(input, new ChainRegistry())).rejects.toThrow('registry')
    for (const change of [
      { paymentRequired: { ...input.paymentRequired, x402Version: 1 } },
      { paymentPayload: { ...input.paymentPayload, x402Version: 1 } },
      { paymentPayload: { ...input.paymentPayload, payload: null } },
      { paymentRequired: null },
    ]) {
      await expect(captureX402ExactExchange({ ...input, ...change })).rejects.toThrow(TypeError)
    }
  })

  it('checks both resource URLs against the independently approved endpoint', async () => {
    const input = exchange()
    input.paymentPayload.resource.url += '/private'
    await expect(captureX402ExactExchange(input)).rejects.toThrow('resource')
    input.paymentRequired.resource.url += '/private'
    await expect(captureX402ExactExchange(input)).rejects.toThrow('resource')
  })

  it.each([
    'https://private@shop.example', 'https://shop.example/?key=private',
    'https://shop.example/#private', 'http://shop.example/private', 'private',
  ])('keeps sensitive or invalid URLs out of results and errors (%#)', async (url) => {
    const input = exchange()
    input.publicResource = url
    input.paymentRequired.resource.url = url
    input.paymentPayload.resource.url = url
    const result = captureX402ExactExchange(input)
    await expect(result).rejects.toThrow('resource')
    await expect(result).rejects.not.toThrow('private')
  })
})
