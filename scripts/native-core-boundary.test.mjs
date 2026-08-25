import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { describe, it } from "node:test";

function read(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

describe("native core boundary", () => {
  it("keeps the CocoaPods header identical to the Rust ABI header", () => {
    assert.equal(
      read("modules/wren-vault/ios/WrenCore.h"),
      read("crates/wren-core-ffi/include/wren_core.h"),
    );
  });

  it("keeps the complete secret ABI and ownership contract in the checked-in header", () => {
    const header = read("crates/wren-core-ffi/include/wren_core.h");
    for (const symbol of [
      "wren_core_wipe_secret_buffer",
      "wren_personal_sign_digest",
      "wren_eip712_v3_analyze",
      "wren_eip712_v4_analyze",
      "wren_native_transfer_analyze",
      "wren_native_transfer_finalize",
      "wren_contract_call_analyze",
      "wren_contract_call_finalize",
      "wren_erc20_transfer_analyze",
      "wren_erc20_transfer_finalize",
      "wren_evm_recover_address",
      "wren_vault_generate_vault_id",
      "wren_vault_build_envelope_header",
      "wren_vault_join_envelope",
      "wren_vault_parse_envelope",
      "wren_vault_generate_mnemonic",
      "wren_vault_generate_private_key",
      "wren_vault_encode_mnemonic",
      "wren_vault_encode_private_key",
      "wren_vault_derive_evm_address",
      "wren_vault_sign_evm_digest",
      "wren_vault_export_mnemonic",
      "wren_vault_export_private_key",
    ]) {
      assert.match(header, new RegExp(`int32_t ${symbol}\\(`));
    }
    assert.match(header, /Mutable secret inputs are wiped/);
    assert.match(header, /must not overlap/);
    assert.match(header, /WREN_MAX_PERSONAL_SIGN_MESSAGE_LENGTH 8192U/);
    assert.match(header, /WREN_MAX_EIP712_V3_PAYLOAD_LENGTH 32768U/);
    assert.match(header, /WREN_MAX_EIP712_V3_REVIEW_LENGTH 262144U/);
    assert.match(header, /WREN_EIP712_V3_ANALYSIS_LENGTH 132U/);
    assert.match(header, /WREN_MAX_EIP712_V4_PAYLOAD_LENGTH 32768U/);
    assert.match(header, /WREN_MAX_EIP712_V4_REVIEW_LENGTH 262144U/);
    assert.match(header, /WREN_EIP712_V4_ANALYSIS_LENGTH 100U/);
    assert.match(header, /WREN_NATIVE_TRANSFER_ANALYSIS_LENGTH 248U/);
    assert.match(header, /WREN_MAX_NATIVE_TRANSFER_UNSIGNED_LENGTH 1024U/);
    assert.match(header, /WREN_MAX_NATIVE_TRANSFER_SIGNED_LENGTH 1024U/);
    assert.match(header, /WREN_CONTRACT_CALL_ANALYSIS_LENGTH 1116U/);
    assert.match(header, /WREN_ERC20_TRANSFER_ANALYSIS_LENGTH 344U/);
    assert.match(header, /WREN_ERC20_TRANSFER_ADMISSION_LENGTH 169U/);
    assert.match(header, /WREN_MAX_CONTRACT_CALL_DATA_LENGTH 768U/);
    assert.match(header, /WREN_MAX_CONTRACT_CALL_CODE_LENGTH 24576U/);
    assert.match(header, /WREN_MAX_CONTRACT_CALL_UNSIGNED_LENGTH 1024U/);
    assert.match(header, /WREN_MAX_CONTRACT_CALL_SIGNED_LENGTH 1024U/);
    assert.match(header, /WREN_CORE_STATUS_INVALID_SIGNATURE = 12/);
    assert.match(header, /WREN_CORE_STATUS_EIP712_INVALID_MESSAGE = 22/);
    assert.match(
      header,
      /WREN_CORE_STATUS_NATIVE_TRANSFER_NONEMPTY_ACCESS_LIST = 36/,
    );
    assert.match(
      header,
      /WREN_CORE_STATUS_CONTRACT_CALL_INPUT_TOO_LONG = 37[\s\S]*WREN_CORE_STATUS_CONTRACT_CALL_REVIEW_MISMATCH = 54/,
    );
    assert.match(
      header,
      /WREN_CORE_STATUS_ERC20_TRANSFER_INVALID_ADMISSION = 55[\s\S]*WREN_CORE_STATUS_ERC20_TRANSFER_SIGNER_MISMATCH = 71/,
    );
    assert.match(
      header,
      /domain separator \[0,32\)[\s\S]*review schema version two at 96[\s\S]*generic risk flags at 97/,
    );
    assert.match(header, /r \|\| s \|\| yParity/);
    assert.match(
      header,
      /chain ID \[0,32\)[\s\S]*destination \[192,212\)[\s\S]*schema version[\s\S]*244/,
    );
    assert.match(
      header,
      /calldata keccak \[212,244\)[\s\S]*review commitment \[308,340\)[\s\S]*big-endian uint32 \[340,344\)[\s\S]*zero padding[\s\S]*\[348,1116\)/,
    );
    assert.match(
      header,
      /token-provenance fingerprint\(32\)[\s\S]*decimals\(1\)[\s\S]*preflight\/review fingerprint\(32\)[\s\S]*Analysis is exactly 344 bytes/,
    );
    assert.match(header, /WREN_CORE_STATUS_PANIC = 255/);
  });

  it("keeps source-build scripts executable and target-complete", () => {
    for (const path of [
      "scripts/build-rust-core-android.sh",
      "scripts/build-rust-core-ios.sh",
      "scripts/test-native-core-abi.sh",
    ]) {
      const mode = statSync(new URL(`../${path}`, import.meta.url)).mode;
      assert.notEqual(mode & 0o100, 0, `${path} must be executable`);
    }

    const toolchain = read("rust-toolchain.toml");
    for (const target of [
      "aarch64-apple-ios",
      "aarch64-apple-ios-sim",
      "x86_64-apple-ios",
      "aarch64-linux-android",
      "x86_64-linux-android",
    ]) {
      assert.match(toolchain, new RegExp(`"${target}"`));
    }
  });

  it("keeps both platform adapters fail-closed behind ABI v1", () => {
    const swift = read("modules/wren-vault/ios/WrenVaultModule.swift");
    const kotlin = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/WrenVaultModule.kt",
    );
    const status = read("src/adapters/nativeVault/status.ts");
    const capabilities = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidBuildCapabilities.kt",
    );

    for (const source of [swift, kotlin, status]) {
      assert.match(source, /coreAbiVersion/);
      assert.match(source, /coreSelfTestPassed/);
    }
    assert.match(swift, /"canStoreSecrets": false/);
    assert.match(swift, /"canSignPersonalMessage": false/);
    assert.match(swift, /"canSignEip712V4": false/);
    assert.match(swift, /"canSignNativeTransfer": false/);
    assert.match(swift, /"canSignContractCall": false/);
    assert.match(swift, /"canTransferErc20": false/);
    assert.match(status, /status\.qualificationBuild === false/);
    assert.match(capabilities, /DISTRIBUTION_SECRET_FLOWS_ENABLED = false/);
    assert.match(capabilities, /DISTRIBUTION_PERSONAL_SIGNING_ENABLED = false/);
  });

  it("keeps the complete iOS ERC-20 source path behind its literal distribution gate", () => {
    const module = read("modules/wren-vault/ios/WrenVaultModule.swift");
    const flow = read("modules/wren-vault/ios/IOSErc20Transfer.swift");
    const coordinator = read(
      "modules/wren-vault/ios/IOSVaultCoordinator.swift",
    );
    assert.match(flow, /static let enabled = false/);
    assert.match(
      module,
      /guard !IOSErc20TransferLaunchGate\.rejectsBeforeParse/,
    );
    assert.match(module, /IOSErc20TransferRequestParser\.parse\(request\)/);
    assert.match(module, /erc20TransferAdmissionIsCurrent/);
    assert.match(module, /IOSErc20TransferFlowController/);
    assert.match(flow, /UIApplication\.didEnterBackgroundNotification/);
    assert.match(flow, /UIScreen\.capturedDidChangeNotification/);
    assert.match(flow, /Review the transfer before signing/);
    assert.doesNotMatch(flow, /Acknowledge every warning before signing/);
    assert.match(coordinator, /func erc20TransferSign\(/);
    assert.match(coordinator, /IOSVaultSecretOperations\.signEvmDigestNative/);
    assert.match(coordinator, /IOSErc20TransferCoreBridge\.finalize/);
  });

  it("keeps the complete Android JNI internal and direct-buffer-only", () => {
    const kotlin = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/WrenCoreNative.kt",
    );
    assert.match(kotlin, /internal object WrenCoreNative/);
    assert.match(kotlin, /personalSignDigest\([\s\S]*messageLength: Int/);
    assert.match(
      kotlin,
      /analyzeEip712V3\([\s\S]*typedDataJsonLength: Int[\s\S]*activeChainIdLength: Int[\s\S]*reviewOut: ByteBuffer[\s\S]*analysisOut: ByteBuffer/,
    );
    assert.match(
      kotlin,
      /analyzeEip712V4\([\s\S]*typedDataJsonLength: Int[\s\S]*activeChainIdLength: Int[\s\S]*reviewOut: ByteBuffer[\s\S]*analysisOut: ByteBuffer/,
    );
    assert.match(kotlin, /recoverEvmAddress\([\s\S]*signature: ByteBuffer/);
    assert.match(
      kotlin,
      /analyzeNativeTransfer\([\s\S]*unsignedTransactionLength: Int[\s\S]*analysisOut: ByteBuffer/,
    );
    assert.match(
      kotlin,
      /finalizeNativeTransfer\([\s\S]*signature: ByteBuffer[\s\S]*rawTransactionOut: ByteBuffer[\s\S]*transactionHashOut: ByteBuffer[\s\S]*recoveredSignerOut: ByteBuffer/,
    );
    assert.match(
      kotlin,
      /analyzeContractCall\([\s\S]*unsignedTransactionLength: Int[\s\S]*senderCodeLength: Int[\s\S]*targetCodeLength: Int[\s\S]*analysisOut: ByteBuffer/,
    );
    assert.match(
      kotlin,
      /finalizeContractCall\([\s\S]*reviewedCommitment: ByteBuffer[\s\S]*signature: ByteBuffer[\s\S]*rawTransactionOut: ByteBuffer[\s\S]*transactionHashOut: ByteBuffer[\s\S]*recoveredSignerOut: ByteBuffer/,
    );
    assert.match(kotlin, /generateVaultId\(vaultIdOut: ByteBuffer\)/);
    assert.match(kotlin, /buildEnvelopeHeader\([\s\S]*nonce: ByteBuffer/);
    assert.match(kotlin, /joinEnvelope\([\s\S]*aad: ByteBuffer/);
    assert.match(kotlin, /parseEnvelope\([\s\S]*envelope: ByteBuffer/);
    for (const operation of [
      "generateMnemonic",
      "generatePrivateKey",
      "encodeMnemonic",
      "encodePrivateKey",
      "deriveEvmAddress",
      "signEvmDigest",
      "exportMnemonic",
      "exportPrivateKey",
      "personalSignDigest",
      "analyzeEip712V3",
      "analyzeEip712V4",
      "analyzeNativeTransfer",
      "finalizeNativeTransfer",
      "analyzeEip7702Revoke",
      "finalizeEip7702Revoke",
      "eip7702RevokeOuterDigest",
      "analyzeContractCall",
      "finalizeContractCall",
      "recoverEvmAddress",
    ]) {
      assert.match(kotlin, new RegExp(`external fun ${operation}\\(`));
    }
    assert.doesNotMatch(kotlin, /ByteArray|String/);
    assert.match(kotlin, /pathLength: Int/);

    const androidBuild = read("scripts/build-rust-core-android.sh");
    for (const symbol of [
      "generateMnemonic",
      "generatePrivateKey",
      "encodeMnemonic",
      "encodePrivateKey",
      "deriveEvmAddress",
      "signEvmDigest",
      "exportMnemonic",
      "exportPrivateKey",
      "personalSignDigest",
      "analyzeEip712V3",
      "analyzeEip712V4",
      "analyzeNativeTransfer",
      "finalizeNativeTransfer",
      "analyzeContractCall",
      "finalizeContractCall",
    ]) {
      assert.match(androidBuild, new RegExp(`WrenCoreNative_${symbol}`));
    }

    const ffi = read("crates/wren-core-ffi/src/lib.rs");
    assert.match(ffi, /pub const ABI_VERSION: u32 = 1;/);
    assert.match(ffi, /const EIP712_V4_REVIEW_SCHEMA_VERSION: u8 = 2;/);
    assert.match(ffi, /output\[96\] = EIP712_V4_REVIEW_SCHEMA_VERSION;/);
    assert.doesNotMatch(ffi, /output\[96\] = 1;/);
    const finalizeStart = ffi.indexOf(
      'pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_finalizeNativeTransfer',
    );
    const finalizeEnd = ffi.indexOf(
      "/// Direct-buffer JNI adapter for the dedicated EIP-7702 revocation analyzer.",
      finalizeStart,
    );
    assert.ok(finalizeStart >= 0 && finalizeEnd > finalizeStart);
    const finalizeJni = ffi.slice(finalizeStart, finalizeEnd);
    for (const output of ["raw", "hash", "signer"]) {
      assert.match(
        finalizeJni,
        new RegExp(`let ${output} = direct_buffer_parts`),
      );
      assert.match(finalizeJni, new RegExp(`let mut ${output}_guard`));
      assert.match(finalizeJni, new RegExp(`${output}_guard\\.as_mut\\(\\)`));
    }
    assert.doesNotMatch(finalizeJni, /direct_buffer_parts\([^;]+\)\?/s);
    assert.match(
      finalizeJni,
      /return Ok\(pack_jni_status_and_length\([\s\S]*WrenCoreStatus::InvalidArgument as i32,[\s\S]*0,/,
    );

    const eip7702FinalizeStart = ffi.indexOf(
      'pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_finalizeEip7702Revoke',
    );
    const eip7702FinalizeEnd = ffi.indexOf(
      'pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_eip7702RevokeOuterDigest',
      eip7702FinalizeStart,
    );
    assert.ok(
      eip7702FinalizeStart >= 0 && eip7702FinalizeEnd > eip7702FinalizeStart,
    );
    const eip7702Finalize = ffi.slice(eip7702FinalizeStart, eip7702FinalizeEnd);
    for (const output of ["raw", "hash", "signer", "recovered_authorization"]) {
      assert.match(eip7702Finalize, new RegExp(`let mut ${output}_guard`));
      assert.match(
        eip7702Finalize,
        new RegExp(`${output}_guard\\.as_mut\\(\\)`),
      );
    }

    const contractAnalyzeStart = ffi.indexOf(
      'pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_analyzeContractCall',
    );
    const contractFinalizeStart = ffi.indexOf(
      'pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_finalizeContractCall',
      contractAnalyzeStart,
    );
    const contractJniEnd = ffi.indexOf(
      "/// Direct-buffer JNI adapter for [`wren_evm_recover_address`]",
      contractFinalizeStart,
    );
    assert.ok(
      contractAnalyzeStart >= 0 &&
        contractFinalizeStart > contractAnalyzeStart &&
        contractJniEnd > contractFinalizeStart,
    );
    const contractAnalyzeJni = ffi.slice(
      contractAnalyzeStart,
      contractFinalizeStart,
    );
    const outputLookupText =
      "direct_buffer_parts(environment, &analysis_out)?;";
    const outputLookup = contractAnalyzeJni.indexOf(outputLookupText);
    const outputGuard = contractAnalyzeJni.indexOf("let mut output_guard");
    const firstInputLookup = contractAnalyzeJni.indexOf(
      "let unsigned = direct_buffer_prefix",
    );
    const outputGuardDisarm = contractAnalyzeJni.indexOf(
      "if let Some(guard) = output_guard.as_mut()",
    );
    const successfulReturn = contractAnalyzeJni.indexOf("Ok(status)");
    assert.ok(
      outputLookup >= 0 &&
        outputGuard > outputLookup &&
        firstInputLookup > outputGuard &&
        outputGuardDisarm > firstInputLookup &&
        successfulReturn > outputGuardDisarm,
    );
    assert.doesNotMatch(
      contractAnalyzeJni.slice(
        outputLookup + outputLookupText.length,
        outputGuard,
      ),
      /direct_buffer|return|\?/,
    );
    assert.match(
      contractAnalyzeJni,
      /let mut output_guard = match validate_exact_mutable\([\s\S]*CONTRACT_CALL_ANALYSIS_LENGTH,[\s\S]*Some\(unsafe \{ zero_output\(output_pointer, output_length\) \}\)[\s\S]*if let Some\(guard\) = output_guard\.as_mut\(\) \{[\s\S]*guard\.disarm\(\);[\s\S]*Ok\(status\)/,
    );
    for (const input of [
      "unsigned_transaction",
      "sender_code",
      "target_code",
    ]) {
      assert.match(
        contractAnalyzeJni,
        new RegExp(`direct_buffer_prefix\\([\\s\\S]*&${input}`),
      );
    }
    assert.match(contractAnalyzeJni, /wren_contract_call_analyze\(/);
    const contractFinalizeJni = ffi.slice(
      contractFinalizeStart,
      contractJniEnd,
    );
    for (const output of ["raw", "hash", "signer"]) {
      assert.match(
        contractFinalizeJni,
        new RegExp(`let ${output} = direct_buffer_parts`),
      );
      assert.match(contractFinalizeJni, new RegExp(`let mut ${output}_guard`));
      assert.match(
        contractFinalizeJni,
        new RegExp(`${output}_guard\\.as_mut\\(\\)`),
      );
    }
    for (const input of [
      "unsigned_transaction",
      "sender_code",
      "target_code",
    ]) {
      assert.match(
        contractFinalizeJni,
        new RegExp(`direct_buffer_prefix\\([\\s\\S]*&${input}`),
      );
    }
    assert.match(
      contractFinalizeJni,
      /direct_buffer_parts\(environment, &reviewed_commitment\)/,
    );
    assert.match(
      contractFinalizeJni,
      /direct_buffer_parts\(environment, &signature\)/,
    );
    assert.match(contractFinalizeJni, /wren_contract_call_finalize\(/);
    assert.match(
      contractFinalizeJni,
      /return Ok\(pack_jni_status_and_length\([\s\S]*WrenCoreStatus::InvalidArgument as i32,[\s\S]*0,/,
    );

    const iosBuild = read("scripts/build-rust-core-ios.sh");
    assert.match(iosBuild, /_wren_personal_sign_digest/);
    assert.match(iosBuild, /_wren_eip712_v4_analyze/);
    assert.match(iosBuild, /_wren_native_transfer_analyze/);
    assert.match(iosBuild, /_wren_native_transfer_finalize/);
    assert.match(iosBuild, /_wren_contract_call_analyze/);
    assert.match(iosBuild, /_wren_contract_call_finalize/);
    assert.match(iosBuild, /_wren_evm_recover_address/);

    for (const module of [
      read(
        "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/WrenVaultModule.kt",
      ),
      read("modules/wren-vault/ios/WrenVaultModule.swift"),
    ]) {
      assert.doesNotMatch(module, /analyzeEip712V4|wren_eip712_v4_analyze/);
      assert.doesNotMatch(
        module,
        /analyzeNativeTransfer|finalizeNativeTransfer|wren_native_transfer_/,
      );
      assert.doesNotMatch(
        module,
        /analyzeContractCall|finalizeContractCall|wren_contract_call_/,
      );
    }
  });

  it("keeps Android secret operations exact-capacity, one-shot, and outside Expo", () => {
    const operations = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidVaultSecretOperations.kt",
    );
    const coordinator = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidVaultCoordinator.kt",
    );
    const module = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/WrenVaultModule.kt",
    );
    assert.match(operations, /internal object AndroidVaultSecretOperations/);
    assert.match(operations, /class AndroidNativeSecret[\s\S]*AutoCloseable/);
    assert.match(operations, /finally \{[\s\S]*wipeNativeSecret\(phrase\)/);
    assert.match(operations, /finally \{[\s\S]*wipeNativeSecret\(privateKey\)/);
    assert.match(operations, /packed ushr 32/);
    assert.match(operations, /packed and 0xffff_ffffL/);
    assert.match(operations, /path\.nativeEmptySentinel\(\)/);
    assert.match(
      operations,
      /if \(capacity\(\) == 0\) ByteBuffer\.allocateDirect\(1\)/,
    );
    assert.doesNotMatch(operations, /ByteArray|String/);
    assert.match(coordinator, /private fun <T> finishOpen\(/);
    assert.match(coordinator, /decryption\.plaintext\.consume\(consume\)/);
    assert.match(coordinator, /fun finishDeriveEvmAddress\(/);
    assert.match(coordinator, /fun finishSignEvmDigest\(/);
    assert.match(coordinator, /fun finishExportMnemonic\(/);
    assert.match(coordinator, /fun finishExportPrivateKey\(/);
    assert.match(coordinator, /discard\(value\)/);
    assert.match(coordinator, /secret\.close\(\)/);
    assert.doesNotMatch(
      module,
      /generateMnemonic|encodeMnemonic|encodePrivateKey|deriveEvmAddress|signEvmDigest|exportMnemonic|exportPrivateKey/,
    );
  });

  it("keeps Android encrypted records atomic and outside backup", () => {
    const store = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidVaultEnvelopeStore.kt",
    );
    assert.match(store, /context\.noBackupFilesDir/);
    assert.match(store, /AtomicFile\(file\)/);
    assert.match(store, /finishWrite\(output\)/);
    assert.match(store, /failWrite/);
    assert.match(store, /ByteBuffer\.allocateDirect\(ENVELOPE_LENGTH\)/);
    assert.match(store, /channel\.size\(\) != ENVELOPE_LENGTH/);
    assert.match(store, /WrenCoreNative\.parseEnvelope/);
    assert.match(store, /matchesVaultId\(vaultId\)/g);
    assert.match(store, /fun delete\(vaultId: String\)/);
    assert.match(store, /File\(file\.path \+ "\.new"\)/);
    assert.match(
      store,
      /file\.exists\(\) \|\| backup\.exists\(\) \|\| pending\.exists\(\)/,
    );
    assert.match(store, /fun inventory\(\): VaultEnvelopeInventory/);
    assert.match(
      store,
      /Regex\("\(\[0-9a-f\]\{32\}\)\\\\\.vault\(\?:\\\\\.bak\|\\\\\.new\)\?"\)/,
    );
    assert.doesNotMatch(store, /readFully|ByteArray/);
  });

  it("keeps Android Keystore encryption randomized, authenticated, and direct-buffer-only", () => {
    const crypto = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidVaultCryptography.kt",
    );
    assert.match(crypto, /Build\.VERSION\.SDK_INT < Build\.VERSION_CODES\.R/);
    assert.match(crypto, /isDeviceSecure/);
    assert.match(crypto, /setKeySize\(256\)/);
    assert.match(crypto, /setBlockModes\(KeyProperties\.BLOCK_MODE_GCM\)/);
    assert.match(crypto, /setRandomizedEncryptionRequired\(true\)/);
    assert.match(
      crypto,
      /setUserAuthenticationParameters\([\s\S]*AUTH_BIOMETRIC_STRONG[\s\S]*AUTH_DEVICE_CREDENTIAL/,
    );
    assert.match(crypto, /cipher\.init\(Cipher\.ENCRYPT_MODE, key\)/);
    assert.doesNotMatch(crypto, /cipher\.init\(Cipher\.ENCRYPT_MODE, key,/);
    assert.match(crypto, /val nonceBytes = cipher\.iv/);
    assert.match(crypto, /WrenCoreNative\.buildEnvelopeHeader/);
    assert.match(
      crypto,
      /doFinal\(plaintext\.duplicate\(\)\.fullView\(\), ciphertextAndTag\)/,
    );
    assert.match(crypto, /finally \{[\s\S]*wipeDirectBuffer\(plaintext\)/);
    assert.match(crypto, /class AndroidVaultPlaintext[\s\S]*AutoCloseable/);
  });

  it("keeps Android vault commits serialized, cancellable, and internal", () => {
    const coordinator = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidVaultCoordinator.kt",
    );
    const module = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/WrenVaultModule.kt",
    );
    assert.match(coordinator, /private var state: State = State\.Idle/);
    assert.match(coordinator, /current\.operation === operation/);
    assert.match(coordinator, /state = State\.Persisting\(operation\)/);
    assert.match(
      coordinator,
      /store\.write\(operation\.vaultId, encryption\.envelope\)/,
    );
    assert.match(coordinator, /operation\.cancelled\.get\(\)/);
    assert.match(coordinator, /fun deleteVault\(vaultId: String\)/);
    assert.match(
      coordinator,
      /store\.delete\(vaultId\)[\s\S]*AndroidVaultCryptography\.deleteKey\(vaultId\)/,
    );
    assert.match(
      coordinator,
      /fun reconcileInventory\(admittedVaultIds: Set<String>\)/,
    );
    assert.match(coordinator, /val keyOnlyIds = keyIds - artifactIds/);
    assert.match(coordinator, /val keyOnlyToDelete = keyOnlyIds - admitted/);
    assert.match(coordinator, /for \(vaultId in keyOnlyToDelete\.sorted\(\)\)/);
    assert.match(coordinator, /is State\.Reconciling/);
    assert.match(coordinator, /plaintext\.consume\(consume\)/);
    assert.match(
      module,
      /OnActivityEntersBackground[\s\S]*coordinator\?\.lock\(\)/,
    );
    assert.match(module, /AsyncFunction\("reconcileAsync"\)/);
    assert.doesNotMatch(
      module,
      /beginCreate|beginOpen|finishCreate|finishOpen/,
    );
  });

  it("keeps Android native secret flows public-only and release-gated", () => {
    const flow = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidSecretFlow.kt",
    );
    const signingUi = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidWrenSigningUi.kt",
    );
    const keystoreAuthentication = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidKeystoreAuthentication.kt",
    );
    const module = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/WrenVaultModule.kt",
    );
    const coordinator = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidVaultCoordinator.kt",
    );
    const manifest = read(
      "modules/wren-vault/android/src/main/AndroidManifest.xml",
    );
    const admission = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidVaultAdmissionPolicy.kt",
    );
    const capabilities = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidBuildCapabilities.kt",
    );
    assert.match(
      capabilities,
      /const val DISTRIBUTION_SECRET_FLOWS_ENABLED = false/,
    );
    assert.match(module, /AsyncFunction\("presentSecretFlowAsync"\)/);
    assert.ok(
      module.indexOf(
        "!isKeystoreImport && !AndroidBuildCapabilities.secretFlowsEnabled",
      ) < module.indexOf("AndroidSecretFlowRequestParser.parse(request)"),
    );
    assert.match(flow, /value\.keys == setOf\("kind", "wordCount"\)/);
    assert.match(flow, /value\.keys == setOf\("kind"\)/);
    assert.match(flow, /"recoverInterrupted"/);
    assert.match(flow, /number != number\.toInt\(\)\.toDouble\(\)/);
    assert.match(flow, /WindowManager\.LayoutParams\.FLAG_SECURE/);
    assert.match(
      flow,
      /AndroidKeystoreAuthentication\.acceptsCrypto\(cipher, result\)/,
    );
    assert.match(keystoreAuthentication, /returnedCipher === expectedCipher/);
    assert.match(flow, /IME_FLAG_NO_PERSONALIZED_LEARNING/);
    assert.match(flow, /setOnEditorActionListener/);
    assert.match(flow, /isSaveEnabled = false/);
    assert.match(flow, /ScrollView/);
    assert.match(flow, /AndroidWrenSigningUi\.styleDialog/);
    assert.match(flow, /AndroidWrenSigningUi\.configureFullScreen/);
    assert.match(signingUi, /WrenSecureDialogAnimation/u);
    assert.match(flow, /onUserCancellation/);
    assert.match(flow, /pendingSecretInput\?\.let\(::wipeNativeSecret\)/);
    assert.match(flow, /ColorStateList/);
    assert.match(flow, /DISABLED_BACKGROUND/);
    assert.match(flow, /Could not verify backup/);
    assert.match(flow, /Your wallet is unchanged/);
    assert.match(flow, /ACCESSIBLE_RECOVERY_TIMEOUT_MILLIS = 120_000L/);
    assert.match(flow, /This screen will close in 30 seconds/);
    assert.match(flow, /AndroidSeedChildDerivationPublicAddress\.checksummed/);
    assert.match(flow, /CONCEALED_PRIVATE_KEY/);
    assert.match(flow, /button\(activity, "Show"/);
    assert.match(flow, /revealButton\.text = "Hide"/);
    assert.match(
      flow,
      /val copyButton = button\(activity, "Copy", \{[\s\S]*copyPrivateKeyToClipboard\(generated\.displayHex\(\)\)/,
    );
    assert.match(
      flow,
      /private fun showGeneratedPrivateKeyVerification\(\)[\s\S]*written or copied backup[\s\S]*allowPaste = true/,
    );
    assert.match(
      flow,
      /private fun clearOwnedPrivateKeyClipboard\(\)[\s\S]*AndroidPrivateKeyClipboardOwner\.requestClear\(label\)/,
    );
    assert.match(flow, /SOFT_INPUT_ADJUST_RESIZE/);
    assert.match(
      flow,
      /generated\.matches\(candidate\)[\s\S]*clearOwnedPrivateKeyClipboard\(\)[\s\S]*authenticateCreate\("Authorize private-key creation"/,
    );
    assert.match(
      flow,
      /Authentication ended\. Nothing changed\. You can try again\./,
    );
    assert.match(manifest, /android\.permission\.DETECT_SCREEN_CAPTURE/);
    assert.match(module, /recoverableVaultIds/);
    assert.match(module, /parsed\.vaultId !in recoverableVaultIds/);
    assert.match(admission, /record\.keys != expectedKeys/);
    assert.match(
      admission,
      /SEED_SIGNER_KEYS = setOf\("vaultId", "accountType", "address", "derivationPath"\)/,
    );
    assert.match(
      admission,
      /PRIVATE_KEY_SIGNER_KEYS = setOf\("vaultId", "accountType", "address"\)/,
    );
    assert.match(admission, /byVaultAndAddress/);
    assert.match(admission, /byVaultAndPath/);
    assert.match(
      module,
      /RevealMnemonic[\s\S]*admittedVaultKinds\[parsed\.vaultId\] != "seed"/,
    );
    assert.match(
      module,
      /RevealPrivateKey[\s\S]*admittedVaultKinds\[parsed\.vaultId\] != "private-key"/,
    );
    assert.match(flow, /RECOVERY_TIMEOUT_MILLIS = 60_000L/);
    assert.match(
      flow,
      /recoveryTimeout\?\.let\(mainHandler::removeCallbacks\)/,
    );
    assert.match(flow, /finishIdentifyAndDerive/);
    assert.match(
      coordinator,
      /recoverableCompleteUnadmittedVaultIds[\s\S]*store\.read\(vaultId\)/,
    );
  });

  it("keeps native personal_sign review, authentication, and signing fail-closed", () => {
    const types = read("modules/wren-vault/src/WrenVault.types.ts");
    const requestStart = types.indexOf(
      "export interface WrenVaultPersonalSignRequest",
    );
    const requestEnd = types.indexOf(
      "export interface WrenVaultEip712V4SignRequest",
      requestStart,
    );
    assert.notEqual(requestStart, -1);
    assert.notEqual(requestEnd, -1);
    const publicRequest = types.slice(requestStart, requestEnd);
    assert.match(publicRequest, /readonly messageHex: string/);
    assert.match(publicRequest, /readonly derivationPath: string \| null/);
    assert.doesNotMatch(
      publicRequest,
      /digest|signature|display|encoding|risks|siwe/i,
    );

    const androidModule = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/WrenVaultModule.kt",
    );
    const androidFlow = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidSigningFlow.kt",
    );
    const androidCoordinator = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidVaultCoordinator.kt",
    );
    const androidCapabilities = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidBuildCapabilities.kt",
    );
    assert.match(
      androidCapabilities,
      /const val DISTRIBUTION_PERSONAL_SIGNING_ENABLED = false/,
    );
    assert.match(
      androidCapabilities,
      /const val DISTRIBUTION_EIP712_V4_SIGNING_ENABLED = false/,
    );
    assert.match(androidModule, /AsyncFunction\("presentSigningFlowAsync"\)/);
    assert.ok(
      androidModule.indexOf(
        '"personalSign" -> AndroidBuildCapabilities.personalSigningEnabled',
      ) < androidModule.indexOf("AndroidPersonalSignRequestParser.parse"),
    );
    assert.match(androidModule, /AndroidAdmittedSigner\(/);
    assert.match(androidModule, /!= selectedSigner/);
    assert.match(
      androidModule,
      /vaultSnapshots\.current\(\) === snapshot[\s\S]*snapshot\.selectedSigner/,
    );
    assert.match(
      androidModule,
      /OnActivityEntersBackground[\s\S]*signingFlow\?\.interruptForLifecycle\(\)/,
    );
    assert.match(androidFlow, /value\.keys != REQUEST_KEYS/);
    assert.match(androidFlow, /MAX_TTL_SECONDS = 15 \* 60L/);
    assert.match(androidFlow, /WindowManager\.LayoutParams\.FLAG_SECURE/);
    assert.match(
      androidFlow,
      /AndroidKeystoreAuthentication\.acceptsCrypto\(cipher, result\)/,
    );
    assert.match(androidFlow, /approvalReady\(\)/);
    assert.match(androidFlow, /isSignerAdmitted\(\)/);
    assert.match(androidCoordinator, /fun finishPersonalSign\(/);
    assert.match(androidCoordinator, /finalValidation: \(\) -> Boolean/);
    assert.match(
      androidCoordinator,
      /signEvmDigest\([\s\S]*runCatching\(finalValidation\)/,
    );
    assert.match(
      androidCoordinator,
      /deriveFromPlaintextCopy\(plaintext, path\)/,
    );
    assert.match(androidCoordinator, /personalSignDigest\(/);
    assert.match(
      androidCoordinator,
      /expiresAt <= System\.currentTimeMillis\(\) \/ 1_000L/,
    );
    assert.match(androidCoordinator, /signEvmDigest\(/);
    assert.match(androidCoordinator, /recoverEvmAddress\(/);
    assert.match(
      androidCoordinator,
      /matchesAddress\(recoveredAddress!!, expectedAddress\)/,
    );
    assert.match(
      androidCoordinator,
      /recoverEvmAddress\(digest!!, signature!!\)[\s\S]*expiresAt <= System\.currentTimeMillis\(\) \/ 1_000L[\s\S]*AndroidPersonalSignSignaturePolicy\.toRpc/,
    );

    const iosModule = read("modules/wren-vault/ios/WrenVaultModule.swift");
    const iosFlow = read(
      "modules/wren-vault/ios/IOSPersonalSignFlowController.swift",
    );
    const iosCoordinator = read(
      "modules/wren-vault/ios/IOSVaultCoordinator.swift",
    );
    assert.match(
      iosModule,
      /private static let personalSigningEnabled = false/,
    );
    assert.match(
      iosModule,
      /private static let eip712V4SigningEnabled = false/,
    );
    assert.match(iosModule, /AsyncFunction\("presentSigningFlowAsync"\)/);
    assert.ok(
      iosModule.indexOf(
        'case "personalSign": signingEnabled = Self.personalSigningEnabled',
      ) < iosModule.indexOf("IOSPersonalSignRequest(record: request)"),
    );
    assert.match(iosModule, /signingAdmission\(/);
    assert.match(iosModule, /signingAdmissionIsCurrent\(admission\)/);
    assert.match(iosModule, /selectedSigner: snapshot\.selectedSigner/);
    assert.match(
      iosModule,
      /OnAppEntersBackground[\s\S]*signingFlow\?\.interruptForSecurityFromModule\(\)/,
    );
    assert.match(iosFlow, /Set\(record\.keys\) == expectedKeys/);
    assert.match(iosFlow, /maxTTLSeconds: Int64 = 15 \* 60/);
    assert.match(iosFlow, /approvalRequirementsSatisfied/);
    assert.match(iosFlow, /admissionValidation\(\)/);
    assert.match(
      iosFlow,
      /finalValidation:[\s\S]*admissionValidation\(\)[\s\S]*siweReviewMatchesCurrent/,
    );
    assert.match(iosFlow, /UIScreen\.capturedDidChangeNotification/);
    assert.match(iosCoordinator, /func personalSign\(/);
    assert.match(
      iosCoordinator,
      /deriveFromDuplicate\(plaintext: plaintext, path: path\)/,
    );
    assert.match(iosCoordinator, /personalSignDigest\(message:/);
    assert.match(iosCoordinator, /guard Self\.nowSeconds < expiresAt/);
    assert.match(iosCoordinator, /signEvmDigestNative\(/);
    assert.match(iosCoordinator, /recoverEvmAddress\(/);
    assert.match(iosCoordinator, /guard recoveredAddress == expectedAddress/);
  });

  it("keeps native EIP-712 V4 analysis, review, and signing independently fail-closed", () => {
    const types = read("modules/wren-vault/src/WrenVault.types.ts");
    const requestStart = types.indexOf(
      "export interface WrenVaultEip712V4SignRequest",
    );
    const requestEnd = types.indexOf(
      "export type WrenVaultSigningRequest",
      requestStart,
    );
    assert.notEqual(requestStart, -1);
    assert.notEqual(requestEnd, -1);
    const publicRequest = types.slice(requestStart, requestEnd);
    assert.match(publicRequest, /readonly kind: "eip712V4"/);
    assert.match(publicRequest, /readonly typedDataHex: string/);
    assert.match(publicRequest, /readonly derivationPath: string \| null/);
    assert.doesNotMatch(
      publicRequest,
      /readonly (?:digest|domainSeparator|messageHash|risk|review|signedData|displayData|canonicalPayload)\b/,
    );

    const androidModule = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/WrenVaultModule.kt",
    );
    const androidPolicy = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidEip712V4.kt",
    );
    const androidFlow = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidEip712V4SigningFlow.kt",
    );
    const androidCoordinator = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidVaultCoordinator.kt",
    );
    assert.ok(
      androidModule.indexOf('"eip712V4" -> EIP712_V4_SIGNING_ENABLED') <
        androidModule.indexOf("AndroidEip712V4RequestParser.parse"),
    );
    assert.match(androidPolicy, /value\.keys != REQUEST_KEYS/);
    assert.match(androidPolicy, /WrenCoreNative\.analyzeEip712V4\(/);
    assert.match(androidPolicy, /block\[96\].*REVIEW_SCHEMA/);
    assert.match(androidPolicy, /block\[98\].*0.*block\[99\].*0/);
    for (const discriminant of [
      "dai-permit",
      "permit2-allowance",
      "permit2-transfer",
      "erc3009-transfer",
      "erc3009-receive",
      "erc3009-cancel",
    ]) {
      assert.match(androidPolicy, new RegExp(discriminant));
    }
    assert.match(androidPolicy, /holder != admittedOwner/);
    assert.match(androidPolicy, /from != admittedOwner/);
    assert.match(androidPolicy, /authorizer != admittedOwner/);
    assert.match(androidPolicy, /Permission \$position token/);
    assert.match(
      androidPolicy,
      /Witness hash \(only; witness content is hidden\)/,
    );
    assert.match(androidPolicy, /present \(content hidden\)/);
    assert.match(androidFlow, /Unverified requester/);
    assert.match(androidFlow, /I reviewed the authority and warnings above/);
    assert.match(androidPolicy, /NONCANONICAL_PERMIT2_CONTRACT/);
    assert.match(androidFlow, /AndroidEip712V4Analyzer\.analyze\(request\)/);
    assert.match(androidFlow, /AndroidEip712V4Analyzer\.same\(/);
    assert.match(androidFlow, /finishEip712V4Sign\(/);
    assert.match(androidFlow, /isSignerAdmitted\(\)/);
    assert.match(androidFlow, /FLAG_SECURE/);
    assert.match(androidFlow, /Show technical details/);
    assert.match(androidFlow, /Show raw data/);
    assert.match(androidFlow, /rawDisclosure\?\.addView/);
    assert.match(androidFlow, /else -> reject\(Failure\.AUTH\)/);
    assert.match(androidFlow, /humanBranchLabel\(id\)/);
    assert.match(androidFlow, /if \(remaining > EXPIRY_WARNING_MILLIS\)/);
    assert.match(androidCoordinator, /fun finishEip712V4Sign\(/);
    assert.match(
      androidCoordinator,
      /recoverEvmAddress\(digest, signature!!\)/,
    );
    assert.match(
      androidCoordinator,
      /recoverEvmAddress\(digest, signature!!\)[\s\S]*AndroidEip712FinalValidationPolicy\.evaluate\([\s\S]*AndroidPersonalSignSignaturePolicy\.toRpc/,
    );

    const iosModule = read("modules/wren-vault/ios/WrenVaultModule.swift");
    const iosFlow = read(
      "modules/wren-vault/ios/IOSEIP712V4FlowController.swift",
    );
    const iosCoordinator = read(
      "modules/wren-vault/ios/IOSVaultCoordinator.swift",
    );
    assert.ok(
      iosModule.indexOf(
        'case "eip712V4": signingEnabled = Self.eip712V4SigningEnabled',
      ) < iosModule.indexOf('if kind == "eip712V4"'),
    );
    assert.match(iosFlow, /Set\(record\.keys\) == keys/);
    assert.match(iosFlow, /wren_eip712_v4_analyze\(/);
    assert.match(iosFlow, /analysis\[96\] == 2/);
    assert.match(iosFlow, /analysis\[98\] == 0, analysis\[99\] == 0/);
    for (const discriminant of [
      "dai-permit",
      "permit2-allowance",
      "permit2-transfer",
      "erc3009-transfer",
      "erc3009-receive",
      "erc3009-cancel",
    ]) {
      assert.match(iosFlow, new RegExp(discriminant));
    }
    assert.match(iosFlow, /case \.dai.*holder == address/s);
    assert.match(iosFlow, /case \.erc3009Transfer.*from == address/s);
    assert.match(iosFlow, /case \.erc3009Cancel.*authorizer == address/s);
    assert.match(iosFlow, /IOSEIP712AuthorityClock/);
    assert.match(iosFlow, /Permission \\\(position\) token/);
    assert.match(iosFlow, /Witness hash \(only; witness content is hidden\)/);
    assert.match(iosFlow, /present \(content hidden\)/);
    assert.match(iosFlow, /Recognized authorization structure/);
    assert.match(
      iosFlow,
      /Recognition explains the exact structure\. It does not establish token, contract, or spender trust\./,
    );
    assert.match(iosFlow, /IOSStrictJSONDuplicateKeyScanner\.accepts\(json\)/);
    assert.match(
      iosFlow,
      /IOSEIP712V4Analyzer\.analyze\(\s*typedData: typedData/,
    );
    assert.match(iosFlow, /fresh == analysis/);
    assert.match(iosFlow, /admissionValidation\(\)/);
    assert.match(
      iosFlow,
      /UIApplication\.shared\.applicationState == \.active/,
    );
    assert.match(iosFlow, /!UIScreen\.main\.isCaptured/);
    assert.match(iosFlow, /coordinator\.eip712V4Sign\(/);
    assert.match(
      iosFlow,
      /func setWorking[\s\S]*requesterCheck[\s\S]*permitRiskChecks\.values/,
    );
    assert.match(iosFlow, /UIScreen\.capturedDidChangeNotification/);
    assert.match(iosFlow, /DispatchQueue\.main\.async \{ \[self\] in/);
    assert.match(iosCoordinator, /func eip712V4Sign\(/);
    assert.match(
      iosCoordinator,
      /guard finalValidation\(\)[\s\S]*guard Self\.nowSeconds < expiresAt[\s\S]*guard finalValidation\(\)/,
    );
    assert.match(iosCoordinator, /recoverEvmAddress\(digest: digestBytes/);

    const walletConnectDomain = read("src/domain/walletConnect.ts");
    const walletConnectApplication = read(
      "src/application/walletConnectRequests.ts",
    );
    const walletConnectClient = read("src/adapters/walletConnect/client.ts");
    assert.match(
      walletConnectDomain,
      /EIP712_V4_METHOD = "eth_signTypedData_v4"/,
    );
    assert.match(walletConnectApplication, /createEip712Review\(/);
    assert.match(walletConnectClient, /method === EIP712_V4_METHOD/);
    assert.match(
      walletConnectClient,
      /supportedMethods: supportedSessionMethods\(\s*account,\s*this\.canPersonalSign\(\),\s*this\.canEip712V4\(\)/,
    );
  });

  it("keeps native-transfer review and signing independently gated and Rust-authoritative", () => {
    const types = read("modules/wren-vault/src/WrenVault.types.ts");
    const requestStart = types.indexOf(
      "export interface WrenVaultNativeTransferSigningRequest",
    );
    const requestEnd = types.indexOf(
      "export type WrenVaultNativeTransferSigningResult",
      requestStart,
    );
    assert.notEqual(requestStart, -1);
    assert.notEqual(requestEnd, -1);
    const publicRequest = types.slice(requestStart, requestEnd);
    assert.match(publicRequest, /readonly kind: "nativeTransfer"/);
    assert.match(publicRequest, /readonly unsignedSerialized: string/);
    assert.match(publicRequest, /readonly reviewEvidence:/);
    assert.doesNotMatch(
      publicRequest,
      /readonly (?:digest|signature|warning|risk|maximumTotal|maximumFee|balanceAfter|approved)\b/,
    );

    const androidModule = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/WrenVaultModule.kt",
    );
    const androidPolicy = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidNativeTransfer.kt",
    );
    const androidFlow = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidNativeTransferSigningFlow.kt",
    );
    const androidCoordinator = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidVaultCoordinator.kt",
    );
    const androidCapabilities = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidBuildCapabilities.kt",
    );
    assert.match(
      androidCapabilities,
      /DISTRIBUTION_NATIVE_TRANSFER_SIGNING_ENABLED = false/,
    );
    assert.match(
      androidModule,
      /AsyncFunction\("presentNativeTransferSigningFlowAsync"\)/,
    );
    assert.ok(
      androidModule.indexOf(
        "if (!AndroidBuildCapabilities.nativeTransferSigningEnabled)",
      ) < androidModule.indexOf("AndroidNativeTransferRequestParser.parse"),
    );
    assert.match(
      androidModule,
      /parsed\.admittedSigner\(\) != snapshot\.selectedSigner/,
    );
    assert.match(androidModule, /vaultSnapshots\.current\(\) === snapshot/);
    assert.match(androidPolicy, /value\.keys != ROOT_KEYS/);
    assert.match(androidPolicy, /WrenCoreNative\.analyzeNativeTransfer\(/);
    assert.match(androidPolicy, /bytes\[244\].*SCHEMA_VERSION/);
    assert.match(
      androidPolicy,
      /bytes\[245\].*0.*bytes\[246\].*0.*bytes\[247\].*0/,
    );
    assert.match(androidPolicy, /WrenCoreNative\.finalizeNativeTransfer\(/);
    assert.match(androidFlow, /WindowManager\.LayoutParams\.FLAG_SECURE/);
    assert.doesNotMatch(androidFlow, /acknowledgmentBoxes/);
    assert.match(
      androidFlow,
      /fun approve\(\)[\s\S]*securityActive\(\)[\s\S]*isSignerAdmitted\(\)/,
    );
    assert.match(androidFlow, /isSignerAdmitted\(\)/);
    assert.match(androidCoordinator, /fun finishNativeTransferSign\(/);
    assert.match(androidCoordinator, /AndroidNativeTransferAnalyzer\.same\(/);
    assert.match(
      androidCoordinator,
      /AndroidNativeTransferAnalyzer\.same\([\s\S]*!finalValidation\(\)/,
    );
    assert.match(
      androidCoordinator,
      /AndroidNativeTransferFinalizer\.finalize\(/,
    );
    assert.match(
      androidCoordinator,
      /completed\.recoveredSigner\.contentEquals\(request\.signer\.addressBytes\)/,
    );
    assert.doesNotMatch(
      `${androidModule}\n${androidPolicy}\n${androidFlow}\n${androidCoordinator}`,
      /eth_sendRawTransaction|sendRawTransaction|broadcastTransaction/,
    );

    const iosModule = read("modules/wren-vault/ios/WrenVaultModule.swift");
    const iosFlow = read(
      "modules/wren-vault/ios/IOSNativeTransferFlowController.swift",
    );
    const iosCoordinator = read(
      "modules/wren-vault/ios/IOSVaultCoordinator.swift",
    );
    assert.match(iosModule, /nativeTransferSigningFlowsEnabled = false/);
    assert.match(
      iosModule,
      /AsyncFunction\("presentNativeTransferSigningFlowAsync"\)/,
    );
    assert.ok(
      iosModule.indexOf("guard Self.nativeTransferSigningFlowsEnabled") <
        iosModule.indexOf("IOSNativeTransferRequestParser.parse"),
    );
    assert.match(iosModule, /nativeTransferAdmission\(for: parsed\)/);
    assert.match(
      iosModule,
      /nativeTransferAdmission[\s\S]*requestedAuthority == latestSelectedChainAuthority/,
    );
    assert.match(
      iosModule,
      /nativeTransferAdmissionIsCurrent[\s\S]*request\.chain\.id == token\.selectedChainAuthority\.chainId[\s\S]*request\.configFingerprint == token\.selectedChainAuthority\.configFingerprint/,
    );
    assert.match(iosFlow, /Set\(value\.keys\) == rootKeys/);
    assert.match(iosFlow, /wren_native_transfer_analyze\(/);
    assert.match(iosFlow, /bytes\[244\] == 1/);
    assert.match(
      iosFlow,
      /bytes\[245\] == 0.*bytes\[246\] == 0.*bytes\[247\] == 0/,
    );
    assert.match(iosFlow, /wren_native_transfer_finalize\(/);
    assert.match(iosFlow, /warningAcknowledgements\.allSatisfy/);
    assert.match(
      iosFlow,
      /UIApplication\.shared\.applicationState == \.active/,
    );
    assert.match(iosFlow, /!UIScreen\.main\.isCaptured/);
    assert.match(iosCoordinator, /func nativeTransferSign\(/);
    assert.match(iosCoordinator, /rerun == reviewedAnalysis/);
    assert.match(iosCoordinator, /IOSNativeTransferFinalizer\.finalize\(/);
    assert.match(
      iosCoordinator,
      /finalized\.recoveredSigner == request\.signer\.addressBytes/,
    );
    assert.doesNotMatch(
      `${iosModule}\n${iosFlow}\n${iosCoordinator}`,
      /eth_sendRawTransaction|sendRawTransaction|broadcastTransaction/,
    );
  });

  it("keeps contract-call review separately gated, Rust-authoritative, and non-broadcastable", () => {
    const types = read("modules/wren-vault/src/WrenVault.types.ts");
    const domainTypes = read("src/domain/contractCallExecution.ts");
    assert.match(
      types,
      /ContractCallSigningRequest as DomainContractCallSigningRequest/,
    );
    assert.match(
      types,
      /export type WrenVaultContractCallSigningRequest = Omit<\s*DomainContractCallSigningRequest,\s*"reviewEvidence" \| "signer"\s*>/,
    );
    assert.match(types, /readonly signer: WrenVaultBridgeSigner/);
    assert.match(
      types,
      /DomainContractCallSigningRequest\["reviewEvidence"\],\s*"feeEdit"/,
    );
    assert.match(
      types,
      /readonly feeEdit\?: WrenVaultEip1559FeeEditPreparation/,
    );
    const requestStart = domainTypes.indexOf(
      "export interface ContractCallSigningRequest",
    );
    const requestEnd = domainTypes.indexOf(
      "export type ContractCallSigningAuthorization",
      requestStart,
    );
    assert.notEqual(requestStart, -1);
    assert.notEqual(requestEnd, -1);
    const publicRequest = domainTypes.slice(requestStart, requestEnd);
    assert.match(publicRequest, /readonly kind: "contractCall"/);
    assert.match(publicRequest, /unsignedSerialized: `0x02\$\{string\}`/);
    assert.match(publicRequest, /readonly reviewEvidence:/);
    assert.doesNotMatch(
      publicRequest,
      /readonly (?:digest|signature|risk|warning|targetClass|maximumCost|maximumFee|balanceAfter|approved)\b/,
    );

    const adapter = read("src/adapters/nativeVault/vault.ts");
    assert.match(
      adapter,
      /presentContractCallSigningFlowAsync\(\s*nativeContractCallRequest\(request\),?\s*\)/,
    );
    assert.match(adapter, /verifyContractCallSigningResult\(/);

    const androidModule = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/WrenVaultModule.kt",
    );
    const androidPolicy = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidContractCall.kt",
    );
    const androidFlow = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidContractCallSigningFlow.kt",
    );
    const androidCoordinator = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidVaultCoordinator.kt",
    );
    const androidCapabilities = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidBuildCapabilities.kt",
    );
    assert.match(
      androidCapabilities,
      /DISTRIBUTION_CONTRACT_CALL_SIGNING_ENABLED = false/,
    );
    assert.match(
      androidModule,
      /AsyncFunction\("presentContractCallSigningFlowAsync"\)/,
    );
    assert.ok(
      androidModule.indexOf(
        "if (!AndroidBuildCapabilities.contractCallSigningEnabled)",
      ) < androidModule.indexOf("AndroidContractCallRequestParser.parse"),
    );
    assert.match(androidPolicy, /WrenCoreNative\.analyzeContractCall\(/);
    assert.match(androidPolicy, /bytes\[344\].*SCHEMA_VERSION/);
    assert.match(androidPolicy, /bytes\[347\].*0/);
    assert.match(androidPolicy, /WrenCoreNative\.finalizeContractCall\(/);
    assert.match(androidFlow, /FLAG_SECURE/);
    assert.match(
      androidFlow,
      /acknowledgments\.singleOrNull\(\)\?\.isChecked == true/,
    );
    assert.match(
      androidFlow,
      /I reviewed the contract, value, data, and maximum fee/,
    );
    assert.match(androidCoordinator, /fun finishContractCallSign\(/);
    assert.match(androidCoordinator, /AndroidContractCallAnalyzer\.same\(/);
    assert.match(
      androidCoordinator,
      /AndroidContractCallFinalizer\.finalize\(/,
    );
    assert.match(
      androidCoordinator,
      /completed\.recoveredSigner\.contentEquals\(request\.signer\.addressBytes\)/,
    );

    const iosModule = read("modules/wren-vault/ios/WrenVaultModule.swift");
    const iosFlow = read(
      "modules/wren-vault/ios/IOSContractCallFlowController.swift",
    );
    const iosCoordinator = read(
      "modules/wren-vault/ios/IOSVaultCoordinator.swift",
    );
    assert.match(iosModule, /contractCallSigningFlowsEnabled = false/);
    assert.match(
      iosModule,
      /AsyncFunction\("presentContractCallSigningFlowAsync"\)/,
    );
    assert.ok(
      iosModule.indexOf("guard Self.contractCallSigningFlowsEnabled") <
        iosModule.indexOf("IOSContractCallRequestParser.parse"),
    );
    assert.match(iosFlow, /wren_contract_call_analyze\(/);
    assert.match(iosFlow, /bytes\[344\] == 1/);
    assert.match(iosFlow, /bytes\[347\] == 0/);
    assert.match(iosFlow, /wren_contract_call_finalize\(/);
    assert.match(iosFlow, /warningAcknowledgements\.allSatisfy/);
    assert.match(iosCoordinator, /func contractCallSign\(/);
    assert.match(iosCoordinator, /rerun == reviewedAnalysis/);
    assert.match(iosCoordinator, /IOSContractCallFinalizer\.finalize\(/);
    assert.match(
      iosCoordinator,
      /finalized\.signer == request\.signer\.addressBytes/,
    );

    assert.doesNotMatch(
      `${androidModule}\n${androidPolicy}\n${androidFlow}\n${androidCoordinator}\n${iosModule}\n${iosFlow}\n${iosCoordinator}`,
      /eth_sendRawTransaction|sendRawTransaction|broadcastTransaction|wallet_sendCalls/,
    );
  });

  it("keeps Android seed-backup state native-owned and fail-closed", () => {
    const marker = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidVaultBackupMarkerStore.kt",
    );
    const flow = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidSecretFlow.kt",
    );
    const module = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/WrenVaultModule.kt",
    );
    assert.match(marker, /context\.noBackupFilesDir/);
    assert.match(marker, /AtomicFile\(file\)/);
    assert.match(marker, /input\.read\(\) == -1/);
    assert.match(marker, /stream\.fd\.sync\(\)/);
    assert.match(marker, /wren-seed-backup-v1/);
    assert.match(module, /accountType == "seed"/);
    assert.match(module, /filterNot\(markerStore::isVerified\)/);
    assert.match(module, /"pendingBackupVaultIds" to pending/);
    assert.match(
      module,
      /VerifySeedBackup[\s\S]*admittedVaultKinds\[parsed\.vaultId\] != "seed"[\s\S]*VerifySeedBackup[\s\S]*parsed\.vaultId !in pendingBackupVaultIds/,
    );
    assert.match(flow, /data class VerifySeedBackup\(val vaultId: String\)/);
    assert.match(flow, /val secureRandom = SecureRandom\(\)/);
    assert.match(flow, /12 -> IntArray\(12\) \{ it \}/);
    assert.match(
      flow,
      /val sampleSize = 6[\s\S]*while \(picked\.size < sampleSize\) picked \+= secureRandom\.nextInt\(wordCount\)/,
    );
    assert.match(
      flow,
      /private fun showBackupVerification\(\)[\s\S]*recoveryText\?\.text = ""/,
    );
    assert.match(
      flow,
      /private fun showBackupVerification\(\)[\s\S]*hardenedSecretInput\(\s*activity,\s*privateKey = false,/,
    );
    const backupVerification = flow.slice(
      flow.indexOf("private fun showBackupVerification()"),
      flow.indexOf("private fun startBackupComparison()"),
    );
    assert.doesNotMatch(backupVerification, /inputType\s*=/);
    assert.match(flow, /InputType\.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD/);
    assert.match(flow, /InputType\.TYPE_TEXT_FLAG_NO_SUGGESTIONS/);
    assert.match(flow, /EditorInfo\.IME_FLAG_NO_EXTRACT_UI/);
    assert.match(flow, /IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS/);
    assert.match(
      flow,
      /startBackupComparison[\s\S]*authenticateOpen\([\s\S]*finishExportMnemonic/,
    );
    assert.match(flow, /secret\.consume \{ phrase -> compareSampledWords/);
    assert.match(flow, /actual\.fill\(0\)/);
    assert.ok(
      flow.indexOf("backupMarkers.markVerified") <
        flow.indexOf(
          'resolve(createdSeedOutcome ?: mapOf("outcome" to "completed"))',
          flow.indexOf("backupMarkers.markVerified"),
        ),
    );
  });

  it("keeps iOS encrypted records atomic, protected, and outside backup", () => {
    const store = read("modules/wren-vault/ios/IOSVaultEnvelopeStore.swift");
    assert.match(store, /applicationSupportDirectory/);
    assert.match(store, /isExcludedFromBackup = true/);
    assert.match(
      store,
      /try envelope\.write\(to: stageURL, options: \[\.completeFileProtection\]\)/,
    );
    assert.match(store, /private static let stageSuffix = "\.vault\.stage"/);
    assert.match(store, /try synchronizeAndClose\(stageURL\)/);
    assert.match(
      store,
      /try fileManager\.moveItem\(at: stageURL, to: finalURL\)/,
    );
    assert.doesNotMatch(store, /options: \[\.atomic/);
    assert.match(store, /envelope\.count == Self\.envelopeLength/);
    assert.match(store, /wren_vault_parse_envelope/);
    assert.match(
      store,
      /matchesVaultId\(envelope: envelope, expectedVaultId: vaultId\)/g,
    );
    assert.match(store, /func delete\(vaultId: String\)/);
    assert.match(store, /func listVaultIds\(\) -> IOSVaultEnvelopeInventory/);
    assert.match(store, /let readableVaultIds: Set<String>/);
    assert.match(store, /let artifactVaultIds: Set<String>/);
    assert.match(store, /case \.stage\(let vaultId\)/);
    assert.match(store, /if stageExists[\s\S]*removeItem\(at: stageURL\)/);
    assert.match(
      store,
      /Self\.matchesVaultId\(envelope: envelope, expectedVaultId: vaultId\)/g,
    );
    assert.doesNotMatch(store, /UserDefaults|iCloud/);
  });

  it("keeps iOS wrapping this-device-only, authenticated, and closure-scoped", () => {
    const crypto = read("modules/wren-vault/ios/IOSVaultCryptography.swift");
    const app = read("app.json");
    assert.match(crypto, /import CryptoKit/);
    assert.match(crypto, /kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly/);
    assert.match(crypto, /kSecAttrSynchronizable as String: kCFBooleanFalse/);
    assert.match(crypto, /flags = \.userPresence/);
    assert.match(crypto, /SecRandomCopyBytes\(kSecRandomDefault/);
    assert.match(crypto, /wren_vault_build_envelope_header/);
    assert.match(crypto, /AES\.GCM\.seal\(/);
    assert.match(crypto, /AES\.GCM\.open\(/);
    assert.match(crypto, /bytesNoCopy: plaintext\.baseAddress!/);
    assert.match(crypto, /withDecryptedPlaintext<T>/);
    assert.match(crypto, /defer \{ plaintext\.resetBytes/);
    assert.match(crypto, /wren_core_wipe_secret_buffer/);
    assert.match(crypto, /kSecUseAuthenticationContext/);
    assert.match(app, /NSFaceIDUsageDescription/);
    assert.doesNotMatch(
      crypto,
      /kSecAttrAccessibleAfterFirstUnlock|kSecAttrSynchronizableAny/,
    );
    const inventoryStart = crypto.indexOf("func listKeyVaultIds()");
    const inventoryEnd = crypto.indexOf(
      "private func buildHeader",
      inventoryStart,
    );
    assert.notEqual(inventoryStart, -1);
    assert.notEqual(inventoryEnd, -1);
    const inventory = crypto.slice(inventoryStart, inventoryEnd);
    assert.match(inventory, /kSecReturnAttributes/);
    assert.match(inventory, /kSecMatchLimitAll/);
    assert.doesNotMatch(
      inventory,
      /kSecReturnData|kSecUseAuthenticationContext/,
    );
  });

  it("keeps iOS secret operations manually allocated, one-shot, and outside Expo", () => {
    const operations = read(
      "modules/wren-vault/ios/IOSVaultSecretOperations.swift",
    );
    const coordinator = read(
      "modules/wren-vault/ios/IOSVaultCoordinator.swift",
    );
    const module = read("modules/wren-vault/ios/WrenVaultModule.swift");
    assert.match(operations, /enum IOSVaultSecretOperations/);
    assert.match(operations, /UnsafeMutableRawBufferPointer\.allocate/);
    assert.match(operations, /deinit \{[\s\S]*close\(\)/);
    assert.match(operations, /defer \{ close\(\) \}/);
    assert.match(operations, /wren_core_wipe_secret_buffer/);
    assert.match(operations, /storage\.deallocate\(\)/);
    assert.match(operations, /wren_vault_generate_mnemonic/);
    assert.match(operations, /wren_vault_generate_private_key/);
    assert.match(operations, /wren_vault_sign_evm_digest/);
    assert.match(operations, /wren_vault_export_mnemonic/);
    assert.doesNotMatch(operations, /\[UInt8\]|NSString/);
    assert.match(
      coordinator,
      /plaintext: IOSNativeSecret[\s\S]*plaintext\.consume/,
    );
    assert.match(coordinator, /private func open<T>\(/);
    assert.match(coordinator, /func deriveEvmAddress\(/);
    assert.match(coordinator, /func signEvmDigest\(/);
    assert.match(coordinator, /func exportMnemonic\(/);
    assert.match(coordinator, /func exportPrivateKey\(/);
    assert.match(coordinator, /discard\(value\)/);
    assert.match(coordinator, /secret\.close\(\)/);
    assert.doesNotMatch(
      module,
      /generateMnemonic|encodeMnemonic|encodePrivateKey|deriveEvmAddress|signEvmDigest|exportMnemonic|exportPrivateKey/,
    );
  });

  it("keeps iOS vault commits serialized, lifecycle-cancellable, and internal", () => {
    const coordinator = read(
      "modules/wren-vault/ios/IOSVaultCoordinator.swift",
    );
    const module = read("modules/wren-vault/ios/WrenVaultModule.swift");
    assert.match(coordinator, /private var state = State\.idle/);
    assert.match(coordinator, /authenticationContext\.invalidate\(\)/);
    assert.match(coordinator, /guard enterPersistence\(token: token\)/);
    assert.match(
      coordinator,
      /store\.write\(vaultId: vaultId, envelope: envelope\)/,
    );
    assert.match(coordinator, /func deleteVault\(vaultId: String\)/);
    assert.match(
      coordinator,
      /store\.delete\(vaultId: vaultId\)[\s\S]*cryptography\.deleteKey\(vaultId: vaultId\)/,
    );
    assert.match(
      coordinator,
      /func reconcile\(admittedVaultIds: Set<String>\)/,
    );
    const reconciliationStart = coordinator.indexOf(
      "func reconcile(admittedVaultIds: Set<String>)",
    );
    const reconciliationEnd = coordinator.indexOf(
      "func identifyAndDerive(",
      reconciliationStart,
    );
    assert.notEqual(reconciliationStart, -1);
    assert.notEqual(reconciliationEnd, -1);
    const reconciliation = coordinator.slice(
      reconciliationStart,
      reconciliationEnd,
    );
    assert.match(
      reconciliation,
      /keyVaultIds[\s\S]*subtracting\(envelopeArtifactVaultIds\)[\s\S]*subtracting\(admittedVaultIds\)/,
    );
    assert.match(reconciliation, /for vaultId in keyOnlyVaultIds\.sorted\(\)/);
    assert.match(reconciliation, /cryptography\.deleteKey\(vaultId: vaultId\)/);
    assert.match(
      coordinator,
      /case \.persisting, \.deleting, \.reconciling, \.idle/,
    );
    assert.match(coordinator, /withDecryptedPlaintext/);
    assert.match(coordinator, /guard !token\.isCancelled/);
    assert.match(module, /OnAppEntersBackground[\s\S]*coordinator\?\.lock\(\)/);
    assert.match(module, /AsyncFunction\("reconcileAsync"\)/);
    assert.doesNotMatch(module, /\.create\(|\.open\(/);
  });

  it("keeps iOS native secret flows public-only and release-gated", () => {
    const flow = read("modules/wren-vault/ios/IOSSecretFlowController.swift");
    const coordinator = read(
      "modules/wren-vault/ios/IOSVaultCoordinator.swift",
    );
    const module = read("modules/wren-vault/ios/WrenVaultModule.swift");
    assert.match(module, /private static let secretFlowsEnabled = false/);
    assert.match(module, /AsyncFunction\("presentSecretFlowAsync"\)/);
    assert.ok(
      module.indexOf(
        "isKeystoreImport ? Self.web3KeystoreImportEnabled : Self.secretFlowsEnabled",
      ) < module.indexOf("IOSSecretFlowRequest(record: request)"),
    );
    assert.match(flow, /record\.keys\.allSatisfy/);
    assert.match(
      flow,
      /guard hasDeviceLock else \{[\s\S]*E_SECRET_FLOW_DEVICE_LOCK_REQUIRED/,
    );
    assert.match(flow, /"recoverInterrupted"/);
    assert.match(flow, /UIScreen\.capturedDidChangeNotification/);
    assert.match(flow, /UIApplication\.willResignActiveNotification/);
    assert.match(flow, /UIApplication\.userDidTakeScreenshotNotification/);
    assert.match(flow, /UIScrollView/);
    assert.match(flow, /isSelectable = false/);
    assert.match(flow, /IOSSecretMnemonicTextView/);
    assert.match(flow, /IOSSecretTextField/);
    assert.match(flow, /if #available\(iOS 17\.0, \*\)/);
    assert.match(flow, /UIResponderStandardEditActions\.copy/);
    assert.match(flow, /UIResponderStandardEditActions\.cut/);
    assert.match(flow, /UIResponderStandardEditActions\.select\(_:\)/);
    assert.match(flow, /UIResponderStandardEditActions\.selectAll/);
    assert.match(flow, /input\.isSecureTextEntry = true/);
    assert.match(
      flow,
      /Authentication ended\. Nothing changed\. You can try again\./,
    );
    assert.match(
      flow,
      /authorizeVaultDeletion[\s\S]*isAuthenticationCancellation\(error\)[\s\S]*showInputError\("Authentication ended\. Nothing changed\. You can try again\."\)/,
    );
    assert.match(flow, /checksummedAddress\(addressBytes\)/);
    assert.match(
      flow,
      /return "0x" \+ buffer\.map \{ String\(format: "%02x", \$0\) \}\.joined\(\)/,
    );
    assert.match(flow, /let display = NSMutableAttributedString\(/);
    assert.match(flow, /\.foregroundColor: Self\.wrenTextMuted/);
    assert.match(flow, /UIFont\.monospacedSystemFont\(/);
    assert.match(
      flow,
      /label\.accessibilityLabel = "Word \\\(position \+ 1\)"/,
    );
    assert.match(flow, /concealedPrivateKey/);
    assert.match(flow, /"Show private key"/);
    assert.match(flow, /"Hide private key"/);
    assert.match(flow, /scrollView\.contentInset\.bottom = overlap/);
    assert.match(
      flow,
      /guard matches else[\s\S]*beginCreate\([\s\S]*accountType: "private-key"/,
    );
    assert.match(flow, /showBackupVerificationFailure\(\)/);
    assert.match(flow, /Backup could not be verified/);
    assert.match(flow, /Your wallet is unchanged\./);
    assert.match(flow, /UIAccessibility\.isVoiceOverRunning/);
    assert.match(flow, /This screen will close in 30 seconds\./);
    assert.match(flow, /accessibilityAnnouncementDelay: TimeInterval = 1/);
    assert.match(flow, /screenChanged, argument: target/);
    assert.match(coordinator, /let derivationCopy = plaintext\.duplicate\(\)/);
    assert.match(
      coordinator,
      /deriveEvmAddress[\s\S]*create\([\s\S]*plaintext: plaintext/,
    );
    assert.match(
      module,
      /AsyncFunction\("lockAsync"\)[\s\S]*secretFlow\?\.interruptForSecurityFromModule\(\)/,
    );
    assert.match(module, /report\.recoverableVaultIds\.sorted\(\)/);
    assert.match(module, /!isLatestRecoverableVaultId\(vaultId\)/);
    assert.match(
      module,
      /Set\(record\.keys\) == Set\(\["vaultId", "accountType", "address", "derivationPath"\]\)/,
    );
    assert.match(module, /signers\.insert\(record\)\.inserted/);
    assert.match(module, /addresses\.insert/);
    assert.match(module, /paths\.insert/);
    assert.match(
      module,
      /revealMnemonic[\s\S]*latestAdmittedVaultType\(for: vaultId\) != "seed"/,
    );
    assert.match(
      module,
      /revealPrivateKey[\s\S]*latestAdmittedVaultType\(for: vaultId\) != "private-key"/,
    );
    assert.match(flow, /defaultRecoveryDisplayDuration: TimeInterval = 60/);
    assert.match(flow, /accessibleRecoveryDisplayDuration: TimeInterval = 120/);
    assert.match(flow, /recoveryTimer\?\.invalidate\(\)/);
    assert.match(flow, /recoveryWarningTimer\?\.invalidate\(\)/);
    assert.match(flow, /recoveryDismissalTimer\?\.invalidate\(\)/);
    assert.match(coordinator, /func identifyAndDerive\(/);
    assert.match(
      coordinator,
      /envelopeVaultIds[\s\S]*\.intersection\(keyVaultIds\)[\s\S]*\.subtracting\(admittedVaultIds\)/,
    );
  });

  it("keeps native vault deletion two-phase, lifecycle-cleared, and snapshot-bound", () => {
    const androidModule = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/WrenVaultModule.kt",
    );
    const androidFlow = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidSecretFlow.kt",
    );
    const androidAdmission = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidVaultAdmissionPolicy.kt",
    );
    const androidEpoch = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidReconciliationSnapshotStore.kt",
    );
    const iosModule = read("modules/wren-vault/ios/WrenVaultModule.swift");
    const iosFlow = read(
      "modules/wren-vault/ios/IOSSecretFlowController.swift",
    );

    // Phase one remains unreachable in this milestone before parsing or UI.
    const androidCapabilities = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidBuildCapabilities.kt",
    );
    assert.match(
      androidCapabilities,
      /const val DISTRIBUTION_SECRET_FLOWS_ENABLED = false/,
    );
    assert.ok(
      androidModule.indexOf(
        "!isKeystoreImport && !AndroidBuildCapabilities.secretFlowsEnabled",
      ) <
        androidModule.indexOf("AndroidSecretFlowRequestParser.parse(request)"),
    );
    assert.match(iosModule, /private static let secretFlowsEnabled = false/);
    assert.ok(
      iosModule.indexOf(
        "isKeystoreImport ? Self.web3KeystoreImportEnabled : Self.secretFlowsEnabled",
      ) < iosModule.indexOf("IOSSecretFlowRequest(record: request)"),
    );
    assert.match(
      androidFlow,
      /onDeleteAuthorized\(vaultId\)[\s\S]*"authorized"/,
    );
    assert.match(iosFlow, /finish\(\.authorized\(vaultId: vaultId\)\)/);

    // Phase two consumes native-only authorization before the irreversible operation and accepts
    // only the exact currently-deleting vault from the reconciled snapshot.
    const androidPhaseTwo = androidModule.slice(
      androidModule.indexOf('AsyncFunction("deleteAuthorizedVaultAsync")'),
      androidModule.indexOf('AsyncFunction("presentSigningFlowAsync")'),
    );
    assert.match(
      androidPhaseTwo,
      /authorization == null \|\|[\s\S]*authorization\.vaultId != vaultId/,
    );
    assert.match(androidPhaseTwo, /authorization\.isExpired\(\)/);
    assert.match(
      androidPhaseTwo,
      /vaultId !in vaultSnapshots\.current\(\)\.deletingVaultIds/,
    );
    assert.ok(
      androidPhaseTwo.indexOf("clearDeleteAuthorization()") <
        androidPhaseTwo.indexOf("activeCoordinator.deleteVault(vaultId)"),
    );

    const iosPhaseTwo = iosModule.slice(
      iosModule.indexOf('AsyncFunction("deleteAuthorizedVaultAsync")'),
      iosModule.indexOf('AsyncFunction("presentSigningFlowAsync")'),
    );
    assert.match(iosPhaseTwo, /guard Self\.secretFlowsEnabled else/);
    assert.match(iosPhaseTwo, /authorizedVaultId == vaultId/);
    assert.match(iosPhaseTwo, /isLatestDeletingVaultId\(vaultId\)/);
    assert.match(
      iosModule,
      /Date\(\)\.timeIntervalSince\(authorization\.authorizedAt\) <= Self\.deleteAuthorizationTTL/,
    );
    assert.ok(
      iosPhaseTwo.indexOf("consumeDeleteAuthorization()") <
        iosPhaseTwo.indexOf("coordinator.deleteVault(vaultId: vaultId)"),
    );

    // Background and explicit lock remove both the authorization and the reconciliation view.
    assert.match(
      androidModule,
      /OnActivityEntersBackground[\s\S]*clearDeleteAuthorization\(\)[\s\S]*enterBackgroundAndClearAdmissionSnapshots\(\)[\s\S]*coordinator\?\.lock\(\)/,
    );
    assert.match(
      androidModule,
      /AsyncFunction\("lockAsync"\)[\s\S]*clearDeleteAuthorization\(\)[\s\S]*clearAdmissionSnapshots\(\)/,
    );
    assert.match(
      iosModule,
      /OnAppEntersBackground[\s\S]*enterBackgroundAndClearReconciliationCaches\(\)[\s\S]*clearDeleteAuthorizations\(\)[\s\S]*coordinator\?\.lock\(\)/,
    );
    assert.match(
      iosModule,
      /AsyncFunction\("lockAsync"\)[\s\S]*beginExplicitLockAndClearReconciliationCaches\(\)[\s\S]*clearDeleteAuthorizations\(\)/,
    );

    // A late or out-of-order reconciliation cannot repopulate caches after lock/background.
    assert.match(androidEpoch, /fun begin\(\): Long/);
    assert.match(androidEpoch, /snapshot = emptySnapshot/);
    assert.match(androidEpoch, /fun enterBackground\(\)/);
    assert.match(androidEpoch, /fun enterForeground\(\)/);
    assert.match(
      androidModule,
      /OnActivityEntersForeground[\s\S]*vaultSnapshots\.enterForeground\(\)/,
    );
    assert.match(androidEpoch, /if \(epoch != expectedEpoch\)/);
    assert.match(iosModule, /mutating func beginAttempt\(\) -> UInt64\?/);
    assert.match(iosModule, /mutating func enterBackground\(\)/);
    assert.match(iosModule, /candidate == epoch/);
    assert.match(
      iosModule,
      /guard reconciliationEpoch\.mayPublish\(epoch: epoch\)/,
    );

    // Both platforms reject alternate or contradictory public reconciliation views.
    assert.match(
      androidAdmission,
      /OUTER_KEYS = setOf\([\s\S]*"managedVaults", "operationalSigners", "selectedSigner", "preservedVaultIds",[\s\S]*"deletingVaultIds", "occupiedAddresses", "selectedChainAuthority"/,
    );
    assert.match(
      androidAdmission,
      /CHAIN_AUTHORITY_KEYS = setOf\("chainId", "configFingerprint"\)/,
    );
    assert.match(androidAdmission, /ids != ids\.sorted\(\)/);
    assert.match(androidAdmission, /ids\.size != ids\.toSet\(\)\.size/);
    assert.match(androidAdmission, /managedIds != preservedVaultIds/);
    assert.match(androidAdmission, /managedDeletingIds != deletingVaultIds/);
    assert.match(androidAdmission, /operationalSigners != expectedOperational/);
    assert.match(
      iosModule,
      /Set\(candidate\.keys\) == Set\(\[[\s\S]*"managedVaults",[\s\S]*"operationalSigners",[\s\S]*"selectedSigner",[\s\S]*"preservedVaultIds",[\s\S]*"deletingVaultIds",[\s\S]*"occupiedAddresses",[\s\S]*"selectedChainAuthority"[\s\S]*\]\)/,
    );
    assert.match(iosModule, /ids == ids\.sorted\(\)/);
    assert.match(iosModule, /Set\(ids\)\.count == ids\.count/);
    assert.match(iosModule, /Set\(managedVaultIds\) == preservedVaultIds/);
    assert.match(
      iosModule,
      /Set\(managedVaults\.values\.filter\(\\\.deleting\)\.map\(\\\.vaultId\)\) == deletingVaultIds/,
    );
    assert.match(iosModule, /signers == expectedSigners/);
  });

  it("keeps iOS seed-backup state native-owned and fail-closed", () => {
    const marker = read(
      "modules/wren-vault/ios/IOSVaultBackupMarkerStore.swift",
    );
    const flow = read("modules/wren-vault/ios/IOSSecretFlowController.swift");
    const module = read("modules/wren-vault/ios/WrenVaultModule.swift");
    assert.match(marker, /isExcludedFromBackup = true/);
    assert.match(marker, /values\.fileSize == expected\.count/);
    assert.match(marker, /\.backup-v1\.stage/);
    assert.match(marker, /options: \[\.completeFileProtection\]/);
    assert.match(marker, /try handle\.synchronize\(\)/);
    assert.match(
      marker,
      /try fileManager\.moveItem\(at: stageURL, to: finalURL\)/,
    );
    assert.doesNotMatch(marker, /options: \[\.atomic/);
    assert.match(marker, /wren-seed-backup-v1/);
    assert.match(module, /snapshot\.vaultTypes where accountType == "seed"/);
    assert.match(module, /backupMarkers\?\.isVerified/);
    assert.match(module, /"pendingBackupVaultIds": pendingBackupVaultIds/);
    assert.match(
      module,
      /verifySeedBackup[\s\S]*latestAdmittedVaultType\(for: vaultId\) != "seed"[\s\S]*isLatestPendingBackupVaultId\(vaultId\)/,
    );
    assert.match(flow, /case verifySeedBackup\(vaultId: String\)/);
    assert.match(flow, /SecRandomCopyBytes/);
    assert.match(flow, /if wordCount == 12 \{ return Array\(1\.\.\.12\) \}/);
    assert.match(flow, /while selected\.count < 6/);
    assert.match(
      flow,
      /hideSeedBackupPhrase\(\)[\s\S]*recoveryTextView\?\.text = ""/,
    );
    assert.match(
      flow,
      /submitSeedBackupVerification[\s\S]*Authorize backup verification[\s\S]*compareSeedBackup/,
    );
    assert.match(flow, /answerBytes\[index\]\.withUnsafeMutableBytes/);
    assert.match(
      flow,
      /backupVerificationFailures >= 3[\s\S]*showBackupVerificationFailure\(\)/,
    );
    assert.ok(
      flow.indexOf("markerStore.markVerified") <
        flow.indexOf(
          "finish(.completed)",
          flow.indexOf("markerStore.markVerified"),
        ),
    );
  });
});
