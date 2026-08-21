#!/usr/bin/env bash
set -euo pipefail

WREN_SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
WREN_REPO_ROOT="$(cd -- "${WREN_SCRIPT_DIR}/.." && pwd)"
WREN_NDK_ROOT="${1:-${ANDROID_NDK_HOME:-${ANDROID_NDK_ROOT:-}}}"
WREN_EXPECTED_NDK="27.1.12297006"
WREN_ANDROID_API="24"
WREN_CARGO_BIN="${CARGO:-cargo}"

if [[ -z "${WREN_NDK_ROOT}" || ! -d "${WREN_NDK_ROOT}" ]]; then
  echo "Wren Rust core: Android NDK directory is missing" >&2
  exit 1
fi

if ! grep -q "^Pkg.Revision = ${WREN_EXPECTED_NDK}$" "${WREN_NDK_ROOT}/source.properties"; then
  echo "Wren Rust core: expected Android NDK ${WREN_EXPECTED_NDK}" >&2
  exit 1
fi

if ! command -v "${WREN_CARGO_BIN}" >/dev/null 2>&1; then
  echo "Wren Rust core: cargo is unavailable" >&2
  exit 1
fi

case "$(uname -s)" in
  Darwin) WREN_HOST_TAG="darwin-x86_64" ;;
  Linux) WREN_HOST_TAG="linux-x86_64" ;;
  *)
    echo "Wren Rust core: Android source builds require macOS or Linux" >&2
    exit 1
    ;;
esac

WREN_TOOLCHAIN="${WREN_NDK_ROOT}/toolchains/llvm/prebuilt/${WREN_HOST_TAG}"
WREN_TOOLCHAIN_BIN="${WREN_TOOLCHAIN}/bin"
if [[ ! -x "${WREN_TOOLCHAIN_BIN}/clang" ]]; then
  echo "Wren Rust core: NDK LLVM toolchain is unavailable for ${WREN_HOST_TAG}" >&2
  exit 1
fi

build_android_target() {
  local rust_target="$1"
  local android_abi="$2"
  local clang_prefix="$3"
  local cargo_target_key="${rust_target//-/_}"
  local linker="${WREN_TOOLCHAIN_BIN}/${clang_prefix}${WREN_ANDROID_API}-clang"
  local output_dir="${WREN_REPO_ROOT}/modules/wren-vault/android/src/main/jniLibs/${android_abi}"
  local library="${WREN_REPO_ROOT}/target/${rust_target}/release/libwren_core_ffi.so"
  local exported_symbols

  if [[ ! -x "${linker}" ]]; then
    echo "Wren Rust core: missing NDK linker ${linker}" >&2
    exit 1
  fi

  env \
    CARGO_INCREMENTAL=0 \
    CARGO_TARGET_DIR="${WREN_REPO_ROOT}/target" \
    RUSTFLAGS="-C link-arg=-Wl,-z,max-page-size=16384 -C link-arg=-Wl,-z,common-page-size=16384" \
    "CARGO_TARGET_${cargo_target_key^^}_LINKER=${linker}" \
    "${WREN_CARGO_BIN}" rustc \
      --manifest-path "${WREN_REPO_ROOT}/Cargo.toml" \
      --locked \
      --release \
      --target "${rust_target}" \
      --package wren-core-ffi \
      --lib \
      -- \
      --crate-type cdylib

  mkdir -p "${output_dir}"
  install -m 0755 "${library}" "${output_dir}/libwren_core_ffi.so"

  exported_symbols="$("${WREN_TOOLCHAIN_BIN}/llvm-nm" -D --defined-only "${library}")"
  for symbol in \
    Java_io_github_jorphex_wren_vault_WrenCoreNative_abiVersion \
    Java_io_github_jorphex_wren_vault_WrenCoreNative_selfTest \
    Java_io_github_jorphex_wren_vault_WrenCoreNative_wipeSecret \
    Java_io_github_jorphex_wren_vault_WrenCoreNative_personalSignDigest \
    Java_io_github_jorphex_wren_vault_WrenCoreNative_analyzeEip712V3 \
    Java_io_github_jorphex_wren_vault_WrenCoreNative_analyzeEip712V4 \
    Java_io_github_jorphex_wren_vault_WrenCoreNative_analyzeNativeTransfer \
    Java_io_github_jorphex_wren_vault_WrenCoreNative_finalizeNativeTransfer \
    Java_io_github_jorphex_wren_vault_WrenCoreNative_analyzeContractCall \
    Java_io_github_jorphex_wren_vault_WrenCoreNative_finalizeContractCall \
    Java_io_github_jorphex_wren_vault_WrenCoreNative_recoverEvmAddress \
    Java_io_github_jorphex_wren_vault_WrenCoreNative_generateVaultId \
    Java_io_github_jorphex_wren_vault_WrenCoreNative_buildEnvelopeHeader \
    Java_io_github_jorphex_wren_vault_WrenCoreNative_joinEnvelope \
    Java_io_github_jorphex_wren_vault_WrenCoreNative_parseEnvelope \
    Java_io_github_jorphex_wren_vault_WrenCoreNative_generateMnemonic \
    Java_io_github_jorphex_wren_vault_WrenCoreNative_generatePrivateKey \
    Java_io_github_jorphex_wren_vault_WrenCoreNative_encodeMnemonic \
    Java_io_github_jorphex_wren_vault_WrenCoreNative_encodePrivateKey \
    Java_io_github_jorphex_wren_vault_WrenCoreNative_deriveEvmAddress \
    Java_io_github_jorphex_wren_vault_WrenCoreNative_signEvmDigest \
    Java_io_github_jorphex_wren_vault_WrenCoreNative_exportMnemonic \
    Java_io_github_jorphex_wren_vault_WrenCoreNative_exportPrivateKey \
    wren_core_wipe_secret_buffer \
    wren_personal_sign_digest \
    wren_eip712_v3_analyze \
    wren_eip712_v4_analyze \
    wren_native_transfer_analyze \
    wren_native_transfer_finalize \
    wren_contract_call_analyze \
    wren_contract_call_finalize \
    wren_evm_recover_address \
    wren_vault_generate_vault_id \
    wren_vault_build_envelope_header \
    wren_vault_join_envelope \
    wren_vault_parse_envelope \
    wren_vault_generate_mnemonic \
    wren_vault_generate_private_key \
    wren_vault_encode_mnemonic \
    wren_vault_encode_private_key \
    wren_vault_derive_evm_address \
    wren_vault_sign_evm_digest \
    wren_vault_export_mnemonic \
    wren_vault_export_private_key; do
    grep -q "${symbol}" <<<"${exported_symbols}"
  done
  "${WREN_TOOLCHAIN_BIN}/llvm-readelf" -lW "${library}" \
    | awk '$1 == "LOAD" { seen = 1; if ($NF != "0x4000") bad = 1 } END { exit (!seen || bad) }'
}

build_android_target "aarch64-linux-android" "arm64-v8a" "aarch64-linux-android"
build_android_target "x86_64-linux-android" "x86_64" "x86_64-linux-android"
