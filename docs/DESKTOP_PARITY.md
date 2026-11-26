# Desktop parity map

Use Wren Desktop **0.1.12** as the behavioral baseline. See
[Architecture](ARCHITECTURE.md) for mobile controls and per-flow gates.

| Desktop 0.1.12 feature                            | Status   | Mobile behavior                                                                                              |
| ------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------ |
| Seed and private-key signers                      | Replaced | [Native vault](ARCHITECTURE.md#vault-boundary) with flow-specific capabilities                               |
| Web3 Secret Storage import                        | Replaced | [Native V3 import](ARCHITECTURE.md#secret-input-reveal-and-import)                                           |
| Watch-only accounts                               | Ported   | [Watch accounts](ARCHITECTURE.md#scan-and-resolve-a-recipient) with configured Mainnet ENS                   |
| Accounts, chains, RPC, balances, and tokens       | Ported   | Shared rules with mobile storage and [RPC routing](ARCHITECTURE.md#networks-and-rpc)                         |
| Transaction and signature review                  | Ported   | Exact-payload review and [typed-data disclosure](ARCHITECTURE.md#message-and-typed-data-signing)             |
| Token authorizations                              | Ported   | [Observed allowances and qualified revocation](ARCHITECTURE.md#allowances-and-revocation)                    |
| Simulation, effects, and traces                   | Ported   | Bounded parsers and [configured RPC](ARCHITECTURE.md#networks-and-rpc)                                       |
| Address book and safety checks                    | Ported   | Local attestations and [strict archives](ARCHITECTURE.md#contacts-and-archives)                              |
| Send                                              | Replaced | [Mobile composer](ARCHITECTURE.md#send), native review, and Activity recovery                                |
| Yearn Earn                                        | Ported   | Read-only positions and [qualification-only actions](ARCHITECTURE.md#earn)                                   |
| EIP-5792 wallet calls                             | Ported   | [Qualification-only non-atomic calls](ARCHITECTURE.md#wallet-call-intent-and-composition) over WalletConnect |
| Fee editing and replacement                       | Ported   | [Qualification-only fee controls and recovery](ARCHITECTURE.md#fees-and-transaction-replacement)             |
| Sweep                                             | Deferred | [Separate qualification seam](ARCHITECTURE.md#sweep)                                                         |
| EIP-7702 awareness and revocation                 | Ported   | [Delegation awareness and qualified self-revocation](ARCHITECTURE.md#eip-7702-awareness-and-self-revocation) |
| Local EIP-1193 HTTP/WebSocket provider            | Replaced | [WalletConnect WalletKit](ARCHITECTURE.md#walletconnect-request-path)                                        |
| Origin permissions                                | Replaced | [Scoped session grants and guardrails](ARCHITECTURE.md#safe-methods-and-guardrails)                          |
| Browser Companion and authenticated local clients | Excluded | Outside the mobile system boundary                                                                           |
| Tray, windows, keyboard shortcuts, and updater    | Excluded | Desktop shell behavior                                                                                       |
| Ledger and GridPlus                               | Excluded | Outside the mobile runtime                                                                                   |
| Trezor                                            | Deferred | [External signer design](TREZOR_SIGNER_DESIGN.md)                                                            |
| Desktop profile import and sharing                | Excluded | Mobile recovery and import are independent                                                                   |
| Desktop first-run shell                           | Replaced | [Mobile onboarding and protected return](ARCHITECTURE.md#onboarding)                                         |
| Window and navigation behavior                    | Replaced | [Single-flight routes and platform actions](ARCHITECTURE.md#routes-and-presentation)                         |
| Receive address display                           | Ported   | Full-address copy and [chain-bound QR](ARCHITECTURE.md#receive)                                              |
| Activity and transaction inspector                | Replaced | [Local Activity and read-only Inspector](ARCHITECTURE.md#activity-and-notifications)                         |
| Recent recipients                                 | Replaced | [Opt-in, confirmed local recipients](ARCHITECTURE.md#recipient-history)                                      |
| App lock                                          | Replaced | [Device-authenticated app cover](SAFETY.md#app-lock)                                                         |
| Settings export                                   | Replaced | [Plaintext preferences-only export](ARCHITECTURE.md#settings-export-and-diagnostics)                         |

Copy or extract code only when it is platform-free and has meaningful regression tests. It must
be independent of Electron, desktop store singletons, Node built-ins, and desktop UI types.
