use std::{error::Error, fmt, str};

use aes::{
    Aes128,
    cipher::{KeyIvInit, StreamCipher},
};
use ctr::Ctr128BE;
use pbkdf2::pbkdf2_hmac;
use sha2::Sha256;
use sha3::{Digest, Keccak256};
use subtle::ConstantTimeEq;
use zeroize::Zeroizing;

use crate::{EvmAddress, SecretPrivateKey, VaultSecret};

/// Maximum accepted Web3 Secret Storage JSON size in bytes.
pub const MAX_WEB3_KEYSTORE_LENGTH: usize = 65_536;
/// Maximum accepted password size in bytes.
pub const MAX_WEB3_KEYSTORE_PASSWORD_LENGTH: usize = 1_024;
/// Maximum accepted PBKDF2 iteration count.
pub const MAX_WEB3_KEYSTORE_PBKDF2_ITERATIONS: u32 = 600_000;

const DERIVED_KEY_LENGTH: usize = 32;
const PRIVATE_KEY_LENGTH: usize = 32;
const IV_LENGTH: usize = 16;
const MAC_LENGTH: usize = 32;
const MIN_SALT_LENGTH: usize = 16;
const MAX_SALT_LENGTH: usize = 64;

type Aes128Ctr = Ctr128BE<Aes128>;

/// Stable failure categories for strict Web3 Secret Storage import.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Web3KeystoreError {
    /// The JSON, schema, password, or encoded public metadata is malformed.
    Malformed,
    /// A caller-controlled input exceeds a fixed work or memory bound.
    ResourceLimit,
    /// The keystore requests a deliberately unsupported version or algorithm.
    Unsupported,
    /// Authentication or private-key validation failed.
    AuthenticationFailed,
}

impl fmt::Display for Web3KeystoreError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let message = match self {
            Self::Malformed => "malformed Web3 keystore",
            Self::ResourceLimit => "Web3 keystore resource limit exceeded",
            Self::Unsupported => "unsupported Web3 keystore format",
            Self::AuthenticationFailed => "Web3 keystore authentication failed",
        };
        formatter.write_str(message)
    }
}

impl Error for Web3KeystoreError {}

/// Successfully authenticated private-key material and its derived public address.
pub struct Web3KeystoreImport {
    secret: VaultSecret,
    address: EvmAddress,
}

impl fmt::Debug for Web3KeystoreImport {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("Web3KeystoreImport")
            .field("secret", &"REDACTED")
            .field("address", &self.address)
            .finish()
    }
}

impl Web3KeystoreImport {
    /// Return the address derived from the authenticated private key.
    #[must_use]
    pub const fn address(&self) -> EvmAddress {
        self.address
    }

    /// Consume the result and return the canonical vault secret.
    #[must_use]
    pub fn into_secret(self) -> VaultSecret {
        self.secret
    }

    /// Consume the result and return both canonical secret and public address.
    #[must_use]
    pub fn into_parts(self) -> (VaultSecret, EvmAddress) {
        (self.secret, self.address)
    }
}

/// Authenticate and import a strictly bounded Web3 Secret Storage V3 private-key file.
///
/// Only PBKDF2-HMAC-SHA256 and AES-128-CTR are accepted. The input is parsed directly so
/// duplicate keys, unknown keys, escaped schema names, arrays, and alternate JSON shapes cannot
/// be normalized into an accepted request. The password is interpreted as exact UTF-8 bytes; no
/// Unicode normalization is performed.
///
/// # Errors
///
/// Returns [`Web3KeystoreError::ResourceLimit`] for bounded-work violations,
/// [`Web3KeystoreError::Unsupported`] for V1, scrypt, or other algorithms,
/// [`Web3KeystoreError::AuthenticationFailed`] for a wrong password, MAC failure, invalid scalar,
/// or declared-address mismatch, and [`Web3KeystoreError::Malformed`] for all other invalid input.
pub fn import_web3_keystore_v3(
    json: &[u8],
    password: &[u8],
) -> Result<Web3KeystoreImport, Web3KeystoreError> {
    if json.len() > MAX_WEB3_KEYSTORE_LENGTH || password.len() > MAX_WEB3_KEYSTORE_PASSWORD_LENGTH {
        return Err(Web3KeystoreError::ResourceLimit);
    }
    if json.is_empty() || password.is_empty() {
        return Err(Web3KeystoreError::Malformed);
    }
    let json = str::from_utf8(json).map_err(|_| Web3KeystoreError::Malformed)?;
    str::from_utf8(password).map_err(|_| Web3KeystoreError::Malformed)?;

    let parsed = match Parser::new(json.as_bytes()).parse_keystore() {
        Ok(parsed) => parsed,
        Err(error) => {
            if Parser::new(json.as_bytes()).parse_legacy_v1().is_ok() {
                return Err(Web3KeystoreError::Unsupported);
            }
            return Err(error);
        }
    };
    if parsed.version != 3 {
        return Err(Web3KeystoreError::Unsupported);
    }
    validate_optional_id(parsed.id)?;
    let declared_address = parsed.address.map(decode_address).transpose()?;

    if parsed.crypto.kdf == "scrypt" {
        return Err(Web3KeystoreError::Unsupported);
    }
    if parsed.crypto.kdf != "pbkdf2" {
        return Err(Web3KeystoreError::Unsupported);
    }
    if parsed.crypto.cipher != "aes-128-ctr" || parsed.crypto.kdfparams.prf != Some("hmac-sha256") {
        return Err(Web3KeystoreError::Unsupported);
    }
    if parsed.crypto.kdfparams.n.is_some()
        || parsed.crypto.kdfparams.r.is_some()
        || parsed.crypto.kdfparams.p.is_some()
    {
        return Err(Web3KeystoreError::Malformed);
    }

    let iterations = parsed
        .crypto
        .kdfparams
        .c
        .ok_or(Web3KeystoreError::Malformed)?;
    if iterations == 0 {
        return Err(Web3KeystoreError::Malformed);
    }
    let iterations = u32::try_from(iterations).map_err(|_| Web3KeystoreError::ResourceLimit)?;
    if iterations > MAX_WEB3_KEYSTORE_PBKDF2_ITERATIONS {
        return Err(Web3KeystoreError::ResourceLimit);
    }
    if parsed.crypto.kdfparams.dklen != Some(DERIVED_KEY_LENGTH as u64) {
        return Err(Web3KeystoreError::Malformed);
    }

    let encoded_salt = parsed
        .crypto
        .kdfparams
        .salt
        .ok_or(Web3KeystoreError::Malformed)?;
    if encoded_salt.len() > MAX_SALT_LENGTH * 2 {
        return Err(Web3KeystoreError::ResourceLimit);
    }
    if encoded_salt.len() < MIN_SALT_LENGTH * 2 {
        return Err(Web3KeystoreError::Malformed);
    }
    let salt = decode_lower_hex(encoded_salt)?;
    let ciphertext = decode_fixed_hex::<PRIVATE_KEY_LENGTH>(parsed.crypto.ciphertext)?;
    let iv = decode_fixed_hex::<IV_LENGTH>(parsed.crypto.iv)?;
    let expected_mac = decode_fixed_hex::<MAC_LENGTH>(parsed.crypto.mac)?;

    let password = Zeroizing::new(password.to_vec());
    let mut derived_key = Zeroizing::new([0_u8; DERIVED_KEY_LENGTH]);
    pbkdf2_hmac::<Sha256>(&password, &salt, iterations, derived_key.as_mut());

    let mut mac_input = Zeroizing::new(Vec::with_capacity(16 + ciphertext.len()));
    mac_input.extend_from_slice(&derived_key[16..]);
    mac_input.extend_from_slice(&ciphertext);
    let actual_mac: [u8; MAC_LENGTH] = Keccak256::digest(&mac_input).into();
    if !bool::from(actual_mac.ct_eq(&expected_mac)) {
        return Err(Web3KeystoreError::AuthenticationFailed);
    }

    let mut plaintext = Zeroizing::new(ciphertext);
    let mut cipher = Aes128Ctr::new_from_slices(&derived_key[..16], &iv)
        .map_err(|_| Web3KeystoreError::Malformed)?;
    cipher.apply_keystream(plaintext.as_mut());

    let private_key = SecretPrivateKey::parse(plaintext.as_ref())
        .map_err(|_| Web3KeystoreError::AuthenticationFailed)?;
    let address = private_key
        .derive_evm_address()
        .map_err(|_| Web3KeystoreError::AuthenticationFailed)?;
    if let Some(declared_address) = declared_address
        && !bool::from(address.as_bytes().ct_eq(&declared_address))
    {
        return Err(Web3KeystoreError::AuthenticationFailed);
    }

    Ok(Web3KeystoreImport {
        secret: VaultSecret::from_private_key(private_key),
        address,
    })
}

fn validate_optional_id(id: Option<&str>) -> Result<(), Web3KeystoreError> {
    let Some(id) = id else {
        return Ok(());
    };
    if id.len() != 36 {
        return Err(Web3KeystoreError::Malformed);
    }
    for (index, byte) in id.bytes().enumerate() {
        if matches!(index, 8 | 13 | 18 | 23) {
            if byte != b'-' {
                return Err(Web3KeystoreError::Malformed);
            }
        } else if !is_lower_hex(byte) {
            return Err(Web3KeystoreError::Malformed);
        }
    }
    Ok(())
}

fn decode_address(encoded: &str) -> Result<[u8; 20], Web3KeystoreError> {
    let encoded = encoded.strip_prefix("0x").unwrap_or(encoded);
    decode_fixed_hex(encoded)
}

fn decode_fixed_hex<const N: usize>(encoded: &str) -> Result<[u8; N], Web3KeystoreError> {
    if encoded.len() != N * 2 {
        return Err(Web3KeystoreError::Malformed);
    }
    let decoded = decode_lower_hex(encoded)?;
    decoded.try_into().map_err(|_| Web3KeystoreError::Malformed)
}

fn decode_lower_hex(encoded: &str) -> Result<Vec<u8>, Web3KeystoreError> {
    if !encoded.len().is_multiple_of(2) || !encoded.bytes().all(is_lower_hex) {
        return Err(Web3KeystoreError::Malformed);
    }
    let mut decoded = Vec::with_capacity(encoded.len() / 2);
    for pair in encoded.as_bytes().chunks_exact(2) {
        decoded.push((hex_nibble(pair[0]) << 4) | hex_nibble(pair[1]));
    }
    Ok(decoded)
}

const fn is_lower_hex(byte: u8) -> bool {
    byte.is_ascii_digit() || matches!(byte, b'a'..=b'f')
}

const fn hex_nibble(byte: u8) -> u8 {
    match byte {
        b'0'..=b'9' => byte - b'0',
        b'a'..=b'f' => byte - b'a' + 10,
        _ => 0,
    }
}

#[derive(Default)]
struct Keystore<'a> {
    crypto: Option<Crypto<'a>>,
    id: Option<&'a str>,
    address: Option<&'a str>,
    version: Option<u64>,
}

struct ParsedKeystore<'a> {
    crypto: ParsedCrypto<'a>,
    id: Option<&'a str>,
    address: Option<&'a str>,
    version: u64,
}

#[derive(Default)]
struct Crypto<'a> {
    cipher: Option<&'a str>,
    cipherparams: Option<CipherParams<'a>>,
    ciphertext: Option<&'a str>,
    kdf: Option<&'a str>,
    kdfparams: Option<KdfParams<'a>>,
    mac: Option<&'a str>,
}

struct ParsedCrypto<'a> {
    cipher: &'a str,
    iv: &'a str,
    ciphertext: &'a str,
    kdf: &'a str,
    kdfparams: KdfParams<'a>,
    mac: &'a str,
}

#[derive(Default)]
struct CipherParams<'a> {
    iv: Option<&'a str>,
}

#[derive(Default)]
struct KdfParams<'a> {
    c: Option<u64>,
    dklen: Option<u64>,
    prf: Option<&'a str>,
    salt: Option<&'a str>,
    n: Option<u64>,
    r: Option<u64>,
    p: Option<u64>,
}

struct Parser<'a> {
    input: &'a [u8],
    position: usize,
}

impl<'a> Parser<'a> {
    const fn new(input: &'a [u8]) -> Self {
        Self { input, position: 0 }
    }

    fn parse_keystore(mut self) -> Result<ParsedKeystore<'a>, Web3KeystoreError> {
        let mut value = Keystore::default();
        self.parse_object(|parser, key| match key {
            "crypto" => set_once(&mut value.crypto, parser.parse_crypto()?),
            "id" => set_once(&mut value.id, parser.parse_string()?),
            "address" => set_once(&mut value.address, parser.parse_string()?),
            "version" => set_once(&mut value.version, parser.parse_u64()?),
            _ => Err(Web3KeystoreError::Malformed),
        })?;
        self.skip_whitespace();
        if self.position != self.input.len() {
            return Err(Web3KeystoreError::Malformed);
        }
        let crypto = value.crypto.ok_or(Web3KeystoreError::Malformed)?;
        Ok(ParsedKeystore {
            crypto: ParsedCrypto {
                cipher: crypto.cipher.ok_or(Web3KeystoreError::Malformed)?,
                iv: crypto
                    .cipherparams
                    .ok_or(Web3KeystoreError::Malformed)?
                    .iv
                    .ok_or(Web3KeystoreError::Malformed)?,
                ciphertext: crypto.ciphertext.ok_or(Web3KeystoreError::Malformed)?,
                kdf: crypto.kdf.ok_or(Web3KeystoreError::Malformed)?,
                kdfparams: crypto.kdfparams.ok_or(Web3KeystoreError::Malformed)?,
                mac: crypto.mac.ok_or(Web3KeystoreError::Malformed)?,
            },
            id: value.id,
            address: value.address,
            version: value.version.ok_or(Web3KeystoreError::Malformed)?,
        })
    }

    fn parse_legacy_v1(mut self) -> Result<(), Web3KeystoreError> {
        let mut address = None;
        let mut crypto = None;
        let mut id = None;
        let mut version = None;
        self.parse_object(|parser, key| match key {
            "Address" => set_once(&mut address, parser.parse_string()?),
            "Crypto" => set_once(&mut crypto, parser.parse_legacy_crypto()?),
            "Id" => set_once(&mut id, parser.parse_string()?),
            "Version" => set_once(&mut version, parser.parse_string()?),
            _ => Err(Web3KeystoreError::Malformed),
        })?;
        self.skip_whitespace();
        if self.position != self.input.len()
            || address.is_none()
            || crypto.is_none()
            || id.is_none()
            || version != Some("1")
        {
            return Err(Web3KeystoreError::Malformed);
        }
        Ok(())
    }

    fn parse_legacy_crypto(&mut self) -> Result<(), Web3KeystoreError> {
        let mut ciphertext = None;
        let mut iv = None;
        let mut key_header = None;
        let mut mac = None;
        let mut salt = None;
        self.parse_object(|parser, key| match key {
            "CipherText" => set_once(&mut ciphertext, parser.parse_string()?),
            "IV" => set_once(&mut iv, parser.parse_string()?),
            "KeyHeader" => set_once(&mut key_header, parser.parse_legacy_key_header()?),
            "MAC" => set_once(&mut mac, parser.parse_string()?),
            "Salt" => set_once(&mut salt, parser.parse_string()?),
            _ => Err(Web3KeystoreError::Malformed),
        })?;
        if ciphertext.is_none()
            || iv.is_none()
            || key_header.is_none()
            || mac.is_none()
            || salt.is_none()
        {
            return Err(Web3KeystoreError::Malformed);
        }
        Ok(())
    }

    fn parse_legacy_key_header(&mut self) -> Result<(), Web3KeystoreError> {
        let mut kdf = None;
        let mut kdfparams = None;
        let mut version = None;
        self.parse_object(|parser, key| match key {
            "Kdf" => set_once(&mut kdf, parser.parse_string()?),
            "KdfParams" => set_once(&mut kdfparams, parser.parse_legacy_kdfparams()?),
            "Version" => set_once(&mut version, parser.parse_string()?),
            _ => Err(Web3KeystoreError::Malformed),
        })?;
        if kdf.is_none() || kdfparams.is_none() || version != Some("1") {
            return Err(Web3KeystoreError::Malformed);
        }
        Ok(())
    }

    fn parse_legacy_kdfparams(&mut self) -> Result<(), Web3KeystoreError> {
        let mut n = None;
        let mut r = None;
        let mut p = None;
        let mut dklen = None;
        let mut saltlen = None;
        self.parse_object(|parser, key| match key {
            "N" => set_once(&mut n, parser.parse_u64()?),
            "R" => set_once(&mut r, parser.parse_u64()?),
            "P" => set_once(&mut p, parser.parse_u64()?),
            "DkLen" => set_once(&mut dklen, parser.parse_u64()?),
            "SaltLen" => set_once(&mut saltlen, parser.parse_u64()?),
            _ => Err(Web3KeystoreError::Malformed),
        })?;
        if n.is_none() || r.is_none() || p.is_none() || dklen.is_none() || saltlen.is_none() {
            return Err(Web3KeystoreError::Malformed);
        }
        Ok(())
    }

    fn parse_crypto(&mut self) -> Result<Crypto<'a>, Web3KeystoreError> {
        let mut value = Crypto::default();
        self.parse_object(|parser, key| match key {
            "cipher" => set_once(&mut value.cipher, parser.parse_string()?),
            "cipherparams" => set_once(&mut value.cipherparams, parser.parse_cipherparams()?),
            "ciphertext" => set_once(&mut value.ciphertext, parser.parse_string()?),
            "kdf" => set_once(&mut value.kdf, parser.parse_string()?),
            "kdfparams" => set_once(&mut value.kdfparams, parser.parse_kdfparams()?),
            "mac" => set_once(&mut value.mac, parser.parse_string()?),
            _ => Err(Web3KeystoreError::Malformed),
        })?;
        Ok(value)
    }

    fn parse_cipherparams(&mut self) -> Result<CipherParams<'a>, Web3KeystoreError> {
        let mut value = CipherParams::default();
        self.parse_object(|parser, key| match key {
            "iv" => set_once(&mut value.iv, parser.parse_string()?),
            _ => Err(Web3KeystoreError::Malformed),
        })?;
        Ok(value)
    }

    fn parse_kdfparams(&mut self) -> Result<KdfParams<'a>, Web3KeystoreError> {
        let mut value = KdfParams::default();
        self.parse_object(|parser, key| match key {
            "c" => set_once(&mut value.c, parser.parse_u64()?),
            "dklen" => set_once(&mut value.dklen, parser.parse_u64()?),
            "prf" => set_once(&mut value.prf, parser.parse_string()?),
            "salt" => set_once(&mut value.salt, parser.parse_string()?),
            "n" => set_once(&mut value.n, parser.parse_u64()?),
            "r" => set_once(&mut value.r, parser.parse_u64()?),
            "p" => set_once(&mut value.p, parser.parse_u64()?),
            _ => Err(Web3KeystoreError::Malformed),
        })?;
        Ok(value)
    }

    fn parse_object(
        &mut self,
        mut field: impl FnMut(&mut Self, &'a str) -> Result<(), Web3KeystoreError>,
    ) -> Result<(), Web3KeystoreError> {
        self.skip_whitespace();
        self.expect(b'{')?;
        self.skip_whitespace();
        if self.consume(b'}') {
            return Ok(());
        }
        loop {
            let key = self.parse_string()?;
            self.skip_whitespace();
            self.expect(b':')?;
            field(self, key)?;
            self.skip_whitespace();
            if self.consume(b'}') {
                return Ok(());
            }
            self.expect(b',')?;
            self.skip_whitespace();
        }
    }

    fn parse_string(&mut self) -> Result<&'a str, Web3KeystoreError> {
        self.skip_whitespace();
        self.expect(b'"')?;
        let start = self.position;
        while let Some(&byte) = self.input.get(self.position) {
            match byte {
                b'"' => {
                    let value = str::from_utf8(&self.input[start..self.position])
                        .map_err(|_| Web3KeystoreError::Malformed)?;
                    self.position += 1;
                    return Ok(value);
                }
                b'\\' | 0x00..=0x1f => return Err(Web3KeystoreError::Malformed),
                _ => self.position += 1,
            }
        }
        Err(Web3KeystoreError::Malformed)
    }

    fn parse_u64(&mut self) -> Result<u64, Web3KeystoreError> {
        self.skip_whitespace();
        let start = self.position;
        let first = *self
            .input
            .get(self.position)
            .ok_or(Web3KeystoreError::Malformed)?;
        if !first.is_ascii_digit() {
            return Err(Web3KeystoreError::Malformed);
        }
        self.position += 1;
        if first == b'0'
            && self
                .input
                .get(self.position)
                .is_some_and(u8::is_ascii_digit)
        {
            return Err(Web3KeystoreError::Malformed);
        }
        while self
            .input
            .get(self.position)
            .is_some_and(u8::is_ascii_digit)
        {
            self.position += 1;
        }
        str::from_utf8(&self.input[start..self.position])
            .map_err(|_| Web3KeystoreError::Malformed)?
            .parse()
            .map_err(|_| Web3KeystoreError::Malformed)
    }

    fn skip_whitespace(&mut self) {
        while self
            .input
            .get(self.position)
            .is_some_and(|byte| matches!(byte, b' ' | b'\n' | b'\r' | b'\t'))
        {
            self.position += 1;
        }
    }

    fn expect(&mut self, expected: u8) -> Result<(), Web3KeystoreError> {
        if self.consume(expected) {
            Ok(())
        } else {
            Err(Web3KeystoreError::Malformed)
        }
    }

    fn consume(&mut self, expected: u8) -> bool {
        if self.input.get(self.position) == Some(&expected) {
            self.position += 1;
            true
        } else {
            false
        }
    }
}

fn set_once<T>(slot: &mut Option<T>, value: T) -> Result<(), Web3KeystoreError> {
    if slot.replace(value).is_some() {
        Err(Web3KeystoreError::Malformed)
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use zeroize::ZeroizeOnDrop;

    const OFFICIAL_VECTOR: &str = r#"{
        "crypto": {
            "cipher": "aes-128-ctr",
            "cipherparams": {"iv": "6087dab2f9fdbbfaddc31a909735c1e6"},
            "ciphertext": "5318b4d5bcd28de64ee5559e671353e16f075ecae9f99c7a79a38af5f869aa46",
            "kdf": "pbkdf2",
            "kdfparams": {
                "c": 262144,
                "dklen": 32,
                "prf": "hmac-sha256",
                "salt": "ae3cd4e7013836a3df6bd7241b12db061dbe2c6785853cce422d148a624ce0bd"
            },
            "mac": "517ead924a9d0dc3124507e3393d175ce3ff7c1e96529c6c555ce9e51205e9b2"
        },
        "id": "3198bc9c-6672-5ab3-d995-4942343ae5b6",
        "version": 3
    }"#;

    const DESKTOP_VECTOR: &str = r#"{
        "address": "0xcddfa1bd81f56f4d91eec4f7937714823f51f717",
        "crypto": {
            "cipher": "aes-128-ctr",
            "cipherparams": {"iv": "42fbc03759f66c2aa4814711b17022a0"},
            "ciphertext": "174ebbe6dd7d64aa8e35c0aced2d65d6cc3775add4a1dc922693ce7cbec08e52",
            "kdf": "pbkdf2",
            "kdfparams": {
                "c": 262144,
                "dklen": 32,
                "prf": "hmac-sha256",
                "salt": "4200af415cc4c49a6cccdc4aa81512a3975559b060b491e73d56deb6997c9f1d"
            },
            "mac": "cfdc8392afbf35c62381d749f9f75ec9d15e30ba84e59368a84dc5a43927804e"
        },
        "id": "adf124f5-0044-4078-8cef-abd7a0065d32",
        "version": 3
    }"#;

    #[test]
    fn imports_official_pbkdf2_vector_exactly() {
        let imported =
            import_web3_keystore_v3(OFFICIAL_VECTOR.as_bytes(), b"testpassword").unwrap();
        assert_eq!(
            imported.address().as_bytes(),
            &decode_fixed_hex::<20>("008aeeda4d805471df9b2a5b0f38a0c3bcba786b").unwrap()
        );
        let secret = imported.into_secret();
        assert_eq!(
            secret
                .expose_private_key_for_native_recovery()
                .unwrap()
                .as_ref(),
            &decode_fixed_hex::<32>(
                "7a28b5ba57c53603b0b07b56bba752f7784bf506fa95edc395f5cf6c7514fe9d"
            )
            .unwrap()
        );
    }

    #[test]
    fn imports_desktop_pbkdf2_fixture_with_prefixed_address() {
        let imported = import_web3_keystore_v3(DESKTOP_VECTOR.as_bytes(), b"test").unwrap();
        assert_eq!(
            imported.address().as_bytes(),
            &decode_fixed_hex::<20>("cddfa1bd81f56f4d91eec4f7937714823f51f717").unwrap()
        );
        let secret = imported.into_secret();
        assert_eq!(secret.kind(), crate::VaultSecretKind::PrivateKey);
    }

    #[test]
    fn authentication_failures_are_indistinguishable() {
        let fixture = make_fixture([7_u8; 32], b"password", None);
        assert_error(
            &fixture,
            b"wrong-password",
            Web3KeystoreError::AuthenticationFailed,
        );

        let bad_mac = replace_field(&fixture, "mac", &"00".repeat(MAC_LENGTH));
        assert_error(
            &bad_mac,
            b"password",
            Web3KeystoreError::AuthenticationFailed,
        );

        let ciphertext = field_value(&fixture, "ciphertext");
        let replacement = format!(
            "{}{}",
            if &ciphertext[..2] == "00" { "01" } else { "00" },
            &ciphertext[2..]
        );
        let bad_ciphertext = replace_field(&fixture, "ciphertext", &replacement);
        assert_error(
            &bad_ciphertext,
            b"password",
            Web3KeystoreError::AuthenticationFailed,
        );

        let zero_scalar = make_fixture([0_u8; 32], b"password", None);
        assert_error(
            &zero_scalar,
            b"password",
            Web3KeystoreError::AuthenticationFailed,
        );

        let mismatched_address = make_fixture([7_u8; 32], b"password", Some([0x99; 20]));
        assert_error(
            &mismatched_address,
            b"password",
            Web3KeystoreError::AuthenticationFailed,
        );
    }

    #[test]
    fn rejects_unsupported_versions_and_algorithms() {
        let fixture = make_fixture([7_u8; 32], b"password", None);
        assert_error(
            &fixture.replace("\"version\":3", "\"version\":1"),
            b"password",
            Web3KeystoreError::Unsupported,
        );
        let legacy_v1 = concat!(
            "{\"Address\":\"9d8a62f656a8d1615c1294fd71e9cfb3e4855a4f\",",
            "\"Crypto\":{\"CipherText\":\"00\",\"IV\":\"00\",",
            "\"KeyHeader\":{\"Kdf\":\"scrypt\",\"KdfParams\":{",
            "\"N\":1024,\"R\":8,\"P\":1,\"DkLen\":32,\"SaltLen\":32},",
            "\"Version\":\"1\"},\"MAC\":\"00\",\"Salt\":\"00\"},",
            "\"Id\":\"00000000-0000-4000-8000-000000000001\",\"Version\":\"1\"}"
        );
        assert_error(legacy_v1, b"password", Web3KeystoreError::Unsupported);
        assert_error(
            &fixture.replace("\"kdf\":\"pbkdf2\"", "\"kdf\":\"scrypt\""),
            b"password",
            Web3KeystoreError::Unsupported,
        );
        assert_error(
            &fixture.replace("aes-128-ctr", "aes-256-ctr"),
            b"password",
            Web3KeystoreError::Unsupported,
        );
        assert_error(
            &fixture.replace("hmac-sha256", "hmac-sha512"),
            b"password",
            Web3KeystoreError::Unsupported,
        );
    }

    #[test]
    fn enforces_work_and_memory_bounds_before_crypto() {
        assert_eq!(
            import_web3_keystore_v3(&vec![b' '; MAX_WEB3_KEYSTORE_LENGTH + 1], b"password")
                .unwrap_err(),
            Web3KeystoreError::ResourceLimit
        );
        assert_eq!(
            import_web3_keystore_v3(OFFICIAL_VECTOR.as_bytes(), &vec![b'p'; 1_025]).unwrap_err(),
            Web3KeystoreError::ResourceLimit
        );

        let fixture = make_fixture([7_u8; 32], b"password", None);
        assert_error(
            &fixture.replace("\"c\":1", "\"c\":600001"),
            b"password",
            Web3KeystoreError::ResourceLimit,
        );
        assert_error(
            &fixture.replace(&"11".repeat(16), &"11".repeat(65)),
            b"password",
            Web3KeystoreError::ResourceLimit,
        );
        assert_error(
            &fixture.replace("\"c\":1", "\"c\":18446744073709551616"),
            b"password",
            Web3KeystoreError::Malformed,
        );
    }

    #[test]
    fn rejects_noncanonical_schema_and_public_encoding() {
        let fixture = make_fixture([7_u8; 32], b"password", None);
        assert_error(
            &fixture.replace("\"version\":3", "\"version\":3,\"version\":3"),
            b"password",
            Web3KeystoreError::Malformed,
        );
        assert_error(
            &fixture.replace("\"cipher\":", "\"ci\\u0070her\":"),
            b"password",
            Web3KeystoreError::Malformed,
        );
        assert_error(
            &fixture.replace("\"version\":3", "\"unknown\":0,\"version\":3"),
            b"password",
            Web3KeystoreError::Malformed,
        );
        assert_error(
            &fixture.replace("\"iv\":", "\"extra\":0,\"iv\":"),
            b"password",
            Web3KeystoreError::Malformed,
        );
        assert_error(
            r#"{"crypto":[],"version":3}"#,
            b"password",
            Web3KeystoreError::Malformed,
        );
        assert_error(
            r#"{"crypto":{"cipher":{}},"version":3}"#,
            b"password",
            Web3KeystoreError::Malformed,
        );
        assert_error(
            &format!("{fixture} trailing"),
            b"password",
            Web3KeystoreError::Malformed,
        );
        assert_error(
            &fixture.replace(&"11".repeat(16), &"11".repeat(15)),
            b"password",
            Web3KeystoreError::Malformed,
        );
        assert_error(
            &fixture.replace("\"c\":1", "\"c\":0"),
            b"password",
            Web3KeystoreError::Malformed,
        );
        assert_error(
            &fixture.replace("\"dklen\":32", "\"dklen\":31"),
            b"password",
            Web3KeystoreError::Malformed,
        );

        let ciphertext = field_value(&fixture, "ciphertext");
        let uppercase = ciphertext.to_uppercase();
        assert_error(
            &replace_field(&fixture, "ciphertext", &uppercase),
            b"password",
            Web3KeystoreError::Malformed,
        );
    }

    #[test]
    fn validates_password_utf8_uuid_and_optional_address() {
        assert_eq!(
            import_web3_keystore_v3(OFFICIAL_VECTOR.as_bytes(), b"").unwrap_err(),
            Web3KeystoreError::Malformed
        );
        assert_eq!(
            import_web3_keystore_v3(OFFICIAL_VECTOR.as_bytes(), &[0xff]).unwrap_err(),
            Web3KeystoreError::Malformed
        );
        assert_eq!(
            import_web3_keystore_v3(&[0xff], b"password").unwrap_err(),
            Web3KeystoreError::Malformed
        );
        assert_error(
            &OFFICIAL_VECTOR.replace(
                "3198bc9c-6672-5ab3-d995-4942343ae5b6",
                "3198BC9C-6672-5ab3-d995-4942343ae5b6",
            ),
            b"testpassword",
            Web3KeystoreError::Malformed,
        );

        let fixture = make_fixture([7_u8; 32], b"password", None);
        let derived = SecretPrivateKey::parse(&[7_u8; 32])
            .unwrap()
            .derive_evm_address()
            .unwrap();
        let address = hex_lower(derived.as_bytes());
        let with_unprefixed_address = fixture.replacen(
            "{\"crypto\"",
            &format!("{{\"address\":\"{address}\",\"crypto\""),
            1,
        );
        assert!(import_web3_keystore_v3(with_unprefixed_address.as_bytes(), b"password").is_ok());

        let uppercase_address = with_unprefixed_address.replace(&address, &address.to_uppercase());
        assert_error(
            &uppercase_address,
            b"password",
            Web3KeystoreError::Malformed,
        );
    }

    #[test]
    fn secret_holding_crypto_state_zeroizes_on_drop() {
        fn assert_zeroize_on_drop<T: ZeroizeOnDrop>() {}
        assert_zeroize_on_drop::<Aes128Ctr>();
        assert_zeroize_on_drop::<VaultSecret>();
        assert_zeroize_on_drop::<SecretPrivateKey>();
    }

    fn make_fixture(private_key: [u8; 32], password: &[u8], address: Option<[u8; 20]>) -> String {
        let salt = [0x11_u8; MIN_SALT_LENGTH];
        let iv = [0x22_u8; IV_LENGTH];
        let mut derived_key = Zeroizing::new([0_u8; DERIVED_KEY_LENGTH]);
        pbkdf2_hmac::<Sha256>(password, &salt, 1, derived_key.as_mut());

        let mut ciphertext = private_key;
        let mut cipher = Aes128Ctr::new_from_slices(&derived_key[..16], &iv).unwrap();
        cipher.apply_keystream(&mut ciphertext);
        let mut mac_input = Zeroizing::new(Vec::with_capacity(48));
        mac_input.extend_from_slice(&derived_key[16..]);
        mac_input.extend_from_slice(&ciphertext);
        let mac: [u8; 32] = Keccak256::digest(&mac_input).into();
        let address = address.map_or_else(String::new, |address| {
            format!("\"address\":\"0x{}\",", hex_lower(&address))
        });

        format!(
            concat!(
                "{{{address}\"crypto\":{{",
                "\"cipher\":\"aes-128-ctr\",",
                "\"cipherparams\":{{\"iv\":\"{iv}\"}},",
                "\"ciphertext\":\"{ciphertext}\",",
                "\"kdf\":\"pbkdf2\",",
                "\"kdfparams\":{{\"c\":1,\"dklen\":32,",
                "\"prf\":\"hmac-sha256\",\"salt\":\"{salt}\"}},",
                "\"mac\":\"{mac}\"}},\"version\":3}}"
            ),
            address = address,
            iv = hex_lower(&iv),
            ciphertext = hex_lower(&ciphertext),
            salt = hex_lower(&salt),
            mac = hex_lower(&mac),
        )
    }

    fn assert_error(json: &str, password: &[u8], expected: Web3KeystoreError) {
        assert_eq!(
            import_web3_keystore_v3(json.as_bytes(), password).unwrap_err(),
            expected
        );
    }

    fn field_value<'a>(json: &'a str, field: &str) -> &'a str {
        let prefix = format!("\"{field}\":\"");
        let rest = json.split_once(&prefix).unwrap().1;
        rest.split_once('"').unwrap().0
    }

    fn replace_field(json: &str, field: &str, replacement: &str) -> String {
        let original = field_value(json, field);
        json.replacen(
            &format!("\"{field}\":\"{original}\""),
            &format!("\"{field}\":\"{replacement}\""),
            1,
        )
    }

    fn hex_lower(bytes: &[u8]) -> String {
        const HEX: &[u8; 16] = b"0123456789abcdef";
        let mut encoded = String::with_capacity(bytes.len() * 2);
        for byte in bytes {
            encoded.push(char::from(HEX[usize::from(byte >> 4)]));
            encoded.push(char::from(HEX[usize::from(byte & 0x0f)]));
        }
        encoded
    }
}
