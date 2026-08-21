import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function read(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

describe("Web3 keystore core boundary", () => {
  it("keeps the append-only C contract and status mapping explicit", () => {
    const header = read("crates/wren-core-ffi/include/wren_core.h");
    const ffi = read("crates/wren-core-ffi/src/lib.rs");

    assert.match(header, /WREN_MAX_WEB3_KEYSTORE_LENGTH 65536U/);
    assert.match(header, /WREN_MAX_WEB3_KEYSTORE_PASSWORD_LENGTH 1024U/);
    assert.match(
      header,
      /WREN_CORE_STATUS_WEB3_KEYSTORE_MALFORMED = 122,[\s\S]*WREN_CORE_STATUS_WEB3_KEYSTORE_RESOURCE_LIMIT = 123,[\s\S]*WREN_CORE_STATUS_WEB3_KEYSTORE_UNSUPPORTED = 124,[\s\S]*WREN_CORE_STATUS_WEB3_KEYSTORE_AUTHENTICATION_FAILED = 125/,
    );
    assert.match(
      header,
      /int32_t wren_vault_import_web3_keystore_v3\([\s\S]*uint8_t \*keystore_json,[\s\S]*uint8_t \*password,[\s\S]*uint8_t \*plaintext_out,[\s\S]*uint8_t \*address_out/,
    );
    assert.match(ffi, /pub const ABI_VERSION: u32 = 1;/);
    assert.match(
      ffi,
      /Web3KeystoreMalformed = 122,[\s\S]*Web3KeystoreResourceLimit = 123,[\s\S]*Web3KeystoreUnsupported = 124,[\s\S]*Web3KeystoreAuthenticationFailed = 125/,
    );
  });

  it("guards both mutable inputs and zeroes both outputs", () => {
    const ffi = read("crates/wren-core-ffi/src/lib.rs");
    const start = ffi.indexOf(
      'pub unsafe extern "C" fn wren_vault_import_web3_keystore_v3',
    );
    const end = ffi.indexOf("/// Parse a UTF-8 BIP-39 phrase", start);
    assert.ok(start >= 0 && end > start);
    const implementation = ffi.slice(start, end);

    assert.match(
      implementation,
      /let _keystore_guard = WipeOnDrop::new\(keystore_json, keystore_json_length\)/,
    );
    assert.match(
      implementation,
      /let _password_guard = WipeOnDrop::new\(password, password_length\)/,
    );
    assert.match(
      implementation,
      /zero_output\(plaintext_out, plaintext_out_length\)/,
    );
    assert.match(
      implementation,
      /zero_output\(address_out, address_out_length\)/,
    );
    assert.match(implementation, /ranges_are_pairwise_disjoint/);
    assert.match(
      implementation,
      /import_web3_keystore_v3\(keystore, password\)/,
    );
  });

  it("keeps the Android adapter direct-buffer-only without activating native UI", () => {
    const ffi = read("crates/wren-core-ffi/src/lib.rs");
    const start = ffi.indexOf(
      "Java_io_github_jorphex_wren_vault_WrenCoreNative_importWeb3KeystoreV3",
    );
    const end = ffi.indexOf(
      "/// Direct-buffer JNI adapter for [`wren_vault_encode_mnemonic`]",
      start,
    );
    assert.ok(start >= 0 && end > start);
    const adapter = ffi.slice(start, end);

    for (const buffer of [
      "keystore_json",
      "password",
      "plaintext_out",
      "address_out",
    ]) {
      assert.match(adapter, new RegExp(`${buffer}: JByteBuffer`));
      assert.match(
        adapter,
        new RegExp(`direct_buffer_parts\\(environment, &${buffer}\\)`),
      );
    }
    assert.doesNotMatch(adapter, /String|ByteArray/);
    assert.match(adapter, /wren_vault_import_web3_keystore_v3\(/);

    const smoke = read("crates/wren-core-ffi/tests/abi_smoke.c");
    assert.match(smoke, /wren_vault_import_web3_keystore_v3\(/);
    assert.match(smoke, /WREN_CORE_STATUS_WEB3_KEYSTORE_MALFORMED/);
  });
});
