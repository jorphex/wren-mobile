#include "wren_core.h"

#include <stdint.h>
#include <string.h>

static int all_zero(const uint8_t *bytes, size_t length) {
  for (size_t index = 0; index < length; index += 1U) {
    if (bytes[index] != 0U) {
      return 0;
    }
  }
  return 1;
}

int main(void) {
  static const uint8_t expected_address[WREN_EVM_ADDRESS_LENGTH] = {
      0x98, 0x58, 0xef, 0xfd, 0x23, 0x2b, 0x40, 0x33, 0xe4, 0x7d,
      0x90, 0x00, 0x3d, 0x41, 0xec, 0x34, 0xec, 0xae, 0xda, 0x94,
  };
  static const uint8_t expected_empty_personal_sign_digest[WREN_EVM_DIGEST_LENGTH] = {
      0x5f, 0x35, 0xdc, 0xe9, 0x8b, 0xa4, 0xfb, 0xa2,
      0x55, 0x30, 0xa0, 0x26, 0xed, 0x80, 0xb2, 0xce,
      0xcd, 0xaa, 0x31, 0x09, 0x1b, 0xa4, 0x95, 0x8b,
      0x99, 0xb5, 0x2e, 0xa1, 0xd0, 0x68, 0xad, 0xad,
  };
  static const uint8_t expected_hello_personal_sign_digest[WREN_EVM_DIGEST_LENGTH] = {
      0x50, 0xb2, 0xc4, 0x3f, 0xd3, 0x91, 0x06, 0xba,
      0xfb, 0xba, 0x0d, 0xa3, 0x4f, 0xc4, 0x30, 0xe1,
      0xf9, 0x1e, 0x3c, 0x96, 0xea, 0x2a, 0xce, 0xe2,
      0xbc, 0x34, 0x11, 0x9f, 0x92, 0xb3, 0x77, 0x50,
  };
  static const uint8_t expected_eip712_domain[WREN_EVM_DIGEST_LENGTH] = {
      0xf2, 0xce, 0xe3, 0x75, 0xfa, 0x42, 0xb4, 0x21,
      0x43, 0x80, 0x40, 0x25, 0xfc, 0x44, 0x9d, 0xea,
      0xfd, 0x50, 0xcc, 0x03, 0x1c, 0xa2, 0x57, 0xe0,
      0xb1, 0x94, 0xa6, 0x50, 0xa9, 0x12, 0x09, 0x0f,
  };
  static const uint8_t expected_eip712_message[WREN_EVM_DIGEST_LENGTH] = {
      0xc5, 0x2c, 0x0e, 0xe5, 0xd8, 0x42, 0x64, 0x47,
      0x18, 0x06, 0x29, 0x0a, 0x3f, 0x2c, 0x4c, 0xec,
      0xfc, 0x54, 0x90, 0x62, 0x6b, 0xf9, 0x12, 0xd0,
      0x1f, 0x24, 0x0d, 0x7a, 0x27, 0x4b, 0x37, 0x1e,
  };
  static const uint8_t expected_eip712_digest[WREN_EVM_DIGEST_LENGTH] = {
      0xbe, 0x60, 0x9a, 0xee, 0x34, 0x3f, 0xb3, 0xc4,
      0xb2, 0x8e, 0x1d, 0xf9, 0xe6, 0x32, 0xfc, 0xa6,
      0x4f, 0xcf, 0xae, 0xde, 0x20, 0xf0, 0x2e, 0x86,
      0x24, 0x4e, 0xfd, 0xdf, 0x30, 0x95, 0x7b, 0xd2,
  };
  static const uint8_t native_transfer_unsigned[] = {
      0x02, 0xf0, 0x01, 0x07, 0x84, 0x59, 0x68, 0x2f, 0x00, 0x85,
      0x06, 0xfc, 0x23, 0xac, 0x00, 0x82, 0x52, 0x08, 0x94, 0x11,
      0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11,
      0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x88,
      0x01, 0xb6, 0x9b, 0x4b, 0xa5, 0x74, 0x92, 0x00, 0x80, 0xc0,
  };
  static const uint8_t native_transfer_signature[WREN_EVM_SIGNATURE_LENGTH] = {
      0xb8, 0x09, 0x11, 0xfd, 0x31, 0x3d, 0xe0, 0x7a, 0x6f, 0x7c,
      0xf6, 0x68, 0x59, 0x87, 0xbb, 0xeb, 0x60, 0x30, 0xe4, 0x1a,
      0x9d, 0x27, 0xf1, 0x27, 0x95, 0x7b, 0x02, 0xb2, 0x86, 0x91,
      0x4d, 0x15, 0x4d, 0x08, 0x2d, 0x0b, 0x35, 0xb3, 0xd1, 0xa2,
      0xcf, 0xa0, 0x14, 0xaa, 0xb0, 0x75, 0xe5, 0x5e, 0xc6, 0x14,
      0xb7, 0xc7, 0x40, 0x88, 0x97, 0x3c, 0x1b, 0x0d, 0xaf, 0x92,
      0x27, 0x9c, 0xff, 0x3f, 0x00,
  };
  static const uint8_t expected_native_transfer_digest[WREN_EVM_DIGEST_LENGTH] = {
      0x5a, 0x08, 0xa2, 0x94, 0x6c, 0x18, 0xe2, 0xbd,
      0x0a, 0xce, 0xd5, 0xe1, 0xcd, 0xf8, 0x6e, 0x50,
      0xfd, 0x6d, 0xc2, 0x1b, 0x04, 0x2b, 0x06, 0x1f,
      0xc9, 0x52, 0x0b, 0xff, 0x79, 0x8b, 0x5d, 0x39,
  };
  static const uint8_t expected_native_transfer_hash[WREN_EVM_DIGEST_LENGTH] = {
      0x36, 0x82, 0x9c, 0x4b, 0xa1, 0x56, 0x48, 0x80,
      0xe2, 0xa3, 0x4c, 0x3a, 0x9a, 0x05, 0x5e, 0x38,
      0xbb, 0x30, 0xfa, 0xc0, 0xb3, 0x4e, 0x6e, 0xe1,
      0x5c, 0x79, 0xa9, 0x82, 0xf9, 0x26, 0x22, 0x9c,
  };
  static const uint8_t expected_native_transfer_signer[WREN_EVM_ADDRESS_LENGTH] = {
      0xf3, 0x9f, 0xd6, 0xe5, 0x1a, 0xad, 0x88, 0xf6, 0xf4, 0xce,
      0x6a, 0xb8, 0x82, 0x72, 0x79, 0xcf, 0xff, 0xb9, 0x22, 0x66,
  };
  static const uint8_t contract_code[] = {0x60, 0x00};
  static const uint8_t eip712_mail[] =
      "{\"types\":{\"EIP712Domain\":[{\"name\":\"name\",\"type\":\"string\"},"
      "{\"name\":\"version\",\"type\":\"string\"},{\"name\":\"chainId\","
      "\"type\":\"uint256\"},{\"name\":\"verifyingContract\",\"type\":\"address\"}],"
      "\"Person\":[{\"name\":\"name\",\"type\":\"string\"},{\"name\":\"wallet\","
      "\"type\":\"address\"}],\"Mail\":[{\"name\":\"from\",\"type\":\"Person\"},"
      "{\"name\":\"to\",\"type\":\"Person\"},{\"name\":\"contents\","
      "\"type\":\"string\"}]},\"primaryType\":\"Mail\",\"domain\":{\"name\":"
      "\"Ether Mail\",\"version\":\"1\",\"chainId\":1,\"verifyingContract\":"
      "\"0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC\"},\"message\":{\"from\":{"
      "\"name\":\"Cow\",\"wallet\":\"0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826\"},"
      "\"to\":{\"name\":\"Bob\",\"wallet\":\"0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB\"},"
      "\"contents\":\"Hello, Bob!\"}}";
  static const uint8_t active_chain[] = "eip155:1";
  uint8_t phrase[] =
      "abandon abandon abandon abandon abandon abandon abandon abandon "
      "abandon abandon abandon about";
  static const uint8_t path[] = "m/44'/60'/0'/0/0";
  uint8_t plaintext[WREN_VAULT_PLAINTEXT_LENGTH];
  uint8_t generated_private_key[WREN_PRIVATE_KEY_LENGTH];
  uint8_t address[WREN_EVM_ADDRESS_LENGTH];
  uint8_t aad[WREN_VAULT_AAD_LENGTH];
  uint8_t vault_id[WREN_VAULT_ID_LENGTH];
  uint8_t nonce[WREN_VAULT_NONCE_LENGTH] = {0};
  uint8_t ciphertext[WREN_VAULT_CIPHERTEXT_LENGTH] = {0};
  uint8_t tag[WREN_VAULT_TAG_LENGTH] = {0};
  uint8_t envelope[WREN_VAULT_ENVELOPE_LENGTH];
  uint8_t parsed_aad[WREN_VAULT_AAD_LENGTH];
  uint8_t parsed_ciphertext[WREN_VAULT_CIPHERTEXT_LENGTH];
  uint8_t parsed_tag[WREN_VAULT_TAG_LENGTH];
  uint8_t wipe_probe[4] = {1, 2, 3, 4};
  uint8_t personal_sign_digest[WREN_EVM_DIGEST_LENGTH];
  uint8_t signature[WREN_EVM_SIGNATURE_LENGTH];
  uint8_t recovered_address[WREN_EVM_ADDRESS_LENGTH];
  uint8_t invalid_signature[WREN_EVM_SIGNATURE_LENGTH];
  uint8_t overlapping_signature[WREN_EVM_SIGNATURE_LENGTH + WREN_EVM_ADDRESS_LENGTH];
  uint8_t eip712_review[4096];
  uint8_t eip712_analysis[WREN_EIP712_V4_ANALYSIS_LENGTH];
  size_t eip712_review_written = 0U;
  uint8_t native_transfer_analysis[WREN_NATIVE_TRANSFER_ANALYSIS_LENGTH];
  uint8_t native_transfer_raw[WREN_MAX_NATIVE_TRANSFER_SIGNED_LENGTH];
  size_t native_transfer_written = 0U;
  uint8_t native_transfer_hash[WREN_EVM_DIGEST_LENGTH];
  uint8_t native_transfer_signer[WREN_EVM_ADDRESS_LENGTH];
  uint8_t contract_call_analysis[WREN_CONTRACT_CALL_ANALYSIS_LENGTH];
  uint8_t contract_call_raw[WREN_MAX_CONTRACT_CALL_SIGNED_LENGTH];
  size_t contract_call_written = 0U;
  uint8_t contract_call_hash[WREN_EVM_DIGEST_LENGTH];
  uint8_t contract_call_signer[WREN_EVM_ADDRESS_LENGTH];
  uint8_t erc20_admission[WREN_ERC20_TRANSFER_ADMISSION_LENGTH] = {0};
  uint8_t erc20_analysis[WREN_ERC20_TRANSFER_ANALYSIS_LENGTH];
  uint8_t erc20_raw[WREN_MAX_NATIVE_TRANSFER_SIGNED_LENGTH];
  uint8_t erc20_hash[WREN_EVM_DIGEST_LENGTH];
  uint8_t erc20_signer[WREN_EVM_ADDRESS_LENGTH];
  size_t erc20_written = 99U;

  if (wren_core_abi_version() != 1U || wren_core_self_test() != 1U) {
    return 1;
  }

  /* Header constants, statuses, and both ERC-20 declarations must compile and agree with the
   * Rust ABI. The native-transfer bytes deliberately fail the exact ERC-20 native-value profile. */
  memcpy(erc20_admission, expected_native_transfer_signer, WREN_EVM_ADDRESS_LENGTH);
  erc20_admission[51U] = 1U;
  memset(erc20_admission + 52U, 2, WREN_EVM_DIGEST_LENGTH);
  memset(erc20_admission + 84U, 0x11, WREN_EVM_ADDRESS_LENGTH);
  memset(erc20_admission + 104U, 3, WREN_EVM_DIGEST_LENGTH);
  erc20_admission[136U] = 18U;
  memset(erc20_admission + 137U, 4, WREN_EVM_DIGEST_LENGTH);
  memset(erc20_analysis, 0xaa, sizeof(erc20_analysis));
  if (wren_erc20_transfer_analyze(
          native_transfer_unsigned, sizeof(native_transfer_unsigned), erc20_admission,
          sizeof(erc20_admission), erc20_analysis, sizeof(erc20_analysis)) !=
          WREN_CORE_STATUS_ERC20_TRANSFER_NONZERO_NATIVE_VALUE ||
      !all_zero(erc20_analysis, sizeof(erc20_analysis))) {
    return 21;
  }
  memset(erc20_raw, 0xaa, sizeof(erc20_raw));
  memset(erc20_hash, 0xaa, sizeof(erc20_hash));
  memset(erc20_signer, 0xaa, sizeof(erc20_signer));
  if (wren_erc20_transfer_finalize(
          native_transfer_unsigned, sizeof(native_transfer_unsigned), erc20_admission,
          sizeof(erc20_admission), expected_native_transfer_digest,
          sizeof(expected_native_transfer_digest), native_transfer_signature,
          sizeof(native_transfer_signature), erc20_raw, sizeof(erc20_raw), &erc20_written,
          erc20_hash, sizeof(erc20_hash), erc20_signer, sizeof(erc20_signer)) !=
          WREN_CORE_STATUS_ERC20_TRANSFER_NONZERO_NATIVE_VALUE ||
      erc20_written != 0U || !all_zero(erc20_raw, sizeof(erc20_raw)) ||
      !all_zero(erc20_hash, sizeof(erc20_hash)) || !all_zero(erc20_signer, sizeof(erc20_signer))) {
    return 22;
  }
  if (wren_core_wipe_secret_buffer(wipe_probe, sizeof(wipe_probe)) !=
          WREN_CORE_STATUS_OK ||
      !all_zero(wipe_probe, sizeof(wipe_probe))) {
    return 2;
  }

  memset(personal_sign_digest, 0xaa, sizeof(personal_sign_digest));
  if (wren_personal_sign_digest(NULL, 0U, personal_sign_digest,
                                sizeof(personal_sign_digest)) !=
          WREN_CORE_STATUS_OK ||
      memcmp(personal_sign_digest, expected_empty_personal_sign_digest,
             sizeof(personal_sign_digest)) != 0 ||
      wren_personal_sign_digest((const uint8_t *)"hello", 5U,
                                personal_sign_digest,
                                sizeof(personal_sign_digest)) !=
          WREN_CORE_STATUS_OK ||
      memcmp(personal_sign_digest, expected_hello_personal_sign_digest,
             sizeof(personal_sign_digest)) != 0) {
    return 3;
  }

  memset(eip712_review, 0xaa, sizeof(eip712_review));
  memset(eip712_analysis, 0xaa, sizeof(eip712_analysis));
  if (wren_eip712_v4_analyze(
          eip712_mail, sizeof(eip712_mail) - 1U, active_chain,
          sizeof(active_chain) - 1U, eip712_review, sizeof(eip712_review),
          &eip712_review_written, eip712_analysis, sizeof(eip712_analysis)) !=
          WREN_CORE_STATUS_OK ||
      eip712_review_written == 0U ||
      eip712_review_written >= sizeof(eip712_review) ||
      memcmp(eip712_analysis, expected_eip712_domain,
             WREN_EVM_DIGEST_LENGTH) != 0 ||
      memcmp(eip712_analysis + 32U, expected_eip712_message,
             WREN_EVM_DIGEST_LENGTH) != 0 ||
      memcmp(eip712_analysis + 64U, expected_eip712_digest,
             WREN_EVM_DIGEST_LENGTH) != 0 ||
      eip712_analysis[96] != 2U || eip712_analysis[96] == 1U ||
      eip712_analysis[97] != 0U ||
      eip712_analysis[98] != 0U || eip712_analysis[99] != 0U ||
      strstr((const char *)eip712_review,
             "\"permit\":{\"recognized\":false}") == NULL ||
      strstr((const char *)eip712_review, "\"version\":2}") == NULL ||
      strstr((const char *)eip712_review, "\"version\":1}") != NULL ||
      !all_zero(eip712_review + eip712_review_written,
                sizeof(eip712_review) - eip712_review_written)) {
    return 13;
  }

  memset(eip712_review, 0xaa, sizeof(eip712_review));
  memset(eip712_analysis, 0xaa, sizeof(eip712_analysis));
  eip712_review_written = 99U;
  if (wren_eip712_v4_analyze(
          (const uint8_t *)"{\"types\":{},\"types\":{}}", 23U, active_chain,
          sizeof(active_chain) - 1U, eip712_review, sizeof(eip712_review),
          &eip712_review_written, eip712_analysis, sizeof(eip712_analysis)) !=
          WREN_CORE_STATUS_EIP712_DUPLICATE_JSON_KEY ||
      eip712_review_written != 0U ||
      !all_zero(eip712_review, sizeof(eip712_review)) ||
      !all_zero(eip712_analysis, sizeof(eip712_analysis))) {
    return 14;
  }

  memset(native_transfer_analysis, 0xaa, sizeof(native_transfer_analysis));
  if (wren_native_transfer_analyze(
          native_transfer_unsigned, sizeof(native_transfer_unsigned),
          native_transfer_analysis, sizeof(native_transfer_analysis)) !=
          WREN_CORE_STATUS_OK ||
      memcmp(native_transfer_analysis + 212U,
             expected_native_transfer_digest, WREN_EVM_DIGEST_LENGTH) != 0 ||
      native_transfer_analysis[244U] != 1U ||
      !all_zero(native_transfer_analysis + 245U, 3U)) {
    return 15;
  }

  memset(native_transfer_raw, 0xaa, sizeof(native_transfer_raw));
  memset(native_transfer_hash, 0xaa, sizeof(native_transfer_hash));
  memset(native_transfer_signer, 0xaa, sizeof(native_transfer_signer));
  native_transfer_written = 99U;
  if (wren_native_transfer_finalize(
          native_transfer_unsigned, sizeof(native_transfer_unsigned),
          native_transfer_signature, sizeof(native_transfer_signature),
          native_transfer_raw, sizeof(native_transfer_raw),
          &native_transfer_written, native_transfer_hash,
          sizeof(native_transfer_hash), native_transfer_signer,
          sizeof(native_transfer_signer)) != WREN_CORE_STATUS_OK ||
      native_transfer_written != 118U ||
      memcmp(native_transfer_hash, expected_native_transfer_hash,
             sizeof(native_transfer_hash)) != 0 ||
      memcmp(native_transfer_signer, expected_native_transfer_signer,
             sizeof(native_transfer_signer)) != 0 ||
      !all_zero(native_transfer_raw + native_transfer_written,
                sizeof(native_transfer_raw) - native_transfer_written)) {
    return 16;
  }

  memset(native_transfer_analysis, 0xaa, sizeof(native_transfer_analysis));
  if (wren_native_transfer_analyze(
          native_transfer_unsigned, sizeof(native_transfer_unsigned),
          native_transfer_analysis, sizeof(native_transfer_analysis) - 1U) !=
          WREN_CORE_STATUS_INVALID_ARGUMENT ||
      all_zero(native_transfer_analysis, sizeof(native_transfer_analysis))) {
    return 17;
  }

  memset(contract_call_analysis, 0xaa, sizeof(contract_call_analysis));
  if (wren_contract_call_analyze(
          native_transfer_unsigned, sizeof(native_transfer_unsigned), NULL, 0U,
          contract_code, sizeof(contract_code), contract_call_analysis,
          sizeof(contract_call_analysis)) != WREN_CORE_STATUS_OK ||
      memcmp(contract_call_analysis + 276U, expected_native_transfer_digest,
             WREN_EVM_DIGEST_LENGTH) != 0 ||
      contract_call_analysis[340U] != 0U ||
      contract_call_analysis[341U] != 0U ||
      contract_call_analysis[342U] != 0U ||
      contract_call_analysis[343U] != 0U ||
      contract_call_analysis[344U] != 1U ||
      contract_call_analysis[345U] != 7U ||
      contract_call_analysis[346U] != 1U ||
      contract_call_analysis[347U] != 0U ||
      !all_zero(contract_call_analysis + 348U,
                sizeof(contract_call_analysis) - 348U)) {
    return 18;
  }

  memset(contract_call_raw, 0xaa, sizeof(contract_call_raw));
  memset(contract_call_hash, 0xaa, sizeof(contract_call_hash));
  memset(contract_call_signer, 0xaa, sizeof(contract_call_signer));
  contract_call_written = 99U;
  if (wren_contract_call_finalize(
          native_transfer_unsigned, sizeof(native_transfer_unsigned), NULL, 0U,
          contract_code, sizeof(contract_code), contract_call_analysis + 308U,
          WREN_EVM_DIGEST_LENGTH, native_transfer_signature,
          sizeof(native_transfer_signature), contract_call_raw,
          sizeof(contract_call_raw), &contract_call_written, contract_call_hash,
          sizeof(contract_call_hash), contract_call_signer,
          sizeof(contract_call_signer)) != WREN_CORE_STATUS_OK ||
      contract_call_written != native_transfer_written ||
      memcmp(contract_call_raw, native_transfer_raw,
             contract_call_written) != 0 ||
      memcmp(contract_call_hash, expected_native_transfer_hash,
             sizeof(contract_call_hash)) != 0 ||
      memcmp(contract_call_signer, expected_native_transfer_signer,
             sizeof(contract_call_signer)) != 0 ||
      !all_zero(contract_call_raw + contract_call_written,
                sizeof(contract_call_raw) - contract_call_written)) {
    return 19;
  }

  memset(contract_call_raw, 0xaa, sizeof(contract_call_raw));
  memset(contract_call_hash, 0xaa, sizeof(contract_call_hash));
  memset(contract_call_signer, 0xaa, sizeof(contract_call_signer));
  contract_call_written = 99U;
  contract_call_analysis[308U] ^= 1U;
  if (wren_contract_call_finalize(
          native_transfer_unsigned, sizeof(native_transfer_unsigned), NULL, 0U,
          contract_code, sizeof(contract_code), contract_call_analysis + 308U,
          WREN_EVM_DIGEST_LENGTH, native_transfer_signature,
          sizeof(native_transfer_signature), contract_call_raw,
          sizeof(contract_call_raw), &contract_call_written, contract_call_hash,
          sizeof(contract_call_hash), contract_call_signer,
          sizeof(contract_call_signer)) !=
          WREN_CORE_STATUS_CONTRACT_CALL_REVIEW_MISMATCH ||
      contract_call_written != 0U ||
      !all_zero(contract_call_raw, sizeof(contract_call_raw)) ||
      !all_zero(contract_call_hash, sizeof(contract_call_hash)) ||
      !all_zero(contract_call_signer, sizeof(contract_call_signer))) {
    return 20;
  }

  if (wren_vault_generate_vault_id(vault_id, sizeof(vault_id)) !=
          WREN_CORE_STATUS_OK ||
      wren_vault_build_envelope_header(vault_id, sizeof(vault_id), nonce,
                                       sizeof(nonce), aad, sizeof(aad)) !=
          WREN_CORE_STATUS_OK ||
      wren_vault_join_envelope(aad, sizeof(aad), ciphertext,
                               sizeof(ciphertext), tag, sizeof(tag), envelope,
                               sizeof(envelope)) != WREN_CORE_STATUS_OK ||
      wren_vault_parse_envelope(
          envelope, sizeof(envelope), parsed_aad, sizeof(parsed_aad),
          parsed_ciphertext, sizeof(parsed_ciphertext), parsed_tag,
          sizeof(parsed_tag)) != WREN_CORE_STATUS_OK ||
      memcmp(aad, parsed_aad, sizeof(aad)) != 0 ||
      memcmp(ciphertext, parsed_ciphertext, sizeof(ciphertext)) != 0 ||
      memcmp(tag, parsed_tag, sizeof(tag)) != 0) {
    return 4;
  }

  memset(plaintext, 0xaa, sizeof(plaintext));
  if (wren_vault_encode_mnemonic(phrase, sizeof(phrase) - 1U, plaintext,
                                 sizeof(plaintext)) != WREN_CORE_STATUS_OK ||
      !all_zero(phrase, sizeof(phrase) - 1U)) {
    return 5;
  }

  memset(generated_private_key, 0xaa, sizeof(generated_private_key));
  memset(plaintext, 0xaa, sizeof(plaintext));
  memset(address, 0xaa, sizeof(address));
  if (wren_vault_generate_private_key(generated_private_key,
                                      sizeof(generated_private_key)) !=
          WREN_CORE_STATUS_OK ||
      all_zero(generated_private_key, sizeof(generated_private_key)) ||
      wren_vault_encode_private_key(
          generated_private_key, sizeof(generated_private_key), plaintext,
          sizeof(plaintext)) != WREN_CORE_STATUS_OK ||
      !all_zero(generated_private_key, sizeof(generated_private_key)) ||
      wren_vault_derive_evm_address(plaintext, sizeof(plaintext), NULL, 0U,
                                    address, sizeof(address)) !=
          WREN_CORE_STATUS_OK ||
      !all_zero(plaintext, sizeof(plaintext)) ||
      all_zero(address, sizeof(address))) {
    return 23;
  }

  /* Restore the known mnemonic plaintext used by the following address check. */
  uint8_t address_phrase[] =
      "abandon abandon abandon abandon abandon abandon abandon abandon "
      "abandon abandon abandon about";
  if (wren_vault_encode_mnemonic(address_phrase, sizeof(address_phrase) - 1U,
                                 plaintext, sizeof(plaintext)) !=
          WREN_CORE_STATUS_OK) {
    return 24;
  }

  memset(address, 0xaa, sizeof(address));
  if (wren_vault_derive_evm_address(
          plaintext, sizeof(plaintext), path, sizeof(path) - 1U, address,
          sizeof(address)) != WREN_CORE_STATUS_OK ||
      !all_zero(plaintext, sizeof(plaintext)) ||
      memcmp(address, expected_address, sizeof(address)) != 0) {
    return 6;
  }

  uint8_t signing_phrase[] =
      "abandon abandon abandon abandon abandon abandon abandon abandon "
      "abandon abandon abandon about";
  memset(plaintext, 0xaa, sizeof(plaintext));
  memset(signature, 0xaa, sizeof(signature));
  memset(recovered_address, 0xaa, sizeof(recovered_address));
  if (wren_vault_encode_mnemonic(signing_phrase, sizeof(signing_phrase) - 1U,
                                 plaintext, sizeof(plaintext)) !=
          WREN_CORE_STATUS_OK ||
      wren_vault_sign_evm_digest(
          plaintext, sizeof(plaintext), path, sizeof(path) - 1U,
          personal_sign_digest, sizeof(personal_sign_digest), signature,
          sizeof(signature)) != WREN_CORE_STATUS_OK ||
      !all_zero(plaintext, sizeof(plaintext)) ||
      wren_evm_recover_address(
          personal_sign_digest, sizeof(personal_sign_digest), signature,
          sizeof(signature), recovered_address, sizeof(recovered_address)) !=
          WREN_CORE_STATUS_OK ||
      memcmp(recovered_address, expected_address, sizeof(recovered_address)) != 0) {
    return 7;
  }

  memcpy(invalid_signature, signature, sizeof(signature));
  invalid_signature[WREN_EVM_SIGNATURE_LENGTH - 1U] = 2U;
  memset(recovered_address, 0xaa, sizeof(recovered_address));
  if (wren_evm_recover_address(
          personal_sign_digest, sizeof(personal_sign_digest), invalid_signature,
          sizeof(invalid_signature), recovered_address, sizeof(recovered_address)) !=
          WREN_CORE_STATUS_INVALID_SIGNATURE ||
      !all_zero(recovered_address, sizeof(recovered_address))) {
    return 8;
  }

  memset(recovered_address, 0xaa, sizeof(recovered_address));
  if (wren_evm_recover_address(
          personal_sign_digest, sizeof(personal_sign_digest) - 1U, signature,
          sizeof(signature), recovered_address, sizeof(recovered_address)) !=
          WREN_CORE_STATUS_INVALID_ARGUMENT ||
      !all_zero(recovered_address, sizeof(recovered_address))) {
    return 9;
  }

  memset(recovered_address, 0xaa, sizeof(recovered_address));
  if (wren_evm_recover_address(
          personal_sign_digest, sizeof(personal_sign_digest), NULL,
          sizeof(signature), recovered_address, sizeof(recovered_address)) !=
          WREN_CORE_STATUS_INVALID_ARGUMENT ||
      !all_zero(recovered_address, sizeof(recovered_address))) {
    return 10;
  }

  memset(recovered_address, 0xaa, sizeof(recovered_address));
  if (wren_evm_recover_address(
          personal_sign_digest, sizeof(personal_sign_digest), signature,
          sizeof(signature), recovered_address, sizeof(recovered_address) - 1U) !=
          WREN_CORE_STATUS_INVALID_ARGUMENT ||
      all_zero(recovered_address, sizeof(recovered_address))) {
    return 11;
  }

  memcpy(overlapping_signature, signature, sizeof(signature));
  if (wren_evm_recover_address(
          personal_sign_digest, sizeof(personal_sign_digest), overlapping_signature,
          WREN_EVM_SIGNATURE_LENGTH,
          overlapping_signature + WREN_EVM_SIGNATURE_LENGTH - 1U,
          WREN_EVM_ADDRESS_LENGTH) != WREN_CORE_STATUS_INVALID_ARGUMENT ||
      !all_zero(overlapping_signature + WREN_EVM_SIGNATURE_LENGTH - 1U,
                WREN_EVM_ADDRESS_LENGTH)) {
    return 12;
  }

  return 0;
}
