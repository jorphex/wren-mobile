//! Secret-bearing EVM primitives for Wren Mobile.
//!
//! This crate deliberately does not generically encode transactions, interpret dapp requests,
//! persist secrets, or expose a JavaScript interface. It narrowly validates and finalizes Wren's
//! reviewed EIP-1559 native-transfer and single-contract-call profiles. For every other method,
//! callers must freeze the exact reviewed payload before asking this core to apply a
//! method-specific digest and sign its 32-byte result.

#![forbid(unsafe_code)]

use std::{error::Error, fmt, str::FromStr};

use bip32::{DerivationPath, XPrv};
use bip39::{Language, Mnemonic};
use k256::ecdsa::{RecoveryId, Signature, SigningKey, VerifyingKey};
use sha3::{Digest, Keccak256};
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

mod contract_call;
mod eip1559_replacement;
mod eip712;
mod eip7702_revocation;
mod erc20_transfer;
mod native_transfer;
mod rlp_integer;
mod vault;
mod web3_keystore;

pub use contract_call::{
    CONTRACT_CALL_REVIEW_SCHEMA_VERSION, CONTRACT_CALL_RISK_DELEGATION,
    CONTRACT_CALL_RISK_EMPTY_CALLDATA, CONTRACT_CALL_RISK_NATIVE_VALUE, CONTRACT_CALL_RISK_OPAQUE,
    CONTRACT_CALL_RISK_TESTNET, CONTRACT_CALL_TARGET_CLASS_CONTRACT,
    CONTRACT_CALL_TARGET_CLASS_DELEGATION, ContractCallAdmission, ContractCallAnalysis,
    ContractCallError, FinalizedContractCall, MAX_CONTRACT_CALL_CODE_LENGTH,
    MAX_CONTRACT_CALL_DATA_LENGTH, MAX_CONTRACT_CALL_FEE_PER_GAS, MAX_CONTRACT_CALL_GAS_LIMIT,
    MAX_CONTRACT_CALL_NONCE, MAX_CONTRACT_CALL_SIGNED_LENGTH, MAX_CONTRACT_CALL_UNSIGNED_LENGTH,
    analyze_admitted_contract_call, analyze_contract_call, finalize_admitted_contract_call,
    finalize_contract_call,
};

pub use eip7702_revocation::{
    EIP7702_REVOKE_ANALYSIS_LENGTH, EIP7702_REVOKE_INTRINSIC_GAS,
    EIP7702_REVOKE_REVIEW_SCHEMA_VERSION, Eip7702RevokeAnalysis, Eip7702RevokeError,
    FinalizedEip7702Revoke, MAX_EIP7702_REVOKE_FEE_PER_GAS, MAX_EIP7702_REVOKE_GAS_LIMIT,
    MAX_EIP7702_REVOKE_NONCE, MAX_EIP7702_REVOKE_SIGNED_LENGTH, MAX_EIP7702_REVOKE_UNSIGNED_LENGTH,
    analyze_eip7702_revoke, eip7702_revoke_outer_digest, finalize_eip7702_revoke,
};

pub use eip1559_replacement::{
    EIP1559_REPLACEMENT_CANDIDATE_MAX_COUNT, EIP1559_REPLACEMENT_PROFILE,
    EIP1559_REPLACEMENT_REVIEW_SCHEMA_VERSION, Eip1559ReplacementAdmission,
    Eip1559ReplacementAnalysis, Eip1559ReplacementError, Eip1559ReplacementKind,
    FinalizedEip1559Replacement, MAX_EIP1559_REPLACEMENT_CANDIDATE_SET_LENGTH,
    MAX_EIP1559_REPLACEMENT_DATA_LENGTH, MAX_EIP1559_REPLACEMENT_FEE_PER_GAS,
    MAX_EIP1559_REPLACEMENT_GAS_LIMIT, MAX_EIP1559_REPLACEMENT_NONCE,
    MAX_EIP1559_REPLACEMENT_SIGNED_LENGTH, MAX_EIP1559_REPLACEMENT_UNSIGNED_LENGTH, Type2Unsigned,
    analyze_eip1559_replacement, finalize_eip1559_replacement,
};

pub use erc20_transfer::{
    ERC20_TRANSFER_REVIEW_SCHEMA_VERSION, Erc20TransferAdmission, Erc20TransferAnalysis,
    Erc20TransferError, FinalizedErc20Transfer, MAX_ERC20_TRANSFER_FEE_PER_GAS,
    MAX_ERC20_TRANSFER_GAS_LIMIT, MAX_ERC20_TRANSFER_SIGNED_LENGTH,
    MAX_ERC20_TRANSFER_UNSIGNED_LENGTH, analyze_erc20_transfer, finalize_erc20_transfer,
};

pub use eip712::{
    EIP712_V4_RISK_DOMAIN_CHAIN_MISMATCH, EIP712_V4_RISK_DOMAIN_CHAIN_MISSING,
    EIP712_V4_RISK_NON_PRINTING_CHARACTERS, EIP712_V4_RISK_VERIFYING_CONTRACT_MISSING,
    EIP712_V4_RISK_VERIFYING_CONTRACT_ZERO, Eip712V3Analysis, Eip712V3Error, Eip712V4Analysis,
    Eip712V4Error, MAX_EIP712_V3_CHAIN_ID_LENGTH, MAX_EIP712_V3_PAYLOAD_LENGTH,
    MAX_EIP712_V3_REVIEW_LENGTH, MAX_EIP712_V4_CHAIN_ID_LENGTH, MAX_EIP712_V4_PAYLOAD_LENGTH,
    MAX_EIP712_V4_REVIEW_LENGTH, analyze_eip712_v3, analyze_eip712_v4,
};

pub use native_transfer::{
    FinalizedNativeTransfer, MAX_NATIVE_TRANSFER_FEE_PER_GAS, MAX_NATIVE_TRANSFER_GAS_LIMIT,
    MAX_NATIVE_TRANSFER_UNSIGNED_LENGTH, NativeTransferAnalysis, NativeTransferError,
    analyze_native_transfer, finalize_native_transfer,
};

pub use vault::{
    VAULT_AAD_LENGTH, VAULT_CIPHERTEXT_LENGTH, VAULT_ENVELOPE_LENGTH, VAULT_ID_LENGTH,
    VAULT_NONCE_LENGTH, VAULT_PLAINTEXT_LENGTH, VAULT_TAG_LENGTH, VaultEnvelope,
    VaultEnvelopeHeader, VaultId, VaultSecret, VaultSecretKind,
};

pub use web3_keystore::{
    MAX_WEB3_KEYSTORE_LENGTH, MAX_WEB3_KEYSTORE_PASSWORD_LENGTH,
    MAX_WEB3_KEYSTORE_PBKDF2_ITERATIONS, Web3KeystoreError, Web3KeystoreImport,
    import_web3_keystore_v3,
};

/// Standard first Ethereum account used by Wren Mobile.
pub const DEFAULT_EVM_DERIVATION_PATH: &str = "m/44'/60'/0'/0/0";

/// Hash exact reviewed message bytes using the EIP-191 `personal_sign` envelope.
///
/// Parsing, display encoding, request limits, and approval identity remain caller-owned. This
/// helper deliberately accepts bytes rather than text so the reviewed payload and signed payload
/// cannot diverge through another encoding pass.
#[must_use]
pub fn personal_sign_digest(message: &[u8]) -> [u8; 32] {
    let mut hasher = Keccak256::new();
    hasher.update(b"\x19Ethereum Signed Message:\n");
    hasher.update(message.len().to_string().as_bytes());
    hasher.update(message);
    hasher.finalize().into()
}

/// Public 20-byte EVM account address.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct EvmAddress([u8; 20]);

impl EvmAddress {
    /// Construct a public EVM address from exactly 20 caller-owned bytes.
    #[must_use]
    pub const fn from_bytes(bytes: [u8; 20]) -> Self {
        Self(bytes)
    }

    #[must_use]
    pub const fn as_bytes(&self) -> &[u8; 20] {
        &self.0
    }
}

/// Canonical low-S recoverable ECDSA signature: `r || s || yParity`.
#[derive(Clone, Copy, Eq, PartialEq)]
pub struct EvmSignature([u8; 65]);

impl fmt::Debug for EvmSignature {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("EvmSignature(REDACTED)")
    }
}

impl EvmSignature {
    #[must_use]
    pub const fn as_bytes(&self) -> &[u8; 65] {
        &self.0
    }

    #[must_use]
    pub const fn y_parity(&self) -> u8 {
        self.0[64]
    }
}

/// Recover the EVM address that made a canonical recoverable ECDSA signature.
///
/// The digest must be exactly 32 bytes. The signature must be exactly `r || s || yParity`, where
/// `r` and `s` are valid secp256k1 scalars, `s` is canonical low-S, and `yParity` is zero or one.
/// This intentionally rejects otherwise mathematically valid high-S encodings so one reviewed
/// signature has one accepted wire representation.
///
/// # Errors
///
/// Returns [`CoreError::InvalidDigest`] for a non-32-byte digest and
/// [`CoreError::InvalidSignature`] for malformed, non-canonical, or unrecoverable signatures.
pub fn recover_evm_address(digest: &[u8], signature: &[u8]) -> Result<EvmAddress, CoreError> {
    let digest: &[u8; 32] = digest.try_into().map_err(|_| CoreError::InvalidDigest)?;
    let signature: &[u8; 65] = signature
        .try_into()
        .map_err(|_| CoreError::InvalidSignature)?;
    let recovery_id = RecoveryId::from_byte(signature[64]).ok_or(CoreError::InvalidSignature)?;
    let compact = Signature::try_from(&signature[..64]).map_err(|_| CoreError::InvalidSignature)?;
    if compact.normalize_s() != compact {
        return Err(CoreError::InvalidSignature);
    }
    let verifying_key = VerifyingKey::recover_from_prehash(digest, &compact, recovery_id)
        .map_err(|_| CoreError::InvalidSignature)?;
    Ok(address_from_verifying_key(&verifying_key))
}

/// Error codes are intentionally generic and never include secret input.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CoreError {
    InvalidDerivationPath,
    InvalidDigest,
    InvalidEntropy,
    InvalidMnemonic,
    InvalidPrivateKey,
    InvalidSecretKind,
    InvalidSignature,
    InvalidVaultEnvelope,
    InvalidVaultPlaintext,
    RandomnessUnavailable,
    SigningFailed,
}

impl fmt::Display for CoreError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::InvalidDerivationPath => "invalid derivation path",
            Self::InvalidDigest => "invalid digest",
            Self::InvalidEntropy => "invalid entropy",
            Self::InvalidMnemonic => "invalid mnemonic",
            Self::InvalidPrivateKey => "invalid private key",
            Self::InvalidSecretKind => "invalid secret kind",
            Self::InvalidSignature => "invalid signature",
            Self::InvalidVaultEnvelope => "invalid vault envelope",
            Self::InvalidVaultPlaintext => "invalid vault plaintext",
            Self::RandomnessUnavailable => "secure randomness unavailable",
            Self::SigningFailed => "signing failed",
        })
    }
}

impl Error for CoreError {}

/// An English BIP-39 mnemonic whose parsed word indices are cleared on drop.
#[derive(Zeroize, ZeroizeOnDrop)]
pub struct SecretMnemonic(Mnemonic);

impl fmt::Debug for SecretMnemonic {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("SecretMnemonic(REDACTED)")
    }
}

impl SecretMnemonic {
    /// Parse and checksum-validate a native-owned recovery phrase.
    ///
    /// The caller remains responsible for clearing its input buffer after this call.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::InvalidMnemonic`] when the phrase is not valid English BIP-39.
    pub fn parse(phrase: &str) -> Result<Self, CoreError> {
        Mnemonic::parse_in(Language::English, phrase)
            .map(Self)
            .map_err(|_| CoreError::InvalidMnemonic)
    }

    /// Deterministically construct a mnemonic from 128-256 bits of native-owned entropy.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::InvalidEntropy`] when the entropy length is not BIP-39 compatible.
    pub fn from_entropy(entropy: &[u8]) -> Result<Self, CoreError> {
        Mnemonic::from_entropy_in(Language::English, entropy)
            .map(Self)
            .map_err(|_| CoreError::InvalidEntropy)
    }

    /// Generate a 12- or 24-word mnemonic from the operating system CSPRNG.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::InvalidEntropy`] for an unsupported word count or
    /// [`CoreError::RandomnessUnavailable`] when the operating system CSPRNG fails.
    pub fn generate(word_count: usize) -> Result<Self, CoreError> {
        let entropy_bytes = match word_count {
            12 => 16,
            24 => 32,
            _ => return Err(CoreError::InvalidEntropy),
        };
        let mut entropy = Zeroizing::new([0_u8; 32]);
        getrandom::getrandom(&mut entropy[..entropy_bytes])
            .map_err(|_| CoreError::RandomnessUnavailable)?;
        Self::from_entropy(&entropy[..entropy_bytes])
    }

    /// Produce a temporary zeroizing phrase for a native-owned recovery view.
    #[must_use]
    pub fn expose_for_native_recovery(&self) -> Zeroizing<String> {
        Zeroizing::new(self.0.to_string())
    }

    /// Derive an EVM address at an explicit BIP-32 path.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::InvalidDerivationPath`] when parsing or derivation fails.
    pub fn derive_evm_address(&self, path: &str) -> Result<EvmAddress, CoreError> {
        with_mnemonic_signing_key(&self.0, path, |key| {
            Ok(address_from_verifying_key(key.verifying_key()))
        })
    }

    /// Sign an already-reviewed 32-byte digest with the key at `path`.
    ///
    /// # Errors
    ///
    /// Returns an error for an invalid path, non-32-byte digest, or signing failure.
    pub fn sign_evm_digest(&self, path: &str, digest: &[u8]) -> Result<EvmSignature, CoreError> {
        with_mnemonic_signing_key(&self.0, path, |key| sign_digest(key, digest))
    }
}

/// Imported private-key bytes which are cleared on drop.
#[derive(Zeroize, ZeroizeOnDrop)]
pub struct SecretPrivateKey([u8; 32]);

impl fmt::Debug for SecretPrivateKey {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("SecretPrivateKey(REDACTED)")
    }
}

impl SecretPrivateKey {
    /// Generate a valid secp256k1 private key from the operating system CSPRNG.
    ///
    /// The invalid-scalar retry bound is defensive: uniformly random 256-bit
    /// values are valid secp256k1 scalars with overwhelming probability.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::RandomnessUnavailable`] when the operating system
    /// CSPRNG fails or cannot produce a valid scalar within the fixed retry
    /// bound.
    pub fn generate() -> Result<Self, CoreError> {
        Self::generate_with(|candidate| {
            getrandom::getrandom(candidate).map_err(|_| CoreError::RandomnessUnavailable)
        })
    }

    fn generate_with(
        mut fill: impl FnMut(&mut [u8; 32]) -> Result<(), CoreError>,
    ) -> Result<Self, CoreError> {
        let mut candidate = Zeroizing::new([0_u8; 32]);
        for _ in 0..MAX_PRIVATE_KEY_GENERATION_ATTEMPTS {
            fill(&mut candidate)?;
            if SigningKey::from_slice(candidate.as_ref()).is_ok() {
                return Ok(Self(*candidate));
            }
            candidate.zeroize();
        }
        Err(CoreError::RandomnessUnavailable)
    }

    /// Parse and validate exactly 32 bytes as a secp256k1 scalar.
    ///
    /// The caller remains responsible for clearing its input buffer after this call.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::InvalidPrivateKey`] for wrong length, zero, or an out-of-range scalar.
    pub fn parse(bytes: &[u8]) -> Result<Self, CoreError> {
        if bytes.len() != 32 {
            return Err(CoreError::InvalidPrivateKey);
        }
        let mut value = Zeroizing::new([0_u8; 32]);
        value.copy_from_slice(bytes);
        SigningKey::from_slice(value.as_ref()).map_err(|_| CoreError::InvalidPrivateKey)?;
        Ok(Self(*value))
    }

    /// Produce temporary zeroizing bytes for a native-owned recovery view.
    #[must_use]
    pub fn expose_for_native_recovery(&self) -> Zeroizing<[u8; 32]> {
        let mut exposed = Zeroizing::new([0_u8; 32]);
        exposed.copy_from_slice(&self.0);
        exposed
    }

    /// Derive the EVM address belonging to this key.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::InvalidPrivateKey`] if key reconstruction fails.
    pub fn derive_evm_address(&self) -> Result<EvmAddress, CoreError> {
        let key = SigningKey::from_slice(&self.0).map_err(|_| CoreError::InvalidPrivateKey)?;
        Ok(address_from_verifying_key(key.verifying_key()))
    }

    /// Sign an already-reviewed 32-byte digest.
    ///
    /// # Errors
    ///
    /// Returns an error for an invalid key, non-32-byte digest, or signing failure.
    pub fn sign_evm_digest(&self, digest: &[u8]) -> Result<EvmSignature, CoreError> {
        let key = SigningKey::from_slice(&self.0).map_err(|_| CoreError::InvalidPrivateKey)?;
        sign_digest(&key, digest)
    }
}

const MAX_PRIVATE_KEY_GENERATION_ATTEMPTS: usize = 128;

fn with_mnemonic_signing_key<T>(
    mnemonic: &Mnemonic,
    path: &str,
    operation: impl FnOnce(&SigningKey) -> Result<T, CoreError>,
) -> Result<T, CoreError> {
    let derivation_path =
        DerivationPath::from_str(path).map_err(|_| CoreError::InvalidDerivationPath)?;
    let seed = Zeroizing::new(mnemonic.to_seed_normalized(""));
    let extended_key = XPrv::derive_from_path(seed.as_ref(), &derivation_path)
        .map_err(|_| CoreError::InvalidDerivationPath)?;
    operation(extended_key.private_key())
}

fn address_from_verifying_key(key: &VerifyingKey) -> EvmAddress {
    let encoded = key.to_sec1_point(false);
    let hash = Keccak256::digest(&encoded.as_bytes()[1..]);
    let mut address = [0_u8; 20];
    address.copy_from_slice(&hash[12..]);
    EvmAddress(address)
}

fn sign_digest(key: &SigningKey, digest: &[u8]) -> Result<EvmSignature, CoreError> {
    let digest: &[u8; 32] = digest.try_into().map_err(|_| CoreError::InvalidDigest)?;
    let (signature, recovery_id): (Signature, RecoveryId) = key.sign_prehash_recoverable(digest);
    let mut bytes = [0_u8; 65];
    bytes[..64].copy_from_slice(&signature.to_bytes());
    bytes[64] = recovery_id.to_byte();
    Ok(EvmSignature(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEST_MNEMONIC: &str = "test test test test test test test test test test test junk";
    const TEST_PRIVATE_KEY: [u8; 32] = [
        0xac, 0x09, 0x74, 0xbe, 0xc3, 0x9a, 0x17, 0xe3, 0x6b, 0xa4, 0xa6, 0xb4, 0xd2, 0x38, 0xff,
        0x94, 0x4b, 0xac, 0xb4, 0x78, 0xcb, 0xed, 0x5e, 0xfc, 0xae, 0x78, 0x4d, 0x7b, 0xf4, 0xf2,
        0xff, 0x80,
    ];
    const TEST_ADDRESS: [u8; 20] = [
        0xf3, 0x9f, 0xd6, 0xe5, 0x1a, 0xad, 0x88, 0xf6, 0xf4, 0xce, 0x6a, 0xb8, 0x82, 0x72, 0x79,
        0xcf, 0xff, 0xb9, 0x22, 0x66,
    ];
    const TEST_SIGNATURE: [u8; 65] = [
        0x54, 0xb6, 0xb5, 0x3d, 0x42, 0xc2, 0x82, 0xb8, 0x4d, 0x37, 0x5f, 0xcf, 0x4f, 0xe1, 0x39,
        0xd9, 0x4b, 0xcd, 0x92, 0x11, 0x12, 0x3a, 0xea, 0x09, 0xe0, 0x8c, 0x45, 0x6a, 0xa3, 0x8a,
        0x88, 0x4e, 0x06, 0x27, 0x46, 0xe7, 0x77, 0x27, 0x05, 0xc1, 0xf9, 0xbd, 0xdc, 0x1e, 0x77,
        0x50, 0x76, 0x6c, 0x03, 0x0e, 0x24, 0xbd, 0xb9, 0x76, 0xe6, 0x61, 0x55, 0x82, 0xdf, 0x17,
        0xf1, 0x57, 0x52, 0x4a, 0x01,
    ];
    const SECP256K1_ORDER: [u8; 32] = [
        0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
        0xfe, 0xba, 0xae, 0xdc, 0xe6, 0xaf, 0x48, 0xa0, 0x3b, 0xbf, 0xd2, 0x5e, 0x8c, 0xd0, 0x36,
        0x41, 0x41,
    ];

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

    #[test]
    fn hashes_exact_personal_sign_bytes_with_eip_191() {
        assert_eq!(
            personal_sign_digest(b""),
            [
                0x5f, 0x35, 0xdc, 0xe9, 0x8b, 0xa4, 0xfb, 0xa2, 0x55, 0x30, 0xa0, 0x26, 0xed, 0x80,
                0xb2, 0xce, 0xcd, 0xaa, 0x31, 0x09, 0x1b, 0xa4, 0x95, 0x8b, 0x99, 0xb5, 0x2e, 0xa1,
                0xd0, 0x68, 0xad, 0xad,
            ]
        );
        assert_eq!(
            personal_sign_digest(b"hello"),
            [
                0x50, 0xb2, 0xc4, 0x3f, 0xd3, 0x91, 0x06, 0xba, 0xfb, 0xba, 0x0d, 0xa3, 0x4f, 0xc4,
                0x30, 0xe1, 0xf9, 0x1e, 0x3c, 0x96, 0xea, 0x2a, 0xce, 0xe2, 0xbc, 0x34, 0x11, 0x9f,
                0x92, 0xb3, 0x77, 0x50,
            ]
        );
        assert_eq!(
            personal_sign_digest(&[0xab; 32]),
            [
                0xe2, 0xff, 0x0e, 0x36, 0xe6, 0x96, 0x83, 0xe8, 0xcb, 0xb0, 0x15, 0x9e, 0x90, 0xe7,
                0xd3, 0x19, 0xe7, 0x43, 0xe2, 0x2b, 0x0a, 0x37, 0xc1, 0x75, 0x66, 0xb6, 0x25, 0xeb,
                0x25, 0x10, 0x2f, 0xed,
            ]
        );
    }

    #[test]
    fn derives_the_same_account_from_mnemonic_and_private_key() {
        let mnemonic = SecretMnemonic::parse(TEST_MNEMONIC).unwrap();
        let private_key = SecretPrivateKey::parse(&TEST_PRIVATE_KEY).unwrap();

        assert_eq!(
            mnemonic
                .derive_evm_address(DEFAULT_EVM_DERIVATION_PATH)
                .unwrap()
                .as_bytes(),
            &TEST_ADDRESS
        );
        assert_eq!(
            private_key.derive_evm_address().unwrap().as_bytes(),
            &TEST_ADDRESS
        );
    }

    #[test]
    fn creates_standard_mnemonics_from_known_entropy() {
        let mnemonic = SecretMnemonic::from_entropy(&[0_u8; 16]).unwrap();
        let phrase = mnemonic.expose_for_native_recovery();
        assert_eq!(
            phrase.as_str(),
            "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
        );
        assert_eq!(
            mnemonic
                .derive_evm_address(DEFAULT_EVM_DERIVATION_PATH)
                .unwrap()
                .as_bytes(),
            &[
                0x98, 0x58, 0xef, 0xfd, 0x23, 0x2b, 0x40, 0x33, 0xe4, 0x7d, 0x90, 0x00, 0x3d, 0x41,
                0xec, 0x34, 0xec, 0xae, 0xda, 0x94,
            ]
        );
    }

    #[test]
    fn rejects_invalid_secret_material_and_digest_lengths() {
        assert_eq!(
            SecretMnemonic::parse("not a mnemonic").unwrap_err(),
            CoreError::InvalidMnemonic
        );
        assert_eq!(
            SecretPrivateKey::parse(&[0_u8; 32]).unwrap_err(),
            CoreError::InvalidPrivateKey
        );
        let private_key = SecretPrivateKey::parse(&TEST_PRIVATE_KEY).unwrap();
        assert_eq!(
            private_key.sign_evm_digest(&[0_u8; 31]).unwrap_err(),
            CoreError::InvalidDigest
        );
    }

    #[test]
    fn generates_only_valid_private_keys_and_bounds_invalid_randomness() {
        let generated = SecretPrivateKey::generate().unwrap();
        assert!(generated.derive_evm_address().is_ok());

        let mut attempts = 0;
        let generated_after_retry = SecretPrivateKey::generate_with(|candidate| {
            attempts += 1;
            if attempts == 1 {
                candidate.fill(0);
            } else {
                candidate.copy_from_slice(&TEST_PRIVATE_KEY);
            }
            Ok(())
        })
        .unwrap();
        assert_eq!(attempts, 2);
        assert_eq!(
            generated_after_retry
                .derive_evm_address()
                .unwrap()
                .as_bytes(),
            &TEST_ADDRESS
        );

        let mut invalid_attempts = 0;
        assert_eq!(
            SecretPrivateKey::generate_with(|candidate| {
                invalid_attempts += 1;
                candidate.fill(0);
                Ok(())
            })
            .unwrap_err(),
            CoreError::RandomnessUnavailable
        );
        assert_eq!(invalid_attempts, MAX_PRIVATE_KEY_GENERATION_ATTEMPTS);
    }

    #[test]
    fn signs_deterministically_and_recovers_the_selected_account() {
        let private_key = SecretPrivateKey::parse(&TEST_PRIVATE_KEY).unwrap();
        let digest = Keccak256::digest(b"wren-mobile-known-answer");
        let signature = private_key.sign_evm_digest(&digest).unwrap();
        let compact = Signature::try_from(&signature.as_bytes()[..64]).unwrap();
        let recovery_id = RecoveryId::from_byte(signature.y_parity()).unwrap();
        let recovered = VerifyingKey::recover_from_prehash(&digest, &compact, recovery_id).unwrap();

        assert_eq!(signature.as_bytes(), &TEST_SIGNATURE);
        assert_eq!(compact.normalize_s(), compact);
        assert_eq!(
            address_from_verifying_key(&recovered).as_bytes(),
            &TEST_ADDRESS
        );
        assert_eq!(signature, private_key.sign_evm_digest(&digest).unwrap());
    }

    #[test]
    fn recovers_only_canonical_signatures_from_the_exact_digest() {
        let digest = Keccak256::digest(b"wren-mobile-known-answer");
        assert_eq!(
            recover_evm_address(&digest, &TEST_SIGNATURE)
                .unwrap()
                .as_bytes(),
            &TEST_ADDRESS
        );

        let mut altered_digest = digest;
        altered_digest[0] ^= 1;
        assert_ne!(
            recover_evm_address(&altered_digest, &TEST_SIGNATURE),
            Ok(EvmAddress(TEST_ADDRESS))
        );

        let mut invalid_parity = TEST_SIGNATURE;
        invalid_parity[64] = 2;
        assert_eq!(
            recover_evm_address(&digest, &invalid_parity).unwrap_err(),
            CoreError::InvalidSignature
        );

        let compact = Signature::try_from(&TEST_SIGNATURE[..64]).unwrap();
        let mut high_s = TEST_SIGNATURE;
        high_s[32..64].copy_from_slice(&secp256k1_high_s(&compact.to_bytes()[32..]));
        assert_eq!(
            recover_evm_address(&digest, &high_s).unwrap_err(),
            CoreError::InvalidSignature
        );

        let mut malformed = TEST_SIGNATURE;
        malformed[..32].fill(0);
        assert_eq!(
            recover_evm_address(&digest, &malformed).unwrap_err(),
            CoreError::InvalidSignature
        );
        assert_eq!(
            recover_evm_address(&digest[..31], &TEST_SIGNATURE).unwrap_err(),
            CoreError::InvalidDigest
        );
    }

    #[test]
    fn secret_types_are_zeroized_on_drop() {
        fn assert_zeroize_on_drop<T: ZeroizeOnDrop>() {}
        assert_zeroize_on_drop::<SecretMnemonic>();
        assert_zeroize_on_drop::<SecretPrivateKey>();
        assert_zeroize_on_drop::<VaultSecret>();
        assert_zeroize_on_drop::<SigningKey>();
    }
}
