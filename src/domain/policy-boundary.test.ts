import { describe, expect, it } from 'vitest'
import { evaluateAction, type AgentPolicy } from './policy'

const policy: AgentPolicy = {
  allowedRecipients: ['Recipient111'],
  dailyLimitSol: 0.2,
  maxAmountSol: 0.05,
  requireIntentNote: true,
}
const network = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1'
const intentNote = 'Pay devnet test invoice'

const draft = (overrides: Partial<Parameters<typeof evaluateAction>[0]> = {}) => ({
  amountSol: 0.025,
  intentNote,
  network,
  recipient: 'Recipient111',
  ...overrides,
})

describe('evaluateAction numeric boundaries', () => {
  it('blocks NaN, zero and negative amounts', () => {
    for (const amountSol of [Number.NaN, 0, -0.01, Number.NEGATIVE_INFINITY]) {
      const result = evaluateAction(draft({ amountSol }), policy, 0)

      expect(result.decision, `amount ${amountSol}`).toBe('BLOCK')
      expect(result.reason, `amount ${amountSol}`).toBe('Per-action budget')
    }
  })

  it('blocks an amount above the per-action cap', () => {
    const result = evaluateAction(draft({ amountSol: 0.0500001 }), policy, 0)

    expect(result.decision).toBe('BLOCK')
    expect(result.reason).toBe('Per-action budget')
  })

  it('allows an amount exactly equal to the per-action cap', () => {
    const result = evaluateAction(draft({ amountSol: policy.maxAmountSol }), policy, 0)

    expect(result.decision).toBe('ALLOW')
  })
})

describe('evaluateAction daily-cap boundaries', () => {
  it('allows a transfer that exactly reaches the daily cap', () => {
    const result = evaluateAction(draft({ amountSol: 0.05 }), policy, 0.15)

    expect(result.decision).toBe('ALLOW')
  })

  it('blocks a transfer that exceeds the daily cap by the smallest practical value', () => {
    const result = evaluateAction(draft({ amountSol: 0.05 }), policy, 0.15 + Number.EPSILON)

    expect(result.decision).toBe('BLOCK')
    expect(result.reason).toBe('Daily budget')
  })

  it('blocks any transfer once the daily budget is already spent', () => {
    const result = evaluateAction(draft({ amountSol: 0.001 }), policy, policy.dailyLimitSol)

    expect(result.decision).toBe('BLOCK')
    expect(result.reason).toBe('Daily budget')
  })
})

describe('evaluateAction intent-note boundaries', () => {
  it('blocks an intent note shorter than 12 trimmed characters', () => {
    const result = evaluateAction(draft({ intentNote: 'eleven char' }), policy, 0)

    expect(result.decision).toBe('BLOCK')
    expect(result.reason).toBe('Intent evidence')
  })

  it('blocks a note that only reaches 12 characters after trimming', () => {
    const result = evaluateAction(draft({ intentNote: '   eleven char   ' }), policy, 0)

    expect(result.decision).toBe('BLOCK')
    expect(result.reason).toBe('Intent evidence')
  })

  it('allows a note of exactly 12 trimmed characters', () => {
    const result = evaluateAction(draft({ intentNote: 'twelve chars' }), policy, 0)

    expect(result.decision).toBe('ALLOW')
  })

  it('skips the note requirement when the policy does not require it', () => {
    const result = evaluateAction(
      draft({ intentNote: '' }),
      { ...policy, requireIntentNote: false },
      0,
    )

    expect(result.decision).toBe('ALLOW')
  })
})

describe('evaluateAction recipient boundaries', () => {
  it('does not let surrounding whitespace bypass the allowlist', () => {
    const result = evaluateAction(draft({ recipient: '  Recipient111  ' }), policy, 0)

    expect(result.decision).toBe('ALLOW')
  })

  it('does not let whitespace smuggle in a recipient that is not allowed', () => {
    const result = evaluateAction(draft({ recipient: '  Unknown111  ' }), policy, 0)

    expect(result.decision).toBe('BLOCK')
    expect(result.reason).toBe('Recipient allowlist')
  })
})
