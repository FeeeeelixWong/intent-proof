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

## Recover a known Devnet submission

After Phantom returns a signature, the transfer panel retains the original
recipient, amount, intent, payer and signature even if confirmation fails. The
associated approval has been retired. Assessment and new sends remain blocked
while the outcome or its receipt is unresolved; editing the form or reconnecting
a wallet does not replace this attempt.

- Choose **Check transaction status** to read the same signature with transaction
  history enabled. Only an explicit `confirmed` or `finalized` status can settle
  the attempt. Null/missing status, `processed` (including an execution error at
  that commitment), and RPC errors keep it pending. Passing the saved block
  height is not treated as proof that it was never included.
- Confirmed success records one submitted receipt using the original snapshot.
  Confirmed execution failure records a failed receipt instead. Repeated or
  concurrent checks do not append another receipt for this attempt.
- If the chain outcome is known but the receipt could not be appended, the panel
  retains both and offers **Retry receipt recording**. That action only retries
  the local append, with no wallet call or RPC query. New sends stay blocked
  until the receipt commits. Policy checks then read committed receipts directly,
  including before React has rendered the updated budget.
- **No signature returned** means only that the app did not receive one. Inspect
  Phantom before starting a newly assessed send. Provider fallback is unchanged.

Keep the tab open until resolved. Recovery and the receipt ledger are local
session memory, with no reload, cross-tab or durable recovery. The implementation
assumes the current receipt sink rejects before committing and resolves after a
single commit. A future sink that commits and then rejects needs its own
idempotency contract; this feature does not provide that storage protocol or
guarantee exactly-once chain execution.

Offline tests exercise the actual submission controller, serialized receipt
appender, and App handlers with controlled React updates and synthetic wallet/RPC
responses. They cover status classification, duplicate callbacks, receipt retry,
snapshot binding and the budget handoff before a render. They do not exercise a
real Phantom extension or send a Devnet transaction.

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

## Delivery video narration

> IntentProof lets an agent prepare a Solana transfer without bypassing the
> operator. First, a deliberately unsafe request is blocked by local rules.
> After the recipient is approved and the budget and intent checks pass, the
> action receives a local allow decision. Every decision becomes a
> SHA-256-linked evidence receipt. At the signing boundary, the application
> stops and asks the operator to connect Phantom on Devnet. Only the wallet
> holder can approve the transaction; IntentProof never holds private keys.
