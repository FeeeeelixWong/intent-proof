import { NETWORK_IDS } from './chain-registry'
import { evaluateAction, type ActionDraft, type AgentPolicy } from './policy'

const oneLamport = 1e-9

type Scenario = 'recipient' | 'amount' | 'daily' | 'note'
export type PolicyExample = {
  scenario: Scenario
  draft: ActionDraft
  spentTodaySol: number
  direction: 'newly-allowed' | 'newly-blocked'
  blockingCheck: string
}

export type PolicyPreview =
  | { status: 'invalid-policy'; side: 'current' | 'proposed' }
  | { status: 'compared'; examples: PolicyExample[] }

function validLimit(value: number) {
  if (!Number.isFinite(value)) return false
  const units = Math.round(value * 1e9)
  return Number.isSafeInteger(units) && units >= 0 && units / 1e9 === value
}

function validPolicy(policy: AgentPolicy) {
  if (!policy || !Array.isArray(policy.allowedRecipients)) return false
  for (const address of policy.allowedRecipients) {
    if (typeof address !== 'string' || !address || address.trim() !== address) return false
  }
  return typeof policy.requireIntentNote === 'boolean'
    && validLimit(policy.dailyLimitSol) && validLimit(policy.maxAmountSol)
}

// Explore prospective changes without using a transaction or a receipt.
// No examples is not proof of equivalence. Never use a preview as approval.
export function previewPolicyChange(current: AgentPolicy, proposed: AgentPolicy): PolicyPreview {
  if (!validPolicy(current)) return { status: 'invalid-policy', side: 'current' }
  if (!validPolicy(proposed)) return { status: 'invalid-policy', side: 'proposed' }
  const examples: PolicyExample[] = []

  function probe(scenario: Scenario, recipient: string, amountSol = oneLamport, spentTodaySol = 0) {
    const draft = {
      recipient, amountSol, network: NETWORK_IDS.solanaDevnet,
      intentNote: scenario === 'note' ? '' : 'Policy preview',
    }
    const before = evaluateAction(draft, current, spentTodaySol)
    const after = evaluateAction(draft, proposed, spentTodaySol)
    if (before.decision === after.decision) return
    examples.push({
      scenario, draft, spentTodaySol,
      direction: before.decision === 'BLOCK' ? 'newly-allowed' : 'newly-blocked',
      blockingCheck: before.decision === 'BLOCK' ? before.reason : after.reason,
    })
  }

  const oldSet = new Set(current.allowedRecipients)
  const newSet = new Set(proposed.allowedRecipients)
  const recipients = [...new Set([...oldSet, ...newSet])].sort()
  // Recipient membership is the only address-dependent policy check.
  // One representative per membership class bounds the evaluator calls.
  const removed = recipients.find(r => oldSet.has(r) && !newSet.has(r))
  const added = recipients.find(r => !oldSet.has(r) && newSet.has(r))
  const shared = recipients.find(r => oldSet.has(r) && newSet.has(r))
  if (removed) probe('recipient', removed)
  if (added) probe('recipient', added)
  if (shared) {
    const effectiveLimit = (p: AgentPolicy) => Math.min(p.maxAmountSol, p.dailyLimitSol)
    const before = effectiveLimit(current)
    const after = effectiveLimit(proposed)
    if (before !== after) {
      probe('amount', shared, Math.max(before, after))
    }
    if (current.dailyLimitSol !== proposed.dailyLimitSol
      && Math.min(current.maxAmountSol, proposed.maxAmountSol) > 0) {
      probe('daily', shared, oneLamport, Math.min(current.dailyLimitSol, proposed.dailyLimitSol))
    }
    if (current.requireIntentNote !== proposed.requireIntentNote) probe('note', shared)
  }
  return { status: 'compared', examples }
}
