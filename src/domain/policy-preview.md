# Preview a policy edit offline

An edit can tighten the per-action limit and loosen the daily budget at the same
time. Before adopting it, compare the two policies with synthetic Devnet drafts.
No receipt history, browser, RPC endpoint or signer is required.

From the repository root after dependency installation, run
`npm test -- src/domain/policy-preview.test.ts`. The first test reproduces this
example and checks both decisions against the application's evaluator.

```ts
import { previewPolicyChange } from './src/domain/policy-preview'

const current = {
  allowedRecipients: ['a', 'b'], dailyLimitSol: 2, maxAmountSol: 1, requireIntentNote: true,
}
const proposed = {
  allowedRecipients: ['b', 'c'], dailyLimitSol: 3, maxAmountSol: 0.5, requireIntentNote: false,
}
const result = previewPolicyChange(current, proposed)
if (result.status === 'invalid-policy') throw new Error(result.side)
console.table(result.examples.map(({ scenario, direction, blockingCheck }) =>
  ({ scenario, direction, blockingCheck })))
```

| Example | What changes |
| --- | --- |
| Remove a | A one-lamport request is blocked |
| Add c | A one-lamport request becomes eligible |
| Send 1 SOL to b | The lower per-action cap blocks the request |
| Send one lamport to b after spending 2 SOL | The new daily budget permits it |
| Send one lamport to b without a note | The note requirement no longer blocks it |

## Interpretation

Both evaluations use the same draft and prior spend. The helper selects one
recipient per membership class in sorted order, then probes the larger effective
single-payment cap, the smaller daily cap plus one lamport, and an empty note.
Only observed decision changes appear. Each example reports the first blocking
check. At most five examples are returned, even for large allowlists.

Use nonnegative limits that round-trip through safe integer lamports, a boolean
note flag and an array of nonempty trimmed recipient strings. Labels in the
example are synthetic. Membership uses the same string checks as the policy
engine and does not validate wallet addresses. Zero limits and empty lists are
valid deny-all configurations.

These probes inherit the evaluator's JavaScript number semantics. They do not
prove equivalence, predict future spending, validate historical approvals or
authorize transactions. Keep full examples local as drafts include recipient
strings. The summary above omits recipient values. Never forward a draft to a
signer or use the result to bypass the live assessment.
