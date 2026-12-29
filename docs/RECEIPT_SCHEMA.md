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

## Check a disclosed x402 document

An auditor who has an exported ledger and one original payment document can check the recorded digest locally. From the checkout with dependencies installed and Node 22.13 or later, run:

```sh
npm run --silent verify:x402 -- ledger.json RECEIPT_ID paymentRequired json original.json
```

Use the receipt's `id` and the document's role: `paymentRequired`, `paymentPayload`, or `settlementResponse`. Select `json` for a document originally supplied to the writer as an object. Object key order and formatting may change. The ledger and JSON documents accept UTF-8 with or without a leading byte order mark. Select `text` for a document originally supplied as a string, including serialized JSON passed as a string. Text comparison preserves whitespace, line endings, and any leading byte order mark.

The command checks ledger metadata, receipt hashes and links, and registered chain rules before comparing the selected digest. It prints a status and exits with 0 for `matched`, 1 for a failed verification (including a missing receipt or digest), and 2 for invalid usage or unreadable input. The original document stays on the local machine. TypeScript consumers can call `verifyX402Disclosure(bundle, receiptId, role, document)` from the public domain module.

To check several documents against the same ledger without verifying it repeatedly, call `verifyX402Disclosures(bundle, [{ receiptId, role, document }, ...])`. It verifies the ledger once and returns `{ valid, matched, total, entries }`, where each entry carries the same result code as `verifyX402Disclosure`; `valid` is true only when the ledger is valid and every requested disclosure matched.

A match establishes consistency with the supplied ledger. An independent trust anchor is needed to establish its origin. Settlement and signer identity require separate evidence.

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
