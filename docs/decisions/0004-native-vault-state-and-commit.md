# ADR 0004: Native vault state and atomic commit

## Status

Accepted.

Distribution capabilities stay closed pending implementation and device qualification.

See [build gates](../QUALIFICATION.md#physical-device-qualification).

## Decision

Each secret wallet is one independently keyed native record. The native layer owns these states.

| State                | Meaning                                                                                        |
| -------------------- | ---------------------------------------------------------------------------------------------- |
| `absent`             | Ciphertext and key are both absent.                                                            |
| `locked`             | A structurally valid ciphertext and matching key exist. No plaintext remains.                  |
| `authorizing`        | One foreground operation awaits system authentication.                                         |
| `open-for-operation` | One transient direct or native buffer serves one derive, sign, or recovery operation.          |
| `unavailable`        | Malformed ciphertext, missing or invalidated key, failed authentication, or storage I/O error. |
| `migration-pending`  | Old material stays authoritative until the replacement key and ciphertext commit.              |

Only `locked -> authorizing -> open-for-operation -> locked` can expose plaintext. Clear the
buffer on every exit. On background, cancellation, timeout, or unexpected state, return to
`locked` without deleting or replacing anything. `unavailable` describes a recoverable state.
It never triggers automatic deletion, key generation, or overwrite.

Allow only one create or open operation at a time per process. Check the authorization
handle's identity and use it once. On lifecycle lock, cancel in-flight work and invalidate
its `LAContext` on iOS. Callbacks that use decrypted data cannot return usable results
after the lock. If storage has already started, let the key and ciphertext finish
committing as a recoverable pair.

Store ciphertext in the backup-excluded application directory. Android uses owned
`AtomicFile` base, backup, and pending artifacts. iOS writes the protected, backup-excluded
`<vault-id>.vault.stage`, synchronizes and closes it, then renames it to the canonical
`.vault` file as commit. Serialize writes within the process. Use attributable filenames
for reconciliation.

For a key-policy change, create a new alias and let the platform generate a fresh nonce.
Rust constructs its AAD. Commit the ciphertext before retiring the old alias. Any
failure before commit preserves the old pair.

Create with a fresh vault ID so cleanup can target only that unadmitted record. On an
atomic-write failure, remove any new envelope before deleting its key. Delete the key
only after envelope removal succeeds. Preserve a recoverable orphan pair if necessary.

After native commit, atomically admit only public metadata to SQLite. Store vault ID,
kind, derived address, and the canonical path where applicable. A composite foreign key
binds account `vault_id` and kind to the registry row. Every read revalidates the domain
identity and registry relationship. See [SQLite migrations](../../src/adapters/sqlite/migrations.ts)
for the schema history.

Serialize explicit admitted-vault deletion through the coordinator. Remove every
atomic-file envelope artifact before the key. It is idempotent when both are absent.
Preserve the key if record removal fails.

### Reconciliation and interrupted setup

At startup, JavaScript passes only validated admitted vault IDs and kinds. Serialize native
inventory against create, open, and delete. Complete the full inventory before mutation.
Require the admitted registry for automatic orphan deletion. Remove a wrapping key only
when its ID is unadmitted and none of the platform's envelope artifacts exist.

- On Android, check `.vault`, `.vault.bak`, and `.vault.new`.
- On iOS, check the canonical `.vault` and deterministic `.vault.stage`. Canonical finals
  must be structurally valid and vault-ID-bound. Preserve partial stage files without
  advertising them as recoverable.
- On both, preserve all complete unadmitted pairs, envelope-only and interrupted-write
  artifacts, and admitted IDs.

Report only sorted public IDs for complete unadmitted pairs with readable canonical
envelopes. Preserve an Android key beside a `.new`-only artifact without reporting it as
recoverable.

Authenticate to open a reported pair. Identify the secret kind by deriving from plaintext
copies that are wiped. Return only vault ID, kind, initial public address, and canonical
path for a retry of the same SQLite admission. Never export recovery material or create a
replacement vault.

Successful reconciliation installs the admitted ID and kind snapshot atomically. Reveal
uses that snapshot. Refresh it before returning from successful SQLite admission. Future
account removal must also refresh it.

### Platform bridge

Swift and Kotlin use fixed-capacity native or direct buffers. Android JNI accepts only direct
`ByteBuffer` instances. Swift passes mutable raw storage to the C ABI. Platform AES-GCM
generates the nonce, consumes 44 bytes of Rust-constructed AAD, and returns exactly 64
ciphertext bytes and a 16-byte tag. Rust alone generates vault IDs, constructs AAD, joins,
and parses the 124-byte envelope.

Expo exposes no state transitions, buffers, aliases, ciphertext, or recovery material.

## Consequences

SQLite never stores a secret or encrypted envelope.

## Gates

The Expo launcher rejects staged native screens before parsing while its compile-time
secret gate is false. Keep secret and signing capabilities false until both implementations,
interrupted-admission recovery, and the real-device failure matrix are qualified.
