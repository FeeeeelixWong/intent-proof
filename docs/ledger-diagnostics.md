## Local diagnostics for support

When an exported ledger fails verification, a maintainer may need the failure
categories and positions without receiving the payment records. After installing
the development dependencies, run this from the repository root in a POSIX shell.

```sh
node scripts/diagnose-ledger.mjs < receipts.json > diagnostics.json
```

On Windows use `cmd /c "node scripts/diagnose-ledger.mjs < receipts.json > diagnostics.json"`.
The input is one UTF-8 ledger bundle of at most 4 MiB. The command uses the
existing Vite module runner to load the local verifier and default network
registry. It requires no wallet, RPC connection or upload.

Review the output before sharing. Counts and zero-based row indices can reveal
activity patterns. Only the first five indices per issue code are included.
Bundle metadata issues have no row index. Output excludes receipt contents,
hashes, timestamps, identifiers, adapter messages and exception text.

| Exit | Meaning |
| --- | --- |
| 0 | Existing ledger and registry checks passed, including for a valid empty ledger |
| 1 | At least one check failed. Use the codes and indices to inspect the original file locally |
| 2 | Unreadable input or execution error. Oversized input, invalid UTF-8 and runtime failures produce a generic stderr message |

This diagnostic is a summary. It cannot establish authorship, prove settlement,
replace the original evidence or validate fields beyond the existing checks.

### Reproduce without a wallet

```sh
printf '%s' '{"chain":{},"receipts":[]}' | node scripts/diagnose-ledger.mjs
```

Expect exit 1 and one `invalid_ledger_metadata` issue with no sample indices.
Run `npm test -- src/domain/ledger-diagnostics.test.ts` to check a valid
receipt, multiple failures, bounded samples and malformed input.
