# IntentProof Receipt Schema

IntentProof exports a portable evidence bundle that can be verified without trusting the browser session, facilitator, or future Unified Console that displays it.

## Schemas

| Object | Schema identifier |
| --- | --- |
| Receipt | `intentproof.audit-receipt.v1` |
| Ledger bundle | `intentproof.receipt-ledger.v1` |

Hashes are lowercase hexadecimal SHA-256 digests. Receipt objects are normalized recursively with lexicographically sorted object keys before hashing. Arrays retain their original order, undefined object properties are omitted, and monetary integers should be encoded as decimal strings.

## Receipt fields

| Field | Purpose |
| --- | --- |
| `schema` | Versioned receipt contract |
| `id` | Unique event identifier |
| `timestamp` | Event creation time |
| `agentId` | Agent or delegated actor |
| `action` | Solana transfer or protocol-neutral x402 action |
| `decision` | `ALLOW`, `BLOCK`, `DENY`, or `HOLD` |
| `reason` | Human-readable policy or settlement reason |
| `status` | `approved`, `blocked`, `submitted`, `settled`, or `failed` |
| `evidence` | Chain transaction or x402 artifact references |
| `previousHash` | Hash of the immediately preceding committed receipt |
| `hash` | SHA-256 digest of every other receipt field |

## x402 evidence

An x402 receipt may bind:

- protocol version, scheme, CAIP-2 network, asset, amount, resource, and `payTo`;
- facilitator identifier and public endpoint;
- SHA-256 digests of `PAYMENT-REQUIRED`, payment payload, and settlement response;
- settlement success, transaction hash, and settlement time.

IntentProof stores digests instead of raw payment authorizations. This prevents an exported ledger from becoming a reusable authorization-bearing artifact while still allowing a party that possesses the original message to prove that it matches the receipt.

## Verification

`verifyReceiptChain` checks:

1. every receipt uses the supported schema;
2. every receipt links to its immediate predecessor;
3. ids and hashes are not duplicated;
4. every claimed hash matches the canonical receipt content;
5. action fields match the attached chain or x402 evidence and settlement status.

`verifyReceiptLedgerBundle` additionally checks the ledger schema, hash algorithm, receipt count, genesis hash, and tip hash.

Callers may supply receipt validators such as `validateReceiptWithDefaultRegistry`. Adapter validation checks registered networks, address formats, evidence-network binding, transaction identifiers, and explorer compatibility without adding chain-specific branches to the ledger core.

Changing a decision, reason, amount, address, evidence digest, transaction reference, or previous hash invalidates verification.

## Integration flow

```text
402 challenge
    |
    v
Pre-sign policy decision
    |
    v
Wallet authorization
    |
    v
Facilitator verify / settle
    |
    v
createX402PaymentEvidence
    |
    v
createReceiptAppender
    |
    v
createReceiptLedgerBundle
    |
    v
Unified Console verifies before display
```

The Router should provide normalized facilitator metadata and settlement results. IntentProof should remain unaware of API credentials and should never receive wallet private keys.

## Reviewing overlapping exports

A reviewer has Monday's export and Tuesday's longer export. Tuesday starts
with Monday's receipt, then adds a different receipt citing the same transaction.
With dependencies installed and Node.js 22.18+ or 24+, run this offline:

```sh
node scripts/review-references.mjs monday.json tuesday.json
```

```json
{
  "outcome": "review",
  "rows": 3,
  "repeats": 1,
  "excluded": 0,
  "distinctReferences": 1,
  "shared": [[{"file": 1, "row": 1}, {"file": 2, "row": 2}]],
  "missing": []
}
```

To reproduce this example without your own exports, run
`npm test -- review-references.test.mjs`. The test generates both files, checks
the report and exit codes, then removes the temporary files.

Inspect Monday's first row and Tuesday's second row. Tuesday's first row
is an exact repeat of Monday's, so it adds no new claim.
Both file order and receipt position start at one. The report omits file names,
addresses, transaction IDs and receipt text. For the same check in code, call
`await reviewTransactionReferences([monday, tuesday])` from the domain module.

| Exit | Outcome | Meaning |
| --- | --- | --- |
| 0 | `no_overlap` | No shared or missing references among the claims examined. An empty ledger also has zero claims. |
| 1 | `review` | Inspect each group in `shared` and each claim in `missing` before aggregating. |
| 2 | `invalid` | No report. Check the error code and file position (zero for no input), plus the row when available. |

Use UTF-8 JSON with unique field names in each object. The CLI rejects
repeated names, including equivalent Unicode escapes, as `unreadable_input`.
This check needs the original text. If you pass parsed objects to the
domain function, check for duplicate names before decoding the input.

The reviewer checks every v1 ledger with the default registry, including
replayed rows. It counts identical receipt hashes after their first appearance
as `repeats`. Of the remaining rows it sets aside approved, blocked and failed
events as `excluded`. Submitted and settled receipts are grouped by network
and transaction ID. A Solana signature can come from evidence or a legacy
top-level field. An x402 reference comes from the settlement. Surrounding
whitespace is ignored and only EVM hex is case insensitive.

A batch can legitimately share one reference. Inspect instructions or logs
to distinguish payments. A reference alone establishes neither finality nor
payment amount. The report uses local files in memory, makes no RPC calls
and cannot authenticate the source of a ledger.
