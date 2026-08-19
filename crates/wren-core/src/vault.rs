//! Canonical encrypted-vault framing.
//!
//! Platform code owns AES-256-GCM and its device-bound key. This module owns the fixed-size secret
//! plaintext, authenticated header, and ciphertext envelope so iOS and Android cannot drift.

use std::fmt;

use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use super::{CoreError, SecretMnemonic, SecretPrivateKey};

pub const VAULT_PLAINTEXT_LENGTH: usize = 64;
pub const VAULT_AAD_LENGTH: usize = 44;
pub const VAULT_CIPHERTEXT_LENGTH: usize = VAULT_PLAINTEXT_LENGTH;
pub const VAULT_TAG_LENGTH: usize = 16;
pub const VAULT_NONCE_LENGTH: usize = 12;
pub const VAULT_ENVELOPE_LENGTH: usize =
    VAULT_AAD_LENGTH + VAULT_CIPHERTEXT_LENGTH + VAULT_TAG_LENGTH;

pub const VAULT_ID_LENGTH: usize = 16;
const ENVELOPE_MAGIC: &[u8; 8] = b"WRENVLT\0";
const ENVELOPE_VERSION: u16 = 1;
const ALGORITHM_AES_256_GCM: u8 = 1;
const PLAINTEXT_MAGIC: &[u8; 4] = b"WSEC";
const PLAINTEXT_VERSION: u8 = 1;
const PLAINTEXT_HEADER_LENGTH: usize = 8;
const MAX_SECRET_LENGTH: usize = 32;
const VAULT_CIPHERTEXT_LENGTH_U32: u32 = 64;

const ENVELOPE_VERSION_RANGE: std::ops::Range<usize> = 8..10;
const ENVELOPE_ALGORITHM_INDEX: usize = 10;
const ENVELOPE_RESERVED_INDEX: usize = 11;
const ENVELOPE_VAULT_ID_RANGE: std::ops::Range<usize> = 12..28;
const ENVELOPE_NONCE_RANGE: std::ops::Range<usize> = 28..40;
const ENVELOPE_CIPHERTEXT_LENGTH_RANGE: std::ops::Range<usize> = 40..44;

/// Public random identifier used to bind an envelope to its platform key alias.
#[derive(Clone, Copy, Eq, PartialEq)]
pub struct VaultId([u8; VAULT_ID_LENGTH]);

impl VaultId {
    /// Generate an identifier from the operating system CSPRNG.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::RandomnessUnavailable`] when the CSPRNG fails.
    pub fn generate() -> Result<Self, CoreError> {
        let mut bytes = [0_u8; VAULT_ID_LENGTH];
        getrandom::getrandom(&mut bytes).map_err(|_| CoreError::RandomnessUnavailable)?;
        Ok(Self(bytes))
    }

    #[must_use]
    pub const fn from_bytes(bytes: [u8; VAULT_ID_LENGTH]) -> Self {
        Self(bytes)
    }

    #[must_use]
    pub const fn as_bytes(&self) -> &[u8; VAULT_ID_LENGTH] {
        &self.0
    }
}

impl fmt::Debug for VaultId {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("VaultId(REDACTED)")
    }
}

/// Secret type stored inside the encrypted fixed-size plaintext.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum VaultSecretKind {
    Mnemonic,
    PrivateKey,
}

/// Parsed wallet material that is cleared on drop.
#[derive(Zeroize, ZeroizeOnDrop)]
pub enum VaultSecret {
    Mnemonic(SecretMnemonic),
    PrivateKey(SecretPrivateKey),
}

impl fmt::Debug for VaultSecret {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("VaultSecret(REDACTED)")
    }
}

impl VaultSecret {
    #[must_use]
    pub const fn from_mnemonic(mnemonic: SecretMnemonic) -> Self {
        Self::Mnemonic(mnemonic)
    }

    #[must_use]
    pub const fn from_private_key(private_key: SecretPrivateKey) -> Self {
        Self::PrivateKey(private_key)
    }

    #[must_use]
    pub const fn kind(&self) -> VaultSecretKind {
        match self {
            Self::Mnemonic(_) => VaultSecretKind::Mnemonic,
            Self::PrivateKey(_) => VaultSecretKind::PrivateKey,
        }
    }

    /// Encode wallet material into a fixed-size, canonical buffer for immediate native encryption.
    ///
    /// The returned buffer clears itself on drop. Its fixed size prevents the envelope length from
    /// revealing whether it contains 12-word entropy, 24-word entropy, or a private key.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::InvalidVaultPlaintext`] if an internal mnemonic representation exceeds
    /// the format's 32-byte material limit.
    pub fn encode_for_encryption(
        &self,
    ) -> Result<Zeroizing<[u8; VAULT_PLAINTEXT_LENGTH]>, CoreError> {
        let mut encoded = Zeroizing::new([0_u8; VAULT_PLAINTEXT_LENGTH]);
        encoded[..PLAINTEXT_MAGIC.len()].copy_from_slice(PLAINTEXT_MAGIC);
        encoded[4] = PLAINTEXT_VERSION;

        match self {
            Self::Mnemonic(mnemonic) => {
                encoded[5] = 1;
                let material = Zeroizing::new(mnemonic.0.to_entropy());
                encoded[6] =
                    u8::try_from(material.len()).map_err(|_| CoreError::InvalidVaultPlaintext)?;
                if material.len() > MAX_SECRET_LENGTH {
                    return Err(CoreError::InvalidVaultPlaintext);
                }
                encoded[PLAINTEXT_HEADER_LENGTH..PLAINTEXT_HEADER_LENGTH + material.len()]
                    .copy_from_slice(&material);
            }
            Self::PrivateKey(private_key) => {
                encoded[5] = 2;
                encoded[6] = 32;
                encoded[PLAINTEXT_HEADER_LENGTH..PLAINTEXT_HEADER_LENGTH + MAX_SECRET_LENGTH]
                    .copy_from_slice(&private_key.0);
            }
        }
        Ok(encoded)
    }

    /// Parse a decrypted fixed-size plaintext and validate its canonical padding.
    ///
    /// The caller remains responsible for clearing its input buffer after this call.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::InvalidVaultPlaintext`] for malformed, non-canonical, or invalid secret
    /// material.
    pub fn decode_after_decryption(bytes: &[u8]) -> Result<Self, CoreError> {
        if bytes.len() != VAULT_PLAINTEXT_LENGTH
            || &bytes[..PLAINTEXT_MAGIC.len()] != PLAINTEXT_MAGIC
            || bytes[4] != PLAINTEXT_VERSION
            || bytes[7] != 0
        {
            return Err(CoreError::InvalidVaultPlaintext);
        }

        let material_length = usize::from(bytes[6]);
        if material_length > MAX_SECRET_LENGTH
            || bytes[PLAINTEXT_HEADER_LENGTH + material_length..]
                .iter()
                .any(|byte| *byte != 0)
        {
            return Err(CoreError::InvalidVaultPlaintext);
        }

        let material = &bytes[PLAINTEXT_HEADER_LENGTH..PLAINTEXT_HEADER_LENGTH + material_length];
        match (bytes[5], material_length) {
            (1, 16 | 20 | 24 | 28 | 32) => SecretMnemonic::from_entropy(material)
                .map(Self::Mnemonic)
                .map_err(|_| CoreError::InvalidVaultPlaintext),
            (2, 32) => SecretPrivateKey::parse(material)
                .map(Self::PrivateKey)
                .map_err(|_| CoreError::InvalidVaultPlaintext),
            _ => Err(CoreError::InvalidVaultPlaintext),
        }
    }

    /// Derive the public EVM address represented by this plaintext.
    ///
    /// Mnemonics require an explicit derivation path. Imported private keys require no path.
    ///
    /// # Errors
    ///
    /// Returns a generic validation error when the secret kind and path do not agree, or when
    /// derivation fails.
    pub fn derive_evm_address(&self, path: Option<&str>) -> Result<super::EvmAddress, CoreError> {
        match (self, path) {
            (Self::Mnemonic(mnemonic), Some(path)) if !path.is_empty() => {
                mnemonic.derive_evm_address(path)
            }
            (Self::PrivateKey(private_key), None) => private_key.derive_evm_address(),
            _ => Err(CoreError::InvalidDerivationPath),
        }
    }

    /// Sign a reviewed 32-byte EVM digest using this plaintext.
    ///
    /// Mnemonics require an explicit derivation path. Imported private keys require no path.
    ///
    /// # Errors
    ///
    /// Returns a generic validation or signing error without including secret material.
    pub fn sign_evm_digest(
        &self,
        path: Option<&str>,
        digest: &[u8],
    ) -> Result<super::EvmSignature, CoreError> {
        match (self, path) {
            (Self::Mnemonic(mnemonic), Some(path)) if !path.is_empty() => {
                mnemonic.sign_evm_digest(path, digest)
            }
            (Self::PrivateKey(private_key), None) => private_key.sign_evm_digest(digest),
            _ => Err(CoreError::InvalidDerivationPath),
        }
    }

    /// Produce a temporary zeroizing recovery phrase for a mnemonic plaintext.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::InvalidSecretKind`] for an imported private key.
    pub fn expose_mnemonic_for_native_recovery(&self) -> Result<Zeroizing<String>, CoreError> {
        match self {
            Self::Mnemonic(mnemonic) => Ok(mnemonic.expose_for_native_recovery()),
            Self::PrivateKey(_) => Err(CoreError::InvalidSecretKind),
        }
    }

    /// Produce temporary zeroizing recovery bytes for an imported private-key plaintext.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::InvalidSecretKind`] for a mnemonic.
    pub fn expose_private_key_for_native_recovery(&self) -> Result<Zeroizing<[u8; 32]>, CoreError> {
        match self {
            Self::PrivateKey(private_key) => Ok(private_key.expose_for_native_recovery()),
            Self::Mnemonic(_) => Err(CoreError::InvalidSecretKind),
        }
    }
}

/// Canonical AES-256-GCM additional authenticated data for one encryption operation.
#[derive(Clone, Copy, Eq, PartialEq)]
pub struct VaultEnvelopeHeader {
    bytes: [u8; VAULT_AAD_LENGTH],
    vault_id: VaultId,
    nonce: [u8; VAULT_NONCE_LENGTH],
}

impl fmt::Debug for VaultEnvelopeHeader {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("VaultEnvelopeHeader(REDACTED)")
    }
}

impl VaultEnvelopeHeader {
    /// Generate a fresh 96-bit nonce for `vault_id` and construct canonical AAD.
    ///
    /// A fresh header is required for every encryption under a given key.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::RandomnessUnavailable`] when the CSPRNG fails.
    pub fn generate(vault_id: VaultId) -> Result<Self, CoreError> {
        let mut nonce = [0_u8; VAULT_NONCE_LENGTH];
        getrandom::getrandom(&mut nonce).map_err(|_| CoreError::RandomnessUnavailable)?;
        Ok(Self::new(vault_id, nonce))
    }

    #[must_use]
    pub fn new(vault_id: VaultId, nonce: [u8; VAULT_NONCE_LENGTH]) -> Self {
        let mut bytes = [0_u8; VAULT_AAD_LENGTH];
        bytes[..ENVELOPE_MAGIC.len()].copy_from_slice(ENVELOPE_MAGIC);
        bytes[ENVELOPE_VERSION_RANGE].copy_from_slice(&ENVELOPE_VERSION.to_be_bytes());
        bytes[ENVELOPE_ALGORITHM_INDEX] = ALGORITHM_AES_256_GCM;
        bytes[ENVELOPE_VAULT_ID_RANGE].copy_from_slice(vault_id.as_bytes());
        bytes[ENVELOPE_NONCE_RANGE].copy_from_slice(&nonce);
        bytes[ENVELOPE_CIPHERTEXT_LENGTH_RANGE]
            .copy_from_slice(&VAULT_CIPHERTEXT_LENGTH_U32.to_be_bytes());
        Self {
            bytes,
            vault_id,
            nonce,
        }
    }

    /// Parse and validate canonical AES-GCM additional authenticated data.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::InvalidVaultEnvelope`] for a wrong size or any non-canonical field.
    pub fn parse(bytes: &[u8]) -> Result<Self, CoreError> {
        let value: [u8; VAULT_AAD_LENGTH] = bytes
            .try_into()
            .map_err(|_| CoreError::InvalidVaultEnvelope)?;
        if &value[..ENVELOPE_MAGIC.len()] != ENVELOPE_MAGIC
            || u16::from_be_bytes([value[8], value[9]]) != ENVELOPE_VERSION
            || value[ENVELOPE_ALGORITHM_INDEX] != ALGORITHM_AES_256_GCM
            || value[ENVELOPE_RESERVED_INDEX] != 0
            || u32::from_be_bytes([value[40], value[41], value[42], value[43]])
                != VAULT_CIPHERTEXT_LENGTH_U32
        {
            return Err(CoreError::InvalidVaultEnvelope);
        }
        let mut vault_id = [0_u8; VAULT_ID_LENGTH];
        vault_id.copy_from_slice(&value[ENVELOPE_VAULT_ID_RANGE]);
        let mut nonce = [0_u8; VAULT_NONCE_LENGTH];
        nonce.copy_from_slice(&value[ENVELOPE_NONCE_RANGE]);
        Ok(Self {
            bytes: value,
            vault_id: VaultId::from_bytes(vault_id),
            nonce,
        })
    }

    #[must_use]
    pub const fn authenticated_data(&self) -> &[u8; VAULT_AAD_LENGTH] {
        &self.bytes
    }

    #[must_use]
    pub const fn vault_id(&self) -> VaultId {
        self.vault_id
    }

    #[must_use]
    pub const fn nonce(&self) -> &[u8; VAULT_NONCE_LENGTH] {
        &self.nonce
    }
}

/// Canonical fixed-length encrypted vault record.
#[derive(Clone, Eq, PartialEq)]
pub struct VaultEnvelope {
    bytes: [u8; VAULT_ENVELOPE_LENGTH],
    header: VaultEnvelopeHeader,
    ciphertext: [u8; VAULT_CIPHERTEXT_LENGTH],
    tag: [u8; VAULT_TAG_LENGTH],
}

impl fmt::Debug for VaultEnvelope {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("VaultEnvelope(REDACTED)")
    }
}

impl VaultEnvelope {
    /// Join a canonical header with platform-produced AES-256-GCM ciphertext and tag.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::InvalidVaultEnvelope`] unless ciphertext and tag lengths are exact.
    pub fn from_ciphertext(
        header: VaultEnvelopeHeader,
        ciphertext: &[u8],
        tag: &[u8],
    ) -> Result<Self, CoreError> {
        if ciphertext.len() != VAULT_CIPHERTEXT_LENGTH || tag.len() != VAULT_TAG_LENGTH {
            return Err(CoreError::InvalidVaultEnvelope);
        }
        let mut bytes = [0_u8; VAULT_ENVELOPE_LENGTH];
        bytes[..VAULT_AAD_LENGTH].copy_from_slice(header.authenticated_data());
        bytes[VAULT_AAD_LENGTH..VAULT_AAD_LENGTH + VAULT_CIPHERTEXT_LENGTH]
            .copy_from_slice(ciphertext);
        bytes[VAULT_AAD_LENGTH + VAULT_CIPHERTEXT_LENGTH..].copy_from_slice(tag);
        let mut ciphertext_array = [0_u8; VAULT_CIPHERTEXT_LENGTH];
        ciphertext_array.copy_from_slice(ciphertext);
        let mut tag_array = [0_u8; VAULT_TAG_LENGTH];
        tag_array.copy_from_slice(tag);
        Ok(Self {
            bytes,
            header,
            ciphertext: ciphertext_array,
            tag: tag_array,
        })
    }

    /// Parse structural framing. Authenticity is established only after platform AES-GCM opens the
    /// ciphertext using [`Self::header`] as AAD.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::InvalidVaultEnvelope`] for wrong size or non-canonical header fields.
    pub fn parse(bytes: &[u8]) -> Result<Self, CoreError> {
        let value: [u8; VAULT_ENVELOPE_LENGTH] = bytes
            .try_into()
            .map_err(|_| CoreError::InvalidVaultEnvelope)?;
        let header = VaultEnvelopeHeader::parse(&value[..VAULT_AAD_LENGTH])?;
        let mut ciphertext = [0_u8; VAULT_CIPHERTEXT_LENGTH];
        ciphertext
            .copy_from_slice(&value[VAULT_AAD_LENGTH..VAULT_AAD_LENGTH + VAULT_CIPHERTEXT_LENGTH]);
        let mut tag = [0_u8; VAULT_TAG_LENGTH];
        tag.copy_from_slice(&value[VAULT_AAD_LENGTH + VAULT_CIPHERTEXT_LENGTH..]);
        Ok(Self {
            bytes: value,
            header,
            ciphertext,
            tag,
        })
    }

    #[must_use]
    pub const fn header(&self) -> VaultEnvelopeHeader {
        self.header
    }

    #[must_use]
    pub fn ciphertext(&self) -> &[u8; VAULT_CIPHERTEXT_LENGTH] {
        &self.ciphertext
    }

    #[must_use]
    pub fn tag(&self) -> &[u8; VAULT_TAG_LENGTH] {
        &self.tag
    }

    #[must_use]
    pub const fn as_bytes(&self) -> &[u8; VAULT_ENVELOPE_LENGTH] {
        &self.bytes
    }
}

#[cfg(test)]
mod tests {
    use aes_gcm::{
        Aes256Gcm, Nonce,
        aead::{Aead, KeyInit, Payload},
    };

    use super::*;

    const TEST_MNEMONIC: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
    const TEST_PRIVATE_KEY: [u8; 32] = [0x11; 32];
    const TEST_KEY: [u8; 32] = [0x22; 32];
    const TEST_VAULT_ID: [u8; 16] = [0x33; 16];
    const TEST_NONCE: [u8; 12] = [0x44; 12];

    fn encrypt(secret: &VaultSecret) -> VaultEnvelope {
        let header = VaultEnvelopeHeader::new(VaultId::from_bytes(TEST_VAULT_ID), TEST_NONCE);
        let plaintext = secret.encode_for_encryption().unwrap();
        let cipher = Aes256Gcm::new_from_slice(&TEST_KEY).unwrap();
        let nonce = Nonce::try_from(TEST_NONCE.as_slice()).unwrap();
        let encrypted = cipher
            .encrypt(
                &nonce,
                Payload {
                    msg: plaintext.as_ref(),
                    aad: header.authenticated_data(),
                },
            )
            .unwrap();
        VaultEnvelope::from_ciphertext(
            header,
            &encrypted[..VAULT_CIPHERTEXT_LENGTH],
            &encrypted[VAULT_CIPHERTEXT_LENGTH..],
        )
        .unwrap()
    }

    fn decrypt(envelope: &VaultEnvelope) -> Result<Zeroizing<Vec<u8>>, aes_gcm::Error> {
        let header = envelope.header();
        let mut encrypted = Zeroizing::new(Vec::with_capacity(
            VAULT_CIPHERTEXT_LENGTH + VAULT_TAG_LENGTH,
        ));
        encrypted.extend_from_slice(envelope.ciphertext());
        encrypted.extend_from_slice(envelope.tag());
        let nonce = Nonce::try_from(header.nonce().as_slice()).unwrap();
        Aes256Gcm::new_from_slice(&TEST_KEY)
            .unwrap()
            .decrypt(
                &nonce,
                Payload {
                    msg: encrypted.as_ref(),
                    aad: header.authenticated_data(),
                },
            )
            .map(Zeroizing::new)
    }

    #[test]
    fn round_trips_mnemonic_and_private_key_in_equal_length_envelopes() {
        let mnemonic = VaultSecret::from_mnemonic(SecretMnemonic::parse(TEST_MNEMONIC).unwrap());
        let private_key =
            VaultSecret::from_private_key(SecretPrivateKey::parse(&TEST_PRIVATE_KEY).unwrap());

        for (secret, expected_kind) in [
            (mnemonic, VaultSecretKind::Mnemonic),
            (private_key, VaultSecretKind::PrivateKey),
        ] {
            let envelope = encrypt(&secret);
            assert_eq!(envelope.as_bytes().len(), VAULT_ENVELOPE_LENGTH);
            let plaintext = decrypt(&envelope).unwrap();
            let decoded = VaultSecret::decode_after_decryption(&plaintext).unwrap();
            assert_eq!(decoded.kind(), expected_kind);
            assert_eq!(
                decoded.encode_for_encryption().unwrap().as_ref(),
                plaintext.as_slice()
            );
        }
    }

    #[test]
    fn preserves_every_standard_bip39_entropy_length_without_changing_envelope_size() {
        for entropy_length in [16, 20, 24, 28, 32] {
            let entropy = Zeroizing::new(vec![0_u8; entropy_length]);
            let secret = VaultSecret::from_mnemonic(
                SecretMnemonic::from_entropy(entropy.as_slice()).unwrap(),
            );
            let envelope = encrypt(&secret);
            let plaintext = decrypt(&envelope).unwrap();
            let decoded = VaultSecret::decode_after_decryption(&plaintext).unwrap();

            assert_eq!(decoded.kind(), VaultSecretKind::Mnemonic);
            assert_eq!(envelope.as_bytes().len(), VAULT_ENVELOPE_LENGTH);
            assert_eq!(
                decoded.encode_for_encryption().unwrap().as_ref(),
                plaintext.as_slice()
            );
        }
    }

    #[test]
    fn rejects_noncanonical_plaintext() {
        let secret = VaultSecret::from_mnemonic(SecretMnemonic::parse(TEST_MNEMONIC).unwrap());
        let canonical = secret.encode_for_encryption().unwrap();

        for index in [0, 4, 5, 6, 7, VAULT_PLAINTEXT_LENGTH - 1] {
            let mut invalid = canonical.clone();
            invalid[index] ^= 0xff;
            assert_eq!(
                VaultSecret::decode_after_decryption(invalid.as_ref()).unwrap_err(),
                CoreError::InvalidVaultPlaintext
            );
        }
        assert_eq!(
            VaultSecret::decode_after_decryption(&canonical[..canonical.len() - 1]).unwrap_err(),
            CoreError::InvalidVaultPlaintext
        );
    }

    #[test]
    fn rejects_noncanonical_envelope_framing() {
        let secret = VaultSecret::from_mnemonic(SecretMnemonic::parse(TEST_MNEMONIC).unwrap());
        let envelope = encrypt(&secret);

        for index in [0, 8, 10, 11, 43] {
            let mut invalid = envelope.as_bytes().to_owned();
            invalid[index] ^= 0xff;
            assert_eq!(
                VaultEnvelope::parse(&invalid).unwrap_err(),
                CoreError::InvalidVaultEnvelope
            );
        }
        assert_eq!(
            VaultEnvelope::parse(&envelope.as_bytes()[..VAULT_ENVELOPE_LENGTH - 1]).unwrap_err(),
            CoreError::InvalidVaultEnvelope
        );
    }

    #[test]
    fn authenticated_open_rejects_header_ciphertext_and_tag_tampering() {
        let secret = VaultSecret::from_mnemonic(SecretMnemonic::parse(TEST_MNEMONIC).unwrap());
        let envelope = encrypt(&secret);

        for index in [12, 28, VAULT_AAD_LENGTH, VAULT_ENVELOPE_LENGTH - 1] {
            let mut tampered = envelope.as_bytes().to_owned();
            tampered[index] ^= 0x01;
            let parsed = VaultEnvelope::parse(&tampered).unwrap();
            assert!(decrypt(&parsed).is_err());
        }
    }

    #[test]
    fn envelope_has_a_stable_known_answer() {
        let secret = VaultSecret::from_mnemonic(SecretMnemonic::parse(TEST_MNEMONIC).unwrap());
        let envelope = encrypt(&secret);
        assert_eq!(
            hex_lower(envelope.as_bytes()),
            "5752454e564c5400000101003333333333333333333333333333333344444444444444444444444400000040c55ce020e322f382b5a55a2022ddd7c11189f317caa6bd703b5e220a32c27b77f641b29bec2ada24c387aa94ee1234837cf9d1cb8deb9be856fa2e195d74432ddb04b2ba5cdd233700aec34628dd97c9"
        );
    }

    #[test]
    fn debug_output_redacts_every_vault_value() {
        let secret = VaultSecret::from_mnemonic(SecretMnemonic::parse(TEST_MNEMONIC).unwrap());
        let envelope = encrypt(&secret);

        assert_eq!(format!("{secret:?}"), "VaultSecret(REDACTED)");
        assert_eq!(
            format!("{:?}", envelope.header().vault_id()),
            "VaultId(REDACTED)"
        );
        assert_eq!(
            format!("{:?}", envelope.header()),
            "VaultEnvelopeHeader(REDACTED)"
        );
        assert_eq!(format!("{envelope:?}"), "VaultEnvelope(REDACTED)");
    }

    fn hex_lower(bytes: &[u8]) -> String {
        const HEX: &[u8; 16] = b"0123456789abcdef";
        let mut output = String::with_capacity(bytes.len() * 2);
        for byte in bytes {
            output.push(char::from(HEX[usize::from(*byte >> 4)]));
            output.push(char::from(HEX[usize::from(*byte & 0x0f)]));
        }
        output
    }
}
