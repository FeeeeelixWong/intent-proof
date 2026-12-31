export type AgentPolicy = {
  allowedRecipients: string[]
  maxAmountSol: number
  dailyLimitSol: number
  requireIntentNote: boolean
}

export type ActionDraft = {
  amountSol: number
  intentNote: string
  network: string
  recipient: string
}

export type PolicyDecision = {
  checks: Array<{ label: string; passed: boolean; detail: string }>
  decision: 'ALLOW' | 'BLOCK'
  reason: string
}

const LAMPORTS_PER_SOL = 1_000_000_000
const trimAddress = (value: string) => value.trim()

// An approval is only valid for the exact action the operator assessed.
export function actionFingerprint(draft: ActionDraft): string {
  return JSON.stringify({
    amountSol: draft.amountSol,
    intentNote: draft.intentNote.trim(),
    network: draft.network,
    recipient: trimAddress(draft.recipient),
  })
}

export function evaluateAction(
  draft: ActionDraft,
  policy: AgentPolicy,
  spentTodaySol: number,
): PolicyDecision {
  const recipient = trimAddress(draft.recipient)
  // Never approve an amount that would change when converted for submission.
  const amount = Math.round(draft.amountSol * LAMPORTS_PER_SOL)
  const hasValidAmount = Number.isSafeInteger(amount) && amount > 0 && amount / LAMPORTS_PER_SOL === draft.amountSol
  const recipientAllowed = policy.allowedRecipients.includes(recipient)
  const underTransferCap = hasValidAmount && Number.isFinite(policy.maxAmountSol) && draft.amountSol <= policy.maxAmountSol
  // The receipt total can carry floating-point drift. Add in lamports so
  // hitting a decimal cap exactly passes, but exceeding it by one unit fails.
  const total = Math.round(spentTodaySol * LAMPORTS_PER_SOL) + amount
  const underDailyCap = hasValidAmount && spentTodaySol >= 0 && Number.isSafeInteger(total)
    && Number.isFinite(policy.dailyLimitSol) && total / LAMPORTS_PER_SOL <= policy.dailyLimitSol
  const intentRecorded = !policy.requireIntentNote || draft.intentNote.trim().length >= 12

  const checks = [
    {
      label: 'Recipient allowlist',
      passed: recipientAllowed,
      detail: recipientAllowed ? 'Recipient is approved for this agent.' : 'Add this recipient to the local allowlist first.',
    },
    {
      label: 'Per-action budget',
      passed: underTransferCap,
      detail: `Limit ${policy.maxAmountSol.toFixed(3)} SOL per action.`,
    },
    {
      label: 'Daily budget',
      passed: underDailyCap,
      detail: `${spentTodaySol.toFixed(3)} / ${policy.dailyLimitSol.toFixed(3)} SOL committed today.`,
    },
    {
      label: 'Intent evidence',
      passed: intentRecorded,
      detail: 'A clear 12-character intent note is required for the on-chain memo.',
    },
  ]

  const failedCheck = checks.find((check) => !check.passed)

  return failedCheck
    ? { checks, decision: 'BLOCK', reason: failedCheck.label }
    : { checks, decision: 'ALLOW', reason: 'All local safeguards passed.' }
}
