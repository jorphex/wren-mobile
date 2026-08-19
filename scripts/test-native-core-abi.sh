#!/usr/bin/env bash
set -euo pipefail

WREN_SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
WREN_REPO_ROOT="$(cd -- "${WREN_SCRIPT_DIR}/.." && pwd)"
WREN_CARGO_BIN="${CARGO:-cargo}"
WREN_CC_BIN="${CC:-cc}"
WREN_ABI_TMP="$(mktemp -d)"

cleanup() {
  rm -rf -- "${WREN_ABI_TMP}"
}
trap cleanup EXIT

"${WREN_CARGO_BIN}" rustc \
  --manifest-path "${WREN_REPO_ROOT}/Cargo.toml" \
  --locked \
  --release \
  --package wren-core-ffi \
  --lib \
  -- \
  --crate-type staticlib

"${WREN_CC_BIN}" \
  -std=c11 \
  -Wall \
  -Wextra \
  -Werror \
  -I"${WREN_REPO_ROOT}/crates/wren-core-ffi/include" \
  "${WREN_REPO_ROOT}/crates/wren-core-ffi/tests/abi_smoke.c" \
  "${WREN_REPO_ROOT}/target/release/libwren_core_ffi.a" \
  -ldl \
  -lpthread \
  -lm \
  -o "${WREN_ABI_TMP}/wren-core-abi-smoke"

"${WREN_ABI_TMP}/wren-core-abi-smoke"
