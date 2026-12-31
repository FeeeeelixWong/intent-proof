import { describe, expect, it } from 'vitest'
import { actionFingerprint, evaluateAction, type AgentPolicy } from './policy'

const policy: AgentPolicy = {
  allowedRecipients: ['Recipient111'],
  dailyLimitSol: 0.2,
  maxAmountSol: 0.05,
  requireIntentNote: true,
}
const network = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1'
const draft = { amountSol: 0.025, intentNote: 'Pay devnet test invoice', network, recipient: 'Recipient111' }

describe('evaluateAction', () => {
  it('allows an action that satisfies every local safeguard', () => {
    const result = evaluateAction(draft, policy, 0.1)

    expect(result.decision).toBe('ALLOW')
  })

  it.each([NaN, Infinity, 0, -0.001, 0.0000000001, 0.050000001])(
    'rejects invalid or over-limit amounts (%s SOL)',
    (amountSol) => {
      expect(evaluateAction({ ...draft, amountSol }, policy, 0)).toMatchObject({
        decision: 'BLOCK',
        reason: 'Per-action budget',
      })
    },
  )

  it('allows the exact per-action cap and a decimal sum equal to the daily cap', () => {
    const limits = { ...policy, maxAmountSol: 0.2, dailyLimitSol: 0.3 }
    const atCap = { ...draft, amountSol: 0.2 }
    expect(evaluateAction(atCap, limits, 0.1).decision).toBe('ALLOW')
    expect(evaluateAction(atCap, limits, 0.100000001)).toMatchObject({
      decision: 'BLOCK',
      reason: 'Daily budget',
    })
  })

  it('allows the last lamport after accumulating decimal receipt amounts', () => {
    const limits = { ...policy, dailyLimitSol: 0.300000001 }
    expect(evaluateAction({ ...draft, amountSol: 0.000000001 }, limits, 0.1 + 0.2).decision).toBe('ALLOW')
  })

  it.each([NaN, Infinity, -1])('rejects invalid spending totals (%s SOL)', (spent) => {
    expect(evaluateAction(draft, policy, spent)).toMatchObject({ decision: 'BLOCK', reason: 'Daily budget' })
  })

  it.each(['maxAmountSol', 'dailyLimitSol'])('rejects an unbounded %s', (limit) => {
    expect(evaluateAction(draft, { ...policy, [limit]: Infinity }, 0).decision).toBe('BLOCK')
  })

  it('checks the trimmed recipient and requires twelve non-padding intent characters', () => {
    const padded = { ...draft, recipient: '  Recipient111\t', intentNote: '  123456789012\n' }
    expect(evaluateAction(padded, policy, 0).decision).toBe('ALLOW')
    expect(evaluateAction({ ...padded, recipient: '\tUnknown111 ' }, policy, 0).reason).toBe('Recipient allowlist')
    expect(evaluateAction({ ...padded, intentNote: '  12345678901\t' }, policy, 0)).toMatchObject({
      decision: 'BLOCK',
      reason: 'Intent evidence',
    })
  })

  it('blocks a recipient that was not locally approved', () => {
    const result = evaluateAction(
      { amountSol: 0.025, intentNote: 'Pay devnet test invoice', network, recipient: 'Unknown111' },
      policy,
      0,
    )

    expect(result.decision).toBe('BLOCK')
    expect(result.reason).toBe('Recipient allowlist')
  })

  it('blocks a transfer that would exceed the remaining daily budget', () => {
    const result = evaluateAction(
      { amountSol: 0.025, intentNote: 'Pay devnet test invoice', network, recipient: 'Recipient111' },
      policy,
      0.19,
    )

    expect(result.decision).toBe('BLOCK')
    expect(result.reason).toBe('Daily budget')
  })

  it('binds an approval to the recipient, amount, and declared intent', () => {
    const approved = actionFingerprint({
      amountSol: 0.025,
      intentNote: 'Pay devnet test invoice',
      network,
      recipient: 'Recipient111',
    })

    expect(actionFingerprint({
      amountSol: 0.025,
      intentNote: 'Pay a different invoice',
      network,
      recipient: 'Recipient111',
    })).not.toBe(approved)
    expect(actionFingerprint({
      amountSol: 0.03,
      intentNote: 'Pay devnet test invoice',
      network,
      recipient: 'Recipient111',
    })).not.toBe(approved)
    expect(actionFingerprint({
      amountSol: 0.025,
      intentNote: 'Pay devnet test invoice',
      network,
      recipient: 'Recipient222',
    })).not.toBe(approved)
    expect(actionFingerprint({
      amountSol: 0.025,
      intentNote: 'Pay devnet test invoice',
      network: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      recipient: 'Recipient111',
    })).not.toBe(approved)
  })
})
