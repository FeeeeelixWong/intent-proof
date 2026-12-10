# Submission recovery validation

The screenshots and signatures below use a **simulated Phantom provider and RPC** in a real Chromium-rendered App. No wallet keys or on-chain transactions were used. The page's initial Devnet health check remained a real, read-only request.

## Automated checks

On Node 26.10.0, with dependencies installed from the existing lockfile:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm run lint
npm run build
```

All commands exited successfully. The suite has 54 tests in nine files, including 21 submission-controller cases and three App integration cases. The App harness uses the production App, controller, and appender with controlled hooks and a synthetic provider/RPC; it is not a DOM renderer. Deferred promises cover concurrent checks and delayed receipt commits. See `src/domain/submission.test.ts` and `src/domain/submission-app.test.tsx`.

## Browser verification

1. Start `npm run dev -- --host 127.0.0.1 --port 4175 --strictPort` and open the local page.
2. Use the public-key fixture `11111111111111111111111111111111` as recipient and select **Allow**. This also loads the existing web3 module.
3. In this local test page, replace `Connection.prototype.getLatestBlockhash`, `confirmTransaction`, and `getSignatureStatuses` with controlled responses; inject a synthetic `window.phantom.solana` provider. The provider's `connect` returns that same fixture public key, and its signing method only increments a counter and returns the 64-character signature below. It does not call an extension or send a transaction. Add a visible fixture label before capturing screenshots.
4. Return `{blockhash: '1'.repeat(32), lastValidBlockHeight: 999999}` from the blockhash method. Let the signing fixture return `'1'.repeat(64)`, then throw a synthetic timeout from confirmation. Connect, assess the default 0.025 SOL draft, and select **Approve & send on Devnet**.
5. Verify that the transfer panel retains that signature and the original action/payer, and both Assess and Send are disabled. There is one approved receipt and no submitted receipt.
6. Recheck with `getSignatureStatuses` returning `{context:{slot:123}, value:[null]}`, then an entry with `{slot:123, confirmations:1, err:null, confirmationStatus:'processed'}`. Both remain unresolved; the signing and blockhash counters stay at one.
7. Edit the intent-note field while unresolved. Return a status entry with `confirmationStatus:'confirmed'` and `err:null`, then invoke the check button twice. Exactly one status read is admitted for these concurrent calls and exactly one submitted receipt is added.
8. Export the verified ledger. The submitted receipt must contain the original intent note, not the edited form value. Verify a two-receipt chain, one submitted receipt, a 0.025 SOL committed budget, and the unchanged signing counter. A new assessment is still required before sending again.

The browser automation used DOM button activation after Chromium's coordinate hit-test failed for a control. React event handlers and DOM rendering remained real; the provider/RPC were the only transfer I/O fixtures. The Browser console contained no errors.

Observed final counters:

```json
{
  "signCalls": 1,
  "latestBlockhashCalls": 1,
  "confirmationCalls": 1,
  "statusCalls": 3,
  "totalReceipts": 2,
  "submittedReceipts": 1,
  "ledgerIntegrity": "Verified",
  "committedSol": "0.025"
}
```

Synthetic signature: `1111111111111111111111111111111111111111111111111111111111111111`.

Pending after simulated confirmation timeout:

![Simulated pending transfer with retained signature and sends blocked](submission-recovery/pending-fixture.png)

Recovered after a read-only status check; the edited form remains separate from the original recorded action:

![Simulated confirmed transfer with one submitted receipt](submission-recovery/recovered-fixture.png)

## Limits

Real Phantom, Devnet execution, account-change behavior inside the wallet adapter, and recovery after reload were not tested here. The controller covers the boundary after the App receives a signature; it does not guarantee exactly-once execution on-chain. Receipt retries assume a rejected sink has not committed and a resolved sink committed once, matching the App's synchronous memory sink. No persistence or background polling was added.
