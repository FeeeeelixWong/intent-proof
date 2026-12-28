# Inspecting the Devnet handoff offline

A note with 400 payment card emoji passes the minimum note length, yet its
UTF-8 bytes alone exceed the packet limit. A draft can also change while
the latest blockhash is being fetched. The original policy assessment alone
cannot establish what the wallet is about to receive.

Run `npm test -- devnet-wire` from the project root. The fixtures use public
byte arrays and a dummy blockhash. They never sign or contact an RPC.

- The boundary test fills a legacy transfer to the SDK packet limit including
  signature space. Adding one ASCII byte or using the long emoji note must fail.
- The approval test clears the approval or changes the draft before handoff.
  Both cases must stop before signing.
- The transaction cases change one property at a time. For example, flipping
  the low amount byte must fail even though the approved draft is unchanged.

The app rechecks the live approval after the last await, then inspects the
unsigned packet synchronously before calling the wallet adapter. The existing
notice reports a failure and the submission path stops. Edit and reassess the
draft if the note is too large or the amount has fractional lamports.

The check supports the current one-signer legacy System transfer followed by
an account-free Memo instruction. New instruction formats need explicit review.
It checks the configured Devnet draft and supplied blockhash locally. It cannot
attest to the RPC cluster, wallet behavior after handoff, balance or execution.
