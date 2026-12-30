import { describe, expect, it } from 'vitest'
import { evaluateAction, type AgentPolicy } from './policy'
import { previewPolicyChange } from './policy-preview'

const base: AgentPolicy = {
  allowedRecipients: ['a', 'b'], dailyLimitSol: 2, maxAmountSol: 1, requireIntentNote: true,
}

describe('previewPolicyChange', () => {
  it('reproduces both directions of a mixed policy edit with the live evaluator', () => {
    const proposed = {
      allowedRecipients: ['b', 'c'], dailyLimitSol: 3, maxAmountSol: 0.5, requireIntentNote: false,
    }
    const preview = previewPolicyChange(base, proposed)
    if (preview.status !== 'compared') throw new Error('expected valid input')
    expect(preview.examples.map(e => [e.scenario, e.direction])).toEqual([
      ['recipient', 'newly-blocked'], ['recipient', 'newly-allowed'],
      ['amount', 'newly-blocked'], ['daily', 'newly-allowed'], ['note', 'newly-allowed'],
    ])
    for (const { draft, spentTodaySol, direction, blockingCheck } of preview.examples) {
      const before = evaluateAction(draft, base, spentTodaySol)
      const after = evaluateAction(draft, proposed, spentTodaySol)
      const [blocked, allowed] = direction === 'newly-allowed' ? [before, after] : [after, before]
      expect(blocked).toMatchObject({ decision: 'BLOCK', reason: blockingCheck })
      expect(allowed.decision).toBe('ALLOW')
    }
  })

  it('avoids false warnings when a daily cap masks a per-transfer increase', () => {
    const policy = { ...base, dailyLimitSol: 0.25 }
    expect(previewPolicyChange(policy, { ...policy, maxAmountSol: 2 }))
      .toEqual({ status: 'compared', examples: [] })
  })

  it('keeps one deterministic representative per class without changing inputs', () => {
    const next = { ...base, allowedRecipients: ['z', 'y', 'y'] }
    const snapshot = structuredClone(next)
    const result = previewPolicyChange(base, next)
    expect(next).toEqual(snapshot)
    expect(result).toEqual(previewPolicyChange(base, { ...next, allowedRecipients: ['y', 'z'] }))
    if (result.status !== 'compared') throw new Error('expected valid input')
    expect(result.examples.map(e => e.draft.recipient)).toEqual(['a', 'y'])
  })

  it('never reports a relaxation if neither policy can allow a transfer', () => {
    expect(previewPolicyChange({ ...base, allowedRecipients: [] }, { ...base, maxAmountSol: 0 }))
      .toEqual({ status: 'compared', examples: [] })
  })

  it('detects a single lamport of additional daily headroom', () => {
    const next = { ...base, dailyLimitSol: 2.000000001 }
    expect(previewPolicyChange(base, next)).toMatchObject({
      examples: [{ scenario: 'daily', direction: 'newly-allowed', spentTodaySol: 2 }],
    })
  })

  it.each([Infinity, NaN, -1, 1e-10, 1e12])('rejects unsupported limits (%s)', value => {
    expect(previewPolicyChange({ ...base, dailyLimitSol: value }, base))
      .toEqual({ status: 'invalid-policy', side: 'current' })
    expect(previewPolicyChange(base, { ...base, maxAmountSol: value }))
      .toEqual({ status: 'invalid-policy', side: 'proposed' })
  })

  it('distinguishes malformed inputs from a comparison with no changes', () => {
    for (const allowedRecipients of [[' '], [' a'], Array<string>(1)]) {
      expect(previewPolicyChange(base, { ...base, allowedRecipients }).status).toBe('invalid-policy')
    }
    expect(previewPolicyChange(base, base)).toEqual({ status: 'compared', examples: [] })
  })
})
