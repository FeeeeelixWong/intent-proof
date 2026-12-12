# IntentProof Delivery Walkthrough

## Delivery video

https://feeeeelixwong.github.io/intent-proof/delivery/intentproof-devnet-policy-demo.mp4

## Purpose

IntentProof is a local-first control and evidence layer for an AI agent that
prepares a Solana transfer. The operator reviews a policy decision before a
wallet is asked to sign, and every decision is retained in a hash-linked local
receipt chain.

## Reproduce the policy flow

1. Open the hosted demo at https://feeeeelixwong.github.io/intent-proof/.
2. Select the refresh icon to load the deliberately blocked example, then
   choose **Assess action**. The recipient allowlist and per-action budget
   checks block the action and create a receipt.
3. Enter a valid Devnet recipient public key, choose **Allow**, set an amount
   at or below `0.050 SOL`, and retain a clear intent note. Choose **Assess
   action** again. The local policy returns `ALLOW` and appends a second,
   hash-linked receipt.
4. The approval is bound to that exact recipient, amount, and intent note. If
   any of those fields changes, IntentProof requires a fresh assessment before
   it can request a wallet signature.
5. Connect Phantom with its network set to **Devnet**. The app never receives
   a seed phrase or private key.
6. Choose **Approve & send on Devnet** and inspect the Phantom transaction
   before approving it. The transaction contains the SOL transfer and an
   IntentProof Memo instruction. On confirmation, the transaction signature is
   stored with the submitted receipt and linked to Solana Explorer.
7. Use **Export all receipt JSON** to retain the local audit evidence.

## Verification status

- The hosted UI, Devnet blockhash health check, blocked decision, allowed
  decision, receipt chaining, and wallet gate were exercised in a real browser
  on 2026-07-11.
- The repository includes `scripts/verify-devnet-transfer.mjs`, which creates
  an ephemeral test signer and sends a transfer plus Memo through the public
  Devnet RPC. No private key is written to disk.
- The public Devnet faucet returned a rate-limit response during the delivery
  run. The final on-chain signature must therefore be made with an operator's
  funded Devnet Phantom wallet. This is intentionally a user-controlled step,
  not an automated substitute.

## Check a submitted receipt against Solana Devnet

With Node 22.18 or later and the project dependencies installed, export the ledger from the app. Copy the `id` of a submitted Devnet receipt and run:

```sh
npm run receipt:devnet -- ./intent-proof-ledger.json RECEIPT_ID
```

The command verifies the exported chain locally and checks the RPC's cluster genesis before sending the signature to look up the finalized transaction. By default it uses the public Solana Devnet RPC. Set `SOLANA_RPC_URL` to a trusted Devnet provider if you need an archival endpoint. The lookup sends no other receipt fields. A match requires successful execution and the app's transfer and memo instructions, including the signing fee payer, recipient, amount in lamports and trimmed intent note. Wallet-added compute-budget instructions may precede them.

The reader requests parsed legacy, v0 and v1 transactions. Each goes through the same transfer and memo checks. For example, [this finalized Devnet v1 transaction](https://explorer.solana.com/tx/46x2i4twEDS7gmGht3Sg7z6qJiCaP4uTFqtX23E9KUCq12j6QCNkr7TTw63qURenXL3Jm85Mb8dQCsDZAgWTAQH?cluster=devnet) contains unrelated instructions. An otherwise valid test receipt referencing its signature produces `mismatch`. An RPC request limited to v0 returns error `-32015` for the same signature.

The JSON result is `matched` (exit 0), `invalid` or `mismatch` (exit 1), or `unavailable` (exit 2). An RPC can lack older transaction history or a transaction may still be confirming. A match corroborates the selected transfer against the trusted RPC. It does not authenticate the creator of the local ledger or establish who controlled the signing account. The receipt schema does not record an expected payer address.

For a Devnet fixture, run `node scripts/verify-devnet-transfer.mjs` with a Devnet RPC that supports `requestAirdrop`. Both commands use the same `SOLANA_RPC_URL` setting. The generator requests test SOL for an ephemeral signer and writes its proof and a companion ledger. Custom endpoint URLs are omitted from the proof because they can contain API keys. Once the signature is finalized, pass the printed `ledgerPath` and `receiptId` to `npm run receipt:devnet --`. The public Devnet RPC can disable airdrops. The offline integration test runs both command-line tools against a local RPC fixture.

## Delivery video narration

> IntentProof lets an agent prepare a Solana transfer without bypassing the
> operator. First, a deliberately unsafe request is blocked by local rules.
> After the recipient is approved and the budget and intent checks pass, the
> action receives a local allow decision. Every decision becomes a
> SHA-256-linked evidence receipt. At the signing boundary, the application
> stops and asks the operator to connect Phantom on Devnet. Only the wallet
> holder can approve the transaction; IntentProof never holds private keys.
