# Reviewing x402 spend offline

Use the domain entry point with a typed receipt ledger export. The report makes no network requests.

```ts
import { x402SpendReport, type ReceiptLedgerBundle } from '../src/domain'

async function review(bundle: ReceiptLedgerBundle) {
  const report = await x402SpendReport(bundle)
  if (!report.valid) throw new Error('Ledger verification failed')
  if (!report.complete) return { review: report.exceptions }
  return { tip: report.tipHash, totals: report.totals }
}
```

The report checks the chain and metadata on a snapshot before summing. The input must already conform to the ledger types. Handle malformed imports separately. The verifier checks internal consistency. It cannot establish authorship, completeness of the original export or actual on-chain finality.

Each row in totals groups the exact network and asset strings. Amounts are positive atomic-unit integers of up to 78 decimal digits. Totals remain decimal strings and require no floating-point conversion. Two payments of 10000 and 25000 units in the same bucket yield an amount of "35000" and a count of 2. Asset aliases stay separate.

Non-x402 and non-settled rows contribute only to skipped. A missing transaction reference, invalid amount or inconsistent decision needs review. Repeated references on the same network exclude all affected rows, including legitimate batched settlements. EVM hex references are compared case-insensitively. Inspect the zero-based receipt indices in exceptions before relying on any partial totals. Valid reports omit raw signatures, transaction references, resources, agent IDs and payees.
