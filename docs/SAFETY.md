# Safety

Use disposable test accounts only. Wren Mobile is under development and has had no third-party
security audit. Keep assets out of test builds.

## App lock

App lock hides the wallet when you first open a returning wallet or come back from the background.
Device authentication opens that cover. The vault still requires its own authentication for secret
access or signing. The cover cannot prevent every platform screenshot.

## Prices

Prices are third-party, unverified, and for display only. They never change balances, determine
which tokens you hold, or affect review, signing, or submission.

## Recovery and private keys

Recovery phrases appear only on protected native screens. Wren never offers a way to copy or share
a recovery phrase.

> **Android private-key export**
>
> **Copy private key** puts your key on the system clipboard. Wren tries to clear its copy if it
> can still recognize it. The key may stay there after you leave Wren. Replace or clear the
> clipboard yourself when you’re done.

See the [threat model](../THREAT_MODEL.md) and [vault controls](ARCHITECTURE.md#vault-boundary).

## Glossary

| Term                    | Meaning                                                                                                                                                          |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Qualification-only      | Available only in the identified test build when it reports the capability for that flow. Distribution requires its own review and device tests.                 |
| Evidence status         | A label for what Wren could read and how to use it. See the labels below.                                                                                        |
| Capability state        | The vault's yes or no for one specific operation in the running build.                                                                                           |
| Exact authority         | For a chain-bound operation, permission tied to the current account and exact authorizing chain ID. Bind the applicable request, session, and configuration too. |
| Exact bytes             | The byte sequence covered by the review or stored after signing. A retry uses those same signed bytes.                                                           |
| Bounded                 | Limited by a stated cap, such as size, time, count, or allowed methods.                                                                                          |
| Durable                 | Written to storage and recoverable after process restart.                                                                                                        |
| Canonical               | The required form for an encoding or identity. For a block, the one on the configured RPC's chain at the observation anchor.                                     |
| Independently re-derive | Compute the result again from the original inputs at the next trust boundary.                                                                                    |
| Unverified price        | A quote from an external source. See [Prices](#prices).                                                                                                          |
| Fail closed             | Reject the operation when a required check is missing, invalid, or stale.                                                                                        |

Evidence labels used for wallet data include `local-unverified` for configured-RPC metadata and
`third-party-unverified` for external quotes. A `last-known` value is retained while Wren
refreshes. `unavailable` means Wren has no usable observation to display.
