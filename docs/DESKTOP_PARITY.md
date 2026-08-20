# Desktop parity map

This map defines behavior to preserve without coupling mobile to desktop implementation details.

| Wren 0.1.0 area                                   | Mobile treatment                                                                                    |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Seed and private-key signers                      | Preserve behavior behind a new native vault; do not port Node workers                               |
| Watch-only accounts                               | Preserve and implement first                                                                        |
| Account, chain, custom RPC, balances, tokens      | Port domain rules; replace persistence and network orchestration                                    |
| Transaction and signature review                  | Preserve validation, limits, risks, and exact-payload invariants; rewrite UI                        |
| Simulation, effects, tracing evidence             | Port bounded parsers and configured-RPC policy                                                      |
| Address book and address-safety checks            | Port pure validation and application behavior                                                       |
| Send                                              | Rebuild as a native screen over ported transaction preparation rules                                |
| Yearn Earn                                        | Production read-only catalog/positions; omit every workflow/action authority                        |
| EIP-5792 wallet calls                             | Route supported non-atomic calls through WalletConnect with existing safety rules                   |
| EIP-7702 awareness/revocation                     | Preserve applicable software-account review and monitoring behavior                                 |
| Local EIP-1193 HTTP/WebSocket provider            | Replace with WalletConnect WalletKit                                                                |
| Origin permissions                                | Translate to session/account/chain/method grants; do not reuse desktop origin IDs                   |
| Browser Companion and authenticated local clients | Exclude                                                                                             |
| Tray, windows, keyboard shortcuts, updater        | Exclude                                                                                             |
| Ledger, Trezor, GridPlus                          | Exclude from runtime; document a future Trezor-first external-signer boundary                       |
| Desktop profile import/share                      | Exclude; mobile recovery/import is independent                                                      |
| Desktop first-run shell                           | Replace with durable mobile onboarding and protected returning routes                               |
| Desktop window/navigation behavior                | Replace with a global mobile single-flight route and platform-action fence                          |
| Receive address presentation                      | Full address copy plus an exact address-and-chain EIP-681 QR/share URI                              |
| Activity and transaction inspector                | Bounded local-operation drill-in; exclude arbitrary input, simulation, deployment, and verification |

Code is copied or extracted only when it is platform-free, has meaningful regression tests, and can
be made independent of Electron, desktop store singletons, Node built-ins, and desktop UI types.
