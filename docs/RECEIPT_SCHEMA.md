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

### Following one ledger across exports

An auditor receiving periodic exports can save a small checkpoint containing the verified receipt count and tip hash. Keep it independently, keyed by the ledger being followed. At first enrollment, establish the identity of the source through a trusted channel. The empty checkpoint accepts any internally valid first history.

```ts
import { validateReceiptWithDefaultRegistry, verifyLedgerContinuation } from './domain'

// previous is the checkpoint from this auditor's store for this ledger.
// Pass { receiptCount: 0, tipHash: null } only for initial enrollment.
const result = await verifyLedgerContinuation(bundle, previous, [validateReceiptWithDefaultRegistry])
if (result.valid) {
  console.log(result.appended)
  // Save result.checkpoint for this ledger. A replay appends zero receipts.
} else {
  console.error(result.reason)
  // Keep the previous checkpoint for the next delivery.
}
```

Each call verifies the whole bundle, including adapter checks, then matches the receipt at the saved position. A shorter valid history returns `shorter_than_checkpoint`. A valid history with a different receipt at that position returns `different_history`. For concurrent consumers, replace the saved checkpoint only if it still equals the one used in this check. This evidence establishes continuity with the saved prefix. Source authentication and independent confirmation of payments belong to the caller.

The call snapshots the JSON export and copies the list of validators before the
first asynchronous hash. A refresh can reuse the caller's objects while a check
is in progress. Start another check to see the new export. This costs one copy
of the export in memory. Validators should be pure functions of their input.

### Verify exported files locally

On Node.js 22.18+ or 24+, install the project's dependencies and run the checker offline. Choose a first export whose source you already trust. Keep one checkpoint per ledger in a location controlled by the reviewer.

```sh
node scripts/check-ledger.mjs --enroll first-export.json > checkpoint-1.json
node scripts/check-ledger.mjs --after checkpoint-1.json next-export.json > checkpoint-2.json
```

Use UTF-8 JSON for both files. A leading byte order mark is fine. Invalid
bytes and repeated names in one object (including escaped spellings) stop
the check before it prints a checkpoint. This requires the original file.
If your application passes parsed data to the domain API, check for
duplicate names before passing it through a last-value-wins parser.

Each successful command writes the next checkpoint to stdout and exits with status 0. Use a fresh output path every time. Keep the previous checkpoint until you have checked the exit status, since the shell creates the output file even if verification fails. The verifier reads local files, applies the default chain registry, and sends diagnostics to stderr. Run `node --test scripts/check-ledger.integration.mjs` to exercise the same commands against generated receipts.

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
