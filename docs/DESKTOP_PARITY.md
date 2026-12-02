# Desktop parity map

The baseline is Wren Desktop **0.1.14**. The table maps each desktop feature to its mobile
behavior. See [product flows](FLOWS.md) and [device qualification](QUALIFICATION.md).

| Desktop 0.1.14 feature                            | Status   | Mobile behavior                                                                                                         |
| ------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------- |
| Seed and private-key signers                      | Replaced | The [native vault](ARCHITECTURE.md#vault-boundary) reports capabilities per flow                                        |
| Web3 Secret Storage import                        | Replaced | [Native V3 import](ARCHITECTURE.md#secret-input-reveal-and-import)                                                      |
| Watch-only accounts                               | Ported   | [Watch accounts](FLOWS.md#scan-and-resolve-a-recipient) resolve ENS on configured Ethereum mainnet                      |
| Accounts, chains, RPC, balances, and tokens       | Ported   | Shared rules with mobile storage and [RPC routing](ARCHITECTURE.md#networks-and-rpc)                                    |
| Held token discovery and prices                   | Ported   | [Bounded discovery](FLOWS.md#catalog-discovery-and-search) and [unverified fallback quotes](FLOWS.md#prices-and-totals) |
| Transaction and signature review                  | Ported   | Review of exact payloads and [typed-data disclosure](FLOWS.md#message-and-typed-data-signing)                           |
| Token authorizations                              | Ported   | [Observed permissions, approval limits, and qualification-only revocation](FLOWS.md#allowances-and-revocation)          |
| Simulation, effects, and traces                   | Ported   | [Configured-RPC simulation and anchored call fallback](FLOWS.md#single-call-preflight-and-execution)                    |
| Address book and safety checks                    | Ported   | Local attestations and [strict archives](FLOWS.md#contacts-and-archives)                                                |
| Send                                              | Replaced | [Mobile composer](FLOWS.md#send), native review, and Activity recovery                                                  |
| Yearn Earn                                        | Ported   | Read-only positions and [qualification-only actions](FLOWS.md#earn)                                                     |
| EIP-5792 wallet calls                             | Ported   | [Qualification-only non-atomic calls](FLOWS.md#wallet-call-intent-and-composition) over WalletConnect                   |
| Fee editing and replacement                       | Ported   | [Qualification-only fee controls and recovery](FLOWS.md#fees-and-transaction-replacement)                               |
| Sweep                                             | Ported   | [Android qualification flow on Ethereum and Sepolia](FLOWS.md#sweep)                                                    |
| EIP-7702 awareness and revocation                 | Ported   | [Delegation awareness and qualification-only self-revocation](FLOWS.md#eip-7702-awareness-and-self-revocation)          |
| Local EIP-1193 provider over HTTP and WebSocket   | Replaced | [WalletConnect WalletKit](FLOWS.md#walletconnect-request-path)                                                          |
| Origin permissions                                | Replaced | [Scoped session grants and guardrails](FLOWS.md#safe-methods-and-guardrails)                                            |
| Browser Companion and authenticated local clients | Excluded | Mobile excludes browser and local client integration                                                                    |
| Tray, windows, keyboard shortcuts, and updater    | Excluded | Desktop shell behavior                                                                                                  |
| Ledger and GridPlus                               | Excluded | Outside the mobile runtime                                                                                              |
| Trezor                                            | Deferred | [External signer design](TREZOR_SIGNER_DESIGN.md)                                                                       |
| Desktop profile import and sharing                | Excluded | Mobile recovery and import are independent                                                                              |
| Desktop first-run shell                           | Replaced | [Mobile onboarding and protected return](ARCHITECTURE.md#onboarding)                                                    |
| Window and navigation behavior                    | Replaced | [One-at-a-time navigation and platform actions](ARCHITECTURE.md#routes-and-presentation)                                |
| Receive address display                           | Ported   | Full-address copy and [chain-bound QR](FLOWS.md#receive)                                                                |
| Account Activity and targeted history             | Replaced | [Foreground catch-up and bounded history lookup](FLOWS.md#timeline-and-clear)                                           |
| Standalone Inspector                              | Ported   | [Read-only configured-RPC simulation and gas estimation](FLOWS.md#transaction-detail-and-inspector)                     |
| External service privacy controls                 | Ported   | [USD price and Yearn controls](FLOWS.md#external-services)                                                              |
| Recent recipients                                 | Replaced | [Local recipients from confirmed transactions, with opt-in](FLOWS.md#recipient-history)                                 |
| App lock                                          | Replaced | [Device-authenticated app cover](SAFETY.md#app-lock)                                                                    |
| Settings export                                   | Replaced | [Plaintext export of preferences only](ARCHITECTURE.md#settings-export-and-diagnostics)                                 |

Code shared with Desktop must have regression tests and be independent of platform APIs. Shared code
requires independence from Electron, desktop store singletons, Node built-ins, and desktop UI types.
