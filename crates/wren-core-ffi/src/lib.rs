//! Stable caller-owned native ABI for Wren's Rust core.
//!
//! Secret inputs are mutable because this boundary clears them on every return path after pointer
//! validation. Rust never allocates memory for a foreign caller and never lets a panic cross the
//! ABI. The Expo module does not expose these functions to JavaScript.

#![deny(unsafe_op_in_unsafe_fn)]

use std::{
    panic::{AssertUnwindSafe, catch_unwind},
    ptr, slice, str,
    sync::atomic::{Ordering, compiler_fence},
};

use wren_core::{
    CONTRACT_CALL_REVIEW_SCHEMA_VERSION, ContractCallAdmission, ContractCallError, CoreError,
    DEFAULT_EVM_DERIVATION_PATH, ERC20_TRANSFER_REVIEW_SCHEMA_VERSION, Eip712V4Error,
    Eip1559ReplacementAdmission, Eip1559ReplacementError, Eip1559ReplacementKind,
    Erc20TransferAdmission, Erc20TransferError, EvmAddress, MAX_CONTRACT_CALL_CODE_LENGTH,
    MAX_CONTRACT_CALL_DATA_LENGTH, MAX_CONTRACT_CALL_SIGNED_LENGTH,
    MAX_CONTRACT_CALL_UNSIGNED_LENGTH, MAX_EIP712_V3_CHAIN_ID_LENGTH, MAX_EIP712_V3_PAYLOAD_LENGTH,
    MAX_EIP712_V3_REVIEW_LENGTH, MAX_EIP712_V4_CHAIN_ID_LENGTH, MAX_EIP712_V4_PAYLOAD_LENGTH,
    MAX_EIP712_V4_REVIEW_LENGTH, MAX_EIP1559_REPLACEMENT_CANDIDATE_SET_LENGTH,
    MAX_EIP1559_REPLACEMENT_SIGNED_LENGTH, MAX_EIP1559_REPLACEMENT_UNSIGNED_LENGTH,
    MAX_EIP7702_REVOKE_SIGNED_LENGTH, MAX_EIP7702_REVOKE_UNSIGNED_LENGTH,
    MAX_NATIVE_TRANSFER_UNSIGNED_LENGTH, MAX_WEB3_KEYSTORE_LENGTH,
    MAX_WEB3_KEYSTORE_PASSWORD_LENGTH, NativeTransferError, SecretMnemonic, SecretPrivateKey,
    VAULT_AAD_LENGTH, VAULT_CIPHERTEXT_LENGTH, VAULT_ENVELOPE_LENGTH, VAULT_ID_LENGTH,
    VAULT_NONCE_LENGTH, VAULT_PLAINTEXT_LENGTH, VAULT_TAG_LENGTH, VaultEnvelope,
    VaultEnvelopeHeader, VaultId, VaultSecret, Web3KeystoreError, analyze_admitted_contract_call,
    analyze_contract_call, analyze_eip712_v3, analyze_eip712_v4, analyze_eip1559_replacement,
    analyze_eip7702_revoke, analyze_erc20_transfer, analyze_native_transfer,
    eip7702_revoke_outer_digest, finalize_admitted_contract_call, finalize_contract_call,
    finalize_eip1559_replacement, finalize_eip7702_revoke, finalize_erc20_transfer,
    finalize_native_transfer, import_web3_keystore_v3, personal_sign_digest, recover_evm_address,
};

#[cfg(target_os = "android")]
use core::ffi::c_void;
#[cfg(target_os = "android")]
use jni::{
    Env, EnvUnowned, Outcome,
    errors::Error as JniError,
    objects::{JByteBuffer, JObject},
};

/// Current native ABI contract version.
pub const ABI_VERSION: u32 = 1;
const EVM_ADDRESS_LENGTH: usize = 20;
const EVM_DIGEST_LENGTH: usize = 32;
const EVM_SIGNATURE_LENGTH: usize = 65;
const EIP712_V3_ANALYSIS_LENGTH: usize = 132;
const EIP712_V3_REVIEW_SCHEMA_VERSION: u8 = 1;
const EIP712_V3_ENCODING_VERSION: u8 = 3;
const EIP712_V4_ANALYSIS_LENGTH: usize = 100;
const EIP712_V4_REVIEW_SCHEMA_VERSION: u8 = 2;
const NATIVE_TRANSFER_ANALYSIS_LENGTH: usize = 248;
const MAX_NATIVE_TRANSFER_SIGNED_LENGTH: usize = MAX_NATIVE_TRANSFER_UNSIGNED_LENGTH;
const CONTRACT_CALL_ANALYSIS_HEADER_LENGTH: usize = 348;
#[cfg(test)]
const CONTRACT_CALL_ANALYSIS_LENGTH: usize = 1_116;
const ERC20_TRANSFER_ANALYSIS_LENGTH: usize = 344;
const ERC20_TRANSFER_ADMISSION_LENGTH: usize = 169;
const EIP7702_REVOKE_ANALYSIS_LENGTH: usize = wren_core::EIP7702_REVOKE_ANALYSIS_LENGTH;
const EIP1559_REPLACEMENT_ANALYSIS_LENGTH: usize = 616;
const EIP1559_REPLACEMENT_ADMISSION_LENGTH: usize = 116;
const PRIVATE_KEY_LENGTH: usize = 32;
const MAX_DERIVATION_PATH_LENGTH: usize = 128;
const MAX_MNEMONIC_PHRASE_LENGTH: usize = 256;
const MAX_PERSONAL_SIGN_MESSAGE_LENGTH: usize = 8192;
const MAX_SECRET_BUFFER_LENGTH: usize = 4096;

const SELF_TEST_MNEMONIC: &str =
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const SELF_TEST_ADDRESS: [u8; EVM_ADDRESS_LENGTH] = [
    0x98, 0x58, 0xef, 0xfd, 0x23, 0x2b, 0x40, 0x33, 0xe4, 0x7d, 0x90, 0x00, 0x3d, 0x41, 0xec, 0x34,
    0xec, 0xae, 0xda, 0x94,
];

/// Stable generic status values returned by secret-bearing ABI calls.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(i32)]
pub enum WrenCoreStatus {
    Ok = 0,
    InvalidArgument = 1,
    InvalidMnemonic = 2,
    InvalidPrivateKey = 3,
    InvalidVaultPlaintext = 4,
    InvalidDerivationPath = 5,
    InvalidDigest = 6,
    RandomnessUnavailable = 7,
    SigningFailed = 8,
    InvalidSecretKind = 9,
    BufferTooSmall = 10,
    InvalidVaultEnvelope = 11,
    InvalidSignature = 12,
    Eip712PayloadTooLarge = 13,
    Eip712InvalidChain = 14,
    Eip712InvalidJson = 15,
    Eip712DuplicateJsonKey = 16,
    Eip712JsonTooDeep = 17,
    Eip712JsonTooComplex = 18,
    Eip712InvalidTypedData = 19,
    Eip712InvalidTypes = 20,
    Eip712InvalidDomain = 21,
    Eip712InvalidMessage = 22,
    NativeTransferInputTooLong = 23,
    NativeTransferInvalidType = 24,
    NativeTransferInvalidRlp = 25,
    NativeTransferTrailingBytes = 26,
    NativeTransferInvalidFieldCount = 27,
    NativeTransferInvalidChainId = 28,
    NativeTransferInvalidNonce = 29,
    NativeTransferInvalidPriorityFee = 30,
    NativeTransferInvalidMaxFee = 31,
    NativeTransferInvalidGasLimit = 32,
    NativeTransferInvalidDestination = 33,
    NativeTransferInvalidValue = 34,
    NativeTransferNonEmptyData = 35,
    NativeTransferNonEmptyAccessList = 36,
    ContractCallInputTooLong = 37,
    ContractCallInvalidType = 38,
    ContractCallInvalidRlp = 39,
    ContractCallTrailingBytes = 40,
    ContractCallInvalidFieldCount = 41,
    ContractCallUnsupportedChain = 42,
    ContractCallInvalidNonce = 43,
    ContractCallInvalidPriorityFee = 44,
    ContractCallInvalidMaxFee = 45,
    ContractCallInvalidGasLimit = 46,
    ContractCallInvalidDestination = 47,
    ContractCallInvalidValue = 48,
    ContractCallDataTooLong = 49,
    ContractCallNonEmptyAccessList = 50,
    ContractCallSenderCodePresent = 51,
    ContractCallTargetCodeMissing = 52,
    ContractCallTargetCodeTooLong = 53,
    ContractCallReviewMismatch = 54,
    Erc20TransferInvalidAdmission = 55,
    Erc20TransferInputTooLong = 56,
    Erc20TransferInvalidType = 57,
    Erc20TransferInvalidRlp = 58,
    Erc20TransferTrailingBytes = 59,
    Erc20TransferInvalidFieldCount = 60,
    Erc20TransferInvalidChainId = 61,
    Erc20TransferInvalidNonce = 62,
    Erc20TransferInvalidPriorityFee = 63,
    Erc20TransferInvalidMaxFee = 64,
    Erc20TransferInvalidGasLimit = 65,
    Erc20TransferInvalidToken = 66,
    Erc20TransferNonZeroNativeValue = 67,
    Erc20TransferInvalidCalldata = 68,
    Erc20TransferNonEmptyAccessList = 69,
    Erc20TransferReviewMismatch = 70,
    Erc20TransferSignerMismatch = 71,
    Eip7702RevokeInputTooLong = 72,
    Eip7702RevokeInvalidType = 73,
    Eip7702RevokeInvalidRlp = 74,
    Eip7702RevokeTrailingBytes = 75,
    Eip7702RevokeInvalidFieldCount = 76,
    Eip7702RevokeInvalidChainId = 77,
    Eip7702RevokeInvalidNonce = 78,
    Eip7702RevokeInvalidAuthorizationNonce = 79,
    Eip7702RevokeInvalidPriorityFee = 80,
    Eip7702RevokeInvalidMaxFee = 81,
    Eip7702RevokeInvalidGasLimit = 82,
    Eip7702RevokeInvalidDestination = 83,
    Eip7702RevokeNonZeroValue = 84,
    Eip7702RevokeNonEmptyData = 85,
    Eip7702RevokeNonEmptyAccessList = 86,
    Eip7702RevokeInvalidAuthorizationList = 87,
    Eip7702RevokeInvalidAuthorizationChain = 88,
    Eip7702RevokeInvalidAuthorizationAddress = 89,
    Eip7702RevokeInvalidAuthorizationSignature = 90,
    Eip7702RevokeTemplateMismatch = 91,
    Eip7702RevokeInvalidSignature = 92,
    Eip7702RevokeSignedTooLong = 93,
    Eip1559ReplacementInputTooLong = 94,
    Eip1559ReplacementInvalidType = 95,
    Eip1559ReplacementInvalidRlp = 96,
    Eip1559ReplacementTrailingBytes = 97,
    Eip1559ReplacementInvalidFieldCount = 98,
    Eip1559ReplacementInvalidChainId = 99,
    Eip1559ReplacementInvalidNonce = 100,
    Eip1559ReplacementInvalidPriorityFee = 101,
    Eip1559ReplacementInvalidMaxFee = 102,
    Eip1559ReplacementInvalidGasLimit = 103,
    Eip1559ReplacementInvalidDestination = 104,
    Eip1559ReplacementInvalidValue = 105,
    Eip1559ReplacementDataTooLong = 106,
    Eip1559ReplacementNonEmptyAccessList = 107,
    Eip1559ReplacementInvalidParentSignature = 108,
    Eip1559ReplacementInvalidAdmission = 109,
    Eip1559ReplacementParentSignerMismatch = 110,
    Eip1559ReplacementParentChainMismatch = 111,
    Eip1559ReplacementChainMismatch = 112,
    Eip1559ReplacementNonceMismatch = 113,
    Eip1559ReplacementInvalidKind = 114,
    Eip1559ReplacementSpeedUpMismatch = 115,
    Eip1559ReplacementCancelMismatch = 116,
    Eip1559ReplacementInvalidCandidates = 117,
    Eip1559ReplacementParentMissingFromCandidates = 118,
    Eip1559ReplacementCandidateFeeFloor = 119,
    Eip1559ReplacementReviewMismatch = 120,
    Eip1559ReplacementInvalidSignature = 121,
    Web3KeystoreMalformed = 122,
    Web3KeystoreResourceLimit = 123,
    Web3KeystoreUnsupported = 124,
    Web3KeystoreAuthenticationFailed = 125,
    Panic = 255,
}

impl From<Web3KeystoreError> for WrenCoreStatus {
    fn from(error: Web3KeystoreError) -> Self {
        match error {
            Web3KeystoreError::Malformed => Self::Web3KeystoreMalformed,
            Web3KeystoreError::ResourceLimit => Self::Web3KeystoreResourceLimit,
            Web3KeystoreError::Unsupported => Self::Web3KeystoreUnsupported,
            Web3KeystoreError::AuthenticationFailed => Self::Web3KeystoreAuthenticationFailed,
        }
    }
}

impl From<Eip1559ReplacementError> for WrenCoreStatus {
    fn from(error: Eip1559ReplacementError) -> Self {
        use Eip1559ReplacementError as E;
        match error {
            E::InputTooLong => Self::Eip1559ReplacementInputTooLong,
            E::InvalidTransactionType => Self::Eip1559ReplacementInvalidType,
            E::InvalidRlp => Self::Eip1559ReplacementInvalidRlp,
            E::TrailingBytes => Self::Eip1559ReplacementTrailingBytes,
            E::InvalidFieldCount => Self::Eip1559ReplacementInvalidFieldCount,
            E::InvalidChainId => Self::Eip1559ReplacementInvalidChainId,
            E::InvalidNonce => Self::Eip1559ReplacementInvalidNonce,
            E::InvalidMaxPriorityFeePerGas => Self::Eip1559ReplacementInvalidPriorityFee,
            E::InvalidMaxFeePerGas => Self::Eip1559ReplacementInvalidMaxFee,
            E::InvalidGasLimit => Self::Eip1559ReplacementInvalidGasLimit,
            E::InvalidDestination => Self::Eip1559ReplacementInvalidDestination,
            E::InvalidValue => Self::Eip1559ReplacementInvalidValue,
            E::DataTooLong => Self::Eip1559ReplacementDataTooLong,
            E::NonEmptyAccessList => Self::Eip1559ReplacementNonEmptyAccessList,
            E::InvalidParentSignature => Self::Eip1559ReplacementInvalidParentSignature,
            E::InvalidAdmission => Self::Eip1559ReplacementInvalidAdmission,
            E::ParentSignerMismatch => Self::Eip1559ReplacementParentSignerMismatch,
            E::ParentChainMismatch => Self::Eip1559ReplacementParentChainMismatch,
            E::ReplacementChainMismatch => Self::Eip1559ReplacementChainMismatch,
            E::ReplacementNonceMismatch => Self::Eip1559ReplacementNonceMismatch,
            E::InvalidKind => Self::Eip1559ReplacementInvalidKind,
            E::SpeedUpMismatch => Self::Eip1559ReplacementSpeedUpMismatch,
            E::CancelMismatch => Self::Eip1559ReplacementCancelMismatch,
            E::InvalidCandidates => Self::Eip1559ReplacementInvalidCandidates,
            E::ParentMissingFromCandidates => Self::Eip1559ReplacementParentMissingFromCandidates,
            E::CandidateFeeFloor => Self::Eip1559ReplacementCandidateFeeFloor,
            E::ReviewMismatch => Self::Eip1559ReplacementReviewMismatch,
            E::InvalidSignature => Self::Eip1559ReplacementInvalidSignature,
        }
    }
}

impl From<wren_core::Eip7702RevokeError> for WrenCoreStatus {
    fn from(error: wren_core::Eip7702RevokeError) -> Self {
        use wren_core::Eip7702RevokeError as E;
        match error {
            E::InputTooLong => Self::Eip7702RevokeInputTooLong,
            E::InvalidTransactionType => Self::Eip7702RevokeInvalidType,
            E::InvalidRlp => Self::Eip7702RevokeInvalidRlp,
            E::TrailingBytes => Self::Eip7702RevokeTrailingBytes,
            E::InvalidFieldCount => Self::Eip7702RevokeInvalidFieldCount,
            E::InvalidChainId => Self::Eip7702RevokeInvalidChainId,
            E::InvalidNonce => Self::Eip7702RevokeInvalidNonce,
            E::InvalidAuthorizationNonce => Self::Eip7702RevokeInvalidAuthorizationNonce,
            E::InvalidPriorityFee => Self::Eip7702RevokeInvalidPriorityFee,
            E::InvalidMaxFee => Self::Eip7702RevokeInvalidMaxFee,
            E::InvalidGasLimit => Self::Eip7702RevokeInvalidGasLimit,
            E::InvalidDestination => Self::Eip7702RevokeInvalidDestination,
            E::NonZeroValue => Self::Eip7702RevokeNonZeroValue,
            E::NonEmptyData => Self::Eip7702RevokeNonEmptyData,
            E::NonEmptyAccessList => Self::Eip7702RevokeNonEmptyAccessList,
            E::InvalidAuthorizationList => Self::Eip7702RevokeInvalidAuthorizationList,
            E::InvalidAuthorizationChain => Self::Eip7702RevokeInvalidAuthorizationChain,
            E::InvalidAuthorizationAddress => Self::Eip7702RevokeInvalidAuthorizationAddress,
            E::InvalidAuthorizationSignature => Self::Eip7702RevokeInvalidAuthorizationSignature,
            E::TemplateMismatch => Self::Eip7702RevokeTemplateMismatch,
            E::InvalidSignature => Self::Eip7702RevokeInvalidSignature,
            E::SignedTransactionTooLong => Self::Eip7702RevokeSignedTooLong,
        }
    }
}

impl From<NativeTransferError> for WrenCoreStatus {
    fn from(error: NativeTransferError) -> Self {
        match error {
            NativeTransferError::InputTooLong => Self::NativeTransferInputTooLong,
            NativeTransferError::InvalidTransactionType => Self::NativeTransferInvalidType,
            NativeTransferError::InvalidRlp => Self::NativeTransferInvalidRlp,
            NativeTransferError::TrailingBytes => Self::NativeTransferTrailingBytes,
            NativeTransferError::InvalidFieldCount => Self::NativeTransferInvalidFieldCount,
            NativeTransferError::InvalidChainId => Self::NativeTransferInvalidChainId,
            NativeTransferError::InvalidNonce => Self::NativeTransferInvalidNonce,
            NativeTransferError::InvalidMaxPriorityFeePerGas => {
                Self::NativeTransferInvalidPriorityFee
            }
            NativeTransferError::InvalidMaxFeePerGas => Self::NativeTransferInvalidMaxFee,
            NativeTransferError::InvalidGasLimit => Self::NativeTransferInvalidGasLimit,
            NativeTransferError::InvalidDestination => Self::NativeTransferInvalidDestination,
            NativeTransferError::InvalidValue => Self::NativeTransferInvalidValue,
            NativeTransferError::NonEmptyData => Self::NativeTransferNonEmptyData,
            NativeTransferError::NonEmptyAccessList => Self::NativeTransferNonEmptyAccessList,
            NativeTransferError::InvalidSignature => Self::InvalidSignature,
        }
    }
}

impl From<ContractCallError> for WrenCoreStatus {
    fn from(error: ContractCallError) -> Self {
        match error {
            ContractCallError::InputTooLong => Self::ContractCallInputTooLong,
            ContractCallError::InvalidTransactionType => Self::ContractCallInvalidType,
            ContractCallError::InvalidRlp => Self::ContractCallInvalidRlp,
            ContractCallError::TrailingBytes => Self::ContractCallTrailingBytes,
            ContractCallError::InvalidFieldCount => Self::ContractCallInvalidFieldCount,
            ContractCallError::UnsupportedChain => Self::ContractCallUnsupportedChain,
            ContractCallError::InvalidNonce => Self::ContractCallInvalidNonce,
            ContractCallError::InvalidMaxPriorityFeePerGas => Self::ContractCallInvalidPriorityFee,
            ContractCallError::InvalidMaxFeePerGas => Self::ContractCallInvalidMaxFee,
            ContractCallError::InvalidGasLimit => Self::ContractCallInvalidGasLimit,
            ContractCallError::InvalidDestination => Self::ContractCallInvalidDestination,
            ContractCallError::InvalidValue => Self::ContractCallInvalidValue,
            ContractCallError::DataTooLong => Self::ContractCallDataTooLong,
            ContractCallError::NonEmptyAccessList => Self::ContractCallNonEmptyAccessList,
            ContractCallError::SenderCodePresent => Self::ContractCallSenderCodePresent,
            ContractCallError::TargetCodeMissing => Self::ContractCallTargetCodeMissing,
            ContractCallError::TargetCodeTooLong => Self::ContractCallTargetCodeTooLong,
            ContractCallError::ReviewMismatch => Self::ContractCallReviewMismatch,
            ContractCallError::InvalidSignature => Self::InvalidSignature,
        }
    }
}

impl From<Erc20TransferError> for WrenCoreStatus {
    fn from(error: Erc20TransferError) -> Self {
        match error {
            Erc20TransferError::InvalidAdmission => Self::Erc20TransferInvalidAdmission,
            Erc20TransferError::InputTooLong => Self::Erc20TransferInputTooLong,
            Erc20TransferError::InvalidTransactionType => Self::Erc20TransferInvalidType,
            Erc20TransferError::InvalidRlp => Self::Erc20TransferInvalidRlp,
            Erc20TransferError::TrailingBytes => Self::Erc20TransferTrailingBytes,
            Erc20TransferError::InvalidFieldCount => Self::Erc20TransferInvalidFieldCount,
            Erc20TransferError::InvalidChainId => Self::Erc20TransferInvalidChainId,
            Erc20TransferError::InvalidNonce => Self::Erc20TransferInvalidNonce,
            Erc20TransferError::InvalidMaxPriorityFeePerGas => {
                Self::Erc20TransferInvalidPriorityFee
            }
            Erc20TransferError::InvalidMaxFeePerGas => Self::Erc20TransferInvalidMaxFee,
            Erc20TransferError::InvalidGasLimit => Self::Erc20TransferInvalidGasLimit,
            Erc20TransferError::InvalidTokenContract => Self::Erc20TransferInvalidToken,
            Erc20TransferError::NonZeroNativeValue => Self::Erc20TransferNonZeroNativeValue,
            Erc20TransferError::InvalidCalldata => Self::Erc20TransferInvalidCalldata,
            Erc20TransferError::NonEmptyAccessList => Self::Erc20TransferNonEmptyAccessList,
            Erc20TransferError::ReviewMismatch => Self::Erc20TransferReviewMismatch,
            Erc20TransferError::InvalidSignature => Self::InvalidSignature,
            Erc20TransferError::SignerMismatch => Self::Erc20TransferSignerMismatch,
        }
    }
}

impl From<Eip712V4Error> for WrenCoreStatus {
    fn from(error: Eip712V4Error) -> Self {
        match error {
            Eip712V4Error::PayloadTooLarge => Self::Eip712PayloadTooLarge,
            Eip712V4Error::InvalidChain => Self::Eip712InvalidChain,
            Eip712V4Error::InvalidJson => Self::Eip712InvalidJson,
            Eip712V4Error::DuplicateJsonKey => Self::Eip712DuplicateJsonKey,
            Eip712V4Error::JsonTooDeep => Self::Eip712JsonTooDeep,
            Eip712V4Error::JsonTooComplex => Self::Eip712JsonTooComplex,
            Eip712V4Error::InvalidTypedData => Self::Eip712InvalidTypedData,
            Eip712V4Error::InvalidTypes => Self::Eip712InvalidTypes,
            Eip712V4Error::InvalidDomain => Self::Eip712InvalidDomain,
            Eip712V4Error::InvalidMessage => Self::Eip712InvalidMessage,
        }
    }
}

impl From<CoreError> for WrenCoreStatus {
    fn from(error: CoreError) -> Self {
        match error {
            CoreError::InvalidDerivationPath => Self::InvalidDerivationPath,
            CoreError::InvalidDigest => Self::InvalidDigest,
            CoreError::InvalidEntropy | CoreError::InvalidMnemonic => Self::InvalidMnemonic,
            CoreError::InvalidPrivateKey => Self::InvalidPrivateKey,
            CoreError::InvalidSecretKind => Self::InvalidSecretKind,
            CoreError::InvalidSignature => Self::InvalidSignature,
            CoreError::InvalidVaultEnvelope => Self::InvalidVaultEnvelope,
            CoreError::InvalidVaultPlaintext => Self::InvalidVaultPlaintext,
            CoreError::RandomnessUnavailable => Self::RandomnessUnavailable,
            CoreError::SigningFailed => Self::SigningFailed,
        }
    }
}

#[derive(Clone, Copy)]
struct BufferRange {
    start: usize,
    end: usize,
}

impl BufferRange {
    fn new(pointer: *const u8, length: usize) -> Result<Self, WrenCoreStatus> {
        if length == 0 {
            return Ok(Self { start: 0, end: 0 });
        }
        if pointer.is_null() {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        let start = pointer.addr();
        let end = start
            .checked_add(length)
            .ok_or(WrenCoreStatus::InvalidArgument)?;
        Ok(Self { start, end })
    }

    const fn overlaps(self, other: Self) -> bool {
        self.start < other.end && other.start < self.end
    }
}

fn ranges_are_pairwise_disjoint(ranges: &[BufferRange]) -> bool {
    for (index, range) in ranges.iter().enumerate() {
        if ranges[index + 1..]
            .iter()
            .any(|candidate| range.overlaps(*candidate))
        {
            return false;
        }
    }
    true
}

struct WipeOnDrop {
    pointer: *mut u8,
    length: usize,
    armed: bool,
}

impl WipeOnDrop {
    const fn new(pointer: *mut u8, length: usize) -> Self {
        Self {
            pointer,
            length,
            armed: true,
        }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for WipeOnDrop {
    fn drop(&mut self) {
        if self.armed && self.length != 0 {
            // SAFETY: Every guard is created only after the caller's pointer and length have been
            // validated. The C ABI requires that range to remain writable for the call's duration.
            unsafe { wipe_secret(self.pointer, self.length) };
        }
    }
}

unsafe fn wipe_secret(pointer: *mut u8, length: usize) {
    for index in 0..length {
        // SAFETY: The caller contract and checked range guarantee every addressed byte is writable.
        unsafe { pointer.add(index).write_volatile(0) };
    }
    compiler_fence(Ordering::SeqCst);
}

struct ZeroSizeOnDrop {
    pointer: *mut usize,
    armed: bool,
}

impl ZeroSizeOnDrop {
    const fn new(pointer: *mut usize) -> Self {
        Self {
            pointer,
            armed: true,
        }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for ZeroSizeOnDrop {
    fn drop(&mut self) {
        if self.armed {
            // SAFETY: The guard is created only after validating an aligned, writable size value.
            unsafe { self.pointer.write(0) };
        }
    }
}

fn status_code(operation: impl FnOnce() -> Result<(), WrenCoreStatus>) -> i32 {
    match catch_unwind(AssertUnwindSafe(operation)) {
        Ok(Ok(())) => WrenCoreStatus::Ok as i32,
        Ok(Err(status)) => status as i32,
        Err(_) => WrenCoreStatus::Panic as i32,
    }
}

fn validate_exact_mutable(
    pointer: *mut u8,
    length: usize,
    expected: usize,
) -> Result<BufferRange, WrenCoreStatus> {
    if length != expected {
        return Err(WrenCoreStatus::InvalidArgument);
    }
    BufferRange::new(pointer.cast_const(), length)
}

fn contract_call_analysis_range(
    pointer: *mut u8,
    length: usize,
) -> Result<BufferRange, WrenCoreStatus> {
    if !(CONTRACT_CALL_ANALYSIS_HEADER_LENGTH
        ..=CONTRACT_CALL_ANALYSIS_HEADER_LENGTH + MAX_CONTRACT_CALL_DATA_LENGTH)
        .contains(&length)
    {
        return Err(WrenCoreStatus::InvalidArgument);
    }
    BufferRange::new(pointer.cast_const(), length)
}

fn validate_exact(
    pointer: *const u8,
    length: usize,
    expected: usize,
) -> Result<BufferRange, WrenCoreStatus> {
    if length != expected {
        return Err(WrenCoreStatus::InvalidArgument);
    }
    BufferRange::new(pointer, length)
}

fn validate_contract_call_input_lengths(
    unsigned_transaction_length: usize,
    sender_code_length: usize,
    target_code_length: usize,
) -> Result<(), WrenCoreStatus> {
    if unsigned_transaction_length > MAX_CONTRACT_CALL_UNSIGNED_LENGTH {
        return Err(WrenCoreStatus::ContractCallInputTooLong);
    }
    if sender_code_length > MAX_CONTRACT_CALL_CODE_LENGTH {
        return Err(WrenCoreStatus::ContractCallSenderCodePresent);
    }
    if target_code_length > MAX_CONTRACT_CALL_CODE_LENGTH {
        return Err(WrenCoreStatus::ContractCallTargetCodeTooLong);
    }
    Ok(())
}

unsafe fn zero_output(pointer: *mut u8, length: usize) -> WipeOnDrop {
    // SAFETY: The caller contract and prior BufferRange validation guarantee this writable range.
    unsafe { ptr::write_bytes(pointer, 0, length) };
    WipeOnDrop::new(pointer, length)
}

unsafe fn input_bytes<'a>(pointer: *const u8, length: usize) -> &'a [u8] {
    if length == 0 {
        &[]
    } else {
        // SAFETY: The caller contract and prior BufferRange validation guarantee this range.
        unsafe { slice::from_raw_parts(pointer, length) }
    }
}

unsafe fn output_bytes<'a>(pointer: *mut u8, length: usize) -> &'a mut [u8] {
    // SAFETY: The caller contract and prior BufferRange validation guarantee this unique range.
    unsafe { slice::from_raw_parts_mut(pointer, length) }
}

fn encode_secret(secret: &VaultSecret, output: &mut [u8]) -> Result<(), WrenCoreStatus> {
    let encoded = secret
        .encode_for_encryption()
        .map_err(WrenCoreStatus::from)?;
    output.copy_from_slice(encoded.as_ref());
    Ok(())
}

/// Return the ABI version without allocating or accepting caller data.
#[unsafe(no_mangle)]
pub extern "C" fn wren_core_abi_version() -> u32 {
    ABI_VERSION
}

/// Run a public known-answer derivation test inside the linked core.
#[unsafe(no_mangle)]
pub extern "C" fn wren_core_self_test() -> u8 {
    let passed = catch_unwind(|| {
        SecretMnemonic::parse(SELF_TEST_MNEMONIC)
            .and_then(|mnemonic| mnemonic.derive_evm_address(DEFAULT_EVM_DERIVATION_PATH))
            .is_ok_and(|address| address.as_bytes() == &SELF_TEST_ADDRESS)
    })
    .unwrap_or(false);
    u8::from(passed)
}

/// Volatile-clear a bounded caller-owned secret buffer.
///
/// This is used by platform cryptography after it consumes a direct/native plaintext buffer.
///
/// # Safety
///
/// `secret` must remain valid and writable for `secret_length` bytes during the call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wren_core_wipe_secret_buffer(
    secret: *mut u8,
    secret_length: usize,
) -> i32 {
    status_code(|| {
        BufferRange::new(secret.cast_const(), secret_length)?;
        if secret_length == 0 || secret_length > MAX_SECRET_BUFFER_LENGTH {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        // SAFETY: The caller-owned writable range was validated above.
        unsafe { wipe_secret(secret, secret_length) };
        Ok(())
    })
}

/// Hash exact reviewed EIP-191 `personal_sign` message bytes.
///
/// The message is public, immutable caller-owned data. It is limited to 8 KiB, may be empty, and
/// is never interpreted as UTF-8. `digest_out` must be exactly 32 bytes and is zeroed on every
/// failure after its range has been validated.
///
/// # Safety
///
/// Every non-empty range must remain valid for the call. `digest_out` must be writable, and the
/// message and output ranges must not overlap.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wren_personal_sign_digest(
    message: *const u8,
    message_length: usize,
    digest_out: *mut u8,
    digest_out_length: usize,
) -> i32 {
    status_code(|| {
        let output_range =
            validate_exact_mutable(digest_out, digest_out_length, EVM_DIGEST_LENGTH)?;
        // SAFETY: The exact output range was validated immediately above.
        let mut output_guard = unsafe { zero_output(digest_out, digest_out_length) };
        if message_length > MAX_PERSONAL_SIGN_MESSAGE_LENGTH {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        let message_range = BufferRange::new(message, message_length)?;
        if message_range.overlaps(output_range) {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        // SAFETY: The bounded input range is valid and disjoint from mutable output.
        let message = unsafe { input_bytes(message, message_length) };
        // SAFETY: The exact output is valid, uniquely writable, and disjoint from the input.
        unsafe { output_bytes(digest_out, digest_out_length) }
            .copy_from_slice(&personal_sign_digest(message));
        output_guard.disarm();
        Ok(())
    })
}

/// Strictly analyze exact UTF-8 `eth_signTypedData_v3` JSON into native review evidence.
///
/// The typed data and active CAIP-2 chain identifier are public, immutable caller-owned bytes.
/// `review_out` receives a versioned display-safe JSON prefix and remains zero-padded to its full
/// capacity. `analysis_out` is exactly 132 bytes: domain separator [0,32), message hash [32,64),
/// digest [64,96), exact input-byte Keccak commitment [96,128), review schema version one at 128,
/// EIP-712 encoding version three at 129, generic risk flags at 130, and a reserved zero byte at
/// 131. Both outputs and `review_written` are reset on every failure after their ranges, alignment,
/// and published capacities are validated.
///
/// # Safety
///
/// Every range must remain valid for the call. Mutable outputs, scalar storage, and both immutable
/// inputs must be pairwise non-overlapping; `review_written` must be aligned.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wren_eip712_v3_analyze(
    typed_data_json: *const u8,
    typed_data_json_length: usize,
    active_chain_id: *const u8,
    active_chain_id_length: usize,
    review_out: *mut u8,
    review_out_capacity: usize,
    review_written: *mut usize,
    analysis_out: *mut u8,
    analysis_out_length: usize,
) -> i32 {
    status_code(|| {
        let review_range = BufferRange::new(review_out.cast_const(), review_out_capacity)?;
        let analysis_range =
            validate_exact_mutable(analysis_out, analysis_out_length, EIP712_V3_ANALYSIS_LENGTH)?;
        if review_out_capacity == 0
            || review_out_capacity > MAX_EIP712_V3_REVIEW_LENGTH
            || review_written.is_null()
            || !review_written.is_aligned()
        {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        let written_range =
            BufferRange::new(review_written.cast::<u8>().cast_const(), size_of::<usize>())?;

        // SAFETY: Every writable range is valid at this point.
        let mut review_guard = unsafe { zero_output(review_out, review_out_capacity) };
        // SAFETY: The exact analysis output range was validated above.
        let mut analysis_guard = unsafe { zero_output(analysis_out, analysis_out_length) };
        // SAFETY: `review_written` is valid, aligned, and writable.
        unsafe { review_written.write(0) };
        let mut written_guard = ZeroSizeOnDrop::new(review_written);

        if typed_data_json_length > MAX_EIP712_V3_PAYLOAD_LENGTH
            || active_chain_id_length > MAX_EIP712_V3_CHAIN_ID_LENGTH
        {
            return Err(if typed_data_json_length > MAX_EIP712_V3_PAYLOAD_LENGTH {
                WrenCoreStatus::Eip712PayloadTooLarge
            } else {
                WrenCoreStatus::Eip712InvalidChain
            });
        }
        let typed_data_range = BufferRange::new(typed_data_json, typed_data_json_length)?;
        let chain_range = BufferRange::new(active_chain_id, active_chain_id_length)?;
        if !ranges_are_pairwise_disjoint(&[
            typed_data_range,
            chain_range,
            review_range,
            written_range,
            analysis_range,
        ]) {
            return Err(WrenCoreStatus::InvalidArgument);
        }

        // SAFETY: All ranges are bounded, valid, and pairwise disjoint before references form.
        let typed_data = unsafe { input_bytes(typed_data_json, typed_data_json_length) };
        // SAFETY: All ranges are bounded, valid, and pairwise disjoint before references form.
        let chain_bytes = unsafe { input_bytes(active_chain_id, active_chain_id_length) };
        let chain = str::from_utf8(chain_bytes).map_err(|_| WrenCoreStatus::Eip712InvalidChain)?;
        let analysis = analyze_eip712_v3(typed_data, chain).map_err(WrenCoreStatus::from)?;
        let review = analysis.review_json.as_bytes();
        if review.len() > MAX_EIP712_V3_REVIEW_LENGTH {
            return Err(WrenCoreStatus::Eip712InvalidTypedData);
        }
        if review.len() > review_out_capacity {
            return Err(WrenCoreStatus::BufferTooSmall);
        }

        // SAFETY: The zeroed review output is valid, unique, and disjoint from all other ranges.
        (unsafe { output_bytes(review_out, review_out_capacity) })[..review.len()]
            .copy_from_slice(review);
        // SAFETY: The exact zeroed analysis output is valid, unique, and disjoint.
        let output = unsafe { output_bytes(analysis_out, analysis_out_length) };
        output[..32].copy_from_slice(&analysis.domain_separator);
        output[32..64].copy_from_slice(&analysis.message_hash);
        output[64..96].copy_from_slice(&analysis.digest);
        output[96..128].copy_from_slice(&analysis.input_commitment);
        output[128] = EIP712_V3_REVIEW_SCHEMA_VERSION;
        output[129] = EIP712_V3_ENCODING_VERSION;
        output[130] = analysis.risk_flags;
        // SAFETY: The aligned scalar output remains valid and disjoint.
        unsafe { review_written.write(review.len()) };
        review_guard.disarm();
        analysis_guard.disarm();
        written_guard.disarm();
        Ok(())
    })
}

/// Strictly analyze exact UTF-8 `eth_signTypedData_v4` JSON into native review evidence.
///
/// The typed data and active CAIP-2 chain identifier are public, immutable caller-owned bytes.
/// `review_out` receives a versioned display-safe JSON prefix and remains zero-padded to its full
/// capacity. `analysis_out` is exactly 100 bytes: domain separator, message hash, digest, review
/// schema version two, generic risk flags, and two reserved zero bytes. Both outputs and
/// `review_written` are reset on every failure after their ranges, alignment, and published
/// capacities are validated.
///
/// # Safety
///
/// Every range must remain valid for the call. Mutable outputs, scalar storage, and both immutable
/// inputs must be pairwise non-overlapping; `review_written` must be aligned.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wren_eip712_v4_analyze(
    typed_data_json: *const u8,
    typed_data_json_length: usize,
    active_chain_id: *const u8,
    active_chain_id_length: usize,
    review_out: *mut u8,
    review_out_capacity: usize,
    review_written: *mut usize,
    analysis_out: *mut u8,
    analysis_out_length: usize,
) -> i32 {
    status_code(|| {
        let review_range = BufferRange::new(review_out.cast_const(), review_out_capacity)?;
        let analysis_range =
            validate_exact_mutable(analysis_out, analysis_out_length, EIP712_V4_ANALYSIS_LENGTH)?;
        if review_out_capacity == 0
            || review_out_capacity > MAX_EIP712_V4_REVIEW_LENGTH
            || review_written.is_null()
            || !review_written.is_aligned()
        {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        let written_range =
            BufferRange::new(review_written.cast::<u8>().cast_const(), size_of::<usize>())?;

        // SAFETY: Every writable range is valid at this point.
        let mut review_guard = unsafe { zero_output(review_out, review_out_capacity) };
        // SAFETY: The exact analysis output range was validated above.
        let mut analysis_guard = unsafe { zero_output(analysis_out, analysis_out_length) };
        // SAFETY: `review_written` is valid, aligned, and writable.
        unsafe { review_written.write(0) };
        let mut written_guard = ZeroSizeOnDrop::new(review_written);

        if typed_data_json_length > MAX_EIP712_V4_PAYLOAD_LENGTH
            || active_chain_id_length > MAX_EIP712_V4_CHAIN_ID_LENGTH
        {
            return Err(if typed_data_json_length > MAX_EIP712_V4_PAYLOAD_LENGTH {
                WrenCoreStatus::Eip712PayloadTooLarge
            } else {
                WrenCoreStatus::Eip712InvalidChain
            });
        }
        let typed_data_range = BufferRange::new(typed_data_json, typed_data_json_length)?;
        let chain_range = BufferRange::new(active_chain_id, active_chain_id_length)?;
        if !ranges_are_pairwise_disjoint(&[
            typed_data_range,
            chain_range,
            review_range,
            written_range,
            analysis_range,
        ]) {
            return Err(WrenCoreStatus::InvalidArgument);
        }

        // SAFETY: All ranges are bounded, valid, and pairwise disjoint before references form.
        let typed_data = unsafe { input_bytes(typed_data_json, typed_data_json_length) };
        // SAFETY: All ranges are bounded, valid, and pairwise disjoint before references form.
        let chain_bytes = unsafe { input_bytes(active_chain_id, active_chain_id_length) };
        let chain = str::from_utf8(chain_bytes).map_err(|_| WrenCoreStatus::Eip712InvalidChain)?;
        let analysis = analyze_eip712_v4(typed_data, chain).map_err(WrenCoreStatus::from)?;
        let review = analysis.review_json.as_bytes();
        if review.len() > MAX_EIP712_V4_REVIEW_LENGTH {
            return Err(WrenCoreStatus::Eip712InvalidTypedData);
        }
        if review.len() > review_out_capacity {
            return Err(WrenCoreStatus::BufferTooSmall);
        }

        // SAFETY: The zeroed review output is valid, unique, and disjoint from all other ranges.
        (unsafe { output_bytes(review_out, review_out_capacity) })[..review.len()]
            .copy_from_slice(review);
        // SAFETY: The exact zeroed analysis output is valid, unique, and disjoint.
        let output = unsafe { output_bytes(analysis_out, analysis_out_length) };
        output[..32].copy_from_slice(&analysis.domain_separator);
        output[32..64].copy_from_slice(&analysis.message_hash);
        output[64..96].copy_from_slice(&analysis.digest);
        output[96] = EIP712_V4_REVIEW_SCHEMA_VERSION;
        output[97] = analysis.risk_flags;
        // SAFETY: The aligned scalar output remains valid and disjoint.
        unsafe { review_written.write(review.len()) };
        review_guard.disarm();
        analysis_guard.disarm();
        written_guard.disarm();
        Ok(())
    })
}

/// Analyze one dedicated EIP-1559 replacement pair.
///
/// `admission` is exactly 116 bytes: selected signer [0,20), selected chain [20,52), selected
/// configuration fingerprint [52,84), and intent fingerprint [84,116). Candidates are the
/// canonical count/u16-length framed unsigned envelopes accepted by the core. `analysis_out` is
/// exactly 616 bytes: parent hash [0,32), parent unsigned digest [32,64), replacement digest
/// [64,96), review commitment [96,128), candidate commitment [128,160), parent signer [160,180),
/// chain [180,212), nonce [212,244), old fee/gas/to/value/data facts [244,428), new facts
/// [428,612), kind at 612, candidate count at 613, schema at 614, and one zero reserved byte.
/// Every input and output must be pairwise disjoint; output is zeroed on failure.
///
/// # Safety
///
/// Each non-empty range must remain valid for the call. `analysis_out` must be uniquely writable.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn wren_eip1559_replacement_analyze(
    signed_parent: *const u8,
    signed_parent_length: usize,
    replacement_unsigned: *const u8,
    replacement_unsigned_length: usize,
    admission: *const u8,
    admission_length: usize,
    kind: u8,
    candidates: *const u8,
    candidates_length: usize,
    analysis_out: *mut u8,
    analysis_out_length: usize,
) -> i32 {
    status_code(|| {
        let output_range = validate_exact_mutable(
            analysis_out,
            analysis_out_length,
            EIP1559_REPLACEMENT_ANALYSIS_LENGTH,
        )?;
        // SAFETY: The validated fixed output is writable for this call.
        let mut output_guard = unsafe { zero_output(analysis_out, analysis_out_length) };
        validate_eip1559_replacement_input_lengths(
            signed_parent_length,
            replacement_unsigned_length,
            candidates_length,
        )?;
        let parent_range = BufferRange::new(signed_parent, signed_parent_length)?;
        let replacement_range =
            BufferRange::new(replacement_unsigned, replacement_unsigned_length)?;
        let admission_range = validate_exact(
            admission,
            admission_length,
            EIP1559_REPLACEMENT_ADMISSION_LENGTH,
        )?;
        let candidates_range = BufferRange::new(candidates, candidates_length)?;
        if !ranges_are_pairwise_disjoint(&[
            parent_range,
            replacement_range,
            admission_range,
            candidates_range,
            output_range,
        ]) {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        let kind = Eip1559ReplacementKind::from_code(kind).map_err(WrenCoreStatus::from)?;
        // SAFETY: All bounded inputs were validated and are disjoint from output.
        let parent = unsafe { input_bytes(signed_parent, signed_parent_length) };
        // SAFETY: All bounded inputs were validated and are disjoint from output.
        let replacement = unsafe { input_bytes(replacement_unsigned, replacement_unsigned_length) };
        // SAFETY: The admission has its exact published length and is disjoint.
        let admission_bytes = unsafe { input_bytes(admission, admission_length) };
        // SAFETY: Candidate framing is caller-owned immutable bounded input.
        let candidates = unsafe { input_bytes(candidates, candidates_length) };
        let admission = eip1559_replacement_admission(admission_bytes)?;
        let analysis =
            analyze_eip1559_replacement(parent, replacement, &admission, kind, candidates)
                .map_err(WrenCoreStatus::from)?;
        // SAFETY: Output was validated exact and is disjoint from each input.
        let output = unsafe { output_bytes(analysis_out, analysis_out_length) };
        output[0..32].copy_from_slice(analysis.parent_transaction_hash());
        output[32..64].copy_from_slice(analysis.parent_unsigned_digest());
        output[64..96].copy_from_slice(analysis.replacement_digest());
        output[96..128].copy_from_slice(analysis.review_commitment());
        output[128..160].copy_from_slice(analysis.candidate_commitment());
        output[160..180].copy_from_slice(analysis.parent_signer().as_bytes());
        output[180..212].copy_from_slice(analysis.parent().chain_id());
        output[212..244].copy_from_slice(analysis.parent().nonce());
        write_eip1559_replacement_transaction_facts(&mut output[244..428], analysis.parent());
        write_eip1559_replacement_transaction_facts(&mut output[428..612], analysis.replacement());
        output[612] = analysis.kind().code();
        output[613] = analysis.candidate_count();
        output[614] = wren_core::EIP1559_REPLACEMENT_REVIEW_SCHEMA_VERSION;
        output_guard.disarm();
        Ok(())
    })
}

fn write_eip1559_replacement_transaction_facts(
    output: &mut [u8],
    transaction: &wren_core::Type2Unsigned,
) {
    debug_assert_eq!(output.len(), 184);
    output[0..32].copy_from_slice(transaction.max_priority_fee_per_gas());
    output[32..64].copy_from_slice(transaction.max_fee_per_gas());
    output[64..96].copy_from_slice(transaction.gas_limit());
    output[96..116].copy_from_slice(transaction.destination().as_bytes());
    output[116..148].copy_from_slice(transaction.value());
    output[148..180].copy_from_slice(transaction.calldata_hash());
    let length = u32::try_from(transaction.calldata().len()).unwrap_or(u32::MAX);
    output[180..184].copy_from_slice(&length.to_be_bytes());
}

/// Re-run one complete replacement analysis and attach a canonical low-S signature.
///
/// The caller must supply exactly the 32-byte review commitment previously returned by
/// `wren_eip1559_replacement_analyze`. The raw replacement is a zero-padded prefix and its exact
/// length is stored in `raw_transaction_written`; every output is zero on later failure.
///
/// # Safety
///
/// All input/output ranges and the aligned scalar must be valid and pairwise disjoint.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
#[allow(clippy::too_many_lines)]
pub unsafe extern "C" fn wren_eip1559_replacement_finalize(
    signed_parent: *const u8,
    signed_parent_length: usize,
    replacement_unsigned: *const u8,
    replacement_unsigned_length: usize,
    admission: *const u8,
    admission_length: usize,
    kind: u8,
    candidates: *const u8,
    candidates_length: usize,
    reviewed_commitment: *const u8,
    reviewed_commitment_length: usize,
    signature: *const u8,
    signature_length: usize,
    raw_transaction_out: *mut u8,
    raw_transaction_out_capacity: usize,
    raw_transaction_written: *mut usize,
    transaction_hash_out: *mut u8,
    transaction_hash_out_length: usize,
    recovered_signer_out: *mut u8,
    recovered_signer_out_length: usize,
) -> i32 {
    status_code(|| {
        let raw_range = BufferRange::new(
            raw_transaction_out.cast_const(),
            raw_transaction_out_capacity,
        )?;
        let hash_range = validate_exact_mutable(
            transaction_hash_out,
            transaction_hash_out_length,
            EVM_DIGEST_LENGTH,
        )?;
        let signer_range = validate_exact_mutable(
            recovered_signer_out,
            recovered_signer_out_length,
            EVM_ADDRESS_LENGTH,
        )?;
        if raw_transaction_out_capacity == 0
            || raw_transaction_out_capacity > MAX_EIP1559_REPLACEMENT_SIGNED_LENGTH
            || raw_transaction_written.is_null()
            || !raw_transaction_written.is_aligned()
        {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        let written_range = BufferRange::new(
            raw_transaction_written.cast::<u8>().cast_const(),
            size_of::<usize>(),
        )?;
        // SAFETY: Every writable range is valid at this point.
        let mut raw_guard =
            unsafe { zero_output(raw_transaction_out, raw_transaction_out_capacity) };
        // SAFETY: The exact hash output was validated above.
        let mut hash_guard =
            unsafe { zero_output(transaction_hash_out, transaction_hash_out_length) };
        // SAFETY: The exact signer output was validated above.
        let mut signer_guard =
            unsafe { zero_output(recovered_signer_out, recovered_signer_out_length) };
        // SAFETY: The scalar is validated aligned and writable above.
        unsafe { raw_transaction_written.write(0) };
        let mut written_guard = ZeroSizeOnDrop::new(raw_transaction_written);
        validate_eip1559_replacement_input_lengths(
            signed_parent_length,
            replacement_unsigned_length,
            candidates_length,
        )?;
        let parent_range = BufferRange::new(signed_parent, signed_parent_length)?;
        let replacement_range =
            BufferRange::new(replacement_unsigned, replacement_unsigned_length)?;
        let admission_range = validate_exact(
            admission,
            admission_length,
            EIP1559_REPLACEMENT_ADMISSION_LENGTH,
        )?;
        let candidates_range = BufferRange::new(candidates, candidates_length)?;
        let commitment_range = validate_exact(
            reviewed_commitment,
            reviewed_commitment_length,
            EVM_DIGEST_LENGTH,
        )?;
        let signature_range = validate_exact(signature, signature_length, EVM_SIGNATURE_LENGTH)?;
        if !ranges_are_pairwise_disjoint(&[
            parent_range,
            replacement_range,
            admission_range,
            candidates_range,
            commitment_range,
            signature_range,
            raw_range,
            written_range,
            hash_range,
            signer_range,
        ]) {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        let kind = Eip1559ReplacementKind::from_code(kind).map_err(WrenCoreStatus::from)?;
        // SAFETY: All immutable input ranges have been validated and are disjoint.
        let parent = unsafe { input_bytes(signed_parent, signed_parent_length) };
        // SAFETY: All immutable input ranges have been validated and are disjoint.
        let replacement = unsafe { input_bytes(replacement_unsigned, replacement_unsigned_length) };
        // SAFETY: Fixed admission bytes are valid and disjoint.
        let admission_bytes = unsafe { input_bytes(admission, admission_length) };
        // SAFETY: Candidate frame is valid and disjoint.
        let candidates = unsafe { input_bytes(candidates, candidates_length) };
        // SAFETY: Exact commitment is valid and disjoint.
        let reviewed_commitment =
            unsafe { input_bytes(reviewed_commitment, reviewed_commitment_length) };
        let reviewed_commitment: &[u8; EVM_DIGEST_LENGTH] = reviewed_commitment
            .try_into()
            .map_err(|_| WrenCoreStatus::InvalidArgument)?;
        // SAFETY: Exact signature is valid and disjoint.
        let signature = unsafe { input_bytes(signature, signature_length) };
        let admission = eip1559_replacement_admission(admission_bytes)?;
        let finalized = finalize_eip1559_replacement(
            parent,
            replacement,
            &admission,
            kind,
            candidates,
            reviewed_commitment,
            signature,
        )
        .map_err(WrenCoreStatus::from)?;
        if finalized.raw_transaction().len() > raw_transaction_out_capacity {
            return Err(WrenCoreStatus::BufferTooSmall);
        }
        // SAFETY: Outputs remain valid, zeroed, and pairwise disjoint.
        (unsafe { output_bytes(raw_transaction_out, raw_transaction_out_capacity) })
            [..finalized.raw_transaction().len()]
            .copy_from_slice(finalized.raw_transaction());
        // SAFETY: Exact output ranges remain valid and disjoint.
        unsafe { output_bytes(transaction_hash_out, transaction_hash_out_length) }
            .copy_from_slice(finalized.transaction_hash());
        // SAFETY: Exact output ranges remain valid and disjoint.
        unsafe { output_bytes(recovered_signer_out, recovered_signer_out_length) }
            .copy_from_slice(finalized.recovered_signer().as_bytes());
        // SAFETY: The aligned scalar remains valid and disjoint.
        unsafe { raw_transaction_written.write(finalized.raw_transaction().len()) };
        raw_guard.disarm();
        hash_guard.disarm();
        signer_guard.disarm();
        written_guard.disarm();
        Ok(())
    })
}

/// Strictly analyze exact canonical unsigned EIP-1559 native-transfer bytes.
///
/// `analysis_out` is exactly 248 bytes: six 32-byte big-endian words for chain ID, nonce,
/// priority fee, maximum fee, gas limit, and value; the 20-byte destination; the 32-byte signing
/// digest; schema version one; and three reserved zero bytes. The output is all zero on every
/// failure after its range has been validated.
///
/// # Safety
///
/// Both ranges must remain valid for the call, the output must be writable, and the ranges must
/// not overlap.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wren_native_transfer_analyze(
    unsigned_transaction: *const u8,
    unsigned_transaction_length: usize,
    analysis_out: *mut u8,
    analysis_out_length: usize,
) -> i32 {
    status_code(|| {
        let output_range = validate_exact_mutable(
            analysis_out,
            analysis_out_length,
            NATIVE_TRANSFER_ANALYSIS_LENGTH,
        )?;
        // SAFETY: The exact output range was validated immediately above.
        let mut output_guard = unsafe { zero_output(analysis_out, analysis_out_length) };
        if unsigned_transaction_length > MAX_NATIVE_TRANSFER_UNSIGNED_LENGTH {
            return Err(WrenCoreStatus::NativeTransferInputTooLong);
        }
        let input_range = BufferRange::new(unsigned_transaction, unsigned_transaction_length)?;
        if input_range.overlaps(output_range) {
            return Err(WrenCoreStatus::InvalidArgument);
        }

        // SAFETY: The bounded input is valid and disjoint from the uniquely writable output.
        let unsigned_transaction =
            unsafe { input_bytes(unsigned_transaction, unsigned_transaction_length) };
        let analysis =
            analyze_native_transfer(unsigned_transaction).map_err(WrenCoreStatus::from)?;
        // SAFETY: The exact output is valid, unique, and disjoint from the input.
        let output = unsafe { output_bytes(analysis_out, analysis_out_length) };
        output[0..32].copy_from_slice(analysis.chain_id());
        output[32..64].copy_from_slice(analysis.nonce());
        output[64..96].copy_from_slice(analysis.max_priority_fee_per_gas());
        output[96..128].copy_from_slice(analysis.max_fee_per_gas());
        output[128..160].copy_from_slice(analysis.gas_limit());
        output[160..192].copy_from_slice(analysis.value());
        output[192..212].copy_from_slice(analysis.destination().as_bytes());
        output[212..244].copy_from_slice(analysis.digest());
        output[244] = 1;
        output_guard.disarm();
        Ok(())
    })
}

/// Analyze the canonical type-4 EIP-7702 self-revocation template.
///
/// `analysis_out` is exactly 312 bytes: chain ID, transaction nonce, authorization nonce,
/// expected final nonce, priority fee, maximum fee, and gas limit as 32-byte words; authority at
/// [224,244); placeholder-template digest at [244,276); authorization digest at [276,308); schema
/// version one at 308; and three reserved zero bytes. The template must contain exactly one
/// zero-address authorization with the fixed qualification signature placeholder.
///
/// # Safety
///
/// All ranges must remain valid for the call and template, authority, and output must be
/// pairwise disjoint.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wren_eip7702_revoke_analyze(
    template: *const u8,
    template_length: usize,
    authority: *const u8,
    authority_length: usize,
    analysis_out: *mut u8,
    analysis_out_length: usize,
) -> i32 {
    status_code(|| {
        let output_range = validate_exact_mutable(
            analysis_out,
            analysis_out_length,
            EIP7702_REVOKE_ANALYSIS_LENGTH,
        )?;
        // SAFETY: The exact output range was validated immediately above.
        let mut output_guard = unsafe { zero_output(analysis_out, analysis_out_length) };
        if template_length > MAX_EIP7702_REVOKE_UNSIGNED_LENGTH {
            return Err(WrenCoreStatus::Eip7702RevokeInputTooLong);
        }
        let template_range = BufferRange::new(template, template_length)?;
        let authority_range = validate_exact(authority, authority_length, EVM_ADDRESS_LENGTH)?;
        if template_range.overlaps(authority_range)
            || template_range.overlaps(output_range)
            || authority_range.overlaps(output_range)
        {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        // SAFETY: Every range is validated, bounded, and pairwise disjoint.
        let template_bytes = unsafe { input_bytes(template, template_length) };
        // SAFETY: The exact authority range is valid and disjoint.
        let authority_bytes = unsafe { input_bytes(authority, authority_length) };
        let authority = EvmAddress::from_bytes(
            authority_bytes
                .try_into()
                .map_err(|_| WrenCoreStatus::InvalidArgument)?,
        );
        let analysis =
            analyze_eip7702_revoke(template_bytes, &authority).map_err(WrenCoreStatus::from)?;
        let output = unsafe { output_bytes(analysis_out, analysis_out_length) };
        output[0..32].copy_from_slice(analysis.chain_id());
        output[32..64].copy_from_slice(analysis.nonce());
        output[64..96].copy_from_slice(analysis.authorization_nonce());
        output[96..128].copy_from_slice(analysis.expected_final_nonce());
        output[128..160].copy_from_slice(analysis.max_priority_fee_per_gas());
        output[160..192].copy_from_slice(analysis.max_fee_per_gas());
        output[192..224].copy_from_slice(analysis.gas_limit());
        output[224..244].copy_from_slice(analysis.authority().as_bytes());
        output[244..276].copy_from_slice(analysis.digest());
        output[276..308].copy_from_slice(analysis.authorization_digest());
        output[308] = wren_core::EIP7702_REVOKE_REVIEW_SCHEMA_VERSION;
        output_guard.disarm();
        Ok(())
    })
}

/// Replace the template authorization with one canonical authorization signature and attach one
/// canonical outer signature. The output is a signed type-4 transaction and is the only bytes
/// that a later native layer may consider broadcastable.
///
/// # Safety
///
/// All pointer/length ranges must be valid for the call and pairwise disjoint;
/// output buffers must have their published fixed lengths and the size scalar
/// must be writable and properly aligned.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
#[allow(clippy::too_many_lines)]
pub unsafe extern "C" fn wren_eip7702_revoke_finalize(
    template: *const u8,
    template_length: usize,
    authority: *const u8,
    authority_length: usize,
    authorization_signature: *const u8,
    authorization_signature_length: usize,
    outer_signature: *const u8,
    outer_signature_length: usize,
    raw_transaction_out: *mut u8,
    raw_transaction_out_capacity: usize,
    raw_transaction_written: *mut usize,
    transaction_hash_out: *mut u8,
    transaction_hash_out_length: usize,
    recovered_signer_out: *mut u8,
    recovered_signer_out_length: usize,
    recovered_authorization_out: *mut u8,
    recovered_authorization_out_length: usize,
) -> i32 {
    status_code(|| {
        let raw_range = BufferRange::new(
            raw_transaction_out.cast_const(),
            raw_transaction_out_capacity,
        )?;
        let hash_range = validate_exact_mutable(
            transaction_hash_out,
            transaction_hash_out_length,
            EVM_DIGEST_LENGTH,
        )?;
        let signer_range = validate_exact_mutable(
            recovered_signer_out,
            recovered_signer_out_length,
            EVM_ADDRESS_LENGTH,
        )?;
        let authorization_range = validate_exact_mutable(
            recovered_authorization_out,
            recovered_authorization_out_length,
            EVM_ADDRESS_LENGTH,
        )?;
        if raw_transaction_out_capacity == 0
            || raw_transaction_out_capacity > MAX_EIP7702_REVOKE_SIGNED_LENGTH
            || raw_transaction_written.is_null()
            || !raw_transaction_written.is_aligned()
        {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        let written_range = BufferRange::new(
            raw_transaction_written.cast::<u8>().cast_const(),
            size_of::<usize>(),
        )?;
        let mut raw_guard =
            unsafe { zero_output(raw_transaction_out, raw_transaction_out_capacity) };
        let mut hash_guard =
            unsafe { zero_output(transaction_hash_out, transaction_hash_out_length) };
        let mut signer_guard =
            unsafe { zero_output(recovered_signer_out, recovered_signer_out_length) };
        let mut authorization_guard = unsafe {
            zero_output(
                recovered_authorization_out,
                recovered_authorization_out_length,
            )
        };
        unsafe { raw_transaction_written.write(0) };
        let mut written_guard = ZeroSizeOnDrop::new(raw_transaction_written);
        if template_length > MAX_EIP7702_REVOKE_UNSIGNED_LENGTH {
            return Err(WrenCoreStatus::Eip7702RevokeInputTooLong);
        }
        let template_range = BufferRange::new(template, template_length)?;
        let authority_range = validate_exact(authority, authority_length, EVM_ADDRESS_LENGTH)?;
        let authorization_signature_range = validate_exact(
            authorization_signature,
            authorization_signature_length,
            EVM_SIGNATURE_LENGTH,
        )?;
        let outer_signature_range = validate_exact(
            outer_signature,
            outer_signature_length,
            EVM_SIGNATURE_LENGTH,
        )?;
        if !ranges_are_pairwise_disjoint(&[
            template_range,
            authority_range,
            authorization_signature_range,
            outer_signature_range,
            raw_range,
            written_range,
            hash_range,
            signer_range,
            authorization_range,
        ]) {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        let template_bytes = unsafe { input_bytes(template, template_length) };
        let authority_bytes = unsafe { input_bytes(authority, authority_length) };
        let authorization_signature_bytes =
            unsafe { input_bytes(authorization_signature, authorization_signature_length) };
        let outer_signature_bytes = unsafe { input_bytes(outer_signature, outer_signature_length) };
        let authority = EvmAddress::from_bytes(
            authority_bytes
                .try_into()
                .map_err(|_| WrenCoreStatus::InvalidArgument)?,
        );
        let finalized = finalize_eip7702_revoke(
            template_bytes,
            &authority,
            authorization_signature_bytes,
            outer_signature_bytes,
        )
        .map_err(WrenCoreStatus::from)?;
        if finalized.raw_transaction().len() > raw_transaction_out_capacity {
            return Err(WrenCoreStatus::BufferTooSmall);
        }
        let raw_output = unsafe { output_bytes(raw_transaction_out, raw_transaction_out_capacity) };
        raw_output[..finalized.raw_transaction().len()]
            .copy_from_slice(finalized.raw_transaction());
        unsafe { output_bytes(transaction_hash_out, transaction_hash_out_length) }
            .copy_from_slice(finalized.transaction_hash());
        unsafe { output_bytes(recovered_signer_out, recovered_signer_out_length) }
            .copy_from_slice(finalized.recovered_signer().as_bytes());
        unsafe {
            output_bytes(
                recovered_authorization_out,
                recovered_authorization_out_length,
            )
        }
        .copy_from_slice(finalized.recovered_authorization().as_bytes());
        unsafe { raw_transaction_written.write(finalized.raw_transaction().len()) };
        raw_guard.disarm();
        hash_guard.disarm();
        signer_guard.disarm();
        authorization_guard.disarm();
        written_guard.disarm();
        Ok(())
    })
}

/// Compute the outer type-4 signing digest after the one authorization signature is replaced.
///
/// # Safety
///
/// All pointer/length ranges must be valid for the call and pairwise disjoint;
/// `digest_out` must be a writable 32-byte buffer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wren_eip7702_revoke_outer_digest(
    template: *const u8,
    template_length: usize,
    authority: *const u8,
    authority_length: usize,
    authorization_signature: *const u8,
    authorization_signature_length: usize,
    digest_out: *mut u8,
    digest_out_length: usize,
) -> i32 {
    status_code(|| {
        let output_range =
            validate_exact_mutable(digest_out, digest_out_length, EVM_DIGEST_LENGTH)?;
        let mut output_guard = unsafe { zero_output(digest_out, digest_out_length) };
        let template_range = BufferRange::new(template, template_length)?;
        let authority_range = validate_exact(authority, authority_length, EVM_ADDRESS_LENGTH)?;
        let signature_range = validate_exact(
            authorization_signature,
            authorization_signature_length,
            EVM_SIGNATURE_LENGTH,
        )?;
        if template_range.overlaps(authority_range)
            || template_range.overlaps(signature_range)
            || template_range.overlaps(output_range)
            || authority_range.overlaps(signature_range)
            || authority_range.overlaps(output_range)
            || signature_range.overlaps(output_range)
        {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        let template_bytes = unsafe { input_bytes(template, template_length) };
        let authority_bytes = unsafe { input_bytes(authority, authority_length) };
        let signature_bytes =
            unsafe { input_bytes(authorization_signature, authorization_signature_length) };
        let authority = EvmAddress::from_bytes(
            authority_bytes
                .try_into()
                .map_err(|_| WrenCoreStatus::InvalidArgument)?,
        );
        let digest = eip7702_revoke_outer_digest(template_bytes, &authority, signature_bytes)
            .map_err(WrenCoreStatus::from)?;
        unsafe { output_bytes(digest_out, digest_out_length) }.copy_from_slice(&digest);
        output_guard.disarm();
        Ok(())
    })
}

/// Revalidate exact unsigned native-transfer bytes and attach a canonical signature.
///
/// The signed raw transaction is written as a zero-padded prefix of `raw_transaction_out`, and
/// `raw_transaction_written` receives its exact byte length. The transaction hash and recovered
/// signer have fixed sizes. All outputs and the length scalar are zero on every failure after all
/// output ranges, alignment, and published capacities have been validated.
///
/// # Safety
///
/// Every range must remain valid for the call. Mutable outputs, scalar storage, and both immutable
/// inputs must be pairwise non-overlapping; `raw_transaction_written` must be aligned.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn wren_native_transfer_finalize(
    unsigned_transaction: *const u8,
    unsigned_transaction_length: usize,
    signature: *const u8,
    signature_length: usize,
    raw_transaction_out: *mut u8,
    raw_transaction_out_capacity: usize,
    raw_transaction_written: *mut usize,
    transaction_hash_out: *mut u8,
    transaction_hash_out_length: usize,
    recovered_signer_out: *mut u8,
    recovered_signer_out_length: usize,
) -> i32 {
    status_code(|| {
        let raw_range = BufferRange::new(
            raw_transaction_out.cast_const(),
            raw_transaction_out_capacity,
        )?;
        let hash_range = validate_exact_mutable(
            transaction_hash_out,
            transaction_hash_out_length,
            EVM_DIGEST_LENGTH,
        )?;
        let signer_range = validate_exact_mutable(
            recovered_signer_out,
            recovered_signer_out_length,
            EVM_ADDRESS_LENGTH,
        )?;
        if raw_transaction_out_capacity == 0
            || raw_transaction_out_capacity > MAX_NATIVE_TRANSFER_SIGNED_LENGTH
            || raw_transaction_written.is_null()
            || !raw_transaction_written.is_aligned()
        {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        let written_range = BufferRange::new(
            raw_transaction_written.cast::<u8>().cast_const(),
            size_of::<usize>(),
        )?;

        // SAFETY: Every writable range is valid at this point.
        let mut raw_guard =
            unsafe { zero_output(raw_transaction_out, raw_transaction_out_capacity) };
        // SAFETY: The exact hash output was validated above.
        let mut hash_guard =
            unsafe { zero_output(transaction_hash_out, transaction_hash_out_length) };
        // SAFETY: The exact signer output was validated above.
        let mut signer_guard =
            unsafe { zero_output(recovered_signer_out, recovered_signer_out_length) };
        // SAFETY: The scalar output is non-null, aligned, and valid.
        unsafe { raw_transaction_written.write(0) };
        let mut written_guard = ZeroSizeOnDrop::new(raw_transaction_written);

        if unsigned_transaction_length > MAX_NATIVE_TRANSFER_UNSIGNED_LENGTH {
            return Err(WrenCoreStatus::NativeTransferInputTooLong);
        }
        let unsigned_range = BufferRange::new(unsigned_transaction, unsigned_transaction_length)?;
        let signature_range = validate_exact(signature, signature_length, EVM_SIGNATURE_LENGTH)?;
        if !ranges_are_pairwise_disjoint(&[
            unsigned_range,
            signature_range,
            raw_range,
            written_range,
            hash_range,
            signer_range,
        ]) {
            return Err(WrenCoreStatus::InvalidArgument);
        }

        // SAFETY: Both bounded inputs are valid and disjoint from every mutable range.
        let unsigned_transaction =
            unsafe { input_bytes(unsigned_transaction, unsigned_transaction_length) };
        // SAFETY: The exact signature is valid and disjoint from every other range.
        let signature = unsafe { input_bytes(signature, signature_length) };
        let finalized = finalize_native_transfer(unsigned_transaction, signature)
            .map_err(WrenCoreStatus::from)?;
        let raw_transaction = finalized.raw_transaction();
        if raw_transaction.len() > MAX_NATIVE_TRANSFER_SIGNED_LENGTH {
            return Err(WrenCoreStatus::Panic);
        }
        if raw_transaction.len() > raw_transaction_out_capacity {
            return Err(WrenCoreStatus::BufferTooSmall);
        }

        // SAFETY: All zeroed outputs are valid, unique, and mutually disjoint.
        (unsafe { output_bytes(raw_transaction_out, raw_transaction_out_capacity) })
            [..raw_transaction.len()]
            .copy_from_slice(raw_transaction);
        // SAFETY: The exact zeroed hash output remains valid and disjoint.
        unsafe { output_bytes(transaction_hash_out, transaction_hash_out_length) }
            .copy_from_slice(finalized.transaction_hash());
        // SAFETY: The exact zeroed signer output remains valid and disjoint.
        unsafe { output_bytes(recovered_signer_out, recovered_signer_out_length) }
            .copy_from_slice(finalized.recovered_signer().as_bytes());
        // SAFETY: The aligned scalar output remains valid and disjoint.
        unsafe { raw_transaction_written.write(raw_transaction.len()) };
        raw_guard.disarm();
        hash_guard.disarm();
        signer_guard.disarm();
        written_guard.disarm();
        Ok(())
    })
}

fn erc20_admission(bytes: &[u8]) -> Result<Erc20TransferAdmission, WrenCoreStatus> {
    let signer = bytes[0..20]
        .try_into()
        .map_err(|_| WrenCoreStatus::InvalidArgument)?;
    let chain_id = bytes[20..52]
        .try_into()
        .map_err(|_| WrenCoreStatus::InvalidArgument)?;
    let config_fingerprint = bytes[52..84]
        .try_into()
        .map_err(|_| WrenCoreStatus::InvalidArgument)?;
    let token = bytes[84..104]
        .try_into()
        .map_err(|_| WrenCoreStatus::InvalidArgument)?;
    let token_identity = bytes[104..136]
        .try_into()
        .map_err(|_| WrenCoreStatus::InvalidArgument)?;
    let token_decimals = bytes[136];
    let preflight_review_fingerprint = bytes[137..169]
        .try_into()
        .map_err(|_| WrenCoreStatus::InvalidArgument)?;
    Ok(Erc20TransferAdmission {
        selected_signer: EvmAddress::from_bytes(signer),
        chain_id,
        config_fingerprint,
        token_contract: EvmAddress::from_bytes(token),
        token_identity,
        token_decimals,
        preflight_review_fingerprint,
    })
}

fn eip1559_replacement_admission(
    bytes: &[u8],
) -> Result<Eip1559ReplacementAdmission, WrenCoreStatus> {
    let selected_signer = bytes[0..20]
        .try_into()
        .map_err(|_| WrenCoreStatus::InvalidArgument)?;
    let selected_chain_id = bytes[20..52]
        .try_into()
        .map_err(|_| WrenCoreStatus::InvalidArgument)?;
    let config_fingerprint = bytes[52..84]
        .try_into()
        .map_err(|_| WrenCoreStatus::InvalidArgument)?;
    let intent_fingerprint = bytes[84..116]
        .try_into()
        .map_err(|_| WrenCoreStatus::InvalidArgument)?;
    Ok(Eip1559ReplacementAdmission {
        selected_signer: EvmAddress::from_bytes(selected_signer),
        selected_chain_id,
        config_fingerprint,
        intent_fingerprint,
    })
}

fn validate_eip1559_replacement_input_lengths(
    signed_parent_length: usize,
    replacement_unsigned_length: usize,
    candidates_length: usize,
) -> Result<(), WrenCoreStatus> {
    if signed_parent_length > MAX_EIP1559_REPLACEMENT_SIGNED_LENGTH
        || replacement_unsigned_length > MAX_EIP1559_REPLACEMENT_UNSIGNED_LENGTH
        || candidates_length > MAX_EIP1559_REPLACEMENT_CANDIDATE_SET_LENGTH
    {
        return Err(WrenCoreStatus::Eip1559ReplacementInputTooLong);
    }
    Ok(())
}

/// Strictly analyze exact ERC-20 transfer bytes with an exact fixed native admission tuple.
///
/// # Safety
///
/// All pointer/length ranges must be valid for the call and mutually disjoint.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wren_erc20_transfer_analyze(
    unsigned_transaction: *const u8,
    unsigned_transaction_length: usize,
    admission: *const u8,
    admission_length: usize,
    analysis_out: *mut u8,
    analysis_out_length: usize,
) -> i32 {
    status_code(|| {
        let output_range = validate_exact_mutable(
            analysis_out,
            analysis_out_length,
            ERC20_TRANSFER_ANALYSIS_LENGTH,
        )?;
        // SAFETY: validated fixed output is writable for this call.
        let mut output_guard = unsafe { zero_output(analysis_out, analysis_out_length) };
        if unsigned_transaction_length > MAX_NATIVE_TRANSFER_UNSIGNED_LENGTH {
            return Err(WrenCoreStatus::Erc20TransferInputTooLong);
        }
        let transaction_range =
            BufferRange::new(unsigned_transaction, unsigned_transaction_length)?;
        let admission_range =
            validate_exact(admission, admission_length, ERC20_TRANSFER_ADMISSION_LENGTH)?;
        if !ranges_are_pairwise_disjoint(&[transaction_range, admission_range, output_range]) {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        // SAFETY: validated, bounded inputs do not overlap the unique output.
        let unsigned = unsafe { input_bytes(unsigned_transaction, unsigned_transaction_length) };
        // SAFETY: admission range is exact, valid, and disjoint.
        let admission = erc20_admission(unsafe { input_bytes(admission, admission_length) })?;
        let analysis =
            analyze_erc20_transfer(unsigned, &admission).map_err(WrenCoreStatus::from)?;
        // SAFETY: output is fixed, zeroed, valid, and unique.
        let output = unsafe { output_bytes(analysis_out, analysis_out_length) };
        output[0..32].copy_from_slice(analysis.chain_id());
        output[32..64].copy_from_slice(analysis.nonce());
        output[64..96].copy_from_slice(analysis.max_priority_fee_per_gas());
        output[96..128].copy_from_slice(analysis.max_fee_per_gas());
        output[128..160].copy_from_slice(analysis.gas_limit());
        output[160..180].copy_from_slice(analysis.token_contract().as_bytes());
        output[180..200].copy_from_slice(analysis.recipient().as_bytes());
        output[200..232].copy_from_slice(analysis.amount());
        output[232..264].copy_from_slice(analysis.digest());
        output[264..296].copy_from_slice(analysis.review_commitment());
        output[296] = ERC20_TRANSFER_REVIEW_SCHEMA_VERSION;
        output_guard.disarm();
        Ok(())
    })
}

/// Revalidate exact admitted ERC-20 transfer evidence and attach a canonical low-S signature.
///
/// # Safety
///
/// Every pointer/length range must be valid and all inputs, outputs, and the size scalar disjoint.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn wren_erc20_transfer_finalize(
    unsigned_transaction: *const u8,
    unsigned_transaction_length: usize,
    admission: *const u8,
    admission_length: usize,
    reviewed_commitment: *const u8,
    reviewed_commitment_length: usize,
    signature: *const u8,
    signature_length: usize,
    raw_transaction_out: *mut u8,
    raw_transaction_out_capacity: usize,
    raw_transaction_written: *mut usize,
    transaction_hash_out: *mut u8,
    transaction_hash_out_length: usize,
    recovered_signer_out: *mut u8,
    recovered_signer_out_length: usize,
) -> i32 {
    status_code(|| {
        let raw_range = BufferRange::new(
            raw_transaction_out.cast_const(),
            raw_transaction_out_capacity,
        )?;
        let hash_range = validate_exact_mutable(
            transaction_hash_out,
            transaction_hash_out_length,
            EVM_DIGEST_LENGTH,
        )?;
        let signer_range = validate_exact_mutable(
            recovered_signer_out,
            recovered_signer_out_length,
            EVM_ADDRESS_LENGTH,
        )?;
        if !(1..=MAX_NATIVE_TRANSFER_SIGNED_LENGTH).contains(&raw_transaction_out_capacity)
            || raw_transaction_written.is_null()
            || !raw_transaction_written.is_aligned()
        {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        let written_range = BufferRange::new(
            raw_transaction_written.cast::<u8>().cast_const(),
            size_of::<usize>(),
        )?;
        // SAFETY: all output ranges were checked before clearing them.
        let mut raw_guard =
            unsafe { zero_output(raw_transaction_out, raw_transaction_out_capacity) };
        // SAFETY: all output ranges were checked before clearing them.
        let mut hash_guard =
            unsafe { zero_output(transaction_hash_out, transaction_hash_out_length) };
        // SAFETY: all output ranges were checked before clearing them.
        let mut signer_guard =
            unsafe { zero_output(recovered_signer_out, recovered_signer_out_length) };
        // SAFETY: the scalar was checked aligned and writable above.
        unsafe { raw_transaction_written.write(0) };
        let mut written_guard = ZeroSizeOnDrop::new(raw_transaction_written);
        if unsigned_transaction_length > MAX_NATIVE_TRANSFER_UNSIGNED_LENGTH {
            return Err(WrenCoreStatus::Erc20TransferInputTooLong);
        }
        let unsigned_range = BufferRange::new(unsigned_transaction, unsigned_transaction_length)?;
        let admission_range =
            validate_exact(admission, admission_length, ERC20_TRANSFER_ADMISSION_LENGTH)?;
        let commitment_range = validate_exact(
            reviewed_commitment,
            reviewed_commitment_length,
            EVM_DIGEST_LENGTH,
        )?;
        let signature_range = validate_exact(signature, signature_length, EVM_SIGNATURE_LENGTH)?;
        if !ranges_are_pairwise_disjoint(&[
            unsigned_range,
            admission_range,
            commitment_range,
            signature_range,
            raw_range,
            hash_range,
            signer_range,
            written_range,
        ]) {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        // SAFETY: validated ranges are pairwise disjoint before references form.
        let unsigned = unsafe { input_bytes(unsigned_transaction, unsigned_transaction_length) };
        let admission = erc20_admission(unsafe { input_bytes(admission, admission_length) })?;
        let commitment: &[u8; EVM_DIGEST_LENGTH] =
            unsafe { input_bytes(reviewed_commitment, reviewed_commitment_length) }
                .try_into()
                .map_err(|_| WrenCoreStatus::InvalidArgument)?;
        let signature = unsafe { input_bytes(signature, signature_length) };
        let finalized = finalize_erc20_transfer(unsigned, &admission, commitment, signature)
            .map_err(WrenCoreStatus::from)?;
        if finalized.raw_transaction().len() > raw_transaction_out_capacity {
            return Err(WrenCoreStatus::BufferTooSmall);
        }
        // SAFETY: valid zeroed outputs remain unique and disjoint.
        (unsafe { output_bytes(raw_transaction_out, raw_transaction_out_capacity) })
            [..finalized.raw_transaction().len()]
            .copy_from_slice(finalized.raw_transaction());
        unsafe { output_bytes(transaction_hash_out, transaction_hash_out_length) }
            .copy_from_slice(finalized.transaction_hash());
        unsafe { output_bytes(recovered_signer_out, recovered_signer_out_length) }
            .copy_from_slice(finalized.recovered_signer().as_bytes());
        unsafe { raw_transaction_written.write(finalized.raw_transaction().len()) };
        raw_guard.disarm();
        hash_guard.disarm();
        signer_guard.disarm();
        written_guard.disarm();
        Ok(())
    })
}

/// Strictly analyze exact canonical unsigned EIP-1559 single-contract-call bytes.
///
/// Output holds a 348-byte header followed by the exact calldata and optional zero padding.
/// Its capacity must cover the header and calldata and may not exceed the header plus the
/// maximum calldata length. A valid output range is zeroed on failure.
///
/// # Safety
///
/// Every pointer/length range must be valid and the mutable output must not overlap an input.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn wren_contract_call_analyze(
    unsigned_transaction: *const u8,
    unsigned_transaction_length: usize,
    sender_code: *const u8,
    sender_code_length: usize,
    target_code: *const u8,
    target_code_length: usize,
    analysis_out: *mut u8,
    analysis_out_length: usize,
) -> i32 {
    // SAFETY: The caller supplies the validated ranges required by the C ABI.
    unsafe {
        contract_call_analyze(
            unsigned_transaction,
            unsigned_transaction_length,
            sender_code,
            sender_code_length,
            target_code,
            target_code_length,
            analysis_out,
            analysis_out_length,
            None,
        )
    }
}

#[allow(clippy::too_many_arguments)]
unsafe fn contract_call_analyze(
    unsigned_transaction: *const u8,
    unsigned_transaction_length: usize,
    sender_code: *const u8,
    sender_code_length: usize,
    target_code: *const u8,
    target_code_length: usize,
    analysis_out: *mut u8,
    analysis_out_length: usize,
    admission: Option<ContractCallAdmission>,
) -> i32 {
    status_code(|| {
        let output_range = contract_call_analysis_range(analysis_out, analysis_out_length)?;
        // SAFETY: The output range was validated immediately above.
        let mut output_guard = unsafe { zero_output(analysis_out, analysis_out_length) };
        validate_contract_call_input_lengths(
            unsigned_transaction_length,
            sender_code_length,
            target_code_length,
        )?;
        let unsigned_range = BufferRange::new(unsigned_transaction, unsigned_transaction_length)?;
        let sender_range = BufferRange::new(sender_code, sender_code_length)?;
        let target_range = BufferRange::new(target_code, target_code_length)?;
        if !ranges_are_pairwise_disjoint(&[
            unsigned_range,
            sender_range,
            target_range,
            output_range,
        ]) {
            return Err(WrenCoreStatus::InvalidArgument);
        }

        // SAFETY: All bounded inputs are valid and pairwise disjoint from the writable output.
        let unsigned_transaction =
            unsafe { input_bytes(unsigned_transaction, unsigned_transaction_length) };
        // SAFETY: The bounded sender observation is valid and disjoint from every other range.
        let sender_code = unsafe { input_bytes(sender_code, sender_code_length) };
        // SAFETY: The bounded target observation is valid and disjoint from every other range.
        let target_code = unsafe { input_bytes(target_code, target_code_length) };
        let analysis = match admission {
            Some(scope) => analyze_admitted_contract_call(
                unsigned_transaction,
                sender_code,
                target_code,
                scope,
            ),
            None => analyze_contract_call(unsigned_transaction, sender_code, target_code),
        }
        .map_err(WrenCoreStatus::from)?;
        let calldata = analysis.calldata();
        if calldata.len() > analysis_out_length - CONTRACT_CALL_ANALYSIS_HEADER_LENGTH {
            return Err(WrenCoreStatus::BufferTooSmall);
        }
        let calldata_length = u32::try_from(calldata.len()).map_err(|_| WrenCoreStatus::Panic)?;

        // SAFETY: The exact zeroed output is valid, unique, and disjoint from every input.
        let output = unsafe { output_bytes(analysis_out, analysis_out_length) };
        output[0..32].copy_from_slice(analysis.chain_id());
        output[32..64].copy_from_slice(analysis.nonce());
        output[64..96].copy_from_slice(analysis.max_priority_fee_per_gas());
        output[96..128].copy_from_slice(analysis.max_fee_per_gas());
        output[128..160].copy_from_slice(analysis.gas_limit());
        output[160..192].copy_from_slice(analysis.value());
        if let Some(destination) = analysis.destination() {
            output[192..212].copy_from_slice(destination.as_bytes());
        }
        output[212..244].copy_from_slice(analysis.calldata_hash());
        output[244..276].copy_from_slice(analysis.target_code_hash());
        output[276..308].copy_from_slice(analysis.digest());
        output[308..340].copy_from_slice(analysis.review_commitment());
        output[340..344].copy_from_slice(&calldata_length.to_be_bytes());
        output[344] = CONTRACT_CALL_REVIEW_SCHEMA_VERSION;
        output[345] = analysis.risk_flags();
        output[346] = analysis.target_class_code();
        output[CONTRACT_CALL_ANALYSIS_HEADER_LENGTH
            ..CONTRACT_CALL_ANALYSIS_HEADER_LENGTH + calldata.len()]
            .copy_from_slice(calldata);
        output_guard.disarm();
        Ok(())
    })
}

/// Revalidate a reviewed contract call and attach a canonical signature.
///
/// The signed raw transaction is written as a zero-padded prefix of `raw_transaction_out`; the
/// exact length is returned through `raw_transaction_written`. All mutable outputs and the length
/// scalar are zero on every failure after their published ranges and alignment are validated.
///
/// # Safety
///
/// Every range must remain valid for the call. Mutable outputs, scalar storage, and all immutable
/// inputs must be pairwise non-overlapping; `raw_transaction_written` must be aligned.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn wren_contract_call_finalize(
    unsigned_transaction: *const u8,
    unsigned_transaction_length: usize,
    sender_code: *const u8,
    sender_code_length: usize,
    target_code: *const u8,
    target_code_length: usize,
    reviewed_commitment: *const u8,
    reviewed_commitment_length: usize,
    signature: *const u8,
    signature_length: usize,
    raw_transaction_out: *mut u8,
    raw_transaction_out_capacity: usize,
    raw_transaction_written: *mut usize,
    transaction_hash_out: *mut u8,
    transaction_hash_out_length: usize,
    recovered_signer_out: *mut u8,
    recovered_signer_out_length: usize,
) -> i32 {
    // SAFETY: The caller supplies the ranges and aligned scalar required by the C ABI.
    unsafe {
        contract_call_finalize(
            unsigned_transaction,
            unsigned_transaction_length,
            sender_code,
            sender_code_length,
            target_code,
            target_code_length,
            reviewed_commitment,
            reviewed_commitment_length,
            signature,
            signature_length,
            raw_transaction_out,
            raw_transaction_out_capacity,
            raw_transaction_written,
            transaction_hash_out,
            transaction_hash_out_length,
            recovered_signer_out,
            recovered_signer_out_length,
            None,
        )
    }
}

#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
unsafe fn contract_call_finalize(
    unsigned_transaction: *const u8,
    unsigned_transaction_length: usize,
    sender_code: *const u8,
    sender_code_length: usize,
    target_code: *const u8,
    target_code_length: usize,
    reviewed_commitment: *const u8,
    reviewed_commitment_length: usize,
    signature: *const u8,
    signature_length: usize,
    raw_transaction_out: *mut u8,
    raw_transaction_out_capacity: usize,
    raw_transaction_written: *mut usize,
    transaction_hash_out: *mut u8,
    transaction_hash_out_length: usize,
    recovered_signer_out: *mut u8,
    recovered_signer_out_length: usize,
    admission: Option<ContractCallAdmission>,
) -> i32 {
    status_code(|| {
        let raw_range = BufferRange::new(
            raw_transaction_out.cast_const(),
            raw_transaction_out_capacity,
        )?;
        let hash_range = validate_exact_mutable(
            transaction_hash_out,
            transaction_hash_out_length,
            EVM_DIGEST_LENGTH,
        )?;
        let signer_range = validate_exact_mutable(
            recovered_signer_out,
            recovered_signer_out_length,
            EVM_ADDRESS_LENGTH,
        )?;
        if raw_transaction_out_capacity == 0
            || raw_transaction_out_capacity > MAX_CONTRACT_CALL_SIGNED_LENGTH
            || raw_transaction_written.is_null()
            || !raw_transaction_written.is_aligned()
        {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        let written_range = BufferRange::new(
            raw_transaction_written.cast::<u8>().cast_const(),
            size_of::<usize>(),
        )?;

        // SAFETY: Every writable range is valid at this point.
        let mut raw_guard =
            unsafe { zero_output(raw_transaction_out, raw_transaction_out_capacity) };
        // SAFETY: The exact hash output was validated above.
        let mut hash_guard =
            unsafe { zero_output(transaction_hash_out, transaction_hash_out_length) };
        // SAFETY: The exact signer output was validated above.
        let mut signer_guard =
            unsafe { zero_output(recovered_signer_out, recovered_signer_out_length) };
        // SAFETY: The scalar output is non-null, aligned, and valid.
        unsafe { raw_transaction_written.write(0) };
        let mut written_guard = ZeroSizeOnDrop::new(raw_transaction_written);

        validate_contract_call_input_lengths(
            unsigned_transaction_length,
            sender_code_length,
            target_code_length,
        )?;
        let unsigned_range = BufferRange::new(unsigned_transaction, unsigned_transaction_length)?;
        let sender_range = BufferRange::new(sender_code, sender_code_length)?;
        let target_range = BufferRange::new(target_code, target_code_length)?;
        let commitment_range = validate_exact(
            reviewed_commitment,
            reviewed_commitment_length,
            EVM_DIGEST_LENGTH,
        )?;
        let signature_range = validate_exact(signature, signature_length, EVM_SIGNATURE_LENGTH)?;
        if !ranges_are_pairwise_disjoint(&[
            unsigned_range,
            sender_range,
            target_range,
            commitment_range,
            signature_range,
            raw_range,
            written_range,
            hash_range,
            signer_range,
        ]) {
            return Err(WrenCoreStatus::InvalidArgument);
        }

        // SAFETY: Every bounded input is valid and disjoint from all mutable ranges.
        let unsigned_transaction =
            unsafe { input_bytes(unsigned_transaction, unsigned_transaction_length) };
        // SAFETY: The bounded sender observation is valid and pairwise disjoint.
        let sender_code = unsafe { input_bytes(sender_code, sender_code_length) };
        // SAFETY: The bounded target observation is valid and pairwise disjoint.
        let target_code = unsafe { input_bytes(target_code, target_code_length) };
        // SAFETY: The exact commitment input is valid and pairwise disjoint.
        let reviewed_commitment =
            unsafe { input_bytes(reviewed_commitment, reviewed_commitment_length) };
        let reviewed_commitment: &[u8; EVM_DIGEST_LENGTH] = reviewed_commitment
            .try_into()
            .map_err(|_| WrenCoreStatus::InvalidArgument)?;
        // SAFETY: The exact signature input is valid and pairwise disjoint.
        let signature = unsafe { input_bytes(signature, signature_length) };
        let finalized = match admission {
            Some(scope) => finalize_admitted_contract_call(
                unsigned_transaction,
                sender_code,
                target_code,
                reviewed_commitment,
                signature,
                scope,
            ),
            None => finalize_contract_call(
                unsigned_transaction,
                sender_code,
                target_code,
                reviewed_commitment,
                signature,
            ),
        }
        .map_err(WrenCoreStatus::from)?;
        let raw_transaction = finalized.raw_transaction();
        if raw_transaction.len() > MAX_CONTRACT_CALL_SIGNED_LENGTH {
            return Err(WrenCoreStatus::Panic);
        }
        if raw_transaction.len() > raw_transaction_out_capacity {
            return Err(WrenCoreStatus::BufferTooSmall);
        }

        // SAFETY: All zeroed outputs are valid, unique, and mutually disjoint.
        (unsafe { output_bytes(raw_transaction_out, raw_transaction_out_capacity) })
            [..raw_transaction.len()]
            .copy_from_slice(raw_transaction);
        // SAFETY: The exact zeroed hash output remains valid and disjoint.
        unsafe { output_bytes(transaction_hash_out, transaction_hash_out_length) }
            .copy_from_slice(finalized.transaction_hash());
        // SAFETY: The exact zeroed signer output remains valid and disjoint.
        unsafe { output_bytes(recovered_signer_out, recovered_signer_out_length) }
            .copy_from_slice(finalized.recovered_signer().as_bytes());
        // SAFETY: The aligned scalar output remains valid and disjoint.
        unsafe { raw_transaction_written.write(raw_transaction.len()) };
        raw_guard.disarm();
        hash_guard.disarm();
        signer_guard.disarm();
        written_guard.disarm();
        Ok(())
    })
}

/// Recover an EVM address from an exact digest and canonical compact recoverable signature.
///
/// `digest` must be 32 bytes, `signature` must be 65 bytes encoded as `r || s || yParity`, and
/// `address_out` must be exactly 20 bytes. `yParity` must be zero or one and `s` must be canonical
/// low-S. The output is all zero on every failure after its exact writable range is validated.
///
/// # Safety
///
/// Every non-empty range must remain valid for the call. `address_out` must be writable, and all
/// three ranges must be pairwise non-overlapping.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wren_evm_recover_address(
    digest: *const u8,
    digest_length: usize,
    signature: *const u8,
    signature_length: usize,
    address_out: *mut u8,
    address_out_length: usize,
) -> i32 {
    status_code(|| {
        let output_range =
            validate_exact_mutable(address_out, address_out_length, EVM_ADDRESS_LENGTH)?;
        // SAFETY: The exact output range was validated immediately above.
        let mut output_guard = unsafe { zero_output(address_out, address_out_length) };
        let digest_range = validate_exact(digest, digest_length, EVM_DIGEST_LENGTH)?;
        let signature_range = validate_exact(signature, signature_length, EVM_SIGNATURE_LENGTH)?;
        if digest_range.overlaps(signature_range)
            || digest_range.overlaps(output_range)
            || signature_range.overlaps(output_range)
        {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        // SAFETY: All ranges are valid and pairwise disjoint before Rust references are formed.
        let digest_bytes = unsafe { input_bytes(digest, digest_length) };
        // SAFETY: All ranges are valid and pairwise disjoint before Rust references are formed.
        let signature_bytes = unsafe { input_bytes(signature, signature_length) };
        let address =
            recover_evm_address(digest_bytes, signature_bytes).map_err(WrenCoreStatus::from)?;
        // SAFETY: The output is valid, uniquely writable, and disjoint from both inputs.
        unsafe { output_bytes(address_out, address_out_length) }
            .copy_from_slice(address.as_bytes());
        output_guard.disarm();
        Ok(())
    })
}

/// Generate a public random vault identifier for a new platform key alias.
///
/// Failed output is all zero.
///
/// # Safety
///
/// `vault_id_out` must be a valid writable buffer of `vault_id_out_length` bytes for the call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wren_vault_generate_vault_id(
    vault_id_out: *mut u8,
    vault_id_out_length: usize,
) -> i32 {
    status_code(|| {
        validate_exact_mutable(vault_id_out, vault_id_out_length, VAULT_ID_LENGTH)?;
        // SAFETY: The exact output range was validated immediately above.
        let mut output_guard = unsafe { zero_output(vault_id_out, vault_id_out_length) };
        let vault_id = VaultId::generate().map_err(WrenCoreStatus::from)?;
        // SAFETY: The caller guarantees unique writable ownership of the validated output.
        unsafe { output_bytes(vault_id_out, vault_id_out_length) }
            .copy_from_slice(vault_id.as_bytes());
        output_guard.disarm();
        Ok(())
    })
}

/// Build canonical AES-256-GCM AAD from a vault ID and platform-generated 96-bit nonce.
///
/// Android obtains the nonce from `Cipher.getIV()` after encryption initialization so Keystore
/// randomized-encryption enforcement remains enabled. Failed output is all zero.
///
/// # Safety
///
/// Every range must remain valid for the call, the output must be writable, and no ranges may
/// overlap.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wren_vault_build_envelope_header(
    vault_id: *const u8,
    vault_id_length: usize,
    nonce: *const u8,
    nonce_length: usize,
    aad_out: *mut u8,
    aad_out_length: usize,
) -> i32 {
    status_code(|| {
        let vault_id_range = validate_exact(vault_id, vault_id_length, VAULT_ID_LENGTH)?;
        let nonce_range = validate_exact(nonce, nonce_length, VAULT_NONCE_LENGTH)?;
        let output_range = validate_exact_mutable(aad_out, aad_out_length, VAULT_AAD_LENGTH)?;
        // SAFETY: The exact output range was validated immediately above.
        let mut output_guard = unsafe { zero_output(aad_out, aad_out_length) };
        if vault_id_range.overlaps(nonce_range)
            || vault_id_range.overlaps(output_range)
            || nonce_range.overlaps(output_range)
        {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        // SAFETY: Both exact input ranges are valid and disjoint from the mutable output.
        let vault_id_bytes = unsafe { input_bytes(vault_id, vault_id_length) };
        // SAFETY: Both exact input ranges are valid and disjoint from the mutable output.
        let nonce_bytes = unsafe { input_bytes(nonce, nonce_length) };
        let vault_id_array: [u8; VAULT_ID_LENGTH] = vault_id_bytes
            .try_into()
            .map_err(|_| WrenCoreStatus::InvalidArgument)?;
        let nonce_array: [u8; VAULT_NONCE_LENGTH] = nonce_bytes
            .try_into()
            .map_err(|_| WrenCoreStatus::InvalidArgument)?;
        let header = VaultEnvelopeHeader::new(VaultId::from_bytes(vault_id_array), nonce_array);
        // SAFETY: The output is valid, unique, and disjoint from both inputs.
        unsafe { output_bytes(aad_out, aad_out_length) }
            .copy_from_slice(header.authenticated_data());
        output_guard.disarm();
        Ok(())
    })
}

/// Join canonical AAD with platform-produced AES-GCM ciphertext and tag.
///
/// Failed envelope output is all zero. This validates framing but does not establish ciphertext
/// authenticity; only platform AES-GCM open does that.
///
/// # Safety
///
/// Every range must remain valid for the call, the output must be writable, and no ranges may
/// overlap.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wren_vault_join_envelope(
    aad: *const u8,
    aad_length: usize,
    ciphertext: *const u8,
    ciphertext_length: usize,
    tag: *const u8,
    tag_length: usize,
    envelope_out: *mut u8,
    envelope_out_length: usize,
) -> i32 {
    status_code(|| {
        let aad_range = validate_exact(aad, aad_length, VAULT_AAD_LENGTH)?;
        let ciphertext_range =
            validate_exact(ciphertext, ciphertext_length, VAULT_CIPHERTEXT_LENGTH)?;
        let tag_range = validate_exact(tag, tag_length, VAULT_TAG_LENGTH)?;
        let output_range =
            validate_exact_mutable(envelope_out, envelope_out_length, VAULT_ENVELOPE_LENGTH)?;
        // SAFETY: The exact output range was validated immediately above.
        let mut output_guard = unsafe { zero_output(envelope_out, envelope_out_length) };
        if aad_range.overlaps(ciphertext_range)
            || aad_range.overlaps(tag_range)
            || aad_range.overlaps(output_range)
            || ciphertext_range.overlaps(tag_range)
            || ciphertext_range.overlaps(output_range)
            || tag_range.overlaps(output_range)
        {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        // SAFETY: Every exact input range is valid and disjoint from the mutable output.
        let aad_bytes = unsafe { input_bytes(aad, aad_length) };
        // SAFETY: Every exact input range is valid and disjoint from the mutable output.
        let ciphertext_bytes = unsafe { input_bytes(ciphertext, ciphertext_length) };
        // SAFETY: Every exact input range is valid and disjoint from the mutable output.
        let tag_bytes = unsafe { input_bytes(tag, tag_length) };
        let header = VaultEnvelopeHeader::parse(aad_bytes).map_err(WrenCoreStatus::from)?;
        let envelope = VaultEnvelope::from_ciphertext(header, ciphertext_bytes, tag_bytes)
            .map_err(WrenCoreStatus::from)?;
        // SAFETY: The validated output is unique and disjoint from every input range.
        unsafe { output_bytes(envelope_out, envelope_out_length) }
            .copy_from_slice(envelope.as_bytes());
        output_guard.disarm();
        Ok(())
    })
}

/// Parse a canonical encrypted envelope into AES-GCM AAD, ciphertext, and tag buffers.
///
/// All outputs are zero on failure. Structural parsing does not establish authenticity; callers
/// must use the returned AAD when opening the ciphertext with the platform key.
///
/// # Safety
///
/// Every range must remain valid for the call, outputs must be writable, and all ranges must be
/// pairwise non-overlapping.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wren_vault_parse_envelope(
    envelope: *const u8,
    envelope_length: usize,
    aad_out: *mut u8,
    aad_out_length: usize,
    ciphertext_out: *mut u8,
    ciphertext_out_length: usize,
    tag_out: *mut u8,
    tag_out_length: usize,
) -> i32 {
    status_code(|| {
        let envelope_range = validate_exact(envelope, envelope_length, VAULT_ENVELOPE_LENGTH)?;
        let aad_range = validate_exact_mutable(aad_out, aad_out_length, VAULT_AAD_LENGTH)?;
        let ciphertext_range = validate_exact_mutable(
            ciphertext_out,
            ciphertext_out_length,
            VAULT_CIPHERTEXT_LENGTH,
        )?;
        let tag_range = validate_exact_mutable(tag_out, tag_out_length, VAULT_TAG_LENGTH)?;
        // SAFETY: All exact output ranges were validated immediately above.
        let mut aad_guard = unsafe { zero_output(aad_out, aad_out_length) };
        // SAFETY: All exact output ranges were validated immediately above.
        let mut ciphertext_guard = unsafe { zero_output(ciphertext_out, ciphertext_out_length) };
        // SAFETY: All exact output ranges were validated immediately above.
        let mut tag_guard = unsafe { zero_output(tag_out, tag_out_length) };
        if envelope_range.overlaps(aad_range)
            || envelope_range.overlaps(ciphertext_range)
            || envelope_range.overlaps(tag_range)
            || aad_range.overlaps(ciphertext_range)
            || aad_range.overlaps(tag_range)
            || ciphertext_range.overlaps(tag_range)
        {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        // SAFETY: The exact input is valid and disjoint from all mutable outputs.
        let envelope_bytes = unsafe { input_bytes(envelope, envelope_length) };
        let parsed = VaultEnvelope::parse(envelope_bytes).map_err(WrenCoreStatus::from)?;
        // SAFETY: Each output is unique and disjoint from the input and other outputs.
        unsafe { output_bytes(aad_out, aad_out_length) }
            .copy_from_slice(parsed.header().authenticated_data());
        // SAFETY: Each output is unique and disjoint from the input and other outputs.
        unsafe { output_bytes(ciphertext_out, ciphertext_out_length) }
            .copy_from_slice(parsed.ciphertext());
        // SAFETY: Each output is unique and disjoint from the input and other outputs.
        unsafe { output_bytes(tag_out, tag_out_length) }.copy_from_slice(parsed.tag());
        aad_guard.disarm();
        ciphertext_guard.disarm();
        tag_guard.disarm();
        Ok(())
    })
}

/// Generate a 12- or 24-word mnemonic as a fixed-size vault plaintext.
///
/// On failure, `plaintext_out` is all zero. On success, the caller owns and must clear it.
///
/// # Safety
///
/// `plaintext_out` must be a valid, writable, non-overlapping buffer of `plaintext_out_length`
/// bytes for the duration of the call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wren_vault_generate_mnemonic(
    word_count: u32,
    plaintext_out: *mut u8,
    plaintext_out_length: usize,
) -> i32 {
    status_code(|| {
        validate_exact_mutable(plaintext_out, plaintext_out_length, VAULT_PLAINTEXT_LENGTH)?;
        // SAFETY: The range was validated immediately above.
        let mut output_guard = unsafe { zero_output(plaintext_out, plaintext_out_length) };
        let word_count =
            usize::try_from(word_count).map_err(|_| WrenCoreStatus::InvalidMnemonic)?;
        let mnemonic = SecretMnemonic::generate(word_count).map_err(WrenCoreStatus::from)?;
        // SAFETY: The caller guarantees unique writable ownership and the range was validated.
        let output = unsafe { output_bytes(plaintext_out, plaintext_out_length) };
        encode_secret(&VaultSecret::from_mnemonic(mnemonic), output)?;
        output_guard.disarm();
        Ok(())
    })
}

/// Generate a valid 32-byte secp256k1 private key.
///
/// On failure after accepting an exact-sized output, `private_key_out` is all
/// zero. Invalid output ranges are rejected without dereferencing them. On
/// success, the caller owns the key and must clear it.
///
/// # Safety
///
/// `private_key_out` must be a valid, writable buffer of exactly
/// `private_key_out_length` bytes for the duration of the call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wren_vault_generate_private_key(
    private_key_out: *mut u8,
    private_key_out_length: usize,
) -> i32 {
    status_code(|| {
        validate_exact_mutable(private_key_out, private_key_out_length, PRIVATE_KEY_LENGTH)?;
        // SAFETY: The exact output range was validated immediately above.
        let mut output_guard = unsafe { zero_output(private_key_out, private_key_out_length) };
        let private_key = SecretPrivateKey::generate().map_err(WrenCoreStatus::from)?;
        let exposed = private_key.expose_for_native_recovery();
        // SAFETY: The caller guarantees unique writable ownership and the
        // exact range was validated above.
        unsafe { output_bytes(private_key_out, private_key_out_length) }
            .copy_from_slice(exposed.as_ref());
        output_guard.disarm();
        Ok(())
    })
}

/// Authenticate and import a strict Web3 Secret Storage V3 file.
///
/// Both the exact UTF-8 keystore JSON and password buffers are volatile-cleared on every return
/// path after their respective pointer ranges have been validated. On success, `plaintext_out`
/// receives the canonical fixed-size private-key vault plaintext and `address_out` receives the
/// derived EVM address. Both correctly sized outputs are all zero on failure.
///
/// # Safety
///
/// Every range must remain valid and writable for the call. Both input buffers are mutable because
/// they are cleared. All four ranges must be pairwise non-overlapping.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wren_vault_import_web3_keystore_v3(
    keystore_json: *mut u8,
    keystore_json_length: usize,
    password: *mut u8,
    password_length: usize,
    plaintext_out: *mut u8,
    plaintext_out_length: usize,
    address_out: *mut u8,
    address_out_length: usize,
) -> i32 {
    status_code(|| {
        let keystore_range = BufferRange::new(keystore_json.cast_const(), keystore_json_length)?;
        let _keystore_guard = WipeOnDrop::new(keystore_json, keystore_json_length);
        let password_range = BufferRange::new(password.cast_const(), password_length)?;
        let _password_guard = WipeOnDrop::new(password, password_length);
        let plaintext_range =
            validate_exact_mutable(plaintext_out, plaintext_out_length, VAULT_PLAINTEXT_LENGTH)?;
        // SAFETY: The exact plaintext output range was validated immediately above.
        let mut plaintext_guard = unsafe { zero_output(plaintext_out, plaintext_out_length) };
        let address_range =
            validate_exact_mutable(address_out, address_out_length, EVM_ADDRESS_LENGTH)?;
        // SAFETY: The exact public-address output range was validated immediately above.
        let mut address_guard = unsafe { zero_output(address_out, address_out_length) };
        if !ranges_are_pairwise_disjoint(&[
            keystore_range,
            password_range,
            plaintext_range,
            address_range,
        ]) {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        if keystore_json_length > MAX_WEB3_KEYSTORE_LENGTH
            || password_length > MAX_WEB3_KEYSTORE_PASSWORD_LENGTH
        {
            return Err(WrenCoreStatus::Web3KeystoreResourceLimit);
        }
        // SAFETY: Both bounded mutable inputs are valid and remain disjoint from every output.
        let keystore = unsafe { input_bytes(keystore_json.cast_const(), keystore_json_length) };
        // SAFETY: Both bounded mutable inputs are valid and remain disjoint from every output.
        let password = unsafe { input_bytes(password.cast_const(), password_length) };
        let imported = import_web3_keystore_v3(keystore, password).map_err(WrenCoreStatus::from)?;
        let (secret, address) = imported.into_parts();
        // SAFETY: The exact plaintext output is uniquely writable and disjoint from both inputs.
        encode_secret(&secret, unsafe {
            output_bytes(plaintext_out, plaintext_out_length)
        })?;
        // SAFETY: The exact address output is uniquely writable and disjoint from both inputs.
        unsafe { output_bytes(address_out, address_out_length) }
            .copy_from_slice(address.as_bytes());
        plaintext_guard.disarm();
        address_guard.disarm();
        Ok(())
    })
}

/// Parse a UTF-8 BIP-39 phrase into a fixed-size vault plaintext.
///
/// `phrase` is cleared on every return path after pointer validation. Failed output is all zero;
/// successful output is caller-owned and must be cleared.
///
/// # Safety
///
/// Both buffers must remain valid for the call. `phrase` must be writable. The ranges must not
/// overlap.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wren_vault_encode_mnemonic(
    phrase: *mut u8,
    phrase_length: usize,
    plaintext_out: *mut u8,
    plaintext_out_length: usize,
) -> i32 {
    status_code(|| {
        let phrase_range = BufferRange::new(phrase.cast_const(), phrase_length)?;
        let _phrase_guard = WipeOnDrop::new(phrase, phrase_length);
        let output_range =
            validate_exact_mutable(plaintext_out, plaintext_out_length, VAULT_PLAINTEXT_LENGTH)?;
        // SAFETY: The output range was validated immediately above.
        let mut output_guard = unsafe { zero_output(plaintext_out, plaintext_out_length) };
        if phrase_length == 0
            || phrase_length > MAX_MNEMONIC_PHRASE_LENGTH
            || phrase_range.overlaps(output_range)
        {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        // SAFETY: The input range is valid and no mutable Rust reference aliases it.
        let phrase_bytes = unsafe { input_bytes(phrase.cast_const(), phrase_length) };
        let phrase_text =
            str::from_utf8(phrase_bytes).map_err(|_| WrenCoreStatus::InvalidMnemonic)?;
        let mnemonic = SecretMnemonic::parse(phrase_text).map_err(WrenCoreStatus::from)?;
        // SAFETY: The output is valid, unique, and disjoint from every input range.
        let output = unsafe { output_bytes(plaintext_out, plaintext_out_length) };
        encode_secret(&VaultSecret::from_mnemonic(mnemonic), output)?;
        output_guard.disarm();
        Ok(())
    })
}

/// Parse a 32-byte secp256k1 private key into a fixed-size vault plaintext.
///
/// `private_key` is cleared on every return path after pointer validation. Failed output is all
/// zero; successful output is caller-owned and must be cleared.
///
/// # Safety
///
/// Both buffers must remain valid and writable for the call, and they must not overlap.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wren_vault_encode_private_key(
    private_key: *mut u8,
    private_key_length: usize,
    plaintext_out: *mut u8,
    plaintext_out_length: usize,
) -> i32 {
    status_code(|| {
        let key_range = BufferRange::new(private_key.cast_const(), private_key_length)?;
        let _key_guard = WipeOnDrop::new(private_key, private_key_length);
        let output_range =
            validate_exact_mutable(plaintext_out, plaintext_out_length, VAULT_PLAINTEXT_LENGTH)?;
        // SAFETY: The output range was validated immediately above.
        let mut output_guard = unsafe { zero_output(plaintext_out, plaintext_out_length) };
        if private_key_length != PRIVATE_KEY_LENGTH || key_range.overlaps(output_range) {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        // SAFETY: The key range is valid and no mutable Rust reference aliases it.
        let key_bytes = unsafe { input_bytes(private_key.cast_const(), private_key_length) };
        let key = SecretPrivateKey::parse(key_bytes).map_err(WrenCoreStatus::from)?;
        // SAFETY: The output is valid, unique, and disjoint from every input range.
        let output = unsafe { output_bytes(plaintext_out, plaintext_out_length) };
        encode_secret(&VaultSecret::from_private_key(key), output)?;
        output_guard.disarm();
        Ok(())
    })
}

/// Derive a public EVM address from a decrypted vault plaintext.
///
/// `plaintext` is always cleared. Mnemonics require a UTF-8 path; private keys require an empty
/// path. Failed address output is all zero.
///
/// # Safety
///
/// Every non-empty range must remain valid for the call. `plaintext` and `address_out` must be
/// writable, and no pair of ranges may overlap.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wren_vault_derive_evm_address(
    plaintext: *mut u8,
    plaintext_length: usize,
    path: *const u8,
    path_length: usize,
    address_out: *mut u8,
    address_out_length: usize,
) -> i32 {
    status_code(|| {
        let plaintext_range = BufferRange::new(plaintext.cast_const(), plaintext_length)?;
        let _plaintext_guard = WipeOnDrop::new(plaintext, plaintext_length);
        let path_range = BufferRange::new(path, path_length)?;
        let output_range =
            validate_exact_mutable(address_out, address_out_length, EVM_ADDRESS_LENGTH)?;
        // SAFETY: The output range was validated immediately above.
        let mut output_guard = unsafe { zero_output(address_out, address_out_length) };
        if plaintext_length != VAULT_PLAINTEXT_LENGTH
            || path_length > MAX_DERIVATION_PATH_LENGTH
            || plaintext_range.overlaps(path_range)
            || plaintext_range.overlaps(output_range)
            || path_range.overlaps(output_range)
        {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        // SAFETY: All ranges are valid and disjoint.
        let plaintext_bytes = unsafe { input_bytes(plaintext.cast_const(), plaintext_length) };
        // SAFETY: Empty inputs do not dereference `path`; non-empty inputs were validated.
        let path_bytes = unsafe { input_bytes(path, path_length) };
        let path_text = if path_bytes.is_empty() {
            None
        } else {
            Some(str::from_utf8(path_bytes).map_err(|_| WrenCoreStatus::InvalidDerivationPath)?)
        };
        let secret =
            VaultSecret::decode_after_decryption(plaintext_bytes).map_err(WrenCoreStatus::from)?;
        let address = secret
            .derive_evm_address(path_text)
            .map_err(WrenCoreStatus::from)?;
        // SAFETY: The output is valid, unique, and disjoint from every input range.
        unsafe { output_bytes(address_out, address_out_length) }
            .copy_from_slice(address.as_bytes());
        output_guard.disarm();
        Ok(())
    })
}

/// Sign a reviewed 32-byte digest from a decrypted vault plaintext.
///
/// `plaintext` is always cleared. Mnemonics require a UTF-8 path; private keys require an empty
/// path. Failed signature output is all zero.
///
/// # Safety
///
/// Every non-empty range must remain valid for the call. `plaintext` and `signature_out` must be
/// writable, and no pair of ranges may overlap.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wren_vault_sign_evm_digest(
    plaintext: *mut u8,
    plaintext_length: usize,
    path: *const u8,
    path_length: usize,
    digest: *const u8,
    digest_length: usize,
    signature_out: *mut u8,
    signature_out_length: usize,
) -> i32 {
    status_code(|| {
        let plaintext_range = BufferRange::new(plaintext.cast_const(), plaintext_length)?;
        let _plaintext_guard = WipeOnDrop::new(plaintext, plaintext_length);
        let path_range = BufferRange::new(path, path_length)?;
        let digest_range = BufferRange::new(digest, digest_length)?;
        let output_range =
            validate_exact_mutable(signature_out, signature_out_length, EVM_SIGNATURE_LENGTH)?;
        // SAFETY: The output range was validated immediately above.
        let mut output_guard = unsafe { zero_output(signature_out, signature_out_length) };
        if plaintext_length != VAULT_PLAINTEXT_LENGTH
            || path_length > MAX_DERIVATION_PATH_LENGTH
            || digest_length != EVM_DIGEST_LENGTH
            || plaintext_range.overlaps(path_range)
            || plaintext_range.overlaps(digest_range)
            || plaintext_range.overlaps(output_range)
            || path_range.overlaps(digest_range)
            || path_range.overlaps(output_range)
            || digest_range.overlaps(output_range)
        {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        // SAFETY: All ranges are valid and disjoint.
        let plaintext_bytes = unsafe { input_bytes(plaintext.cast_const(), plaintext_length) };
        // SAFETY: Empty path does not dereference `path`; non-empty path was validated.
        let path_bytes = unsafe { input_bytes(path, path_length) };
        // SAFETY: The exact digest range was validated and is disjoint from mutable ranges.
        let digest_bytes = unsafe { input_bytes(digest, digest_length) };
        let path_text = if path_bytes.is_empty() {
            None
        } else {
            Some(str::from_utf8(path_bytes).map_err(|_| WrenCoreStatus::InvalidDerivationPath)?)
        };
        let secret =
            VaultSecret::decode_after_decryption(plaintext_bytes).map_err(WrenCoreStatus::from)?;
        let signature = secret
            .sign_evm_digest(path_text, digest_bytes)
            .map_err(WrenCoreStatus::from)?;
        // SAFETY: The output is valid, unique, and disjoint from every input range.
        unsafe { output_bytes(signature_out, signature_out_length) }
            .copy_from_slice(signature.as_bytes());
        output_guard.disarm();
        Ok(())
    })
}

/// Export a mnemonic plaintext as UTF-8 bytes without a terminating NUL.
///
/// `plaintext` is always cleared. `phrase_out` is entirely zero on failure and zero-padded on
/// success. The caller owns and must clear successful phrase bytes. `phrase_written` is set to zero
/// before work begins.
///
/// # Safety
///
/// Every range must remain valid and writable for the call. The plaintext, phrase output, and
/// `phrase_written` storage must be pairwise non-overlapping; `phrase_written` must be aligned.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wren_vault_export_mnemonic(
    plaintext: *mut u8,
    plaintext_length: usize,
    phrase_out: *mut u8,
    phrase_out_capacity: usize,
    phrase_written: *mut usize,
) -> i32 {
    status_code(|| {
        let plaintext_range = BufferRange::new(plaintext.cast_const(), plaintext_length)?;
        let _plaintext_guard = WipeOnDrop::new(plaintext, plaintext_length);
        let phrase_range = BufferRange::new(phrase_out.cast_const(), phrase_out_capacity)?;
        if phrase_out_capacity == 0
            || phrase_out_capacity > MAX_MNEMONIC_PHRASE_LENGTH
            || phrase_written.is_null()
            || !phrase_written.is_aligned()
        {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        let written_range =
            BufferRange::new(phrase_written.cast::<u8>().cast_const(), size_of::<usize>())?;
        // SAFETY: Both output locations were validated and remain caller-owned and writable.
        let mut output_guard = unsafe { zero_output(phrase_out, phrase_out_capacity) };
        // SAFETY: `phrase_written` is valid, aligned, and writable.
        unsafe { phrase_written.write(0) };
        let mut written_guard = ZeroSizeOnDrop::new(phrase_written);
        if plaintext_length != VAULT_PLAINTEXT_LENGTH
            || plaintext_range.overlaps(phrase_range)
            || plaintext_range.overlaps(written_range)
            || phrase_range.overlaps(written_range)
        {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        // SAFETY: The plaintext range is valid and disjoint from the output.
        let plaintext_bytes = unsafe { input_bytes(plaintext.cast_const(), plaintext_length) };
        let secret =
            VaultSecret::decode_after_decryption(plaintext_bytes).map_err(WrenCoreStatus::from)?;
        let phrase = secret
            .expose_mnemonic_for_native_recovery()
            .map_err(WrenCoreStatus::from)?;
        if phrase.len() > phrase_out_capacity {
            return Err(WrenCoreStatus::BufferTooSmall);
        }
        // SAFETY: The full output capacity is valid and uniquely writable.
        (unsafe { output_bytes(phrase_out, phrase_out_capacity) })[..phrase.len()]
            .copy_from_slice(phrase.as_bytes());
        // SAFETY: The pointer remains valid, aligned, writable, and disjoint.
        unsafe { phrase_written.write(phrase.len()) };
        output_guard.disarm();
        written_guard.disarm();
        Ok(())
    })
}

/// Export an imported private-key plaintext as exactly 32 bytes.
///
/// `plaintext` is always cleared. Failed output is all zero; successful output is caller-owned and
/// must be cleared.
///
/// # Safety
///
/// Both buffers must remain valid and writable for the call, and they must not overlap.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wren_vault_export_private_key(
    plaintext: *mut u8,
    plaintext_length: usize,
    private_key_out: *mut u8,
    private_key_out_length: usize,
) -> i32 {
    status_code(|| {
        let plaintext_range = BufferRange::new(plaintext.cast_const(), plaintext_length)?;
        let _plaintext_guard = WipeOnDrop::new(plaintext, plaintext_length);
        let output_range =
            validate_exact_mutable(private_key_out, private_key_out_length, PRIVATE_KEY_LENGTH)?;
        // SAFETY: The output range was validated immediately above.
        let mut output_guard = unsafe { zero_output(private_key_out, private_key_out_length) };
        if plaintext_length != VAULT_PLAINTEXT_LENGTH || plaintext_range.overlaps(output_range) {
            return Err(WrenCoreStatus::InvalidArgument);
        }
        // SAFETY: The plaintext range is valid and disjoint from the output.
        let plaintext_bytes = unsafe { input_bytes(plaintext.cast_const(), plaintext_length) };
        let secret =
            VaultSecret::decode_after_decryption(plaintext_bytes).map_err(WrenCoreStatus::from)?;
        let private_key = secret
            .expose_private_key_for_native_recovery()
            .map_err(WrenCoreStatus::from)?;
        // SAFETY: The output is valid, unique, and disjoint from the plaintext.
        unsafe { output_bytes(private_key_out, private_key_out_length) }
            .copy_from_slice(private_key.as_ref());
        output_guard.disarm();
        Ok(())
    })
}

/// JNI adapter for [`wren_core_abi_version`].
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_abiVersion(
    _environment: *mut c_void,
    _receiver: *mut c_void,
) -> i32 {
    i32::try_from(wren_core_abi_version()).unwrap_or_default()
}

/// JNI adapter for [`wren_core_self_test`].
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_selfTest(
    _environment: *mut c_void,
    _receiver: *mut c_void,
) -> u8 {
    wren_core_self_test()
}

#[cfg(target_os = "android")]
fn direct_buffer_parts(
    environment: &Env<'_>,
    buffer: &JByteBuffer<'_>,
) -> Result<(*mut u8, usize), JniError> {
    let pointer = environment.get_direct_buffer_address(buffer)?;
    let capacity = environment.get_direct_buffer_capacity(buffer)?;
    Ok((pointer, capacity))
}

#[cfg(target_os = "android")]
fn direct_buffer_prefix(
    environment: &Env<'_>,
    buffer: &JByteBuffer<'_>,
    length: i32,
) -> Result<(*mut u8, usize), JniError> {
    let (pointer, capacity) = direct_buffer_parts(environment, buffer)?;
    let length = usize::try_from(length).map_err(|_| JniError::IndexOutOfBounds)?;
    if length > capacity {
        return Err(JniError::IndexOutOfBounds);
    }
    Ok((pointer, length))
}

#[cfg(target_os = "android")]
fn contract_call_admission(
    environment: &Env<'_>,
    buffer: &JByteBuffer<'_>,
) -> Result<Option<ContractCallAdmission>, JniError> {
    if buffer.as_raw().is_null() {
        return Ok(None);
    }
    let (pointer, length) = direct_buffer_parts(environment, buffer)?;
    if length != 33 {
        return Err(JniError::IndexOutOfBounds);
    }
    // SAFETY: The exact direct buffer stays live for this JNI call. Copy its public fields.
    let bytes = unsafe { input_bytes(pointer.cast_const(), length) };
    let chain_id = bytes[..32]
        .try_into()
        .map_err(|_| JniError::IndexOutOfBounds)?;
    let testnet = match bytes[32] {
        0 => false,
        1 => true,
        _ => return Err(JniError::IndexOutOfBounds),
    };
    Ok(Some(ContractCallAdmission { chain_id, testnet }))
}

#[cfg(target_os = "android")]
fn resolve_jni_status(outcome: &Outcome<i32, JniError>) -> i32 {
    match outcome {
        Outcome::Ok(status) => *status,
        Outcome::Err(_) => WrenCoreStatus::InvalidArgument as i32,
        Outcome::Panic(_) => WrenCoreStatus::Panic as i32,
    }
}

#[cfg(any(target_os = "android", test))]
fn pack_jni_status_and_length(status: i32, length: usize) -> i64 {
    let length = u32::try_from(length).unwrap_or_default();
    (i64::from(status) << 32) | i64::from(length)
}

#[cfg(target_os = "android")]
fn resolve_jni_status_and_length(outcome: &Outcome<i64, JniError>) -> i64 {
    match outcome {
        Outcome::Ok(result) => *result,
        Outcome::Err(_) => pack_jni_status_and_length(WrenCoreStatus::InvalidArgument as i32, 0),
        Outcome::Panic(_) => pack_jni_status_and_length(WrenCoreStatus::Panic as i32, 0),
    }
}

/// Direct-buffer JNI adapter for [`wren_personal_sign_digest`].
///
/// `message_length` is the logical message length, not the direct buffer capacity. A bad logical
/// length still routes through the C ABI with an intentionally invalid empty input so a valid
/// 32-byte output is cleared before returning `INVALID_ARGUMENT`.
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_personalSignDigest<
    'local,
>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    message: JByteBuffer<'local>,
    message_length: i32,
    digest_out: JByteBuffer<'local>,
) -> i32 {
    resolve_jni_status(
        &environment
            .with_env(|environment| -> Result<i32, JniError> {
                let (output_pointer, output_length) =
                    direct_buffer_parts(environment, &digest_out)?;
                match direct_buffer_prefix(environment, &message, message_length) {
                    Ok((message_pointer, message_length)) => {
                        // SAFETY: JNI keeps both direct buffers alive. The C ABI checks the
                        // bounded logical length, exact output capacity, and non-overlap before
                        // forming references.
                        Ok(unsafe {
                            wren_personal_sign_digest(
                                message_pointer.cast_const(),
                                message_length,
                                output_pointer,
                                output_length,
                            )
                        })
                    }
                    Err(_) => {
                        // SAFETY: The output is a validated direct buffer. The deliberately
                        // invalid non-empty null input makes the ABI clear a valid 32-byte output
                        // while preserving its stable invalid-argument result.
                        Ok(unsafe {
                            wren_personal_sign_digest(ptr::null(), 1, output_pointer, output_length)
                        })
                    }
                }
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for [`wren_eip712_v3_analyze`].
///
/// The input lengths select logical prefixes of the public direct buffers. The high 32 bits of
/// the result are the stable status and the low 32 bits are the review JSON byte length. Invalid
/// logical lengths still route through the C ABI so valid outputs are cleared before failure.
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_analyzeEip712V3<'local>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    typed_data_json: JByteBuffer<'local>,
    typed_data_json_length: i32,
    active_chain_id: JByteBuffer<'local>,
    active_chain_id_length: i32,
    review_out: JByteBuffer<'local>,
    analysis_out: JByteBuffer<'local>,
) -> i64 {
    resolve_jni_status_and_length(
        &environment
            .with_env(|environment| -> Result<i64, JniError> {
                let (review_pointer, review_capacity) =
                    direct_buffer_parts(environment, &review_out)?;
                let (analysis_pointer, analysis_length) =
                    direct_buffer_parts(environment, &analysis_out)?;
                let typed_data =
                    direct_buffer_prefix(environment, &typed_data_json, typed_data_json_length);
                let chain =
                    direct_buffer_prefix(environment, &active_chain_id, active_chain_id_length);
                let mut review_written = 0usize;
                let status = match (typed_data, chain) {
                    (
                        Ok((typed_data_pointer, typed_data_length)),
                        Ok((chain_pointer, chain_length)),
                    ) => {
                        // SAFETY: JNI keeps all direct buffers alive. The C ABI validates logical
                        // bounds and pairwise non-overlap before forming references.
                        unsafe {
                            wren_eip712_v3_analyze(
                                typed_data_pointer.cast_const(),
                                typed_data_length,
                                chain_pointer.cast_const(),
                                chain_length,
                                review_pointer,
                                review_capacity,
                                &raw mut review_written,
                                analysis_pointer,
                                analysis_length,
                            )
                        }
                    }
                    _ => {
                        // SAFETY: Valid direct outputs are routed through the ABI with an invalid
                        // non-empty null input, which clears them and leaves written at zero.
                        unsafe {
                            wren_eip712_v3_analyze(
                                ptr::null(),
                                1,
                                ptr::null(),
                                1,
                                review_pointer,
                                review_capacity,
                                &raw mut review_written,
                                analysis_pointer,
                                analysis_length,
                            )
                        }
                    }
                };
                Ok(pack_jni_status_and_length(status, review_written))
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for [`wren_eip712_v4_analyze`].
///
/// The input lengths select logical prefixes of the public direct buffers. The high 32 bits of
/// the result are the stable status and the low 32 bits are the review JSON byte length. Invalid
/// logical lengths still route through the C ABI so valid outputs are cleared before failure.
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_analyzeEip712V4<'local>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    typed_data_json: JByteBuffer<'local>,
    typed_data_json_length: i32,
    active_chain_id: JByteBuffer<'local>,
    active_chain_id_length: i32,
    review_out: JByteBuffer<'local>,
    analysis_out: JByteBuffer<'local>,
) -> i64 {
    resolve_jni_status_and_length(
        &environment
            .with_env(|environment| -> Result<i64, JniError> {
                let (review_pointer, review_capacity) =
                    direct_buffer_parts(environment, &review_out)?;
                let (analysis_pointer, analysis_length) =
                    direct_buffer_parts(environment, &analysis_out)?;
                let typed_data =
                    direct_buffer_prefix(environment, &typed_data_json, typed_data_json_length);
                let chain =
                    direct_buffer_prefix(environment, &active_chain_id, active_chain_id_length);
                let mut review_written = 0usize;
                let status = match (typed_data, chain) {
                    (
                        Ok((typed_data_pointer, typed_data_length)),
                        Ok((chain_pointer, chain_length)),
                    ) => {
                        // SAFETY: JNI keeps all direct buffers alive. The C ABI validates logical
                        // bounds and pairwise non-overlap before forming references.
                        unsafe {
                            wren_eip712_v4_analyze(
                                typed_data_pointer.cast_const(),
                                typed_data_length,
                                chain_pointer.cast_const(),
                                chain_length,
                                review_pointer,
                                review_capacity,
                                &raw mut review_written,
                                analysis_pointer,
                                analysis_length,
                            )
                        }
                    }
                    _ => {
                        // SAFETY: Valid direct outputs are routed through the ABI with an invalid
                        // non-empty null input, which clears them and leaves written at zero.
                        unsafe {
                            wren_eip712_v4_analyze(
                                ptr::null(),
                                1,
                                ptr::null(),
                                1,
                                review_pointer,
                                review_capacity,
                                &raw mut review_written,
                                analysis_pointer,
                                analysis_length,
                            )
                        }
                    }
                };
                Ok(pack_jni_status_and_length(status, review_written))
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for the dedicated replacement analyzer.
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_analyzeEip1559Replacement<
    'local,
>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    signed_parent: JByteBuffer<'local>,
    signed_parent_length: i32,
    replacement_unsigned: JByteBuffer<'local>,
    replacement_unsigned_length: i32,
    admission: JByteBuffer<'local>,
    kind: i32,
    candidates: JByteBuffer<'local>,
    candidates_length: i32,
    analysis_out: JByteBuffer<'local>,
) -> i32 {
    resolve_jni_status(
        &environment
            .with_env(|environment| -> Result<i32, JniError> {
                let (output_pointer, output_length) =
                    direct_buffer_parts(environment, &analysis_out)?;
                let parent =
                    direct_buffer_prefix(environment, &signed_parent, signed_parent_length);
                let replacement = direct_buffer_prefix(
                    environment,
                    &replacement_unsigned,
                    replacement_unsigned_length,
                );
                let admission = direct_buffer_parts(environment, &admission);
                let candidates = direct_buffer_prefix(environment, &candidates, candidates_length);
                let kind = u8::try_from(kind).unwrap_or(u8::MAX);
                Ok(match (parent, replacement, admission, candidates) {
                    (
                        Ok((parent, parent_length)),
                        Ok((replacement, replacement_length)),
                        Ok((admission, admission_length)),
                        Ok((candidates, candidates_length)),
                    ) => unsafe {
                        wren_eip1559_replacement_analyze(
                            parent.cast_const(),
                            parent_length,
                            replacement.cast_const(),
                            replacement_length,
                            admission.cast_const(),
                            admission_length,
                            kind,
                            candidates.cast_const(),
                            candidates_length,
                            output_pointer,
                            output_length,
                        )
                    },
                    _ => unsafe {
                        wren_eip1559_replacement_analyze(
                            ptr::null(),
                            1,
                            ptr::null(),
                            1,
                            ptr::null(),
                            1,
                            kind,
                            ptr::null(),
                            1,
                            output_pointer,
                            output_length,
                        )
                    },
                })
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for dedicated replacement finalization.
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_finalizeEip1559Replacement<
    'local,
>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    signed_parent: JByteBuffer<'local>,
    signed_parent_length: i32,
    replacement_unsigned: JByteBuffer<'local>,
    replacement_unsigned_length: i32,
    admission: JByteBuffer<'local>,
    kind: i32,
    candidates: JByteBuffer<'local>,
    candidates_length: i32,
    reviewed_commitment: JByteBuffer<'local>,
    signature: JByteBuffer<'local>,
    raw_transaction_out: JByteBuffer<'local>,
    transaction_hash_out: JByteBuffer<'local>,
    recovered_signer_out: JByteBuffer<'local>,
) -> i64 {
    resolve_jni_status_and_length(
        &environment
            .with_env(|environment| -> Result<i64, JniError> {
                let raw = direct_buffer_parts(environment, &raw_transaction_out)?;
                let hash = direct_buffer_parts(environment, &transaction_hash_out)?;
                let signer = direct_buffer_parts(environment, &recovered_signer_out)?;
                let parent =
                    direct_buffer_prefix(environment, &signed_parent, signed_parent_length);
                let replacement = direct_buffer_prefix(
                    environment,
                    &replacement_unsigned,
                    replacement_unsigned_length,
                );
                let admission = direct_buffer_parts(environment, &admission);
                let candidates = direct_buffer_prefix(environment, &candidates, candidates_length);
                let commitment = direct_buffer_parts(environment, &reviewed_commitment);
                let signature = direct_buffer_parts(environment, &signature);
                let kind = u8::try_from(kind).unwrap_or(u8::MAX);
                let mut written = 0usize;
                let status = match (
                    parent,
                    replacement,
                    admission,
                    candidates,
                    commitment,
                    signature,
                ) {
                    (
                        Ok((parent, parent_length)),
                        Ok((replacement, replacement_length)),
                        Ok((admission, admission_length)),
                        Ok((candidates, candidates_length)),
                        Ok((commitment, commitment_length)),
                        Ok((signature, signature_length)),
                    ) => unsafe {
                        wren_eip1559_replacement_finalize(
                            parent.cast_const(),
                            parent_length,
                            replacement.cast_const(),
                            replacement_length,
                            admission.cast_const(),
                            admission_length,
                            kind,
                            candidates.cast_const(),
                            candidates_length,
                            commitment.cast_const(),
                            commitment_length,
                            signature.cast_const(),
                            signature_length,
                            raw.0,
                            raw.1,
                            &raw mut written,
                            hash.0,
                            hash.1,
                            signer.0,
                            signer.1,
                        )
                    },
                    _ => unsafe {
                        wren_eip1559_replacement_finalize(
                            ptr::null(),
                            1,
                            ptr::null(),
                            1,
                            ptr::null(),
                            1,
                            kind,
                            ptr::null(),
                            1,
                            ptr::null(),
                            1,
                            ptr::null(),
                            1,
                            raw.0,
                            raw.1,
                            &raw mut written,
                            hash.0,
                            hash.1,
                            signer.0,
                            signer.1,
                        )
                    },
                };
                Ok(pack_jni_status_and_length(status, written))
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for [`wren_native_transfer_analyze`].
///
/// `unsigned_transaction_length` selects an exact logical prefix. An invalid logical length still
/// routes through the C ABI so a valid fixed analysis output is cleared before failure.
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_analyzeNativeTransfer<
    'local,
>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    unsigned_transaction: JByteBuffer<'local>,
    unsigned_transaction_length: i32,
    analysis_out: JByteBuffer<'local>,
) -> i32 {
    resolve_jni_status(
        &environment
            .with_env(|environment| -> Result<i32, JniError> {
                let (output_pointer, output_length) =
                    direct_buffer_parts(environment, &analysis_out)?;
                match direct_buffer_prefix(
                    environment,
                    &unsigned_transaction,
                    unsigned_transaction_length,
                ) {
                    Ok((unsigned_pointer, unsigned_length)) => {
                        // SAFETY: JNI keeps both direct buffers alive. The C ABI validates the
                        // bounded logical length, exact output capacity, and non-overlap.
                        Ok(unsafe {
                            wren_native_transfer_analyze(
                                unsigned_pointer.cast_const(),
                                unsigned_length,
                                output_pointer,
                                output_length,
                            )
                        })
                    }
                    Err(_) => {
                        // SAFETY: The valid output is routed through the ABI with an invalid
                        // non-empty null input so it is cleared before INVALID_ARGUMENT.
                        Ok(unsafe {
                            wren_native_transfer_analyze(
                                ptr::null(),
                                1,
                                output_pointer,
                                output_length,
                            )
                        })
                    }
                }
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for [`wren_native_transfer_finalize`].
///
/// The high 32 bits of the result are the stable status and the low 32 bits are the exact signed
/// raw-transaction length. Invalid unsigned logical lengths or non-direct inputs route through the
/// C ABI so every valid output is cleared before failure.
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_finalizeNativeTransfer<
    'local,
>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    unsigned_transaction: JByteBuffer<'local>,
    unsigned_transaction_length: i32,
    signature: JByteBuffer<'local>,
    raw_transaction_out: JByteBuffer<'local>,
    transaction_hash_out: JByteBuffer<'local>,
    recovered_signer_out: JByteBuffer<'local>,
) -> i64 {
    resolve_jni_status_and_length(
        &environment
            .with_env(|environment| -> Result<i64, JniError> {
                let raw = direct_buffer_parts(environment, &raw_transaction_out);
                // SAFETY: A successful JNI lookup keeps this direct buffer alive for the closure.
                // Only a published-valid range is touched or guarded.
                let mut raw_guard = match raw.as_ref() {
                    Ok((pointer, length))
                        if (1..=MAX_NATIVE_TRANSFER_SIGNED_LENGTH).contains(length) =>
                    {
                        Some(unsafe { zero_output(*pointer, *length) })
                    }
                    _ => None,
                };
                let hash = direct_buffer_parts(environment, &transaction_hash_out);
                // SAFETY: A successful exact-capacity direct lookup is writable for the closure.
                let mut hash_guard = match hash.as_ref() {
                    Ok((pointer, EVM_DIGEST_LENGTH)) => {
                        Some(unsafe { zero_output(*pointer, EVM_DIGEST_LENGTH) })
                    }
                    _ => None,
                };
                let signer = direct_buffer_parts(environment, &recovered_signer_out);
                // SAFETY: A successful exact-capacity direct lookup is writable for the closure.
                let mut signer_guard = match signer.as_ref() {
                    Ok((pointer, EVM_ADDRESS_LENGTH)) => {
                        Some(unsafe { zero_output(*pointer, EVM_ADDRESS_LENGTH) })
                    }
                    _ => None,
                };
                let (
                    Ok((raw_pointer, raw_capacity)),
                    Ok((hash_pointer, hash_length)),
                    Ok((signer_pointer, signer_length)),
                ) = (raw, hash, signer)
                else {
                    return Ok(pack_jni_status_and_length(
                        WrenCoreStatus::InvalidArgument as i32,
                        0,
                    ));
                };
                let signature = direct_buffer_parts(environment, &signature);
                let unsigned = direct_buffer_prefix(
                    environment,
                    &unsigned_transaction,
                    unsigned_transaction_length,
                );
                let mut raw_written = 0usize;
                let status = match (unsigned, signature) {
                    (
                        Ok((unsigned_pointer, unsigned_length)),
                        Ok((signature_pointer, signature_length)),
                    ) => {
                        // SAFETY: JNI keeps every direct buffer alive. The C ABI validates all
                        // capacities, logical bounds, scalar alignment, and pairwise non-overlap.
                        unsafe {
                            wren_native_transfer_finalize(
                                unsigned_pointer.cast_const(),
                                unsigned_length,
                                signature_pointer.cast_const(),
                                signature_length,
                                raw_pointer,
                                raw_capacity,
                                &raw mut raw_written,
                                hash_pointer,
                                hash_length,
                                signer_pointer,
                                signer_length,
                            )
                        }
                    }
                    _ => {
                        // SAFETY: Valid outputs are routed through the ABI with invalid non-empty
                        // null inputs, clearing all outputs and the scalar.
                        unsafe {
                            wren_native_transfer_finalize(
                                ptr::null(),
                                1,
                                ptr::null(),
                                1,
                                raw_pointer,
                                raw_capacity,
                                &raw mut raw_written,
                                hash_pointer,
                                hash_length,
                                signer_pointer,
                                signer_length,
                            )
                        }
                    }
                };
                if let Some(guard) = raw_guard.as_mut() {
                    guard.disarm();
                }
                if let Some(guard) = hash_guard.as_mut() {
                    guard.disarm();
                }
                if let Some(guard) = signer_guard.as_mut() {
                    guard.disarm();
                }
                Ok(pack_jni_status_and_length(status, raw_written))
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for the dedicated EIP-7702 revocation analyzer.
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_analyzeEip7702Revoke<
    'local,
>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    template: JByteBuffer<'local>,
    template_length: i32,
    authority: JByteBuffer<'local>,
    analysis_out: JByteBuffer<'local>,
) -> i32 {
    resolve_jni_status(
        &environment
            .with_env(|environment| -> Result<i32, JniError> {
                let (output_pointer, output_length) =
                    direct_buffer_parts(environment, &analysis_out)?;
                let authority_parts = direct_buffer_parts(environment, &authority);
                let template_parts = direct_buffer_prefix(environment, &template, template_length);
                let (
                    Ok((authority_pointer, authority_length)),
                    Ok((template_pointer, template_length)),
                ) = (authority_parts, template_parts)
                else {
                    return Ok(unsafe {
                        wren_eip7702_revoke_analyze(
                            ptr::null(),
                            1,
                            ptr::null(),
                            1,
                            output_pointer,
                            output_length,
                        )
                    });
                };
                Ok(unsafe {
                    wren_eip7702_revoke_analyze(
                        template_pointer.cast_const(),
                        template_length,
                        authority_pointer.cast_const(),
                        authority_length,
                        output_pointer,
                        output_length,
                    )
                })
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for the dedicated EIP-7702 revocation finalizer.
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_finalizeEip7702Revoke<
    'local,
>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    template: JByteBuffer<'local>,
    template_length: i32,
    authority: JByteBuffer<'local>,
    authorization_signature: JByteBuffer<'local>,
    outer_signature: JByteBuffer<'local>,
    raw_transaction_out: JByteBuffer<'local>,
    transaction_hash_out: JByteBuffer<'local>,
    recovered_signer_out: JByteBuffer<'local>,
    recovered_authorization_out: JByteBuffer<'local>,
) -> i64 {
    resolve_jni_status_and_length(
        &environment
            .with_env(|environment| -> Result<i64, JniError> {
                let raw = direct_buffer_parts(environment, &raw_transaction_out);
                // SAFETY: Each successfully resolved published output remains alive for this
                // closure and must be wiped if any later output or input lookup fails.
                let mut raw_guard = match raw.as_ref() {
                    Ok((pointer, length))
                        if (1..=MAX_EIP7702_REVOKE_SIGNED_LENGTH).contains(length) =>
                    {
                        Some(unsafe { zero_output(*pointer, *length) })
                    }
                    _ => None,
                };
                let hash = direct_buffer_parts(environment, &transaction_hash_out);
                let mut hash_guard = match hash.as_ref() {
                    Ok((pointer, EVM_DIGEST_LENGTH)) => {
                        Some(unsafe { zero_output(*pointer, EVM_DIGEST_LENGTH) })
                    }
                    _ => None,
                };
                let signer = direct_buffer_parts(environment, &recovered_signer_out);
                let mut signer_guard = match signer.as_ref() {
                    Ok((pointer, EVM_ADDRESS_LENGTH)) => {
                        Some(unsafe { zero_output(*pointer, EVM_ADDRESS_LENGTH) })
                    }
                    _ => None,
                };
                let recovered_authorization =
                    direct_buffer_parts(environment, &recovered_authorization_out);
                let mut recovered_authorization_guard = match recovered_authorization.as_ref() {
                    Ok((pointer, EVM_ADDRESS_LENGTH)) => {
                        Some(unsafe { zero_output(*pointer, EVM_ADDRESS_LENGTH) })
                    }
                    _ => None,
                };
                let (
                    Ok((raw_pointer, raw_capacity)),
                    Ok((hash_pointer, hash_length)),
                    Ok((signer_pointer, signer_length)),
                    Ok((recovered_authorization_pointer, recovered_authorization_length)),
                ) = (raw, hash, signer, recovered_authorization)
                else {
                    return Ok(pack_jni_status_and_length(
                        WrenCoreStatus::InvalidArgument as i32,
                        0,
                    ));
                };
                let authority = direct_buffer_parts(environment, &authority);
                let authorization_signature =
                    direct_buffer_parts(environment, &authorization_signature);
                let outer_signature = direct_buffer_parts(environment, &outer_signature);
                let template = direct_buffer_prefix(environment, &template, template_length);
                let mut raw_written = 0usize;
                let status = match (
                    template,
                    authority,
                    authorization_signature,
                    outer_signature,
                ) {
                    (
                        Ok((template_pointer, template_length)),
                        Ok((authority_pointer, authority_length)),
                        Ok((authorization_pointer, authorization_length)),
                        Ok((outer_pointer, outer_length)),
                    ) => unsafe {
                        wren_eip7702_revoke_finalize(
                            template_pointer.cast_const(),
                            template_length,
                            authority_pointer.cast_const(),
                            authority_length,
                            authorization_pointer.cast_const(),
                            authorization_length,
                            outer_pointer.cast_const(),
                            outer_length,
                            raw_pointer,
                            raw_capacity,
                            &raw mut raw_written,
                            hash_pointer,
                            hash_length,
                            signer_pointer,
                            signer_length,
                            recovered_authorization_pointer,
                            recovered_authorization_length,
                        )
                    },
                    _ => unsafe {
                        wren_eip7702_revoke_finalize(
                            ptr::null(),
                            1,
                            ptr::null(),
                            1,
                            ptr::null(),
                            1,
                            ptr::null(),
                            1,
                            raw_pointer,
                            raw_capacity,
                            &raw mut raw_written,
                            hash_pointer,
                            hash_length,
                            signer_pointer,
                            signer_length,
                            recovered_authorization_pointer,
                            recovered_authorization_length,
                        )
                    },
                };
                if let Some(guard) = raw_guard.as_mut() {
                    guard.disarm();
                }
                if let Some(guard) = hash_guard.as_mut() {
                    guard.disarm();
                }
                if let Some(guard) = signer_guard.as_mut() {
                    guard.disarm();
                }
                if let Some(guard) = recovered_authorization_guard.as_mut() {
                    guard.disarm();
                }
                Ok(pack_jni_status_and_length(status, raw_written))
            })
            .into_outcome(),
    )
}

#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_eip7702RevokeOuterDigest<
    'local,
>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    template: JByteBuffer<'local>,
    template_length: i32,
    authority: JByteBuffer<'local>,
    authorization_signature: JByteBuffer<'local>,
    digest_out: JByteBuffer<'local>,
) -> i32 {
    resolve_jni_status(
        &environment
            .with_env(|environment| -> Result<i32, JniError> {
                let (output_pointer, output_length) =
                    direct_buffer_parts(environment, &digest_out)?;
                let template = direct_buffer_prefix(environment, &template, template_length);
                let authority = direct_buffer_parts(environment, &authority);
                let signature = direct_buffer_parts(environment, &authorization_signature);
                let (
                    Ok((template_pointer, template_length)),
                    Ok((authority_pointer, authority_length)),
                    Ok((signature_pointer, signature_length)),
                ) = (template, authority, signature)
                else {
                    return Ok(unsafe {
                        wren_eip7702_revoke_outer_digest(
                            ptr::null(),
                            1,
                            ptr::null(),
                            1,
                            ptr::null(),
                            1,
                            output_pointer,
                            output_length,
                        )
                    });
                };
                Ok(unsafe {
                    wren_eip7702_revoke_outer_digest(
                        template_pointer.cast_const(),
                        template_length,
                        authority_pointer.cast_const(),
                        authority_length,
                        signature_pointer.cast_const(),
                        signature_length,
                        output_pointer,
                        output_length,
                    )
                })
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for [`wren_contract_call_analyze`].
///
/// The three logical lengths select exact prefixes of their public direct buffers. Any bad
/// logical length or non-direct input still routes through the C ABI so a valid analysis
/// output is cleared before failure.
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_analyzeContractCall<
    'local,
>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    unsigned_transaction: JByteBuffer<'local>,
    unsigned_transaction_length: i32,
    sender_code: JByteBuffer<'local>,
    sender_code_length: i32,
    target_code: JByteBuffer<'local>,
    target_code_length: i32,
    admitted_chain: JByteBuffer<'local>,
    analysis_out: JByteBuffer<'local>,
) -> i32 {
    resolve_jni_status(
        &environment
            .with_env(|environment| -> Result<i32, JniError> {
                let (output_pointer, output_length) =
                    direct_buffer_parts(environment, &analysis_out)?;
                // SAFETY: A successful exact-capacity direct lookup is writable for this closure.
                // Arm before every later caller-controlled JNI lookup so unwinding clears stale
                // analysis. Invalid output capacities remain untouched for the C ABI to reject.
                let mut output_guard =
                    match contract_call_analysis_range(output_pointer, output_length) {
                        Ok(_) => Some(unsafe { zero_output(output_pointer, output_length) }),
                        Err(_) => None,
                    };
                let unsigned = direct_buffer_prefix(
                    environment,
                    &unsigned_transaction,
                    unsigned_transaction_length,
                );
                let sender = direct_buffer_prefix(environment, &sender_code, sender_code_length);
                let target = direct_buffer_prefix(environment, &target_code, target_code_length);
                let admission = contract_call_admission(environment, &admitted_chain);
                let status = match (unsigned, sender, target, admission) {
                    (
                        Ok((unsigned_pointer, unsigned_length)),
                        Ok((sender_pointer, sender_length)),
                        Ok((target_pointer, target_length)),
                        Ok(admission),
                    ) => {
                        // SAFETY: JNI keeps every direct buffer alive. The C ABI validates all
                        // logical bounds, the exact output capacity, and pairwise non-overlap.
                        unsafe {
                            contract_call_analyze(
                                unsigned_pointer.cast_const(),
                                unsigned_length,
                                sender_pointer.cast_const(),
                                sender_length,
                                target_pointer.cast_const(),
                                target_length,
                                output_pointer,
                                output_length,
                                admission,
                            )
                        }
                    }
                    _ => {
                        // SAFETY: The valid output is routed through the ABI with deliberately
                        // invalid non-empty null inputs, clearing it before INVALID_ARGUMENT.
                        unsafe {
                            wren_contract_call_analyze(
                                ptr::null(),
                                1,
                                ptr::null(),
                                1,
                                ptr::null(),
                                1,
                                output_pointer,
                                output_length,
                            )
                        }
                    }
                };
                if let Some(guard) = output_guard.as_mut() {
                    guard.disarm();
                }
                Ok(status)
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for [`wren_contract_call_finalize`].
///
/// The high 32 bits are the stable status and the low 32 bits are the exact signed raw-transaction
/// length. Invalid logical lengths or non-direct inputs clear every valid output before failure.
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_finalizeContractCall<
    'local,
>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    unsigned_transaction: JByteBuffer<'local>,
    unsigned_transaction_length: i32,
    sender_code: JByteBuffer<'local>,
    sender_code_length: i32,
    target_code: JByteBuffer<'local>,
    target_code_length: i32,
    admitted_chain: JByteBuffer<'local>,
    reviewed_commitment: JByteBuffer<'local>,
    signature: JByteBuffer<'local>,
    raw_transaction_out: JByteBuffer<'local>,
    transaction_hash_out: JByteBuffer<'local>,
    recovered_signer_out: JByteBuffer<'local>,
) -> i64 {
    resolve_jni_status_and_length(
        &environment
            .with_env(|environment| -> Result<i64, JniError> {
                let raw = direct_buffer_parts(environment, &raw_transaction_out);
                // SAFETY: A successful JNI lookup keeps this direct buffer alive for the closure.
                let mut raw_guard = match raw.as_ref() {
                    Ok((pointer, length))
                        if (1..=MAX_CONTRACT_CALL_SIGNED_LENGTH).contains(length) =>
                    {
                        Some(unsafe { zero_output(*pointer, *length) })
                    }
                    _ => None,
                };
                let hash = direct_buffer_parts(environment, &transaction_hash_out);
                // SAFETY: A successful exact-capacity direct lookup is writable for the closure.
                let mut hash_guard = match hash.as_ref() {
                    Ok((pointer, EVM_DIGEST_LENGTH)) => {
                        Some(unsafe { zero_output(*pointer, EVM_DIGEST_LENGTH) })
                    }
                    _ => None,
                };
                let signer = direct_buffer_parts(environment, &recovered_signer_out);
                // SAFETY: A successful exact-capacity direct lookup is writable for the closure.
                let mut signer_guard = match signer.as_ref() {
                    Ok((pointer, EVM_ADDRESS_LENGTH)) => {
                        Some(unsafe { zero_output(*pointer, EVM_ADDRESS_LENGTH) })
                    }
                    _ => None,
                };
                let (
                    Ok((raw_pointer, raw_capacity)),
                    Ok((hash_pointer, hash_length)),
                    Ok((signer_pointer, signer_length)),
                ) = (raw, hash, signer)
                else {
                    return Ok(pack_jni_status_and_length(
                        WrenCoreStatus::InvalidArgument as i32,
                        0,
                    ));
                };
                let unsigned = direct_buffer_prefix(
                    environment,
                    &unsigned_transaction,
                    unsigned_transaction_length,
                );
                let sender = direct_buffer_prefix(environment, &sender_code, sender_code_length);
                let target = direct_buffer_prefix(environment, &target_code, target_code_length);
                let commitment = direct_buffer_parts(environment, &reviewed_commitment);
                let signature = direct_buffer_parts(environment, &signature);
                let mut raw_written = 0usize;
                let admission = contract_call_admission(environment, &admitted_chain);
                let status = match (unsigned, sender, target, commitment, signature, admission) {
                    (
                        Ok((unsigned_pointer, unsigned_length)),
                        Ok((sender_pointer, sender_length)),
                        Ok((target_pointer, target_length)),
                        Ok((commitment_pointer, commitment_length)),
                        Ok((signature_pointer, signature_length)),
                        Ok(admission),
                    ) => {
                        // SAFETY: JNI keeps every direct buffer alive. The C ABI validates all
                        // capacities, logical bounds, scalar alignment, and pairwise non-overlap.
                        unsafe {
                            contract_call_finalize(
                                unsigned_pointer.cast_const(),
                                unsigned_length,
                                sender_pointer.cast_const(),
                                sender_length,
                                target_pointer.cast_const(),
                                target_length,
                                commitment_pointer.cast_const(),
                                commitment_length,
                                signature_pointer.cast_const(),
                                signature_length,
                                raw_pointer,
                                raw_capacity,
                                &raw mut raw_written,
                                hash_pointer,
                                hash_length,
                                signer_pointer,
                                signer_length,
                                admission,
                            )
                        }
                    }
                    _ => {
                        // SAFETY: Valid outputs are routed through the ABI with invalid non-empty
                        // null inputs, clearing all outputs and the scalar.
                        unsafe {
                            wren_contract_call_finalize(
                                ptr::null(),
                                1,
                                ptr::null(),
                                1,
                                ptr::null(),
                                1,
                                ptr::null(),
                                1,
                                ptr::null(),
                                1,
                                raw_pointer,
                                raw_capacity,
                                &raw mut raw_written,
                                hash_pointer,
                                hash_length,
                                signer_pointer,
                                signer_length,
                            )
                        }
                    }
                };
                if let Some(guard) = raw_guard.as_mut() {
                    guard.disarm();
                }
                if let Some(guard) = hash_guard.as_mut() {
                    guard.disarm();
                }
                if let Some(guard) = signer_guard.as_mut() {
                    guard.disarm();
                }
                Ok(pack_jni_status_and_length(status, raw_written))
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for [`wren_evm_recover_address`].
///
/// This deliberately has no JavaScript-reachable caller while the independent platform gate is
/// false. It still preserves the fixed FFI contract for the native review controller.
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_analyzeErc20Transfer<
    'local,
>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    unsigned_transaction: JByteBuffer<'local>,
    unsigned_transaction_length: i32,
    admission: JByteBuffer<'local>,
    analysis_out: JByteBuffer<'local>,
) -> i32 {
    resolve_jni_status(
        &environment
            .with_env(|environment| -> Result<i32, JniError> {
                let (output_pointer, output_length) =
                    direct_buffer_parts(environment, &analysis_out)?;
                let unsigned = direct_buffer_prefix(
                    environment,
                    &unsigned_transaction,
                    unsigned_transaction_length,
                );
                let admission = direct_buffer_parts(environment, &admission);
                Ok(match (unsigned, admission) {
                    (
                        Ok((unsigned_pointer, unsigned_length)),
                        Ok((admission_pointer, admission_length)),
                    ) => {
                        // SAFETY: JNI pins direct buffers; the C ABI validates exact capacity and disjoint ranges.
                        unsafe {
                            wren_erc20_transfer_analyze(
                                unsigned_pointer.cast_const(),
                                unsigned_length,
                                admission_pointer.cast_const(),
                                admission_length,
                                output_pointer,
                                output_length,
                            )
                        }
                    }
                    _ => {
                        // SAFETY: valid outputs are routed through the ABI with invalid input and cleared.
                        unsafe {
                            wren_erc20_transfer_analyze(
                                ptr::null(),
                                1,
                                ptr::null(),
                                1,
                                output_pointer,
                                output_length,
                            )
                        }
                    }
                })
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for [`wren_erc20_transfer_finalize`].
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_finalizeErc20Transfer<
    'local,
>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    unsigned_transaction: JByteBuffer<'local>,
    unsigned_transaction_length: i32,
    admission: JByteBuffer<'local>,
    reviewed_commitment: JByteBuffer<'local>,
    signature: JByteBuffer<'local>,
    raw_transaction_out: JByteBuffer<'local>,
    transaction_hash_out: JByteBuffer<'local>,
    recovered_signer_out: JByteBuffer<'local>,
) -> i64 {
    resolve_jni_status_and_length(
        &environment
            .with_env(|environment| -> Result<i64, JniError> {
                let raw = direct_buffer_parts(environment, &raw_transaction_out)?;
                let hash = direct_buffer_parts(environment, &transaction_hash_out)?;
                let signer = direct_buffer_parts(environment, &recovered_signer_out)?;
                let unsigned = direct_buffer_prefix(
                    environment,
                    &unsigned_transaction,
                    unsigned_transaction_length,
                );
                let admission = direct_buffer_parts(environment, &admission);
                let commitment = direct_buffer_parts(environment, &reviewed_commitment);
                let signature = direct_buffer_parts(environment, &signature);
                let mut written = 0usize;
                let status = match (unsigned, admission, commitment, signature) {
                    (Ok((u, ul)), Ok((a, al)), Ok((c, cl)), Ok((s, sl))) => unsafe {
                        wren_erc20_transfer_finalize(
                            u.cast_const(),
                            ul,
                            a.cast_const(),
                            al,
                            c.cast_const(),
                            cl,
                            s.cast_const(),
                            sl,
                            raw.0,
                            raw.1,
                            &raw mut written,
                            hash.0,
                            hash.1,
                            signer.0,
                            signer.1,
                        )
                    },
                    _ => unsafe {
                        wren_erc20_transfer_finalize(
                            ptr::null(),
                            1,
                            ptr::null(),
                            1,
                            ptr::null(),
                            1,
                            ptr::null(),
                            1,
                            raw.0,
                            raw.1,
                            &raw mut written,
                            hash.0,
                            hash.1,
                            signer.0,
                            signer.1,
                        )
                    },
                };
                Ok(pack_jni_status_and_length(status, written))
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for [`wren_evm_recover_address`].
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_recoverEvmAddress<
    'local,
>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    digest: JByteBuffer<'local>,
    signature: JByteBuffer<'local>,
    address_out: JByteBuffer<'local>,
) -> i32 {
    resolve_jni_status(
        &environment
            .with_env(|environment| -> Result<i32, JniError> {
                let (digest_pointer, digest_length) = direct_buffer_parts(environment, &digest)?;
                let (signature_pointer, signature_length) =
                    direct_buffer_parts(environment, &signature)?;
                let (output_pointer, output_length) =
                    direct_buffer_parts(environment, &address_out)?;
                // SAFETY: JNI keeps every direct buffer alive. The C ABI validates exact
                // capacities and pairwise non-overlap before forming Rust references.
                Ok(unsafe {
                    wren_evm_recover_address(
                        digest_pointer.cast_const(),
                        digest_length,
                        signature_pointer.cast_const(),
                        signature_length,
                        output_pointer,
                        output_length,
                    )
                })
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for [`wren_core_wipe_secret_buffer`].
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_wipeSecret<'local>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    secret: JByteBuffer<'local>,
) -> i32 {
    resolve_jni_status(
        &environment
            .with_env(|environment| -> Result<i32, JniError> {
                let (pointer, length) = direct_buffer_parts(environment, &secret)?;
                // SAFETY: JNI guarantees the direct buffer remains valid and writable here.
                Ok(unsafe { wren_core_wipe_secret_buffer(pointer, length) })
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for [`wren_vault_generate_vault_id`].
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_generateVaultId<'local>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    vault_id_out: JByteBuffer<'local>,
) -> i32 {
    resolve_jni_status(
        &environment
            .with_env(|environment| -> Result<i32, JniError> {
                let (pointer, length) = direct_buffer_parts(environment, &vault_id_out)?;
                // SAFETY: JNI guarantees the direct buffer remains valid for this native call.
                Ok(unsafe { wren_vault_generate_vault_id(pointer, length) })
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for [`wren_vault_build_envelope_header`].
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_buildEnvelopeHeader<
    'local,
>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    vault_id: JByteBuffer<'local>,
    nonce: JByteBuffer<'local>,
    aad_out: JByteBuffer<'local>,
) -> i32 {
    resolve_jni_status(
        &environment
            .with_env(|environment| -> Result<i32, JniError> {
                let (vault_id_pointer, vault_id_length) =
                    direct_buffer_parts(environment, &vault_id)?;
                let (nonce_pointer, nonce_length) = direct_buffer_parts(environment, &nonce)?;
                let (output_pointer, output_length) = direct_buffer_parts(environment, &aad_out)?;
                // SAFETY: JNI keeps each direct buffer alive; the C ABI checks capacities and
                // rejects overlapping ranges before forming references.
                Ok(unsafe {
                    wren_vault_build_envelope_header(
                        vault_id_pointer.cast_const(),
                        vault_id_length,
                        nonce_pointer.cast_const(),
                        nonce_length,
                        output_pointer,
                        output_length,
                    )
                })
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for [`wren_vault_join_envelope`].
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_joinEnvelope<'local>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    aad: JByteBuffer<'local>,
    ciphertext: JByteBuffer<'local>,
    tag: JByteBuffer<'local>,
    envelope_out: JByteBuffer<'local>,
) -> i32 {
    resolve_jni_status(
        &environment
            .with_env(|environment| -> Result<i32, JniError> {
                let (aad_pointer, aad_length) = direct_buffer_parts(environment, &aad)?;
                let (ciphertext_pointer, ciphertext_length) =
                    direct_buffer_parts(environment, &ciphertext)?;
                let (tag_pointer, tag_length) = direct_buffer_parts(environment, &tag)?;
                let (output_pointer, output_length) =
                    direct_buffer_parts(environment, &envelope_out)?;
                // SAFETY: JNI keeps every direct buffer alive for the native call; the underlying
                // ABI validates exact capacities and rejects overlapping ranges.
                Ok(unsafe {
                    wren_vault_join_envelope(
                        aad_pointer.cast_const(),
                        aad_length,
                        ciphertext_pointer.cast_const(),
                        ciphertext_length,
                        tag_pointer.cast_const(),
                        tag_length,
                        output_pointer,
                        output_length,
                    )
                })
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for [`wren_vault_parse_envelope`].
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_parseEnvelope<'local>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    envelope: JByteBuffer<'local>,
    aad_out: JByteBuffer<'local>,
    ciphertext_out: JByteBuffer<'local>,
    tag_out: JByteBuffer<'local>,
) -> i32 {
    resolve_jni_status(
        &environment
            .with_env(|environment| -> Result<i32, JniError> {
                let (envelope_pointer, envelope_length) =
                    direct_buffer_parts(environment, &envelope)?;
                let (aad_pointer, aad_length) = direct_buffer_parts(environment, &aad_out)?;
                let (ciphertext_pointer, ciphertext_length) =
                    direct_buffer_parts(environment, &ciphertext_out)?;
                let (tag_pointer, tag_length) = direct_buffer_parts(environment, &tag_out)?;
                // SAFETY: JNI keeps every direct buffer alive for the native call; the underlying
                // ABI validates exact capacities and rejects overlapping ranges.
                Ok(unsafe {
                    wren_vault_parse_envelope(
                        envelope_pointer.cast_const(),
                        envelope_length,
                        aad_pointer,
                        aad_length,
                        ciphertext_pointer,
                        ciphertext_length,
                        tag_pointer,
                        tag_length,
                    )
                })
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for [`wren_vault_generate_mnemonic`].
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_generateMnemonic<'local>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    word_count: i32,
    plaintext_out: JByteBuffer<'local>,
) -> i32 {
    resolve_jni_status(
        &environment
            .with_env(|environment| -> Result<i32, JniError> {
                let (output_pointer, output_length) =
                    direct_buffer_parts(environment, &plaintext_out)?;
                let word_count = u32::try_from(word_count).unwrap_or(u32::MAX);
                // SAFETY: JNI keeps the direct output alive; the C ABI validates its capacity.
                Ok(unsafe {
                    wren_vault_generate_mnemonic(word_count, output_pointer, output_length)
                })
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for [`wren_vault_generate_private_key`].
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_generatePrivateKey<
    'local,
>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    private_key_out: JByteBuffer<'local>,
) -> i32 {
    resolve_jni_status(
        &environment
            .with_env(|environment| -> Result<i32, JniError> {
                let (output_pointer, output_length) =
                    direct_buffer_parts(environment, &private_key_out)?;
                // SAFETY: JNI keeps the direct output alive; the C ABI
                // validates its exact capacity and zeroes failures.
                Ok(unsafe { wren_vault_generate_private_key(output_pointer, output_length) })
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for [`wren_vault_import_web3_keystore_v3`].
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_importWeb3KeystoreV3<
    'local,
>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    keystore_json: JByteBuffer<'local>,
    password: JByteBuffer<'local>,
    plaintext_out: JByteBuffer<'local>,
    address_out: JByteBuffer<'local>,
) -> i32 {
    resolve_jni_status(
        &environment
            .with_env(|environment| -> Result<i32, JniError> {
                let (keystore_pointer, keystore_length) =
                    direct_buffer_parts(environment, &keystore_json)?;
                let _keystore_guard = WipeOnDrop::new(keystore_pointer, keystore_length);
                let (password_pointer, password_length) =
                    direct_buffer_parts(environment, &password)?;
                let _password_guard = WipeOnDrop::new(password_pointer, password_length);
                let (plaintext_pointer, plaintext_length) =
                    direct_buffer_parts(environment, &plaintext_out)?;
                let (address_pointer, address_length) =
                    direct_buffer_parts(environment, &address_out)?;
                // SAFETY: JNI keeps every direct buffer alive. The C ABI revalidates capacities,
                // rejects overlap, clears both inputs, and zeroes both outputs on failure.
                Ok(unsafe {
                    wren_vault_import_web3_keystore_v3(
                        keystore_pointer,
                        keystore_length,
                        password_pointer,
                        password_length,
                        plaintext_pointer,
                        plaintext_length,
                        address_pointer,
                        address_length,
                    )
                })
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for [`wren_vault_encode_mnemonic`].
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_encodeMnemonic<'local>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    phrase: JByteBuffer<'local>,
    plaintext_out: JByteBuffer<'local>,
) -> i32 {
    resolve_jni_status(
        &environment
            .with_env(|environment| -> Result<i32, JniError> {
                let (phrase_pointer, phrase_length) = direct_buffer_parts(environment, &phrase)?;
                let (output_pointer, output_length) =
                    direct_buffer_parts(environment, &plaintext_out)?;
                // SAFETY: JNI keeps both direct buffers alive; the C ABI validates capacities,
                // rejects overlap, clears the mutable phrase, and zeroes failed output.
                Ok(unsafe {
                    wren_vault_encode_mnemonic(
                        phrase_pointer,
                        phrase_length,
                        output_pointer,
                        output_length,
                    )
                })
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for [`wren_vault_encode_private_key`].
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_encodePrivateKey<'local>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    private_key: JByteBuffer<'local>,
    plaintext_out: JByteBuffer<'local>,
) -> i32 {
    resolve_jni_status(
        &environment
            .with_env(|environment| -> Result<i32, JniError> {
                let (key_pointer, key_length) = direct_buffer_parts(environment, &private_key)?;
                let (output_pointer, output_length) =
                    direct_buffer_parts(environment, &plaintext_out)?;
                // SAFETY: JNI keeps both direct buffers alive; the C ABI validates capacities,
                // rejects overlap, clears the mutable key, and zeroes failed output.
                Ok(unsafe {
                    wren_vault_encode_private_key(
                        key_pointer,
                        key_length,
                        output_pointer,
                        output_length,
                    )
                })
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for [`wren_vault_derive_evm_address`].
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_deriveEvmAddress<'local>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    plaintext: JByteBuffer<'local>,
    path: JByteBuffer<'local>,
    path_length: i32,
    address_out: JByteBuffer<'local>,
) -> i32 {
    resolve_jni_status(
        &environment
            .with_env(|environment| -> Result<i32, JniError> {
                let (plaintext_pointer, plaintext_length) =
                    direct_buffer_parts(environment, &plaintext)?;
                let (path_pointer, path_length) =
                    direct_buffer_prefix(environment, &path, path_length)?;
                let (output_pointer, output_length) =
                    direct_buffer_parts(environment, &address_out)?;
                // SAFETY: JNI keeps all direct buffers alive; the C ABI clears plaintext and
                // validates exact capacities and non-overlap before forming references.
                Ok(unsafe {
                    wren_vault_derive_evm_address(
                        plaintext_pointer,
                        plaintext_length,
                        path_pointer.cast_const(),
                        path_length,
                        output_pointer,
                        output_length,
                    )
                })
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for [`wren_vault_sign_evm_digest`].
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_signEvmDigest<'local>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    plaintext: JByteBuffer<'local>,
    path: JByteBuffer<'local>,
    path_length: i32,
    digest: JByteBuffer<'local>,
    signature_out: JByteBuffer<'local>,
) -> i32 {
    resolve_jni_status(
        &environment
            .with_env(|environment| -> Result<i32, JniError> {
                let (plaintext_pointer, plaintext_length) =
                    direct_buffer_parts(environment, &plaintext)?;
                let (path_pointer, path_length) =
                    direct_buffer_prefix(environment, &path, path_length)?;
                let (digest_pointer, digest_length) = direct_buffer_parts(environment, &digest)?;
                let (output_pointer, output_length) =
                    direct_buffer_parts(environment, &signature_out)?;
                // SAFETY: JNI keeps all direct buffers alive; the C ABI clears plaintext and
                // validates exact capacities and pairwise non-overlap.
                Ok(unsafe {
                    wren_vault_sign_evm_digest(
                        plaintext_pointer,
                        plaintext_length,
                        path_pointer.cast_const(),
                        path_length,
                        digest_pointer.cast_const(),
                        digest_length,
                        output_pointer,
                        output_length,
                    )
                })
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for [`wren_vault_export_mnemonic`].
///
/// The high 32 bits contain the status and the low 32 bits contain bytes written. The complete
/// phrase output remains zero on failure and zero-padded on success.
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_exportMnemonic<'local>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    plaintext: JByteBuffer<'local>,
    phrase_out: JByteBuffer<'local>,
) -> i64 {
    resolve_jni_status_and_length(
        &environment
            .with_env(|environment| -> Result<i64, JniError> {
                let (plaintext_pointer, plaintext_length) =
                    direct_buffer_parts(environment, &plaintext)?;
                let (output_pointer, output_length) =
                    direct_buffer_parts(environment, &phrase_out)?;
                let mut written = 0usize;
                // SAFETY: JNI keeps both direct buffers alive; `written` is aligned local storage.
                // The C ABI clears plaintext and validates output capacity and non-overlap.
                let status = unsafe {
                    wren_vault_export_mnemonic(
                        plaintext_pointer,
                        plaintext_length,
                        output_pointer,
                        output_length,
                        &raw mut written,
                    )
                };
                Ok(pack_jni_status_and_length(status, written))
            })
            .into_outcome(),
    )
}

/// Direct-buffer JNI adapter for [`wren_vault_export_private_key`].
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_github_jorphex_wren_vault_WrenCoreNative_exportPrivateKey<'local>(
    mut environment: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    plaintext: JByteBuffer<'local>,
    private_key_out: JByteBuffer<'local>,
) -> i32 {
    resolve_jni_status(
        &environment
            .with_env(|environment| -> Result<i32, JniError> {
                let (plaintext_pointer, plaintext_length) =
                    direct_buffer_parts(environment, &plaintext)?;
                let (output_pointer, output_length) =
                    direct_buffer_parts(environment, &private_key_out)?;
                // SAFETY: JNI keeps both direct buffers alive; the C ABI clears plaintext and
                // validates exact capacities and non-overlap.
                Ok(unsafe {
                    wren_vault_export_private_key(
                        plaintext_pointer,
                        plaintext_length,
                        output_pointer,
                        output_length,
                    )
                })
            })
            .into_outcome(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use wren_core::{MAX_NATIVE_TRANSFER_FEE_PER_GAS, MAX_NATIVE_TRANSFER_GAS_LIMIT};

    const TEST_MNEMONIC: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
    const TEST_PRIVATE_KEY: [u8; PRIVATE_KEY_LENGTH] = [
        0xac, 0x09, 0x74, 0xbe, 0xc3, 0x9a, 0x17, 0xe3, 0x6b, 0xa4, 0xa6, 0xb4, 0xd2, 0x38, 0xff,
        0x94, 0x4b, 0xac, 0xb4, 0x78, 0xcb, 0xed, 0x5e, 0xfc, 0xae, 0x78, 0x4d, 0x7b, 0xf4, 0xf2,
        0xff, 0x80,
    ];
    const TEST_PRIVATE_KEY_ADDRESS: [u8; EVM_ADDRESS_LENGTH] = [
        0xf3, 0x9f, 0xd6, 0xe5, 0x1a, 0xad, 0x88, 0xf6, 0xf4, 0xce, 0x6a, 0xb8, 0x82, 0x72, 0x79,
        0xcf, 0xff, 0xb9, 0x22, 0x66,
    ];
    const SECP256K1_ORDER: [u8; 32] = [
        0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
        0xfe, 0xba, 0xae, 0xdc, 0xe6, 0xaf, 0x48, 0xa0, 0x3b, 0xbf, 0xd2, 0x5e, 0x8c, 0xd0, 0x36,
        0x41, 0x41,
    ];
    const EIP712_MAIL: &[u8] = br#"{"types":{"EIP712Domain":[{"name":"name","type":"string"},{"name":"version","type":"string"},{"name":"chainId","type":"uint256"},{"name":"verifyingContract","type":"address"}],"Person":[{"name":"name","type":"string"},{"name":"wallet","type":"address"}],"Mail":[{"name":"from","type":"Person"},{"name":"to","type":"Person"},{"name":"contents","type":"string"}]},"primaryType":"Mail","domain":{"name":"Ether Mail","version":"1","chainId":1,"verifyingContract":"0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC"},"message":{"from":{"name":"Cow","wallet":"0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826"},"to":{"name":"Bob","wallet":"0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB"},"contents":"Hello, Bob!"}}"#;
    const EIP712_V3_MISSING_NESTED: &[u8] = br#"{"types":{"EIP712Domain":[{"name":"chainId","type":"uint256"}],"Inner":[{"name":"label","type":"string"},{"name":"count","type":"uint256"}],"Outer":[{"name":"inner","type":"Inner"},{"name":"note","type":"string"},{"name":"flag","type":"bool"}]},"primaryType":"Outer","domain":{"chainId":1},"message":{"inner":{"label":"hello"},"flag":true}}"#;
    const EIP712_CHAIN: &[u8] = b"eip155:1";
    const WEB3_KEYSTORE_OFFICIAL: &[u8] = br#"{"crypto":{"cipher":"aes-128-ctr","cipherparams":{"iv":"6087dab2f9fdbbfaddc31a909735c1e6"},"ciphertext":"5318b4d5bcd28de64ee5559e671353e16f075ecae9f99c7a79a38af5f869aa46","kdf":"pbkdf2","kdfparams":{"c":262144,"dklen":32,"prf":"hmac-sha256","salt":"ae3cd4e7013836a3df6bd7241b12db061dbe2c6785853cce422d148a624ce0bd"},"mac":"517ead924a9d0dc3124507e3393d175ce3ff7c1e96529c6c555ce9e51205e9b2"},"id":"3198bc9c-6672-5ab3-d995-4942343ae5b6","version":3}"#;

    fn hex_bytes(value: &str) -> Vec<u8> {
        assert!(value.len().is_multiple_of(2));
        value
            .as_bytes()
            .chunks_exact(2)
            .map(|pair| {
                let high = (pair[0] as char).to_digit(16).unwrap();
                let low = (pair[1] as char).to_digit(16).unwrap();
                u8::try_from((high << 4) | low).unwrap()
            })
            .collect()
    }

    fn rlp_string(value: &[u8]) -> Vec<u8> {
        if value.is_empty() {
            return vec![0x80];
        }
        if value.len() == 1 && value[0] < 0x80 {
            return value.to_vec();
        }
        assert!(value.len() < 56);
        let mut encoded = vec![0x80 + u8::try_from(value.len()).unwrap()];
        encoded.extend_from_slice(value);
        encoded
    }

    fn trimmed_u64(value: u64) -> Vec<u8> {
        let bytes = value.to_be_bytes();
        let first = bytes
            .iter()
            .position(|byte| *byte != 0)
            .unwrap_or(bytes.len());
        bytes[first..].to_vec()
    }

    fn maximum_profile_unsigned_transfer() -> Vec<u8> {
        let fields = [
            rlp_string(&[0xff; 32]),
            rlp_string(&u64::MAX.to_be_bytes()),
            rlp_string(&trimmed_u64(MAX_NATIVE_TRANSFER_FEE_PER_GAS)),
            rlp_string(&trimmed_u64(MAX_NATIVE_TRANSFER_FEE_PER_GAS)),
            rlp_string(&trimmed_u64(MAX_NATIVE_TRANSFER_GAS_LIMIT)),
            rlp_string(&[0xff; EVM_ADDRESS_LENGTH]),
            rlp_string(&[0xff; 32]),
            rlp_string(&[]),
            vec![0xc0],
        ];
        let payload_length = fields.iter().map(Vec::len).sum::<usize>();
        assert!((56..=255).contains(&payload_length));
        let mut unsigned = vec![0x02, 0xf8, u8::try_from(payload_length).unwrap()];
        for field in fields {
            unsigned.extend_from_slice(&field);
        }
        unsigned
    }

    fn secp256k1_high_s(low_s: &[u8]) -> [u8; 32] {
        assert_eq!(low_s.len(), 32);
        let mut high = SECP256K1_ORDER;
        let mut borrow = false;
        for index in (0..high.len()).rev() {
            let (difference, first_borrow) = high[index].overflowing_sub(low_s[index]);
            let (difference, second_borrow) = difference.overflowing_sub(u8::from(borrow));
            high[index] = difference;
            borrow = first_borrow || second_borrow;
        }
        assert!(!borrow);
        high
    }

    fn mnemonic_plaintext() -> [u8; VAULT_PLAINTEXT_LENGTH] {
        *VaultSecret::from_mnemonic(SecretMnemonic::parse(TEST_MNEMONIC).unwrap())
            .encode_for_encryption()
            .unwrap()
    }

    fn private_key_plaintext() -> [u8; VAULT_PLAINTEXT_LENGTH] {
        *VaultSecret::from_private_key(SecretPrivateKey::parse(&TEST_PRIVATE_KEY).unwrap())
            .encode_for_encryption()
            .unwrap()
    }

    fn private_key_signature(digest: &[u8; EVM_DIGEST_LENGTH]) -> [u8; EVM_SIGNATURE_LENGTH] {
        *SecretPrivateKey::parse(&TEST_PRIVATE_KEY)
            .unwrap()
            .sign_evm_digest(digest)
            .unwrap()
            .as_bytes()
    }

    fn recover_address(
        digest: &[u8; EVM_DIGEST_LENGTH],
        signature: &[u8; EVM_SIGNATURE_LENGTH],
        address: &mut [u8; EVM_ADDRESS_LENGTH],
    ) -> i32 {
        // SAFETY: The helper's array arguments are exact and pairwise disjoint.
        unsafe {
            wren_evm_recover_address(
                digest.as_ptr(),
                digest.len(),
                signature.as_ptr(),
                signature.len(),
                address.as_mut_ptr(),
                address.len(),
            )
        }
    }

    #[test]
    fn native_transfer_rejections_have_stable_additive_status_codes() {
        let cases = [
            (NativeTransferError::InputTooLong, 23),
            (NativeTransferError::InvalidTransactionType, 24),
            (NativeTransferError::InvalidRlp, 25),
            (NativeTransferError::TrailingBytes, 26),
            (NativeTransferError::InvalidFieldCount, 27),
            (NativeTransferError::InvalidChainId, 28),
            (NativeTransferError::InvalidNonce, 29),
            (NativeTransferError::InvalidMaxPriorityFeePerGas, 30),
            (NativeTransferError::InvalidMaxFeePerGas, 31),
            (NativeTransferError::InvalidGasLimit, 32),
            (NativeTransferError::InvalidDestination, 33),
            (NativeTransferError::InvalidValue, 34),
            (NativeTransferError::NonEmptyData, 35),
            (NativeTransferError::NonEmptyAccessList, 36),
            (NativeTransferError::InvalidSignature, 12),
        ];
        for (error, expected_code) in cases {
            assert_eq!(WrenCoreStatus::from(error) as i32, expected_code);
        }
    }

    #[test]
    fn web3_keystore_rejections_have_stable_additive_status_codes() {
        let cases = [
            (Web3KeystoreError::Malformed, 122),
            (Web3KeystoreError::ResourceLimit, 123),
            (Web3KeystoreError::Unsupported, 124),
            (Web3KeystoreError::AuthenticationFailed, 125),
        ];
        for (error, expected_code) in cases {
            assert_eq!(WrenCoreStatus::from(error) as i32, expected_code);
        }
    }

    #[test]
    fn contract_call_rejections_have_stable_additive_status_codes() {
        let cases = [
            (ContractCallError::InputTooLong, 37),
            (ContractCallError::InvalidTransactionType, 38),
            (ContractCallError::InvalidRlp, 39),
            (ContractCallError::TrailingBytes, 40),
            (ContractCallError::InvalidFieldCount, 41),
            (ContractCallError::UnsupportedChain, 42),
            (ContractCallError::InvalidNonce, 43),
            (ContractCallError::InvalidMaxPriorityFeePerGas, 44),
            (ContractCallError::InvalidMaxFeePerGas, 45),
            (ContractCallError::InvalidGasLimit, 46),
            (ContractCallError::InvalidDestination, 47),
            (ContractCallError::InvalidValue, 48),
            (ContractCallError::DataTooLong, 49),
            (ContractCallError::NonEmptyAccessList, 50),
            (ContractCallError::SenderCodePresent, 51),
            (ContractCallError::TargetCodeMissing, 52),
            (ContractCallError::TargetCodeTooLong, 53),
            (ContractCallError::ReviewMismatch, 54),
            (ContractCallError::InvalidSignature, 12),
        ];
        for (error, expected_code) in cases {
            assert_eq!(WrenCoreStatus::from(error) as i32, expected_code);
        }
    }

    #[test]
    fn explicit_platform_wipe_clears_the_complete_buffer() {
        let mut secret = [0xaa; VAULT_PLAINTEXT_LENGTH];
        // SAFETY: The test owns the valid writable buffer for the entire call.
        assert_eq!(
            unsafe { wren_core_wipe_secret_buffer(secret.as_mut_ptr(), secret.len()) },
            WrenCoreStatus::Ok as i32
        );
        assert!(secret.iter().all(|byte| *byte == 0));
    }

    #[test]
    fn personal_sign_digest_hashes_exact_known_answers_and_maximum_length() {
        let expected_empty = [
            0x5f, 0x35, 0xdc, 0xe9, 0x8b, 0xa4, 0xfb, 0xa2, 0x55, 0x30, 0xa0, 0x26, 0xed, 0x80,
            0xb2, 0xce, 0xcd, 0xaa, 0x31, 0x09, 0x1b, 0xa4, 0x95, 0x8b, 0x99, 0xb5, 0x2e, 0xa1,
            0xd0, 0x68, 0xad, 0xad,
        ];
        let expected_hello = [
            0x50, 0xb2, 0xc4, 0x3f, 0xd3, 0x91, 0x06, 0xba, 0xfb, 0xba, 0x0d, 0xa3, 0x4f, 0xc4,
            0x30, 0xe1, 0xf9, 0x1e, 0x3c, 0x96, 0xea, 0x2a, 0xce, 0xe2, 0xbc, 0x34, 0x11, 0x9f,
            0x92, 0xb3, 0x77, 0x50,
        ];

        let mut empty_digest = [0xaa; EVM_DIGEST_LENGTH];
        // SAFETY: A null pointer is permitted for the explicitly empty input; output is exact.
        assert_eq!(
            unsafe {
                wren_personal_sign_digest(
                    ptr::null(),
                    0,
                    empty_digest.as_mut_ptr(),
                    empty_digest.len(),
                )
            },
            WrenCoreStatus::Ok as i32
        );
        assert_eq!(empty_digest, expected_empty);

        let hello = b"hello";
        let mut hello_digest = [0xaa; EVM_DIGEST_LENGTH];
        // SAFETY: The test owns valid, disjoint message and exact output buffers.
        assert_eq!(
            unsafe {
                wren_personal_sign_digest(
                    hello.as_ptr(),
                    hello.len(),
                    hello_digest.as_mut_ptr(),
                    hello_digest.len(),
                )
            },
            WrenCoreStatus::Ok as i32
        );
        assert_eq!(hello_digest, expected_hello);

        let maximum = [0x5a_u8; MAX_PERSONAL_SIGN_MESSAGE_LENGTH];
        let mut maximum_digest = [0xaa; EVM_DIGEST_LENGTH];
        // SAFETY: The test owns a valid maximum-length message and exact disjoint output buffer.
        assert_eq!(
            unsafe {
                wren_personal_sign_digest(
                    maximum.as_ptr(),
                    maximum.len(),
                    maximum_digest.as_mut_ptr(),
                    maximum_digest.len(),
                )
            },
            WrenCoreStatus::Ok as i32
        );
        assert_eq!(maximum_digest, personal_sign_digest(&maximum));
    }

    #[test]
    fn personal_sign_digest_rejects_bad_buffers_and_zeros_valid_output() {
        let oversized = [0_u8; MAX_PERSONAL_SIGN_MESSAGE_LENGTH + 1];
        let mut failed_digest = [0xaa; EVM_DIGEST_LENGTH];
        // SAFETY: The test owns valid, disjoint input and exact output buffers.
        assert_eq!(
            unsafe {
                wren_personal_sign_digest(
                    oversized.as_ptr(),
                    oversized.len(),
                    failed_digest.as_mut_ptr(),
                    failed_digest.len(),
                )
            },
            WrenCoreStatus::InvalidArgument as i32
        );
        assert!(failed_digest.iter().all(|byte| *byte == 0));

        failed_digest.fill(0xaa);
        // SAFETY: The null non-empty input is intentionally invalid; output is exact and valid.
        assert_eq!(
            unsafe {
                wren_personal_sign_digest(
                    ptr::null(),
                    1,
                    failed_digest.as_mut_ptr(),
                    failed_digest.len(),
                )
            },
            WrenCoreStatus::InvalidArgument as i32
        );
        assert!(failed_digest.iter().all(|byte| *byte == 0));

        let hello = b"hello";
        let mut wrong_sized_output = [0xaa; EVM_DIGEST_LENGTH - 1];
        // SAFETY: The input is valid; output length deliberately violates the ABI contract.
        assert_eq!(
            unsafe {
                wren_personal_sign_digest(
                    hello.as_ptr(),
                    hello.len(),
                    wrong_sized_output.as_mut_ptr(),
                    wrong_sized_output.len(),
                )
            },
            WrenCoreStatus::InvalidArgument as i32
        );
        assert!(wrong_sized_output.iter().all(|byte| *byte == 0xaa));

        let mut overlapping = [0xaa; EVM_DIGEST_LENGTH + 1];
        // SAFETY: The allocation is valid, but the output deliberately overlaps the input.
        assert_eq!(
            unsafe {
                wren_personal_sign_digest(
                    overlapping.as_ptr(),
                    overlapping.len(),
                    overlapping.as_mut_ptr().add(1),
                    EVM_DIGEST_LENGTH,
                )
            },
            WrenCoreStatus::InvalidArgument as i32
        );
        assert!(overlapping[1..].iter().all(|byte| *byte == 0));
    }

    #[test]
    fn eip712_v3_analysis_publishes_exact_input_bound_desktop_vector() {
        let expected_domain =
            hex_bytes("2d9145f2f941cb14d4c738374c6ebde69c75a737e93da5905ee040bab57e46a8");
        let expected_message =
            hex_bytes("70990d70c37776a6977a9b8e79790940b16d185a3f6a9e88c92e9d52f5cac376");
        let expected_digest =
            hex_bytes("27102216d371e13f80d628eb4d0c630b875e5cf6e149f0dc31cae65370f0bbae");
        let expected_input =
            hex_bytes("4ecc7cb7314b9c54f57924548ddcc4a39d6557e4898fc517f8fd0e29727bb600");
        let mut review = [0xaa; 4096];
        let mut written = usize::MAX;
        let mut analysis = [0xaa; EIP712_V3_ANALYSIS_LENGTH];

        // SAFETY: The test owns all valid, pairwise-disjoint inputs and outputs.
        assert_eq!(
            unsafe {
                wren_eip712_v3_analyze(
                    EIP712_V3_MISSING_NESTED.as_ptr(),
                    EIP712_V3_MISSING_NESTED.len(),
                    EIP712_CHAIN.as_ptr(),
                    EIP712_CHAIN.len(),
                    review.as_mut_ptr(),
                    review.len(),
                    &raw mut written,
                    analysis.as_mut_ptr(),
                    analysis.len(),
                )
            },
            WrenCoreStatus::Ok as i32
        );
        assert!((1..review.len()).contains(&written));
        assert_eq!(&analysis[..32], expected_domain);
        assert_eq!(&analysis[32..64], expected_message);
        assert_eq!(&analysis[64..96], expected_digest);
        assert_eq!(&analysis[96..128], expected_input);
        assert_eq!(analysis[128], EIP712_V3_REVIEW_SCHEMA_VERSION);
        assert_eq!(analysis[129], EIP712_V3_ENCODING_VERSION);
        assert_eq!(analysis[130], 1 << 2);
        assert_eq!(analysis[131], 0);
        assert!(review[written..].iter().all(|byte| *byte == 0));
        let review = str::from_utf8(&review[..written]).unwrap();
        assert!(review.contains(r#""encoding":"V3""#));
        assert!(review.contains(r#""omittedFields":["message.inner.count","message.note"]"#));
        assert!(review.ends_with(r#""version":1}"#));
    }

    #[test]
    fn eip712_v3_analysis_rejects_duplicate_json_and_zeros_valid_outputs() {
        let duplicate = br#"{"types":{},"types":{}}"#;
        let mut review = [0xaa; 64];
        let mut written = usize::MAX;
        let mut analysis = [0xaa; EIP712_V3_ANALYSIS_LENGTH];

        // SAFETY: The test owns all valid, pairwise-disjoint inputs and outputs.
        assert_eq!(
            unsafe {
                wren_eip712_v3_analyze(
                    duplicate.as_ptr(),
                    duplicate.len(),
                    EIP712_CHAIN.as_ptr(),
                    EIP712_CHAIN.len(),
                    review.as_mut_ptr(),
                    review.len(),
                    &raw mut written,
                    analysis.as_mut_ptr(),
                    analysis.len(),
                )
            },
            WrenCoreStatus::Eip712DuplicateJsonKey as i32
        );
        assert_eq!(written, 0);
        assert!(review.iter().all(|byte| *byte == 0));
        assert!(analysis.iter().all(|byte| *byte == 0));
    }

    #[test]
    fn eip712_analysis_matches_mail_and_zero_pads_public_outputs() {
        let expected_domain = [
            0xf2, 0xce, 0xe3, 0x75, 0xfa, 0x42, 0xb4, 0x21, 0x43, 0x80, 0x40, 0x25, 0xfc, 0x44,
            0x9d, 0xea, 0xfd, 0x50, 0xcc, 0x03, 0x1c, 0xa2, 0x57, 0xe0, 0xb1, 0x94, 0xa6, 0x50,
            0xa9, 0x12, 0x09, 0x0f,
        ];
        let expected_message = [
            0xc5, 0x2c, 0x0e, 0xe5, 0xd8, 0x42, 0x64, 0x47, 0x18, 0x06, 0x29, 0x0a, 0x3f, 0x2c,
            0x4c, 0xec, 0xfc, 0x54, 0x90, 0x62, 0x6b, 0xf9, 0x12, 0xd0, 0x1f, 0x24, 0x0d, 0x7a,
            0x27, 0x4b, 0x37, 0x1e,
        ];
        let expected_digest = [
            0xbe, 0x60, 0x9a, 0xee, 0x34, 0x3f, 0xb3, 0xc4, 0xb2, 0x8e, 0x1d, 0xf9, 0xe6, 0x32,
            0xfc, 0xa6, 0x4f, 0xcf, 0xae, 0xde, 0x20, 0xf0, 0x2e, 0x86, 0x24, 0x4e, 0xfd, 0xdf,
            0x30, 0x95, 0x7b, 0xd2,
        ];
        let mut review = [0xaa; 4096];
        let mut written = usize::MAX;
        let mut analysis = [0xaa; EIP712_V4_ANALYSIS_LENGTH];

        // SAFETY: The test owns all valid, pairwise-disjoint inputs and outputs.
        assert_eq!(
            unsafe {
                wren_eip712_v4_analyze(
                    EIP712_MAIL.as_ptr(),
                    EIP712_MAIL.len(),
                    EIP712_CHAIN.as_ptr(),
                    EIP712_CHAIN.len(),
                    review.as_mut_ptr(),
                    review.len(),
                    &raw mut written,
                    analysis.as_mut_ptr(),
                    analysis.len(),
                )
            },
            WrenCoreStatus::Ok as i32
        );
        assert!((1..review.len()).contains(&written));
        assert_eq!(&analysis[..32], &expected_domain);
        assert_eq!(&analysis[32..64], &expected_message);
        assert_eq!(&analysis[64..96], &expected_digest);
        assert_eq!(analysis[96], EIP712_V4_REVIEW_SCHEMA_VERSION);
        assert_ne!(analysis[96], 1);
        assert_eq!(&analysis[97..], &[0, 0, 0]);
        assert_eq!(review[0], b'{');
        assert!(review[written..].iter().all(|byte| *byte == 0));
        let review = str::from_utf8(&review[..written]).unwrap();
        assert!(review.contains(r#""permit":{"recognized":false}"#));
        assert!(review.ends_with(r#""version":2}"#));
        assert!(!review.ends_with(r#""version":1}"#));
    }

    #[test]
    fn eip712_analysis_maps_semantic_errors_and_clears_valid_outputs() {
        let duplicate = br#"{"types":{},"types":{}}"#;
        let mut review = [0xaa; 64];
        let mut written = usize::MAX;
        let mut analysis = [0xaa; EIP712_V4_ANALYSIS_LENGTH];

        // SAFETY: The test owns all valid, pairwise-disjoint inputs and outputs.
        assert_eq!(
            unsafe {
                wren_eip712_v4_analyze(
                    duplicate.as_ptr(),
                    duplicate.len(),
                    EIP712_CHAIN.as_ptr(),
                    EIP712_CHAIN.len(),
                    review.as_mut_ptr(),
                    review.len(),
                    &raw mut written,
                    analysis.as_mut_ptr(),
                    analysis.len(),
                )
            },
            WrenCoreStatus::Eip712DuplicateJsonKey as i32
        );
        assert_eq!(written, 0);
        assert!(review.iter().all(|byte| *byte == 0));
        assert!(analysis.iter().all(|byte| *byte == 0));

        review.fill(0xaa);
        analysis.fill(0xaa);
        written = usize::MAX;
        // SAFETY: Empty public input may use null and must reach the semantic JSON validator.
        assert_eq!(
            unsafe {
                wren_eip712_v4_analyze(
                    ptr::null(),
                    0,
                    EIP712_CHAIN.as_ptr(),
                    EIP712_CHAIN.len(),
                    review.as_mut_ptr(),
                    review.len(),
                    &raw mut written,
                    analysis.as_mut_ptr(),
                    analysis.len(),
                )
            },
            WrenCoreStatus::Eip712InvalidJson as i32
        );
        assert_eq!(written, 0);
        assert!(review.iter().all(|byte| *byte == 0));
        assert!(analysis.iter().all(|byte| *byte == 0));

        review.fill(0xaa);
        analysis.fill(0xaa);
        written = usize::MAX;
        // SAFETY: Empty public chain may use null and must reach the semantic chain validator.
        assert_eq!(
            unsafe {
                wren_eip712_v4_analyze(
                    EIP712_MAIL.as_ptr(),
                    EIP712_MAIL.len(),
                    ptr::null(),
                    0,
                    review.as_mut_ptr(),
                    review.len(),
                    &raw mut written,
                    analysis.as_mut_ptr(),
                    analysis.len(),
                )
            },
            WrenCoreStatus::Eip712InvalidChain as i32
        );
        assert_eq!(written, 0);
        assert!(review.iter().all(|byte| *byte == 0));
        assert!(analysis.iter().all(|byte| *byte == 0));

        review.fill(0xaa);
        analysis.fill(0xaa);
        written = usize::MAX;
        // SAFETY: Outputs are valid; the deliberately invalid chain is a semantic failure.
        assert_eq!(
            unsafe {
                wren_eip712_v4_analyze(
                    EIP712_MAIL.as_ptr(),
                    EIP712_MAIL.len(),
                    b"eip155:01".as_ptr(),
                    10,
                    review.as_mut_ptr(),
                    review.len(),
                    &raw mut written,
                    analysis.as_mut_ptr(),
                    analysis.len(),
                )
            },
            WrenCoreStatus::Eip712InvalidChain as i32
        );
        assert_eq!(written, 0);
        assert!(review.iter().all(|byte| *byte == 0));
        assert!(analysis.iter().all(|byte| *byte == 0));
    }

    #[test]
    fn eip712_analysis_rejects_small_or_overlapping_outputs_fail_closed() {
        let mut small_review = [0xaa; 8];
        let mut written = usize::MAX;
        let mut analysis = [0xaa; EIP712_V4_ANALYSIS_LENGTH];
        // SAFETY: All ranges are valid and disjoint; the review capacity is intentionally small.
        assert_eq!(
            unsafe {
                wren_eip712_v4_analyze(
                    EIP712_MAIL.as_ptr(),
                    EIP712_MAIL.len(),
                    EIP712_CHAIN.as_ptr(),
                    EIP712_CHAIN.len(),
                    small_review.as_mut_ptr(),
                    small_review.len(),
                    &raw mut written,
                    analysis.as_mut_ptr(),
                    analysis.len(),
                )
            },
            WrenCoreStatus::BufferTooSmall as i32
        );
        assert_eq!(written, 0);
        assert!(small_review.iter().all(|byte| *byte == 0));
        assert!(analysis.iter().all(|byte| *byte == 0));

        let mut overlapping_outputs = [0xaa; EIP712_V4_ANALYSIS_LENGTH + 16];
        written = usize::MAX;
        // SAFETY: Both declared output ranges are allocated, but deliberately overlap.
        assert_eq!(
            unsafe {
                wren_eip712_v4_analyze(
                    EIP712_MAIL.as_ptr(),
                    EIP712_MAIL.len(),
                    EIP712_CHAIN.as_ptr(),
                    EIP712_CHAIN.len(),
                    overlapping_outputs.as_mut_ptr(),
                    32,
                    &raw mut written,
                    overlapping_outputs.as_mut_ptr().add(16),
                    EIP712_V4_ANALYSIS_LENGTH,
                )
            },
            WrenCoreStatus::InvalidArgument as i32
        );
        assert_eq!(written, 0);
        assert!(overlapping_outputs.iter().all(|byte| *byte == 0));
    }

    #[test]
    fn contract_call_analysis_matches_the_exact_published_layout() {
        let unsigned = hex_bytes(
            "02ea0107843b9aca0084870ab1a8830124f894d8da6bf26964af9d7eed9e03e53415d37aa9604580821234c0",
        );
        let destination = hex_bytes("d8da6bf26964af9d7eed9e03e53415d37aa96045");
        let target_code = [0x60, 0x00];
        let expected_calldata_hash =
            hex_bytes("56570de287d73cd1cb6092bb8fdee6173974955fdef345ae579ee9f475ea7432");
        let expected_target_hash =
            hex_bytes("07ad118d6cc8642c86c03827f276d8b791a65e5c99a3845faf186be720a1455d");
        let expected_digest =
            hex_bytes("6a89a481adaabcd6e1fef316e717c88b253a7b77545ab19e8f888fbf8a07c90f");
        let expected_commitment =
            hex_bytes("c7fe0f5dae0991451c8896c4842b2670530d38ed4c6a3dc0a28aebf23d0d47c0");
        let word = |value: u64| {
            let mut output = [0_u8; 32];
            output[24..].copy_from_slice(&value.to_be_bytes());
            output
        };
        let mut analysis = [0xaa; CONTRACT_CALL_ANALYSIS_LENGTH];

        // SAFETY: The test owns valid, pairwise-disjoint input and exact output buffers.
        assert_eq!(
            unsafe {
                wren_contract_call_analyze(
                    unsigned.as_ptr(),
                    unsigned.len(),
                    ptr::null(),
                    0,
                    target_code.as_ptr(),
                    target_code.len(),
                    analysis.as_mut_ptr(),
                    analysis.len(),
                )
            },
            WrenCoreStatus::Ok as i32
        );
        assert_eq!(&analysis[0..32], &word(1));
        assert_eq!(&analysis[32..64], &word(7));
        assert_eq!(&analysis[64..96], &word(1_000_000_000));
        assert_eq!(&analysis[96..128], &word(2_265_625_000));
        assert_eq!(&analysis[128..160], &word(75_000));
        assert_eq!(&analysis[160..192], &[0; 32]);
        assert_eq!(&analysis[192..212], destination);
        assert_eq!(&analysis[212..244], expected_calldata_hash);
        assert_eq!(&analysis[244..276], expected_target_hash);
        assert_eq!(&analysis[276..308], expected_digest);
        assert_eq!(&analysis[308..340], expected_commitment);
        assert_eq!(&analysis[340..344], &[0, 0, 0, 2]);
        assert_eq!(&analysis[344..350], &[1, 1, 1, 0, 0x12, 0x34]);
        for size in [349, 350] {
            let mut output = vec![0xaa; size];
            // SAFETY: Public test buffers are sized and disjoint.
            let status = unsafe {
                wren_contract_call_analyze(
                    unsigned.as_ptr(),
                    unsigned.len(),
                    ptr::null(),
                    0,
                    target_code.as_ptr(),
                    target_code.len(),
                    output.as_mut_ptr(),
                    output.len(),
                )
            };
            if size == 349 {
                assert_eq!(status, WrenCoreStatus::BufferTooSmall as i32);
                assert_eq!(output, vec![0; 349]);
            } else {
                assert_eq!(status, WrenCoreStatus::Ok as i32);
                assert_eq!(output, analysis[..350]);
            }
        }
        assert!(analysis[350..].iter().all(|byte| *byte == 0));
    }

    #[test]
    fn contract_call_finalization_matches_the_kat_and_clears_mismatch_outputs() {
        let unsigned = hex_bytes(
            "02ea0107843b9aca0084870ab1a8830124f894d8da6bf26964af9d7eed9e03e53415d37aa9604580821234c0",
        );
        let target_code = [0x60, 0x00];
        let expected_digest =
            hex_bytes("6a89a481adaabcd6e1fef316e717c88b253a7b77545ab19e8f888fbf8a07c90f");
        let expected_commitment =
            hex_bytes("c7fe0f5dae0991451c8896c4842b2670530d38ed4c6a3dc0a28aebf23d0d47c0");
        let expected_hash =
            hex_bytes("ba783c065424a112d8b6df49344d8148626c4d8c7973fcbb24bfbbcf65fa130f");
        let digest: [u8; EVM_DIGEST_LENGTH] = expected_digest.try_into().unwrap();
        let signature = private_key_signature(&digest);
        let mut raw = vec![0xaa; MAX_CONTRACT_CALL_SIGNED_LENGTH];
        let mut raw_written = usize::MAX;
        let mut transaction_hash = [0xaa; EVM_DIGEST_LENGTH];
        let mut signer = [0xaa; EVM_ADDRESS_LENGTH];
        // SAFETY: Every test-owned range is valid, correctly sized, aligned, and disjoint.
        assert_eq!(
            unsafe {
                wren_contract_call_finalize(
                    unsigned.as_ptr(),
                    unsigned.len(),
                    ptr::null(),
                    0,
                    target_code.as_ptr(),
                    target_code.len(),
                    expected_commitment.as_ptr(),
                    expected_commitment.len(),
                    signature.as_ptr(),
                    signature.len(),
                    raw.as_mut_ptr(),
                    raw.len(),
                    &raw mut raw_written,
                    transaction_hash.as_mut_ptr(),
                    transaction_hash.len(),
                    signer.as_mut_ptr(),
                    signer.len(),
                )
            },
            WrenCoreStatus::Ok as i32
        );
        assert!(raw_written > unsigned.len());
        assert!(raw[raw_written..].iter().all(|byte| *byte == 0));
        assert_eq!(transaction_hash.as_slice(), expected_hash);
        assert_eq!(signer, TEST_PRIVATE_KEY_ADDRESS);

        let mut wrong_commitment = expected_commitment;
        wrong_commitment[0] ^= 1;
        raw.fill(0xaa);
        raw_written = usize::MAX;
        transaction_hash.fill(0xaa);
        signer.fill(0xaa);
        // SAFETY: All ranges are valid and disjoint; the commitment is deliberately incorrect.
        assert_eq!(
            unsafe {
                wren_contract_call_finalize(
                    unsigned.as_ptr(),
                    unsigned.len(),
                    ptr::null(),
                    0,
                    target_code.as_ptr(),
                    target_code.len(),
                    wrong_commitment.as_ptr(),
                    wrong_commitment.len(),
                    signature.as_ptr(),
                    signature.len(),
                    raw.as_mut_ptr(),
                    raw.len(),
                    &raw mut raw_written,
                    transaction_hash.as_mut_ptr(),
                    transaction_hash.len(),
                    signer.as_mut_ptr(),
                    signer.len(),
                )
            },
            WrenCoreStatus::ContractCallReviewMismatch as i32
        );
        assert_eq!(raw_written, 0);
        assert!(raw.iter().all(|byte| *byte == 0));
        assert!(transaction_hash.iter().all(|byte| *byte == 0));
        assert!(signer.iter().all(|byte| *byte == 0));
    }

    #[test]
    fn contract_call_small_raw_output_clears_every_valid_output() {
        let unsigned = hex_bytes(
            "02ea0107843b9aca0084870ab1a8830124f894d8da6bf26964af9d7eed9e03e53415d37aa9604580821234c0",
        );
        let target_code = [0x60, 0x00];
        let digest: [u8; EVM_DIGEST_LENGTH] =
            hex_bytes("6a89a481adaabcd6e1fef316e717c88b253a7b77545ab19e8f888fbf8a07c90f")
                .try_into()
                .unwrap();
        let commitment =
            hex_bytes("c7fe0f5dae0991451c8896c4842b2670530d38ed4c6a3dc0a28aebf23d0d47c0");
        let signature = private_key_signature(&digest);
        let mut raw = [0xaa; 1];
        let mut raw_written = usize::MAX;
        let mut transaction_hash = [0xaa; EVM_DIGEST_LENGTH];
        let mut signer = [0xaa; EVM_ADDRESS_LENGTH];

        // SAFETY: Every range is valid and disjoint; raw output is deliberately too small.
        assert_eq!(
            unsafe {
                wren_contract_call_finalize(
                    unsigned.as_ptr(),
                    unsigned.len(),
                    ptr::null(),
                    0,
                    target_code.as_ptr(),
                    target_code.len(),
                    commitment.as_ptr(),
                    commitment.len(),
                    signature.as_ptr(),
                    signature.len(),
                    raw.as_mut_ptr(),
                    raw.len(),
                    &raw mut raw_written,
                    transaction_hash.as_mut_ptr(),
                    transaction_hash.len(),
                    signer.as_mut_ptr(),
                    signer.len(),
                )
            },
            WrenCoreStatus::BufferTooSmall as i32
        );
        assert_eq!(raw_written, 0);
        assert_eq!(raw, [0]);
        assert!(transaction_hash.iter().all(|byte| *byte == 0));
        assert!(signer.iter().all(|byte| *byte == 0));
    }

    #[test]
    fn native_transfer_analysis_and_finalization_match_the_known_wire_answer() {
        let unsigned = hex_bytes(
            "02f001078459682f008506fc23ac008252089411111111111111111111111111111111111111118801b69b4ba574920080c0",
        );
        let signature = hex_bytes(
            "b80911fd313de07a6f7cf6685987bbeb6030e41a9d27f127957b02b286914d154d082d0b35b3d1a2cfa014aab075e55ec614b7c74088973c1b0daf92279cff3f00",
        );
        let expected_signed = hex_bytes(
            "02f87301078459682f008506fc23ac008252089411111111111111111111111111111111111111118801b69b4ba574920080c080a0b80911fd313de07a6f7cf6685987bbeb6030e41a9d27f127957b02b286914d15a04d082d0b35b3d1a2cfa014aab075e55ec614b7c74088973c1b0daf92279cff3f",
        );
        let expected_digest =
            hex_bytes("5a08a2946c18e2bd0aced5e1cdf86e50fd6dc21b042b061fc9520bff798b5d39");
        let expected_hash =
            hex_bytes("36829c4ba1564880e2a34c3a9a055e38bb30fac0b34e6ee15c79a982f926229c");
        let mut analysis = [0xaa; NATIVE_TRANSFER_ANALYSIS_LENGTH];

        // SAFETY: The test owns valid, disjoint input and exact output buffers.
        assert_eq!(
            unsafe {
                wren_native_transfer_analyze(
                    unsigned.as_ptr(),
                    unsigned.len(),
                    analysis.as_mut_ptr(),
                    analysis.len(),
                )
            },
            WrenCoreStatus::Ok as i32
        );
        assert!(analysis[0..31].iter().all(|byte| *byte == 0));
        assert_eq!(analysis[31], 1);
        assert!(analysis[32..63].iter().all(|byte| *byte == 0));
        assert_eq!(analysis[63], 7);
        assert_eq!(&analysis[212..244], expected_digest);
        assert_eq!(analysis[244], 1);
        assert_eq!(&analysis[245..248], &[0, 0, 0]);

        let mut raw = [0xaa; MAX_NATIVE_TRANSFER_SIGNED_LENGTH];
        let mut raw_written = usize::MAX;
        let mut hash = [0xaa; EVM_DIGEST_LENGTH];
        let mut signer = [0xaa; EVM_ADDRESS_LENGTH];
        // SAFETY: Every test-owned range is valid, correctly sized, aligned, and disjoint.
        assert_eq!(
            unsafe {
                wren_native_transfer_finalize(
                    unsigned.as_ptr(),
                    unsigned.len(),
                    signature.as_ptr(),
                    signature.len(),
                    raw.as_mut_ptr(),
                    raw.len(),
                    &raw mut raw_written,
                    hash.as_mut_ptr(),
                    hash.len(),
                    signer.as_mut_ptr(),
                    signer.len(),
                )
            },
            WrenCoreStatus::Ok as i32
        );
        assert_eq!(raw_written, expected_signed.len());
        assert_eq!(&raw[..raw_written], expected_signed);
        assert!(raw[raw_written..].iter().all(|byte| *byte == 0));
        assert_eq!(hash.as_slice(), expected_hash);
        assert_eq!(signer, TEST_PRIVATE_KEY_ADDRESS);
    }

    #[test]
    #[allow(clippy::too_many_lines)]
    fn replacement_pair_abi_derives_commitment_and_finalizes_only_that_review() {
        let parent_unsigned = hex_bytes(
            "02f001078459682f008506fc23ac008252089411111111111111111111111111111111111111118801b69b4ba574920080c0",
        );
        let parent_signed = hex_bytes(
            "02f87301078459682f008506fc23ac008252089411111111111111111111111111111111111111118801b69b4ba574920080c080a0b80911fd313de07a6f7cf6685987bbeb6030e41a9d27f127957b02b286914d15a04d082d0b35b3d1a2cfa014aab075e55ec614b7c74088973c1b0daf92279cff3f",
        );
        let replacement = hex_bytes(
            "02f0010784625900808507aef40a008252089411111111111111111111111111111111111111118801b69b4ba574920080c0",
        );
        let mut candidates = Vec::with_capacity(1 + 2 + parent_unsigned.len());
        candidates.push(1);
        candidates.extend_from_slice(&u16::try_from(parent_unsigned.len()).unwrap().to_be_bytes());
        candidates.extend_from_slice(&parent_unsigned);
        let mut admission = [0_u8; EIP1559_REPLACEMENT_ADMISSION_LENGTH];
        admission[0..20].copy_from_slice(&TEST_PRIVATE_KEY_ADDRESS);
        admission[51] = 1;
        admission[52..84].fill(0x11);
        admission[84..116].fill(0x22);
        let mut analysis = [0xaa; EIP1559_REPLACEMENT_ANALYSIS_LENGTH];
        // SAFETY: Test-owned immutable inputs and fixed mutable output are valid and disjoint.
        assert_eq!(
            unsafe {
                wren_eip1559_replacement_analyze(
                    parent_signed.as_ptr(),
                    parent_signed.len(),
                    replacement.as_ptr(),
                    replacement.len(),
                    admission.as_ptr(),
                    admission.len(),
                    Eip1559ReplacementKind::SpeedUp.code(),
                    candidates.as_ptr(),
                    candidates.len(),
                    analysis.as_mut_ptr(),
                    analysis.len(),
                )
            },
            WrenCoreStatus::Ok as i32,
        );
        assert_eq!(analysis[612], Eip1559ReplacementKind::SpeedUp.code());
        assert_eq!(analysis[613], 1);
        assert_eq!(analysis[614], 1);
        assert_eq!(analysis[615], 0);
        let key = SecretPrivateKey::parse(&TEST_PRIVATE_KEY).unwrap();
        let signature = key.sign_evm_digest(&analysis[64..96]).unwrap();
        let mut raw = vec![0xaa; MAX_EIP1559_REPLACEMENT_SIGNED_LENGTH];
        let mut raw_written = usize::MAX;
        let mut hash = [0xaa; EVM_DIGEST_LENGTH];
        let mut signer = [0xaa; EVM_ADDRESS_LENGTH];
        // SAFETY: Every exact test-owned ABI range is valid, writable where required, and disjoint.
        assert_eq!(
            unsafe {
                wren_eip1559_replacement_finalize(
                    parent_signed.as_ptr(),
                    parent_signed.len(),
                    replacement.as_ptr(),
                    replacement.len(),
                    admission.as_ptr(),
                    admission.len(),
                    Eip1559ReplacementKind::SpeedUp.code(),
                    candidates.as_ptr(),
                    candidates.len(),
                    analysis[96..128].as_ptr(),
                    32,
                    signature.as_bytes().as_ptr(),
                    signature.as_bytes().len(),
                    raw.as_mut_ptr(),
                    raw.len(),
                    &raw mut raw_written,
                    hash.as_mut_ptr(),
                    hash.len(),
                    signer.as_mut_ptr(),
                    signer.len(),
                )
            },
            WrenCoreStatus::Ok as i32,
        );
        assert!((1..raw.len()).contains(&raw_written));
        assert_eq!(raw[0], 2);
        assert!(raw[raw_written..].iter().all(|byte| *byte == 0));
        assert_eq!(signer, TEST_PRIVATE_KEY_ADDRESS);
        assert!(hash.iter().any(|byte| *byte != 0));

        let mut rejected = [0xaa; EIP1559_REPLACEMENT_ANALYSIS_LENGTH];
        // SAFETY: The output is valid and disjoint. An invalid kind must zero it before return.
        assert_eq!(
            unsafe {
                wren_eip1559_replacement_analyze(
                    parent_signed.as_ptr(),
                    parent_signed.len(),
                    replacement.as_ptr(),
                    replacement.len(),
                    admission.as_ptr(),
                    admission.len(),
                    9,
                    candidates.as_ptr(),
                    candidates.len(),
                    rejected.as_mut_ptr(),
                    rejected.len(),
                )
            },
            WrenCoreStatus::Eip1559ReplacementInvalidKind as i32,
        );
        assert!(rejected.iter().all(|byte| *byte == 0));
    }

    #[test]
    fn native_transfer_failures_clear_all_valid_outputs_and_length() {
        let unsigned = hex_bytes(
            "02f001078459682f008506fc23ac008252089411111111111111111111111111111111111111118801b69b4ba574920080c0",
        );
        let signature = hex_bytes(
            "b80911fd313de07a6f7cf6685987bbeb6030e41a9d27f127957b02b286914d154d082d0b35b3d1a2cfa014aab075e55ec614b7c74088973c1b0daf92279cff3f00",
        );
        let expected_signed_length = 118;
        let mut raw = vec![0xaa; expected_signed_length - 1];
        let mut raw_written = usize::MAX;
        let mut hash = [0xaa; EVM_DIGEST_LENGTH];
        let mut signer = [0xaa; EVM_ADDRESS_LENGTH];

        // SAFETY: Every range is valid and disjoint; raw output is deliberately too small.
        assert_eq!(
            unsafe {
                wren_native_transfer_finalize(
                    unsigned.as_ptr(),
                    unsigned.len(),
                    signature.as_ptr(),
                    signature.len(),
                    raw.as_mut_ptr(),
                    raw.len(),
                    &raw mut raw_written,
                    hash.as_mut_ptr(),
                    hash.len(),
                    signer.as_mut_ptr(),
                    signer.len(),
                )
            },
            WrenCoreStatus::BufferTooSmall as i32
        );
        assert_eq!(raw_written, 0);
        assert!(raw.iter().all(|byte| *byte == 0));
        assert!(hash.iter().all(|byte| *byte == 0));
        assert!(signer.iter().all(|byte| *byte == 0));

        let oversized = [0_u8; MAX_NATIVE_TRANSFER_UNSIGNED_LENGTH + 1];
        let mut analysis = [0xaa; NATIVE_TRANSFER_ANALYSIS_LENGTH];
        // SAFETY: The oversized public input and exact disjoint output are valid allocations.
        assert_eq!(
            unsafe {
                wren_native_transfer_analyze(
                    oversized.as_ptr(),
                    oversized.len(),
                    analysis.as_mut_ptr(),
                    analysis.len(),
                )
            },
            WrenCoreStatus::NativeTransferInputTooLong as i32
        );
        assert!(analysis.iter().all(|byte| *byte == 0));
    }

    #[test]
    fn maximum_native_transfer_profile_fits_the_shared_1024_byte_wire_cap() {
        let unsigned = maximum_profile_unsigned_transfer();
        assert!(unsigned.len() <= MAX_NATIVE_TRANSFER_UNSIGNED_LENGTH);
        let digest = *analyze_native_transfer(&unsigned).unwrap().digest();
        let signature = private_key_signature(&digest);
        let mut raw = [0xaa; MAX_NATIVE_TRANSFER_SIGNED_LENGTH];
        let mut raw_written = usize::MAX;
        let mut hash = [0xaa; EVM_DIGEST_LENGTH];
        let mut signer = [0xaa; EVM_ADDRESS_LENGTH];

        // SAFETY: Every test-owned range is valid, correctly sized, aligned, and disjoint.
        assert_eq!(
            unsafe {
                wren_native_transfer_finalize(
                    unsigned.as_ptr(),
                    unsigned.len(),
                    signature.as_ptr(),
                    signature.len(),
                    raw.as_mut_ptr(),
                    raw.len(),
                    &raw mut raw_written,
                    hash.as_mut_ptr(),
                    hash.len(),
                    signer.as_mut_ptr(),
                    signer.len(),
                )
            },
            WrenCoreStatus::Ok as i32
        );
        assert_eq!(raw_written, 186);
        assert!(raw_written <= MAX_NATIVE_TRANSFER_SIGNED_LENGTH);
        assert!(raw[raw_written..].iter().all(|byte| *byte == 0));
        assert_eq!(signer, TEST_PRIVATE_KEY_ADDRESS);
    }

    #[test]
    fn native_transfer_rejects_overlap_before_forming_references() {
        let unsigned = hex_bytes(
            "02f001078459682f008506fc23ac008252089411111111111111111111111111111111111111118801b69b4ba574920080c0",
        );
        let mut overlap = vec![0xaa; unsigned.len() + NATIVE_TRANSFER_ANALYSIS_LENGTH];
        overlap[..unsigned.len()].copy_from_slice(&unsigned);
        // SAFETY: Both declared ranges are allocated but deliberately overlap by one byte.
        assert_eq!(
            unsafe {
                wren_native_transfer_analyze(
                    overlap.as_ptr(),
                    unsigned.len(),
                    overlap.as_mut_ptr().add(unsigned.len() - 1),
                    NATIVE_TRANSFER_ANALYSIS_LENGTH,
                )
            },
            WrenCoreStatus::InvalidArgument as i32
        );
        assert!(
            overlap[unsigned.len() - 1..unsigned.len() - 1 + NATIVE_TRANSFER_ANALYSIS_LENGTH]
                .iter()
                .all(|byte| *byte == 0)
        );

        let signature = hex_bytes(
            "b80911fd313de07a6f7cf6685987bbeb6030e41a9d27f127957b02b286914d154d082d0b35b3d1a2cfa014aab075e55ec614b7c74088973c1b0daf92279cff3f00",
        );
        let mut raw_and_hash = [0xaa; MAX_NATIVE_TRANSFER_SIGNED_LENGTH];
        let mut raw_written = usize::MAX;
        let mut signer = [0xaa; EVM_ADDRESS_LENGTH];
        // SAFETY: Every declared range is allocated, but the hash deliberately aliases raw output.
        assert_eq!(
            unsafe {
                wren_native_transfer_finalize(
                    unsigned.as_ptr(),
                    unsigned.len(),
                    signature.as_ptr(),
                    signature.len(),
                    raw_and_hash.as_mut_ptr(),
                    raw_and_hash.len(),
                    &raw mut raw_written,
                    raw_and_hash.as_mut_ptr().add(16),
                    EVM_DIGEST_LENGTH,
                    signer.as_mut_ptr(),
                    signer.len(),
                )
            },
            WrenCoreStatus::InvalidArgument as i32
        );
        assert_eq!(raw_written, 0);
        assert!(raw_and_hash.iter().all(|byte| *byte == 0));
        assert!(signer.iter().all(|byte| *byte == 0));
    }

    #[test]
    fn contract_call_rejects_overlap_before_forming_references() {
        let unsigned = hex_bytes(
            "02f001078459682f008506fc23ac008252089411111111111111111111111111111111111111118801b69b4ba574920080c0",
        );
        let target_code = [0x60, 0x00];
        let mut overlap = vec![0xaa; unsigned.len() + CONTRACT_CALL_ANALYSIS_LENGTH];
        overlap[..unsigned.len()].copy_from_slice(&unsigned);

        // SAFETY: Every declared range is allocated, but analysis deliberately overlaps unsigned.
        assert_eq!(
            unsafe {
                wren_contract_call_analyze(
                    overlap.as_ptr(),
                    unsigned.len(),
                    ptr::null(),
                    0,
                    target_code.as_ptr(),
                    target_code.len(),
                    overlap.as_mut_ptr().add(unsigned.len() - 1),
                    CONTRACT_CALL_ANALYSIS_LENGTH,
                )
            },
            WrenCoreStatus::InvalidArgument as i32
        );
        assert!(
            overlap[unsigned.len() - 1..unsigned.len() - 1 + CONTRACT_CALL_ANALYSIS_LENGTH]
                .iter()
                .all(|byte| *byte == 0)
        );
    }

    #[test]
    fn address_recovery_matches_the_known_signer_and_never_trusts_an_altered_digest() {
        let digest = [7_u8; EVM_DIGEST_LENGTH];
        let signature = private_key_signature(&digest);
        let mut address = [0xaa; EVM_ADDRESS_LENGTH];
        assert_eq!(
            recover_address(&digest, &signature, &mut address),
            WrenCoreStatus::Ok as i32
        );
        assert_eq!(address, TEST_PRIVATE_KEY_ADDRESS);

        let mut altered_digest = digest;
        altered_digest[0] ^= 1;
        address.fill(0xaa);
        let status = recover_address(&altered_digest, &signature, &mut address);
        assert!(
            status == WrenCoreStatus::InvalidSignature as i32
                || address != TEST_PRIVATE_KEY_ADDRESS
        );
        if status != WrenCoreStatus::Ok as i32 {
            assert!(address.iter().all(|byte| *byte == 0));
        }
    }

    #[test]
    fn address_recovery_rejects_noncanonical_signatures_and_clears_valid_output() {
        let digest = [7_u8; EVM_DIGEST_LENGTH];
        let signature = private_key_signature(&digest);
        let mut address = [0xaa; EVM_ADDRESS_LENGTH];
        let mut invalid_parity = signature;
        invalid_parity[64] = 2;
        assert_eq!(
            recover_address(&digest, &invalid_parity, &mut address),
            WrenCoreStatus::InvalidSignature as i32
        );
        assert!(address.iter().all(|byte| *byte == 0));

        let mut high_s = signature;
        let high_scalar = secp256k1_high_s(&high_s[32..64]);
        high_s[32..64].copy_from_slice(&high_scalar);
        address.fill(0xaa);
        assert_eq!(
            recover_address(&digest, &high_s, &mut address),
            WrenCoreStatus::InvalidSignature as i32
        );
        assert!(address.iter().all(|byte| *byte == 0));
    }

    #[test]
    fn address_recovery_rejects_bad_ranges_without_forming_aliases() {
        let digest = [7_u8; EVM_DIGEST_LENGTH];
        let signature = private_key_signature(&digest);
        let mut address = [0xaa; EVM_ADDRESS_LENGTH];
        // SAFETY: The input is valid but the address output size intentionally is not exact.
        assert_eq!(
            unsafe {
                wren_evm_recover_address(
                    digest.as_ptr(),
                    digest.len(),
                    signature.as_ptr(),
                    signature.len(),
                    address.as_mut_ptr(),
                    address.len() - 1,
                )
            },
            WrenCoreStatus::InvalidArgument as i32
        );
        assert!(address.iter().all(|byte| *byte == 0xaa));

        address.fill(0xaa);
        // SAFETY: The output is exact and valid; the digest length intentionally is not exact.
        assert_eq!(
            unsafe {
                wren_evm_recover_address(
                    digest.as_ptr(),
                    digest.len() - 1,
                    signature.as_ptr(),
                    signature.len(),
                    address.as_mut_ptr(),
                    address.len(),
                )
            },
            WrenCoreStatus::InvalidArgument as i32
        );
        assert!(address.iter().all(|byte| *byte == 0));

        address.fill(0xaa);
        // SAFETY: The output is exact and valid; a non-empty null signature is intentionally bad.
        assert_eq!(
            unsafe {
                wren_evm_recover_address(
                    digest.as_ptr(),
                    digest.len(),
                    ptr::null(),
                    EVM_SIGNATURE_LENGTH,
                    address.as_mut_ptr(),
                    address.len(),
                )
            },
            WrenCoreStatus::InvalidArgument as i32
        );
        assert!(address.iter().all(|byte| *byte == 0));

        let mut overlap = [0xaa; EVM_SIGNATURE_LENGTH + EVM_ADDRESS_LENGTH];
        overlap[..EVM_SIGNATURE_LENGTH].copy_from_slice(&signature);
        // SAFETY: The backing allocation is valid but signature and output deliberately overlap.
        assert_eq!(
            unsafe {
                wren_evm_recover_address(
                    digest.as_ptr(),
                    digest.len(),
                    overlap.as_ptr(),
                    EVM_SIGNATURE_LENGTH,
                    overlap.as_mut_ptr().add(EVM_SIGNATURE_LENGTH - 1),
                    EVM_ADDRESS_LENGTH,
                )
            },
            WrenCoreStatus::InvalidArgument as i32
        );
        assert!(
            overlap[EVM_SIGNATURE_LENGTH - 1..EVM_SIGNATURE_LENGTH - 1 + EVM_ADDRESS_LENGTH]
                .iter()
                .all(|byte| *byte == 0)
        );
    }

    #[test]
    fn packed_jni_recovery_result_preserves_status_and_length() {
        let packed = pack_jni_status_and_length(WrenCoreStatus::Panic as i32, 256);
        assert_eq!(packed >> 32, i64::from(WrenCoreStatus::Panic as i32));
        assert_eq!(packed & i64::from(u32::MAX), 256);
    }

    #[test]
    fn envelope_framing_round_trips_and_tampering_fails_closed() {
        let mut generated_vault_id = [0xaa; VAULT_ID_LENGTH];
        // SAFETY: The test owns the exact writable output buffer.
        assert_eq!(
            unsafe {
                wren_vault_generate_vault_id(
                    generated_vault_id.as_mut_ptr(),
                    generated_vault_id.len(),
                )
            },
            WrenCoreStatus::Ok as i32
        );

        let vault_id = [1_u8; VAULT_ID_LENGTH];
        let nonce = [2_u8; VAULT_NONCE_LENGTH];
        let mut aad = [0xaa; VAULT_AAD_LENGTH];
        // SAFETY: The test owns all buffers and their ranges are disjoint.
        assert_eq!(
            unsafe {
                wren_vault_build_envelope_header(
                    vault_id.as_ptr(),
                    vault_id.len(),
                    nonce.as_ptr(),
                    nonce.len(),
                    aad.as_mut_ptr(),
                    aad.len(),
                )
            },
            WrenCoreStatus::Ok as i32
        );
        assert_eq!(&aad[..8], b"WRENVLT\0");
        assert_eq!(&aad[12..28], &vault_id);
        assert_eq!(&aad[28..40], &nonce);

        let ciphertext = [7_u8; VAULT_CIPHERTEXT_LENGTH];
        let tag = [8_u8; VAULT_TAG_LENGTH];
        let mut envelope = [0xaa; VAULT_ENVELOPE_LENGTH];
        // SAFETY: The test owns all buffers and their ranges are disjoint.
        assert_eq!(
            unsafe {
                wren_vault_join_envelope(
                    aad.as_ptr(),
                    aad.len(),
                    ciphertext.as_ptr(),
                    ciphertext.len(),
                    tag.as_ptr(),
                    tag.len(),
                    envelope.as_mut_ptr(),
                    envelope.len(),
                )
            },
            WrenCoreStatus::Ok as i32
        );

        let mut parsed_aad = [0xaa; VAULT_AAD_LENGTH];
        let mut parsed_ciphertext = [0xaa; VAULT_CIPHERTEXT_LENGTH];
        let mut parsed_tag = [0xaa; VAULT_TAG_LENGTH];
        // SAFETY: The test owns all buffers and their ranges are pairwise disjoint.
        assert_eq!(
            unsafe {
                wren_vault_parse_envelope(
                    envelope.as_ptr(),
                    envelope.len(),
                    parsed_aad.as_mut_ptr(),
                    parsed_aad.len(),
                    parsed_ciphertext.as_mut_ptr(),
                    parsed_ciphertext.len(),
                    parsed_tag.as_mut_ptr(),
                    parsed_tag.len(),
                )
            },
            WrenCoreStatus::Ok as i32
        );
        assert_eq!(parsed_aad, aad);
        assert_eq!(parsed_ciphertext, ciphertext);
        assert_eq!(parsed_tag, tag);

        envelope[0] ^= 1;
        parsed_aad.fill(0xaa);
        parsed_ciphertext.fill(0xaa);
        parsed_tag.fill(0xaa);
        // SAFETY: The test owns all buffers and their ranges are pairwise disjoint.
        assert_eq!(
            unsafe {
                wren_vault_parse_envelope(
                    envelope.as_ptr(),
                    envelope.len(),
                    parsed_aad.as_mut_ptr(),
                    parsed_aad.len(),
                    parsed_ciphertext.as_mut_ptr(),
                    parsed_ciphertext.len(),
                    parsed_tag.as_mut_ptr(),
                    parsed_tag.len(),
                )
            },
            WrenCoreStatus::InvalidVaultEnvelope as i32
        );
        assert!(parsed_aad.iter().all(|byte| *byte == 0));
        assert!(parsed_ciphertext.iter().all(|byte| *byte == 0));
        assert!(parsed_tag.iter().all(|byte| *byte == 0));
    }

    #[test]
    fn mnemonic_import_clears_input_and_failure_clears_output() {
        let mut phrase = TEST_MNEMONIC.as_bytes().to_vec();
        let mut plaintext = [0xaa; VAULT_PLAINTEXT_LENGTH];
        // SAFETY: The test owns two valid, disjoint mutable buffers.
        let status = unsafe {
            wren_vault_encode_mnemonic(
                phrase.as_mut_ptr(),
                phrase.len(),
                plaintext.as_mut_ptr(),
                plaintext.len(),
            )
        };
        assert_eq!(status, WrenCoreStatus::Ok as i32);
        assert!(phrase.iter().all(|byte| *byte == 0));
        assert_eq!(&plaintext[..4], b"WSEC");

        let mut invalid_phrase = b"not a mnemonic".to_vec();
        let mut failed_output = [0xaa; VAULT_PLAINTEXT_LENGTH];
        // SAFETY: The test owns two valid, disjoint mutable buffers.
        let status = unsafe {
            wren_vault_encode_mnemonic(
                invalid_phrase.as_mut_ptr(),
                invalid_phrase.len(),
                failed_output.as_mut_ptr(),
                failed_output.len(),
            )
        };
        assert_eq!(status, WrenCoreStatus::InvalidMnemonic as i32);
        assert!(invalid_phrase.iter().all(|byte| *byte == 0));
        assert!(failed_output.iter().all(|byte| *byte == 0));
    }

    #[test]
    fn private_key_round_trip_clears_every_plaintext_input() {
        let mut key = TEST_PRIVATE_KEY;
        let mut plaintext = [0xaa; VAULT_PLAINTEXT_LENGTH];
        // SAFETY: The test owns two valid, disjoint mutable buffers.
        assert_eq!(
            unsafe {
                wren_vault_encode_private_key(
                    key.as_mut_ptr(),
                    key.len(),
                    plaintext.as_mut_ptr(),
                    plaintext.len(),
                )
            },
            WrenCoreStatus::Ok as i32
        );
        assert!(key.iter().all(|byte| *byte == 0));

        let mut recovered = [0xaa; PRIVATE_KEY_LENGTH];
        // SAFETY: The test owns two valid, disjoint mutable buffers.
        assert_eq!(
            unsafe {
                wren_vault_export_private_key(
                    plaintext.as_mut_ptr(),
                    plaintext.len(),
                    recovered.as_mut_ptr(),
                    recovered.len(),
                )
            },
            WrenCoreStatus::Ok as i32
        );
        assert!(plaintext.iter().all(|byte| *byte == 0));
        assert_eq!(recovered, TEST_PRIVATE_KEY);
    }

    #[test]
    fn web3_keystore_import_returns_canonical_plaintext_and_clears_both_inputs() {
        let mut keystore = WEB3_KEYSTORE_OFFICIAL.to_vec();
        let mut password = b"testpassword".to_vec();
        let mut plaintext = [0xaa; VAULT_PLAINTEXT_LENGTH];
        let mut address = [0xaa; EVM_ADDRESS_LENGTH];
        // SAFETY: The test owns four valid, writable, pairwise-disjoint buffers.
        assert_eq!(
            unsafe {
                wren_vault_import_web3_keystore_v3(
                    keystore.as_mut_ptr(),
                    keystore.len(),
                    password.as_mut_ptr(),
                    password.len(),
                    plaintext.as_mut_ptr(),
                    plaintext.len(),
                    address.as_mut_ptr(),
                    address.len(),
                )
            },
            WrenCoreStatus::Ok as i32
        );
        assert!(keystore.iter().all(|byte| *byte == 0));
        assert!(password.iter().all(|byte| *byte == 0));
        assert_eq!(
            address,
            hex_bytes("008aeeda4d805471df9b2a5b0f38a0c3bcba786b").as_slice()
        );
        let secret = VaultSecret::decode_after_decryption(&plaintext).unwrap();
        assert_eq!(secret.kind(), wren_core::VaultSecretKind::PrivateKey);
        assert_eq!(
            secret
                .expose_private_key_for_native_recovery()
                .unwrap()
                .as_ref(),
            hex_bytes("7a28b5ba57c53603b0b07b56bba752f7784bf506fa95edc395f5cf6c7514fe9d")
                .as_slice()
        );
    }

    #[test]
    fn web3_keystore_failures_clear_inputs_and_all_valid_outputs() {
        let cases = [
            (
                WEB3_KEYSTORE_OFFICIAL.to_vec(),
                b"wrong-password".to_vec(),
                WrenCoreStatus::Web3KeystoreAuthenticationFailed,
            ),
            (
                WEB3_KEYSTORE_OFFICIAL
                    .windows(b"pbkdf2".len())
                    .position(|window| window == b"pbkdf2")
                    .map(|position| {
                        let mut unsupported = WEB3_KEYSTORE_OFFICIAL.to_vec();
                        unsupported.splice(position..position + 6, b"scrypt".iter().copied());
                        unsupported
                    })
                    .unwrap(),
                b"testpassword".to_vec(),
                WrenCoreStatus::Web3KeystoreUnsupported,
            ),
            (
                b"{}".to_vec(),
                b"testpassword".to_vec(),
                WrenCoreStatus::Web3KeystoreMalformed,
            ),
            (
                vec![b' '; MAX_WEB3_KEYSTORE_LENGTH + 1],
                b"testpassword".to_vec(),
                WrenCoreStatus::Web3KeystoreResourceLimit,
            ),
        ];

        for (mut keystore, mut password, expected) in cases {
            let mut plaintext = [0xaa; VAULT_PLAINTEXT_LENGTH];
            let mut address = [0xaa; EVM_ADDRESS_LENGTH];
            // SAFETY: Each iteration owns four valid, writable, pairwise-disjoint buffers.
            let status = unsafe {
                wren_vault_import_web3_keystore_v3(
                    keystore.as_mut_ptr(),
                    keystore.len(),
                    password.as_mut_ptr(),
                    password.len(),
                    plaintext.as_mut_ptr(),
                    plaintext.len(),
                    address.as_mut_ptr(),
                    address.len(),
                )
            };
            assert_eq!(status, expected as i32);
            assert!(keystore.iter().all(|byte| *byte == 0));
            assert!(password.iter().all(|byte| *byte == 0));
            assert!(plaintext.iter().all(|byte| *byte == 0));
            assert!(address.iter().all(|byte| *byte == 0));
        }
    }

    #[test]
    fn web3_keystore_rejects_overlap_and_still_wipes_inputs_and_outputs() {
        let mut shared = WEB3_KEYSTORE_OFFICIAL.to_vec();
        let mut password = b"testpassword".to_vec();
        let mut address = [0xaa; EVM_ADDRESS_LENGTH];
        let shared_pointer = shared.as_mut_ptr();
        // SAFETY: Every range is allocated and writable, but the keystore deliberately overlaps
        // the plaintext output. The ABI must reject it before forming aliased Rust references.
        let status = unsafe {
            wren_vault_import_web3_keystore_v3(
                shared_pointer,
                shared.len(),
                password.as_mut_ptr(),
                password.len(),
                shared_pointer,
                VAULT_PLAINTEXT_LENGTH,
                address.as_mut_ptr(),
                address.len(),
            )
        };
        assert_eq!(status, WrenCoreStatus::InvalidArgument as i32);
        assert!(shared.iter().all(|byte| *byte == 0));
        assert!(password.iter().all(|byte| *byte == 0));
        assert!(address.iter().all(|byte| *byte == 0));
    }

    #[test]
    fn derivation_signing_and_recovery_clear_plaintext() {
        let path = DEFAULT_EVM_DERIVATION_PATH.as_bytes();
        let mut derive_plaintext = mnemonic_plaintext();
        let mut address = [0xaa; EVM_ADDRESS_LENGTH];
        // SAFETY: The test owns all buffers and their ranges are disjoint.
        assert_eq!(
            unsafe {
                wren_vault_derive_evm_address(
                    derive_plaintext.as_mut_ptr(),
                    derive_plaintext.len(),
                    path.as_ptr(),
                    path.len(),
                    address.as_mut_ptr(),
                    address.len(),
                )
            },
            WrenCoreStatus::Ok as i32
        );
        assert!(derive_plaintext.iter().all(|byte| *byte == 0));
        assert_eq!(address, SELF_TEST_ADDRESS);

        let mut sign_plaintext = mnemonic_plaintext();
        let digest = [7_u8; EVM_DIGEST_LENGTH];
        let mut signature = [0xaa; EVM_SIGNATURE_LENGTH];
        // SAFETY: The test owns all buffers and their ranges are disjoint.
        assert_eq!(
            unsafe {
                wren_vault_sign_evm_digest(
                    sign_plaintext.as_mut_ptr(),
                    sign_plaintext.len(),
                    path.as_ptr(),
                    path.len(),
                    digest.as_ptr(),
                    digest.len(),
                    signature.as_mut_ptr(),
                    signature.len(),
                )
            },
            WrenCoreStatus::Ok as i32
        );
        assert!(sign_plaintext.iter().all(|byte| *byte == 0));
        assert!(signature.iter().any(|byte| *byte != 0));

        let mut recovery_plaintext = mnemonic_plaintext();
        let mut phrase = [0xaa; 256];
        let mut written = usize::MAX;
        // SAFETY: The test owns all buffers and their ranges are disjoint.
        assert_eq!(
            unsafe {
                wren_vault_export_mnemonic(
                    recovery_plaintext.as_mut_ptr(),
                    recovery_plaintext.len(),
                    phrase.as_mut_ptr(),
                    phrase.len(),
                    &raw mut written,
                )
            },
            WrenCoreStatus::Ok as i32
        );
        assert!(recovery_plaintext.iter().all(|byte| *byte == 0));
        assert_eq!(&phrase[..written], TEST_MNEMONIC.as_bytes());
        assert!(phrase[written..].iter().all(|byte| *byte == 0));
    }

    #[test]
    fn rejects_overlap_before_creating_rust_references() {
        let mut shared = [0xaa; VAULT_PLAINTEXT_LENGTH + PRIVATE_KEY_LENGTH];
        shared[..PRIVATE_KEY_LENGTH].copy_from_slice(&TEST_PRIVATE_KEY);
        let pointer = shared.as_mut_ptr();
        // SAFETY: The range is allocated, but deliberately violates the documented no-overlap
        // contract. The function must reject and clear the secret input without forming aliases.
        let status = unsafe {
            wren_vault_encode_private_key(
                pointer,
                PRIVATE_KEY_LENGTH,
                pointer,
                VAULT_PLAINTEXT_LENGTH,
            )
        };
        assert_eq!(status, WrenCoreStatus::InvalidArgument as i32);
        assert!(
            shared[..VAULT_PLAINTEXT_LENGTH]
                .iter()
                .all(|byte| *byte == 0)
        );
    }

    #[test]
    fn wrong_secret_kind_and_small_recovery_buffer_fail_closed() {
        let mut wrong_kind = private_key_plaintext();
        let mut phrase = [0xaa; 256];
        let mut written = usize::MAX;
        // SAFETY: The test owns all buffers and their ranges are disjoint.
        assert_eq!(
            unsafe {
                wren_vault_export_mnemonic(
                    wrong_kind.as_mut_ptr(),
                    wrong_kind.len(),
                    phrase.as_mut_ptr(),
                    phrase.len(),
                    &raw mut written,
                )
            },
            WrenCoreStatus::InvalidSecretKind as i32
        );
        assert!(wrong_kind.iter().all(|byte| *byte == 0));
        assert!(phrase.iter().all(|byte| *byte == 0));
        assert_eq!(written, 0);

        let mut plaintext = mnemonic_plaintext();
        let mut too_small = [0xaa; 8];
        written = usize::MAX;
        // SAFETY: The test owns all buffers and their ranges are disjoint.
        assert_eq!(
            unsafe {
                wren_vault_export_mnemonic(
                    plaintext.as_mut_ptr(),
                    plaintext.len(),
                    too_small.as_mut_ptr(),
                    too_small.len(),
                    &raw mut written,
                )
            },
            WrenCoreStatus::BufferTooSmall as i32
        );
        assert!(plaintext.iter().all(|byte| *byte == 0));
        assert!(too_small.iter().all(|byte| *byte == 0));
        assert_eq!(written, 0);
    }

    #[test]
    fn panic_wrapper_returns_stable_status_and_runs_guards() {
        let mut secret = [0xaa; 32];
        let status = status_code(|| {
            let _guard = WipeOnDrop::new(secret.as_mut_ptr(), secret.len());
            panic!("test-only panic");
        });
        assert_eq!(status, WrenCoreStatus::Panic as i32);
        assert!(secret.iter().all(|byte| *byte == 0));
    }

    #[test]
    fn generation_supports_only_the_documented_word_counts() {
        for count in [12, 24] {
            let mut plaintext = [0xaa; VAULT_PLAINTEXT_LENGTH];
            // SAFETY: The test owns the exact writable output buffer.
            assert_eq!(
                unsafe {
                    wren_vault_generate_mnemonic(count, plaintext.as_mut_ptr(), plaintext.len())
                },
                WrenCoreStatus::Ok as i32
            );
            assert_eq!(&plaintext[..4], b"WSEC");
        }

        let mut plaintext = [0xaa; VAULT_PLAINTEXT_LENGTH];
        // SAFETY: The test owns the exact writable output buffer.
        assert_eq!(
            unsafe { wren_vault_generate_mnemonic(18, plaintext.as_mut_ptr(), plaintext.len()) },
            WrenCoreStatus::InvalidMnemonic as i32
        );
        assert!(plaintext.iter().all(|byte| *byte == 0));
    }

    #[test]
    fn private_key_generation_returns_a_valid_scalar_and_rejects_wrong_sized_outputs() {
        let mut private_key = [0xaa; PRIVATE_KEY_LENGTH];
        // SAFETY: The test owns the exact writable output buffer.
        assert_eq!(
            unsafe { wren_vault_generate_private_key(private_key.as_mut_ptr(), private_key.len()) },
            WrenCoreStatus::Ok as i32
        );
        assert!(SecretPrivateKey::parse(&private_key).is_ok());

        let mut too_small = [0xaa; PRIVATE_KEY_LENGTH - 1];
        // SAFETY: The test owns the writable output buffer; the function
        // rejects its noncanonical length before use.
        assert_eq!(
            unsafe { wren_vault_generate_private_key(too_small.as_mut_ptr(), too_small.len()) },
            WrenCoreStatus::InvalidArgument as i32
        );
        assert!(too_small.iter().all(|byte| *byte == 0xaa));
    }
}
