#!/usr/bin/env bash
set -euo pipefail

WREN_SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
WREN_REPO_ROOT="$(cd -- "${WREN_SCRIPT_DIR}/.." && pwd)"
WREN_PLATFORM_NAME="${1:-${PLATFORM_NAME:-}}"
WREN_ARCHS="${ARCHS:-arm64}"
WREN_CARGO_BIN="${CARGO:-cargo}"

if [[ "$(uname -s)" != "Darwin" || ! -x "$(command -v xcrun 2>/dev/null || true)" ]]; then
  echo "Wren Rust core: iOS source builds require macOS and Xcode" >&2
  exit 1
fi

if ! command -v "${WREN_CARGO_BIN}" >/dev/null 2>&1; then
  echo "Wren Rust core: cargo is unavailable" >&2
  exit 1
fi

case "${WREN_PLATFORM_NAME}" in
  iphoneos)
    WREN_TARGETS="aarch64-apple-ios"
    ;;
  iphonesimulator)
    WREN_TARGETS=""
    for architecture in ${WREN_ARCHS}; do
      case "${architecture}" in
        arm64) WREN_TARGETS+=" aarch64-apple-ios-sim" ;;
        x86_64) WREN_TARGETS+=" x86_64-apple-ios" ;;
        *)
          echo "Wren Rust core: unsupported iOS simulator architecture ${architecture}" >&2
          exit 1
          ;;
      esac
    done
    ;;
  *)
    echo "Wren Rust core: unsupported Apple platform ${WREN_PLATFORM_NAME:-<unset>}" >&2
    exit 1
    ;;
esac

for rust_target in ${WREN_TARGETS}; do
  WREN_EXPORTED_SYMBOLS=""
  env \
    CARGO_INCREMENTAL=0 \
    CARGO_TARGET_DIR="${WREN_REPO_ROOT}/target" \
    IPHONEOS_DEPLOYMENT_TARGET=16.4 \
    "${WREN_CARGO_BIN}" rustc \
      --manifest-path "${WREN_REPO_ROOT}/Cargo.toml" \
      --locked \
      --release \
      --target "${rust_target}" \
      --package wren-core-ffi \
      --lib \
      -- \
      --crate-type staticlib

  WREN_EXPORTED_SYMBOLS="$(xcrun nm -gU \
    "${WREN_REPO_ROOT}/target/${rust_target}/release/libwren_core_ffi.a")"
  for symbol in \
    _wren_core_abi_version \
    _wren_core_self_test \
    _wren_core_wipe_secret_buffer \
    _wren_personal_sign_digest \
    _wren_eip712_v3_analyze \
    _wren_eip712_v4_analyze \
    _wren_native_transfer_analyze \
    _wren_native_transfer_finalize \
    _wren_contract_call_analyze \
    _wren_contract_call_finalize \
    _wren_evm_recover_address \
    _wren_vault_generate_vault_id \
    _wren_vault_build_envelope_header \
    _wren_vault_join_envelope \
    _wren_vault_parse_envelope \
    _wren_vault_generate_mnemonic \
    _wren_vault_generate_private_key \
    _wren_vault_encode_mnemonic \
    _wren_vault_encode_private_key \
    _wren_vault_derive_evm_address \
    _wren_vault_sign_evm_digest \
    _wren_vault_export_mnemonic \
    _wren_vault_export_private_key; do
    grep -q "${symbol}" <<<"${WREN_EXPORTED_SYMBOLS}"
  done
done
