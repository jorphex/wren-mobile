# Safety

Use disposable test accounts only. Keep assets out of test builds. Wren Mobile is under
development and has had no third-party security audit.

## App lock

If you already have a wallet, app lock hides it when you open Wren or return from the background.
Authenticate with your device to lift the cover. The vault requires its own authentication
for secret access and signing. The cover cannot prevent every platform screenshot.

## Prices

Wren displays unverified prices from third parties. Prices never change your balances,
determine which tokens you hold, or affect review, signing, or submission.

## Recovery and private keys

Wren shows recovery phrases only on protected native screens. Wren never offers a way to
copy or share a recovery phrase.

> **Copying a private key on Android**
>
> **Copy** during setup or **Copy private key** during export puts your key on the system
> clipboard. Wren tries to clear that entry if it can still identify it. The key may stay
> on your clipboard after you leave Wren.
> Replace or clear your clipboard when you're done.

See the [threat model](../THREAT_MODEL.md) and [native vault controls](ARCHITECTURE.md#vault-boundary).

## Glossary

| Term                    | Meaning                                                                                                                                                                |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Qualification-only      | Available only in the identified test build when that build reports the capability for the flow. Distribution requires its own review and device tests.                |
| Evidence status         | A label for what Wren could read and how Wren can use it. See the evidence labels below.                                                                               |
| Capability state        | The vault's yes or no for one operation in the running build.                                                                                                          |
| Exact authority         | Permission tied to the current account and exact authorizing chain ID for a chain-bound operation. Wren also binds the applicable request, session, and configuration. |
| Exact bytes             | The byte sequence that Wren reviews or stores after signing. A retry uses those same signed bytes.                                                                     |
| Bounded                 | Limited by a stated cap, such as size, time, count, or allowed methods.                                                                                                |
| Durable                 | Stored so Wren can recover it after process restart.                                                                                                                   |
| Canonical               | The required form for an encoding or identity. For a block, the block on the configured RPC's chain at the observation anchor.                                         |
| Independently re-derive | Compute the result again from the original inputs at the next trust boundary.                                                                                          |
| Unverified price        | A quote from an external source. See [Prices](#prices).                                                                                                                |
| Fail closed             | Reject the operation when a required check is missing, invalid, or stale.                                                                                              |

Wren uses these evidence labels for wallet data.

- `local-unverified` labels metadata from a configured RPC endpoint.
- `third-party-unverified` labels quotes from an external source.
- `last-known` labels the value Wren keeps during a refresh.
- `unavailable` means Wren has no usable observation to display.
