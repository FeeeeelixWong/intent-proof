# Audit one exported x402 ledger against a budget

A verified chain can contain two settlements of 6 units that each fit a 10-unit
allowance but together spend 12. Run this offline from the repository root
after installing the project dependencies. Use a trusted checkout and local
JSON files small enough to fit in memory.

```sh
node scripts/check-x402-budget.mjs ledger.json limits.json
```

Supply one limit per registered network and asset. For example, for a synthetic
Base token use this limits.json file.

```json
[{"network":"eip155:8453","asset":"0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","limit":"10"}]
```

Use unsigned base-ten strings in atomic units (up to 78 digits, no leading
zeros). Zero is valid for a limit. EVM addresses are case insensitive. The
report covers all agents and recipients in that file together. It counts only
settled, successful exact x402 payments with a transaction reference. Other
statuses and native transfers are excluded. A native-only app export cannot
demonstrate x402 budget compliance.

The command emits one JSON report. Its exit code is suitable for CI.

- 0 means within all limits, including equality.
- 1 means at least one total exceeded its limit. Inspect totals for spent
  units, counts and exceeded flags, in the order of the limits file.
- 2 means no reliable result. Inspect reason and the optional zero-based index
  in the limits or receipts array. Index -1 indicates ledger metadata.
  Resolve invalid chains, missing limits, unsupported settlements, conflicting
  status or repeated network/transaction pairs before retrying. Even a legitimate
  batch with a shared reference needs separate review. No partial totals are emitted.

Run `npm test -- x402-budget` to reproduce the split-payment example, exact
boundary checks and failure cases with synthetic receipts. To check the command
itself, save the example limits above, then run the following in the repo root.

```sh
node --input-type=module > ledger.json <<'JS'
import { runnerImport } from 'vite'
const { module: api } = await runnerImport('./src/domain/index.ts')
const receipts = []
for (const digit of ['1', '2']) {
  const action = {
    kind: 'x402-payment', amount: '6', network: 'eip155:8453',
    asset: '0x' + 'a'.repeat(40), payTo: '0x' + 'b'.repeat(40),
    resource: 'https://example.org/demo',
  }
  const evidence = await api.createX402PaymentEvidence({
    ...action, protocolVersion: 2, scheme: 'exact', paymentRequired: { accepts: [action] },
    settlement: { success: true, transactionHash: '0x' + digit.repeat(64) },
  })
  receipts.push(await api.createReceipt({
    action, evidence, agentId: 'demo', decision: 'ALLOW', reason: 'demo',
    status: 'settled', previousHash: receipts.at(-1)?.hash ?? null,
  }))
}
console.log(JSON.stringify(api.createReceiptLedgerBundle(receipts)))
JS
node scripts/check-x402-budget.mjs ledger.json limits.json
```

Expect spent "12" and exit 1. Raise the limit to "12" for exit 0. Edit a
receipt reason without rebuilding the chain for exit 2.

This audits recorded claims only. The ledger verifier checks internal consistency
and registry rules. It cannot establish issuer identity, completeness, on-chain
finality or token value. No wallet, network lookup or signing is involved.
