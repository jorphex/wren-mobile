#ifndef WREN_CORE_H
#define WREN_CORE_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define WREN_VAULT_PLAINTEXT_LENGTH 64U
#define WREN_VAULT_AAD_LENGTH 44U
#define WREN_VAULT_CIPHERTEXT_LENGTH 64U
#define WREN_VAULT_TAG_LENGTH 16U
#define WREN_VAULT_ENVELOPE_LENGTH 124U
#define WREN_VAULT_ID_LENGTH 16U
#define WREN_VAULT_NONCE_LENGTH 12U
#define WREN_EVM_ADDRESS_LENGTH 20U
#define WREN_EVM_DIGEST_LENGTH 32U
#define WREN_EVM_SIGNATURE_LENGTH 65U
#define WREN_EIP712_V3_ANALYSIS_LENGTH 132U
#define WREN_EIP712_V4_ANALYSIS_LENGTH 100U
#define WREN_NATIVE_TRANSFER_ANALYSIS_LENGTH 248U
#define WREN_CONTRACT_CALL_ANALYSIS_LENGTH 1116U
#define WREN_CONTRACT_CALL_ANALYSIS_HEADER_LENGTH 348U
#define WREN_ERC20_TRANSFER_ANALYSIS_LENGTH 344U
#define WREN_ERC20_TRANSFER_ADMISSION_LENGTH 169U
#define WREN_EIP7702_REVOKE_ANALYSIS_LENGTH 312U
#define WREN_EIP1559_REPLACEMENT_ANALYSIS_LENGTH 616U
#define WREN_EIP1559_REPLACEMENT_ADMISSION_LENGTH 116U
#define WREN_PRIVATE_KEY_LENGTH 32U
#define WREN_MAX_DERIVATION_PATH_LENGTH 128U
#define WREN_MAX_MNEMONIC_PHRASE_LENGTH 256U
#define WREN_MAX_PERSONAL_SIGN_MESSAGE_LENGTH 8192U
#define WREN_MAX_EIP712_V3_PAYLOAD_LENGTH 32768U
#define WREN_MAX_EIP712_V3_CHAIN_ID_LENGTH 85U
#define WREN_MAX_EIP712_V3_REVIEW_LENGTH 262144U
#define WREN_MAX_EIP712_V4_PAYLOAD_LENGTH 32768U
#define WREN_MAX_EIP712_V4_CHAIN_ID_LENGTH 85U
#define WREN_MAX_EIP712_V4_REVIEW_LENGTH 262144U
#define WREN_MAX_NATIVE_TRANSFER_UNSIGNED_LENGTH 1024U
#define WREN_MAX_NATIVE_TRANSFER_SIGNED_LENGTH 1024U
#define WREN_MAX_CONTRACT_CALL_DATA_LENGTH 49152U
#define WREN_MAX_CONTRACT_CALL_CODE_LENGTH 24576U
#define WREN_MAX_CONTRACT_CALL_UNSIGNED_LENGTH 49408U
#define WREN_MAX_CONTRACT_CALL_SIGNED_LENGTH 49408U
#define WREN_MAX_SECRET_BUFFER_LENGTH 4096U
#define WREN_MAX_EIP7702_REVOKE_UNSIGNED_LENGTH 2048U
#define WREN_MAX_EIP7702_REVOKE_SIGNED_LENGTH 3072U
#define WREN_MAX_EIP1559_REPLACEMENT_UNSIGNED_LENGTH 49408U
#define WREN_MAX_EIP1559_REPLACEMENT_SIGNED_LENGTH 49408U
#define WREN_MAX_EIP1559_REPLACEMENT_CANDIDATE_SET_LENGTH 1581121U
#define WREN_MAX_WEB3_KEYSTORE_LENGTH 65536U
#define WREN_MAX_WEB3_KEYSTORE_PASSWORD_LENGTH 1024U

typedef enum WrenCoreStatus {
  WREN_CORE_STATUS_OK = 0,
  WREN_CORE_STATUS_INVALID_ARGUMENT = 1,
  WREN_CORE_STATUS_INVALID_MNEMONIC = 2,
  WREN_CORE_STATUS_INVALID_PRIVATE_KEY = 3,
  WREN_CORE_STATUS_INVALID_VAULT_PLAINTEXT = 4,
  WREN_CORE_STATUS_INVALID_DERIVATION_PATH = 5,
  WREN_CORE_STATUS_INVALID_DIGEST = 6,
  WREN_CORE_STATUS_RANDOMNESS_UNAVAILABLE = 7,
  WREN_CORE_STATUS_SIGNING_FAILED = 8,
  WREN_CORE_STATUS_INVALID_SECRET_KIND = 9,
  WREN_CORE_STATUS_BUFFER_TOO_SMALL = 10,
  WREN_CORE_STATUS_INVALID_VAULT_ENVELOPE = 11,
  WREN_CORE_STATUS_INVALID_SIGNATURE = 12,
  WREN_CORE_STATUS_EIP712_PAYLOAD_TOO_LARGE = 13,
  WREN_CORE_STATUS_EIP712_INVALID_CHAIN = 14,
  WREN_CORE_STATUS_EIP712_INVALID_JSON = 15,
  WREN_CORE_STATUS_EIP712_DUPLICATE_JSON_KEY = 16,
  WREN_CORE_STATUS_EIP712_JSON_TOO_DEEP = 17,
  WREN_CORE_STATUS_EIP712_JSON_TOO_COMPLEX = 18,
  WREN_CORE_STATUS_EIP712_INVALID_TYPED_DATA = 19,
  WREN_CORE_STATUS_EIP712_INVALID_TYPES = 20,
  WREN_CORE_STATUS_EIP712_INVALID_DOMAIN = 21,
  WREN_CORE_STATUS_EIP712_INVALID_MESSAGE = 22,
  WREN_CORE_STATUS_NATIVE_TRANSFER_INPUT_TOO_LONG = 23,
  WREN_CORE_STATUS_NATIVE_TRANSFER_INVALID_TYPE = 24,
  WREN_CORE_STATUS_NATIVE_TRANSFER_INVALID_RLP = 25,
  WREN_CORE_STATUS_NATIVE_TRANSFER_TRAILING_BYTES = 26,
  WREN_CORE_STATUS_NATIVE_TRANSFER_INVALID_FIELD_COUNT = 27,
  WREN_CORE_STATUS_NATIVE_TRANSFER_INVALID_CHAIN_ID = 28,
  WREN_CORE_STATUS_NATIVE_TRANSFER_INVALID_NONCE = 29,
  WREN_CORE_STATUS_NATIVE_TRANSFER_INVALID_PRIORITY_FEE = 30,
  WREN_CORE_STATUS_NATIVE_TRANSFER_INVALID_MAX_FEE = 31,
  WREN_CORE_STATUS_NATIVE_TRANSFER_INVALID_GAS_LIMIT = 32,
  WREN_CORE_STATUS_NATIVE_TRANSFER_INVALID_DESTINATION = 33,
  WREN_CORE_STATUS_NATIVE_TRANSFER_INVALID_VALUE = 34,
  WREN_CORE_STATUS_NATIVE_TRANSFER_NONEMPTY_DATA = 35,
  WREN_CORE_STATUS_NATIVE_TRANSFER_NONEMPTY_ACCESS_LIST = 36,
  WREN_CORE_STATUS_CONTRACT_CALL_INPUT_TOO_LONG = 37,
  WREN_CORE_STATUS_CONTRACT_CALL_INVALID_TYPE = 38,
  WREN_CORE_STATUS_CONTRACT_CALL_INVALID_RLP = 39,
  WREN_CORE_STATUS_CONTRACT_CALL_TRAILING_BYTES = 40,
  WREN_CORE_STATUS_CONTRACT_CALL_INVALID_FIELD_COUNT = 41,
  WREN_CORE_STATUS_CONTRACT_CALL_UNSUPPORTED_CHAIN = 42,
  WREN_CORE_STATUS_CONTRACT_CALL_INVALID_NONCE = 43,
  WREN_CORE_STATUS_CONTRACT_CALL_INVALID_PRIORITY_FEE = 44,
  WREN_CORE_STATUS_CONTRACT_CALL_INVALID_MAX_FEE = 45,
  WREN_CORE_STATUS_CONTRACT_CALL_INVALID_GAS_LIMIT = 46,
  WREN_CORE_STATUS_CONTRACT_CALL_INVALID_DESTINATION = 47,
  WREN_CORE_STATUS_CONTRACT_CALL_INVALID_VALUE = 48,
  WREN_CORE_STATUS_CONTRACT_CALL_DATA_TOO_LONG = 49,
  WREN_CORE_STATUS_CONTRACT_CALL_NONEMPTY_ACCESS_LIST = 50,
  WREN_CORE_STATUS_CONTRACT_CALL_SENDER_CODE_PRESENT = 51,
  WREN_CORE_STATUS_CONTRACT_CALL_TARGET_CODE_MISSING = 52,
  WREN_CORE_STATUS_CONTRACT_CALL_TARGET_CODE_TOO_LONG = 53,
  WREN_CORE_STATUS_CONTRACT_CALL_REVIEW_MISMATCH = 54,
  WREN_CORE_STATUS_ERC20_TRANSFER_INVALID_ADMISSION = 55,
  WREN_CORE_STATUS_ERC20_TRANSFER_INPUT_TOO_LONG = 56,
  WREN_CORE_STATUS_ERC20_TRANSFER_INVALID_TYPE = 57,
  WREN_CORE_STATUS_ERC20_TRANSFER_INVALID_RLP = 58,
  WREN_CORE_STATUS_ERC20_TRANSFER_TRAILING_BYTES = 59,
  WREN_CORE_STATUS_ERC20_TRANSFER_INVALID_FIELD_COUNT = 60,
  WREN_CORE_STATUS_ERC20_TRANSFER_INVALID_CHAIN_ID = 61,
  WREN_CORE_STATUS_ERC20_TRANSFER_INVALID_NONCE = 62,
  WREN_CORE_STATUS_ERC20_TRANSFER_INVALID_PRIORITY_FEE = 63,
  WREN_CORE_STATUS_ERC20_TRANSFER_INVALID_MAX_FEE = 64,
  WREN_CORE_STATUS_ERC20_TRANSFER_INVALID_GAS_LIMIT = 65,
  WREN_CORE_STATUS_ERC20_TRANSFER_INVALID_TOKEN = 66,
  WREN_CORE_STATUS_ERC20_TRANSFER_NONZERO_NATIVE_VALUE = 67,
  WREN_CORE_STATUS_ERC20_TRANSFER_INVALID_CALLDATA = 68,
  WREN_CORE_STATUS_ERC20_TRANSFER_NONEMPTY_ACCESS_LIST = 69,
  WREN_CORE_STATUS_ERC20_TRANSFER_REVIEW_MISMATCH = 70,
  WREN_CORE_STATUS_ERC20_TRANSFER_SIGNER_MISMATCH = 71,
  WREN_CORE_STATUS_EIP7702_REVOKE_INPUT_TOO_LONG = 72,
  WREN_CORE_STATUS_EIP7702_REVOKE_INVALID_TYPE = 73,
  WREN_CORE_STATUS_EIP7702_REVOKE_INVALID_RLP = 74,
  WREN_CORE_STATUS_EIP7702_REVOKE_TRAILING_BYTES = 75,
  WREN_CORE_STATUS_EIP7702_REVOKE_INVALID_FIELD_COUNT = 76,
  WREN_CORE_STATUS_EIP7702_REVOKE_INVALID_CHAIN_ID = 77,
  WREN_CORE_STATUS_EIP7702_REVOKE_INVALID_NONCE = 78,
  WREN_CORE_STATUS_EIP7702_REVOKE_INVALID_AUTHORIZATION_NONCE = 79,
  WREN_CORE_STATUS_EIP7702_REVOKE_INVALID_PRIORITY_FEE = 80,
  WREN_CORE_STATUS_EIP7702_REVOKE_INVALID_MAX_FEE = 81,
  WREN_CORE_STATUS_EIP7702_REVOKE_INVALID_GAS_LIMIT = 82,
  WREN_CORE_STATUS_EIP7702_REVOKE_INVALID_DESTINATION = 83,
  WREN_CORE_STATUS_EIP7702_REVOKE_NONZERO_VALUE = 84,
  WREN_CORE_STATUS_EIP7702_REVOKE_NONEMPTY_DATA = 85,
  WREN_CORE_STATUS_EIP7702_REVOKE_NONEMPTY_ACCESS_LIST = 86,
  WREN_CORE_STATUS_EIP7702_REVOKE_INVALID_AUTHORIZATION_LIST = 87,
  WREN_CORE_STATUS_EIP7702_REVOKE_INVALID_AUTHORIZATION_CHAIN = 88,
  WREN_CORE_STATUS_EIP7702_REVOKE_INVALID_AUTHORIZATION_ADDRESS = 89,
  WREN_CORE_STATUS_EIP7702_REVOKE_INVALID_AUTHORIZATION_SIGNATURE = 90,
  WREN_CORE_STATUS_EIP7702_REVOKE_TEMPLATE_MISMATCH = 91,
  WREN_CORE_STATUS_EIP7702_REVOKE_INVALID_SIGNATURE = 92,
  WREN_CORE_STATUS_EIP7702_REVOKE_SIGNED_TOO_LONG = 93,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_INPUT_TOO_LONG = 94,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_INVALID_TYPE = 95,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_INVALID_RLP = 96,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_TRAILING_BYTES = 97,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_INVALID_FIELD_COUNT = 98,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_INVALID_CHAIN_ID = 99,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_INVALID_NONCE = 100,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_INVALID_PRIORITY_FEE = 101,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_INVALID_MAX_FEE = 102,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_INVALID_GAS_LIMIT = 103,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_INVALID_DESTINATION = 104,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_INVALID_VALUE = 105,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_DATA_TOO_LONG = 106,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_NONEMPTY_ACCESS_LIST = 107,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_INVALID_PARENT_SIGNATURE = 108,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_INVALID_ADMISSION = 109,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_PARENT_SIGNER_MISMATCH = 110,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_PARENT_CHAIN_MISMATCH = 111,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_CHAIN_MISMATCH = 112,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_NONCE_MISMATCH = 113,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_INVALID_KIND = 114,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_SPEED_UP_MISMATCH = 115,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_CANCEL_MISMATCH = 116,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_INVALID_CANDIDATES = 117,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_PARENT_MISSING_FROM_CANDIDATES = 118,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_CANDIDATE_FEE_FLOOR = 119,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_REVIEW_MISMATCH = 120,
  WREN_CORE_STATUS_EIP1559_REPLACEMENT_INVALID_SIGNATURE = 121,
  WREN_CORE_STATUS_WEB3_KEYSTORE_MALFORMED = 122,
  WREN_CORE_STATUS_WEB3_KEYSTORE_RESOURCE_LIMIT = 123,
  WREN_CORE_STATUS_WEB3_KEYSTORE_UNSUPPORTED = 124,
  WREN_CORE_STATUS_WEB3_KEYSTORE_AUTHENTICATION_FAILED = 125,
  WREN_CORE_STATUS_PANIC = 255
} WrenCoreStatus;

/*
 * Buffer contract for every secret-bearing function:
 *
 * - Every non-empty pointer/length pair must identify valid memory for the entire call.
 * - Mutable and immutable ranges passed to one call must not overlap.
 * - Mutable secret inputs are wiped on every return path after pointer validation.
 * - Correctly sized output buffers are all zero on failure. Successful secret outputs belong to
 *   the caller and must be wiped by the caller.
 * - Paths and recovery phrases are UTF-8 bytes without a terminating NUL.
 * - No function allocates memory for the caller or lets a Rust panic cross this boundary.
 */

uint32_t wren_core_abi_version(void);
uint8_t wren_core_self_test(void);

int32_t wren_core_wipe_secret_buffer(
    uint8_t *secret,
    size_t secret_length);

/*
 * Hash exact reviewed EIP-191 personal_sign message bytes. The public message may be empty, is
 * limited to WREN_MAX_PERSONAL_SIGN_MESSAGE_LENGTH bytes, and is never interpreted as text.
 * digest_out must be exactly WREN_EVM_DIGEST_LENGTH bytes and is all zero on failure after its
 * range has been validated. Message and output ranges must not overlap.
 */
int32_t wren_personal_sign_digest(
    const uint8_t *message,
    size_t message_length,
    uint8_t *digest_out,
    size_t digest_out_length);

/*
 * Strictly parse and analyze exact UTF-8 eth_signTypedData_v3 JSON. Arrays and recursive types are
 * rejected; missing fields follow V3 tuple omission semantics and are explicit in review_out. The
 * active chain is a canonical CAIP-2 eip155 identifier. analysis_out is exactly
 * WREN_EIP712_V3_ANALYSIS_LENGTH bytes: domain separator [0,32), message hash [32,64), final digest
 * [64,96), exact input-byte Keccak commitment [96,128), review schema version one at 128, EIP-712
 * encoding version three at 129, generic risk flags at 130, and a reserved zero byte at 131. Every
 * input, output, and scalar range must be pairwise disjoint. Both outputs and review_written are
 * zero on failure after their ranges, alignment, and published capacities have been validated.
 */
int32_t wren_eip712_v3_analyze(
    const uint8_t *typed_data_json,
    size_t typed_data_json_length,
    const uint8_t *active_chain_id,
    size_t active_chain_id_length,
    uint8_t *review_out,
    size_t review_out_capacity,
    size_t *review_written,
    uint8_t *analysis_out,
    size_t analysis_out_length);

/*
 * Strictly parse and analyze exact UTF-8 eth_signTypedData_v4 JSON. The active chain is a
 * canonical CAIP-2 eip155 identifier. review_out receives a versioned display-safe JSON prefix
 * and stays zero-padded; review_written contains its byte length. analysis_out is exactly
 * WREN_EIP712_V4_ANALYSIS_LENGTH bytes: domain separator [0,32), message hash [32,64), final
 * digest [64,96), review schema version two at 96, generic risk flags at 97, and two reserved zero
 * bytes. Every input, output, and scalar range must be pairwise disjoint. Both outputs and
 * review_written are zero on failure after their ranges, alignment, and published capacities have
 * been validated.
 */
int32_t wren_eip712_v4_analyze(
    const uint8_t *typed_data_json,
    size_t typed_data_json_length,
    const uint8_t *active_chain_id,
    size_t active_chain_id_length,
    uint8_t *review_out,
    size_t review_out_capacity,
    size_t *review_written,
    uint8_t *analysis_out,
    size_t analysis_out_length);

/*
 * Strictly analyze exact canonical unsigned EIP-1559 native-transfer bytes. analysis_out is
 * exactly WREN_NATIVE_TRANSFER_ANALYSIS_LENGTH bytes: chain ID [0,32), nonce [32,64), maximum
 * priority fee [64,96), maximum fee [96,128), gas limit [128,160), and value [160,192) as
 * zero-padded big-endian words; destination [192,212); signing digest [212,244); schema version
 * one at 244; and three reserved zero bytes. Input and output must not overlap. The output is zero
 * on failure after its range has been validated.
 */
int32_t wren_native_transfer_analyze(
    const uint8_t *unsigned_transaction,
    size_t unsigned_transaction_length,
    uint8_t *analysis_out,
    size_t analysis_out_length);

/*
 * Analyze one exact signed type-2 parent and one exact unsigned type-2 replacement. admission is
 * exactly WREN_EIP1559_REPLACEMENT_ADMISSION_LENGTH bytes: selected signer [0,20), selected
 * chain word [20,52), configuration fingerprint [52,84), and intent fingerprint [84,116).
 * candidates is a bounded count/u16-length frame of 1-32 canonical unsigned type-2 candidates
 * strictly ordered by raw Keccak-256(unsigned-envelope) fingerprints; it includes the parent-derived
 * unsigned bytes exactly once. kind is zero for
 * Speed Up and one for Cancel. The 616-byte analysis layout is: parent transaction hash [0,32),
 * parent unsigned digest [32,64), replacement digest [64,96), review commitment [96,128),
 * candidate commitment [128,160), parent signer [160,180), chain [180,212), nonce [212,244),
 * old facts [244,428), new facts [428,612), kind [612], candidate count [613], schema [614], and
 * a reserved zero byte [615]. Each 184-byte fact block is priority/max/gas words [0,96), target
 * [96,116), value [116,148), calldata hash [148,180), and calldata length uint32 [180,184).
 * Every input and output must be pairwise disjoint; analysis_out is zero on failure.
 */
int32_t wren_eip1559_replacement_analyze(
    const uint8_t *signed_parent,
    size_t signed_parent_length,
    const uint8_t *replacement_unsigned,
    size_t replacement_unsigned_length,
    const uint8_t *admission,
    size_t admission_length,
    uint8_t kind,
    const uint8_t *candidates,
    size_t candidates_length,
    uint8_t *analysis_out,
    size_t analysis_out_length);

/*
 * Re-run the replacement analyzer, require exactly the review commitment returned in analysis
 * [96,128), and attach one canonical low-S r || s || yParity signature. The output raw envelope
 * is zero-padded and its exact length is written to raw_transaction_written. All outputs and the
 * scalar are zero on later failure. Every immutable and mutable range must be pairwise disjoint.
 */
int32_t wren_eip1559_replacement_finalize(
    const uint8_t *signed_parent,
    size_t signed_parent_length,
    const uint8_t *replacement_unsigned,
    size_t replacement_unsigned_length,
    const uint8_t *admission,
    size_t admission_length,
    uint8_t kind,
    const uint8_t *candidates,
    size_t candidates_length,
    const uint8_t *reviewed_commitment,
    size_t reviewed_commitment_length,
    const uint8_t *signature,
    size_t signature_length,
    uint8_t *raw_transaction_out,
    size_t raw_transaction_out_capacity,
    size_t *raw_transaction_written,
    uint8_t *transaction_hash_out,
    size_t transaction_hash_out_length,
    uint8_t *recovered_signer_out,
    size_t recovered_signer_out_length);

/* Strictly analyze a type-4 self-revocation template. The template contains one zero-address
 * authorization with the fixed qualification placeholder signature. The 312-byte analysis is
 * chain, n, n+1, n+2, fee/gas words, authority, template digest, authorization digest, schema one,
 * and zero reserved bytes. */
int32_t wren_eip7702_revoke_analyze(
    const uint8_t *template_bytes,
    size_t template_length,
    const uint8_t *authority,
    size_t authority_length,
    uint8_t *analysis_out,
    size_t analysis_out_length);

/* Replace only the one authorization signature and attach one outer signature. Outputs are zero
 * on failure after validation; raw_transaction_written receives the exact signed length. */
int32_t wren_eip7702_revoke_finalize(
    const uint8_t *template_bytes,
    size_t template_length,
    const uint8_t *authority,
    size_t authority_length,
    const uint8_t *authorization_signature,
    size_t authorization_signature_length,
    const uint8_t *outer_signature,
    size_t outer_signature_length,
    uint8_t *raw_transaction_out,
    size_t raw_transaction_out_capacity,
    size_t *raw_transaction_written,
    uint8_t *transaction_hash_out,
    size_t transaction_hash_out_length,
    uint8_t *recovered_signer_out,
    size_t recovered_signer_out_length,
    uint8_t *recovered_authorization_out,
    size_t recovered_authorization_out_length);

/* Compute the outer type-4 digest after replacing the one authorization signature. */
int32_t wren_eip7702_revoke_outer_digest(
    const uint8_t *template_bytes,
    size_t template_length,
    const uint8_t *authority,
    size_t authority_length,
    const uint8_t *authorization_signature,
    size_t authorization_signature_length,
    uint8_t *digest_out,
    size_t digest_out_length);

/*
 * Revalidate exact unsigned transfer bytes and attach an exact canonical r || s || yParity
 * signature. raw_transaction_out capacity must be between one and
 * WREN_MAX_NATIVE_TRANSFER_SIGNED_LENGTH bytes; the canonical signed envelope is a zero-padded
 * prefix and raw_transaction_written receives its exact length. transaction_hash_out and
 * recovered_signer_out have their fixed published lengths. Every range and the aligned size_t
 * scalar must be pairwise disjoint. All outputs and the scalar are zero on later failure.
 */
int32_t wren_native_transfer_finalize(
    const uint8_t *unsigned_transaction,
    size_t unsigned_transaction_length,
    const uint8_t *signature,
    size_t signature_length,
    uint8_t *raw_transaction_out,
    size_t raw_transaction_out_capacity,
    size_t *raw_transaction_written,
    uint8_t *transaction_hash_out,
    size_t transaction_hash_out_length,
    uint8_t *recovered_signer_out,
    size_t recovered_signer_out_length);

/* Exact ERC-20 transfer admission is [selected signer(20), chain ID(32), config fingerprint(32),
 * token contract(20), canonical token-provenance fingerprint(32), decimals(1), and canonical
 * framed preflight/review fingerprint(32)]. Analysis is exactly 344 bytes: chain/nonce/fees/gas
 * [0,160), token [160,180), recipient [180,200), amount [200,232), digest [232,264), commitment
 * [264,296), schema one at 296, then zero reserved bytes. */
int32_t wren_erc20_transfer_analyze(
    const uint8_t *unsigned_transaction,
    size_t unsigned_transaction_length,
    const uint8_t *admission,
    size_t admission_length,
    uint8_t *analysis_out,
    size_t analysis_out_length);

int32_t wren_erc20_transfer_finalize(
    const uint8_t *unsigned_transaction,
    size_t unsigned_transaction_length,
    const uint8_t *admission,
    size_t admission_length,
    const uint8_t *reviewed_commitment,
    size_t reviewed_commitment_length,
    const uint8_t *signature,
    size_t signature_length,
    uint8_t *raw_transaction_out,
    size_t raw_transaction_out_capacity,
    size_t *raw_transaction_written,
    uint8_t *transaction_hash_out,
    size_t transaction_hash_out_length,
    uint8_t *recovered_signer_out,
    size_t recovered_signer_out_length);

/*
 * Strictly analyze exact canonical unsigned EIP-1559 single-contract-call bytes against exact
 * sender and target code observations. analysis_out holds a 348-byte header plus calldata,
 * with optional zero padding up to WREN_MAX_CONTRACT_CALL_DATA_LENGTH bytes after the header.
 * The header contains chain ID [0,32), nonce [32,64), maximum priority fee
 * [64,96), maximum fee [96,128), gas limit [128,160), and value [160,192) as zero-padded
 * big-endian words; destination [192,212), zero-filled for creation; calldata keccak [212,244); target-code keccak
 * [244,276); signing digest [276,308); review commitment [308,340); calldata length as a
 * big-endian uint32 [340,344); schema version one at 344; risk flags at 345; target
 * classification at 346 (1 for a contract, 2 for delegation, 3 for creation); a reserved zero byte at 347;
 * and exact calldata followed by zero padding
 * from offset 348. Every input and the output must be pairwise disjoint. The output is zero on
 * failure after its range has been validated.
 */
int32_t wren_contract_call_analyze(
    const uint8_t *unsigned_transaction,
    size_t unsigned_transaction_length,
    const uint8_t *sender_code,
    size_t sender_code_length,
    const uint8_t *target_code,
    size_t target_code_length,
    uint8_t *analysis_out,
    size_t analysis_out_length);

/*
 * Revalidate the exact unsigned transaction and code observations, require the exact reviewed
 * commitment produced by wren_contract_call_analyze, and attach an exact canonical
 * r || s || yParity signature. raw_transaction_out capacity must be between one and
 * WREN_MAX_CONTRACT_CALL_SIGNED_LENGTH bytes. Every input, output, and the aligned size_t scalar
 * must be pairwise disjoint. All outputs and the scalar are zero on later failure.
 */
int32_t wren_contract_call_finalize(
    const uint8_t *unsigned_transaction,
    size_t unsigned_transaction_length,
    const uint8_t *sender_code,
    size_t sender_code_length,
    const uint8_t *target_code,
    size_t target_code_length,
    const uint8_t *reviewed_commitment,
    size_t reviewed_commitment_length,
    const uint8_t *signature,
    size_t signature_length,
    uint8_t *raw_transaction_out,
    size_t raw_transaction_out_capacity,
    size_t *raw_transaction_written,
    uint8_t *transaction_hash_out,
    size_t transaction_hash_out_length,
    uint8_t *recovered_signer_out,
    size_t recovered_signer_out_length);

/*
 * Recover the EVM address for an exact reviewed digest and a canonical recoverable signature.
 * digest must be exactly WREN_EVM_DIGEST_LENGTH bytes. signature must be exactly
 * WREN_EVM_SIGNATURE_LENGTH bytes encoded as r || s || yParity, where yParity is 0 or 1 and s is
 * canonical low-S. address_out must be exactly WREN_EVM_ADDRESS_LENGTH bytes and is all zero on
 * every failure after its range has been validated. All three ranges must not overlap.
 */
int32_t wren_evm_recover_address(
    const uint8_t *digest,
    size_t digest_length,
    const uint8_t *signature,
    size_t signature_length,
    uint8_t *address_out,
    size_t address_out_length);

int32_t wren_vault_generate_vault_id(
    uint8_t *vault_id_out,
    size_t vault_id_out_length);

int32_t wren_vault_build_envelope_header(
    const uint8_t *vault_id,
    size_t vault_id_length,
    const uint8_t *nonce,
    size_t nonce_length,
    uint8_t *aad_out,
    size_t aad_out_length);

int32_t wren_vault_join_envelope(
    const uint8_t *aad,
    size_t aad_length,
    const uint8_t *ciphertext,
    size_t ciphertext_length,
    const uint8_t *tag,
    size_t tag_length,
    uint8_t *envelope_out,
    size_t envelope_out_length);

int32_t wren_vault_parse_envelope(
    const uint8_t *envelope,
    size_t envelope_length,
    uint8_t *aad_out,
    size_t aad_out_length,
    uint8_t *ciphertext_out,
    size_t ciphertext_out_length,
    uint8_t *tag_out,
    size_t tag_out_length);

int32_t wren_vault_generate_mnemonic(
    uint32_t word_count,
    uint8_t *plaintext_out,
    size_t plaintext_out_length);

int32_t wren_vault_generate_private_key(
    uint8_t *private_key_out,
    size_t private_key_out_length);

/*
 * Authenticate strict UTF-8 Web3 Secret Storage V3 using PBKDF2-HMAC-SHA256 and AES-128-CTR.
 * keystore_json and password must be writable, must use their exact logical byte lengths, and are
 * wiped on every return path after their respective pointer ranges are validated. All four ranges
 * must be pairwise non-overlapping. On success, plaintext_out receives exactly
 * WREN_VAULT_PLAINTEXT_LENGTH canonical private-key plaintext bytes and address_out receives the
 * derived WREN_EVM_ADDRESS_LENGTH bytes. Both correctly sized outputs are all zero on failure.
 * Scrypt and V1 are reported as unsupported and are never processed.
 */
int32_t wren_vault_import_web3_keystore_v3(
    uint8_t *keystore_json,
    size_t keystore_json_length,
    uint8_t *password,
    size_t password_length,
    uint8_t *plaintext_out,
    size_t plaintext_out_length,
    uint8_t *address_out,
    size_t address_out_length);

int32_t wren_vault_encode_mnemonic(
    uint8_t *phrase,
    size_t phrase_length,
    uint8_t *plaintext_out,
    size_t plaintext_out_length);

int32_t wren_vault_encode_private_key(
    uint8_t *private_key,
    size_t private_key_length,
    uint8_t *plaintext_out,
    size_t plaintext_out_length);

int32_t wren_vault_derive_evm_address(
    uint8_t *plaintext,
    size_t plaintext_length,
    const uint8_t *path,
    size_t path_length,
    uint8_t *address_out,
    size_t address_out_length);

int32_t wren_vault_sign_evm_digest(
    uint8_t *plaintext,
    size_t plaintext_length,
    const uint8_t *path,
    size_t path_length,
    const uint8_t *digest,
    size_t digest_length,
    uint8_t *signature_out,
    size_t signature_out_length);

int32_t wren_vault_export_mnemonic(
    uint8_t *plaintext,
    size_t plaintext_length,
    uint8_t *phrase_out,
    size_t phrase_out_capacity,
    size_t *phrase_written);

int32_t wren_vault_export_private_key(
    uint8_t *plaintext,
    size_t plaintext_length,
    uint8_t *private_key_out,
    size_t private_key_out_length);

#ifdef __cplusplus
}
#endif

#endif
