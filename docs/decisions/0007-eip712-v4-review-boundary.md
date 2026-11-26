# ADR 0007: Strict EIP-712 V4 review boundary

## Status

Android qualification only.

The Rust analysis ABI, independently gated native controllers, and durable WalletConnect intake
are implemented. Advertise and admit V4 only in the isolated Android qualification build with
its exact native capability.

See [build gates](../QUALIFICATION.md#physical-device-qualification).

## Decision

The first typed-data method is explicit `eth_signTypedData_v4`. Legacy V1 arrays and V3
compatibility remain separate future work. Desktop treats V1 as legacy outside EIP-712. V3 handles
arrays, recursion, and missing values differently.

Accept one bounded JSON string in exact `[selectedAddress, typedDataJson]` order. Reject
duplicate keys, malformed Unicode, unsafe JSON numbers, excessive depth or size, and ambiguous
object shapes before validation.

Require explicit Solidity atomic types, declared nonrecursive structures, bounded arrays,
exact field sets and booleans, bounded integers and bytes, and standard EIP-712 domain fields.
Undeclared, missing, unused, or type-coerced values fail closed.

Only after validation, derive the canonical signed tree, safe display tree, domain separator,
message hash, and digest. Escape nonprinting display characters without changing signed values.
Label requester metadata unverified. Show missing or mismatched chain and verifying-contract
domain bindings as risks.

The JavaScript digest serves regression tests. The caller-owned Rust ABI reparses the exact
bounded UTF-8 JSON bytes with the active public chain. It validates the input and emits a
versioned display-safe review, domain separator, message hash, digest, and bounded risk bits.
It accepts no JavaScript digest, normalized tree, or trusted risk verdict.

Platforms bind public signer and request provenance. Rerun Rust analysis immediately before
signing. Render only the core-derived review on Android and iOS. Require complete structured
disclosure, exact raw-byte inspection, and risk acknowledgments. Keep typed-data gates separate
from `personal_sign`.

WalletConnect reuses the durable journal and the exact signer tuple, expiry, lifecycle,
withdrawal, response, and recovered-signer checks. Accept only exact `[address, JSON string]`
parameters. Bound UTF-8 bytes before fingerprinting. Its method capability is independent from
`personal_sign` and remains false, so current namespaces cannot advertise or admit it.

## Consequences

Desktop can show undeclared message or domain fields that do not affect its digest. Its pinned
encoder coerces some values, including strings used for `bool`. Strict validation prevents
these differences between display and signed semantics on Mobile.

## Gates

- Open explicit EIP-712 WalletConnect and native capabilities only in a dedicated release
  change. Never infer them from `personal_sign` availability.
- Port Permit, Permit2, ERC-3009, and other authority recognizers. Recognition provides no
  safety assurance.
- Compile and qualify both native implementations before advertising. Exercise approval,
  rejection, expiry, restart, withdrawal, and response replay over a live relay.
