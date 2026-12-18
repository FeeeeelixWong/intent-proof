# Trace a Devnet submission to a recorded approval

A valid hash chain preserves event order. Reviewers also need to know which approval each submission used. For example, one approval followed by two submissions of the same draft with distinct transaction references gives one match and one missing approval. No change to the receipt format is required.

Pass an exported receipt ledger to the domain helper in a local TypeScript consumer.

```ts
import { traceDevnetApprovals, type ReceiptLedgerBundle } from './src/domain'

async function review(bundle: ReceiptLedgerBundle) {
  const trace = await traceDevnetApprovals(bundle)
  if (trace.state === 'invalid-ledger') throw new Error('Cannot review this ledger')
  return trace.submissions.filter(row => row.outcome !== 'matched')
}
```

The helper snapshots its input and verifies the entire bundle with the default chain registry before pairing events. A failed integrity or registry check, malformed Devnet action, or inconsistent approval or block discards the entire trace. For example, a malformed signature may fail the registry check, while a missing signature can pass it and be flagged on just that submission. For ledger diagnostics, run `verifyReceiptLedgerBundle` with `validateReceiptWithDefaultRegistry` separately.

## Reading a trace

All indices are zero-based positions in append order. The report omits addresses, memos, signatures and agent IDs. A reviewed bundle can contain exceptions or no covered submissions at all.

| Outcome | Interpretation |
| --- | --- |
| `matched` | The latest unconsumed approval for that agent has the same app fingerprint, including its trim rules. |
| `missing` | No approval was available. Its index is null. |
| `mismatch` | The available approval was for another draft. |
| `invalid-submission` | The recorded decision, amount or transfer evidence cannot support a match. |
| `duplicate-signature` | A prior well-formed Devnet submission already used the same transaction reference, even across agents. |

A submission consumes the pending slot even when a check fails. A later assessment replaces or clears that agent's pending slot. The displaced approval index is listed in `superseded`. Pending approvals at the end may simply be awaiting a decision to submit.

`skipped` lists x402 and other networks, which leave Devnet state alone. Devnet failed and settled events are outside the demo's submission flow and conservatively clear the corresponding slot. Use the report as an aid for exports from the app. Unrecorded edits, historical policy settings, issuer identity, signatures and settlement cannot be established by this offline check. It never calls a wallet or a network service.

## Reproduce

Run `npm test -- src/domain/approval-trace.test.ts` for synthetic examples, then `npm test`, `npm run lint` and `npm run build`. The scan after verification is linear in the number of events and their action data.
