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

### Capture a completed x402 exchange

When a challenge lists several prices, copying `accepts[0]` into both the action and the evidence can yield an internally consistent receipt for the wrong price. The original documents are unavailable to a verifier of the exported ledger. Check the selection while the router still has all three documents.

After the router has enforced policy and verified settlement, pass the three decoded [x402 v2 JSON objects](https://github.com/x402-foundation/x402/blob/main/specs/x402-specification-v2.md) to the offline adapter.

```ts
import { captureX402ExactExchange, createReceiptAppender } from './src/domain'

const append = createReceiptAppender(saveReceipt)
const captured = await captureX402ExactExchange({
  publicResource: 'https://shop.example/catalog',
  paymentRequired,
  paymentPayload,
  settlementResponse,
})
await append({ ...captured, agentId, decision, reason, status: 'settled' })
```

- Set `publicResource` from a known public endpoint. Its path will appear in the ledger. Use HTTPS without credentials, query or fragment. The challenge URL and any payload URL must match it verbatim.
- The client's `accepted` object must match exactly one entry in `accepts` under the existing canonical JSON rules, including `extra` and timeout. The adapter supports `exact` with a positive integer amount in atomic units, encoded as a decimal string without leading zeros.
- The result must report success on the selected network, include a transaction identifier and omit error fields. If supplied, the settled amount must match exactly. The default chain registry checks the network, recipient, asset and transaction formats. Pass a custom registry as the second argument for other registered networks.
- The adapter snapshots the documents before hashing. The receipt carries public terms, three digests and the reported settlement result. Keep the original documents private. Handle a rejection outside the settled receipt path.

This check covers consistency of the selected offer and reported outcome. The scheme payload and extensions are opaque. The router remains responsible for matching the exchange to its request and decision, validating the authorization, authenticating the settlement response and establishing finality. Two different transactions can share the same network and amount.

Run `npm test -- src/domain/x402-exchange.test.ts` to reproduce the multi-offer capture and verify the exported bundle using synthetic data.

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
