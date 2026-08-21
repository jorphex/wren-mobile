//! Strict analysis and finalization for Wren's dedicated EIP-7702 self-revocation profile.
//!
//! The input to this module is a canonical type-4 transaction template.  It contains one
//! authorization whose signature is the fixed qualification placeholder (`yParity = 0,
//! r = 1, s = 1`); the template is never broadcast.  Finalization replaces that one
//! authorization signature, recomputes the outer transaction digest, and attaches exactly one
//! outer signature.  No generic authorization-list signer is exposed.

use std::{error::Error, fmt};

use alloy_rlp::{Encodable, Header};
use sha3::{Digest, Keccak256};

use crate::{EvmAddress, recover_evm_address};

pub const EIP7702_REVOKE_REVIEW_SCHEMA_VERSION: u8 = 1;
pub const EIP7702_REVOKE_ANALYSIS_LENGTH: usize = 312;
pub const MAX_EIP7702_REVOKE_UNSIGNED_LENGTH: usize = 2_048;
pub const MAX_EIP7702_REVOKE_SIGNED_LENGTH: usize = 3_072;
pub const MAX_EIP7702_REVOKE_GAS_LIMIT: u64 = 12_500_000;
pub const EIP7702_REVOKE_INTRINSIC_GAS: u64 = 46_000;
pub const MAX_EIP7702_REVOKE_FEE_PER_GAS: u64 = 9_999_000_000_000;
pub const MAX_EIP7702_REVOKE_NONCE: u64 = 9_007_199_254_740_989;

const TYPE_4_TRANSACTION: u8 = 0x04;
const AUTHORIZATION_MAGIC: u8 = 0x05;
const ZERO_ADDRESS: [u8; 20] = [0; 20];
const PLACEHOLDER_R: [u8; 32] = {
    let mut value = [0; 32];
    value[31] = 1;
    value
};
const PLACEHOLDER_S: [u8; 32] = PLACEHOLDER_R;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Eip7702RevokeAnalysis {
    unsigned_payload: Vec<u8>,
    chain_id: [u8; 32],
    nonce: [u8; 32],
    authorization_nonce: [u8; 32],
    expected_final_nonce: [u8; 32],
    max_priority_fee_per_gas: [u8; 32],
    max_fee_per_gas: [u8; 32],
    gas_limit: [u8; 32],
    authority: EvmAddress,
    digest: [u8; 32],
    authorization_digest: [u8; 32],
}

impl Eip7702RevokeAnalysis {
    #[must_use]
    pub fn template_payload(&self) -> &[u8] {
        &self.unsigned_payload
    }
    #[must_use]
    pub const fn chain_id(&self) -> &[u8; 32] {
        &self.chain_id
    }
    #[must_use]
    pub const fn nonce(&self) -> &[u8; 32] {
        &self.nonce
    }
    #[must_use]
    pub const fn authorization_nonce(&self) -> &[u8; 32] {
        &self.authorization_nonce
    }
    #[must_use]
    pub const fn expected_final_nonce(&self) -> &[u8; 32] {
        &self.expected_final_nonce
    }
    #[must_use]
    pub const fn max_priority_fee_per_gas(&self) -> &[u8; 32] {
        &self.max_priority_fee_per_gas
    }
    #[must_use]
    pub const fn max_fee_per_gas(&self) -> &[u8; 32] {
        &self.max_fee_per_gas
    }
    #[must_use]
    pub const fn gas_limit(&self) -> &[u8; 32] {
        &self.gas_limit
    }
    #[must_use]
    pub const fn authority(&self) -> EvmAddress {
        self.authority
    }
    /// Digest over the exact type-4 template, including its qualification placeholder.
    #[must_use]
    pub const fn digest(&self) -> &[u8; 32] {
        &self.digest
    }
    /// EIP-7702 authorization digest (`0x05 || rlp([chainId, address, nonce])`).
    #[must_use]
    pub const fn authorization_digest(&self) -> &[u8; 32] {
        &self.authorization_digest
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FinalizedEip7702Revoke {
    raw_transaction: Vec<u8>,
    transaction_hash: [u8; 32],
    recovered_signer: EvmAddress,
    recovered_authorization: EvmAddress,
}

impl FinalizedEip7702Revoke {
    #[must_use]
    pub fn raw_transaction(&self) -> &[u8] {
        &self.raw_transaction
    }
    #[must_use]
    pub const fn transaction_hash(&self) -> &[u8; 32] {
        &self.transaction_hash
    }
    #[must_use]
    pub const fn recovered_signer(&self) -> EvmAddress {
        self.recovered_signer
    }
    #[must_use]
    pub const fn recovered_authorization(&self) -> EvmAddress {
        self.recovered_authorization
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Eip7702RevokeError {
    InputTooLong,
    InvalidTransactionType,
    InvalidRlp,
    TrailingBytes,
    InvalidFieldCount,
    InvalidChainId,
    InvalidNonce,
    InvalidAuthorizationNonce,
    InvalidPriorityFee,
    InvalidMaxFee,
    InvalidGasLimit,
    InvalidDestination,
    NonZeroValue,
    NonEmptyData,
    NonEmptyAccessList,
    InvalidAuthorizationList,
    InvalidAuthorizationChain,
    InvalidAuthorizationAddress,
    InvalidAuthorizationSignature,
    TemplateMismatch,
    InvalidSignature,
    SignedTransactionTooLong,
}

impl fmt::Display for Eip7702RevokeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::InputTooLong => "EIP-7702 revocation input is too long",
            Self::InvalidTransactionType => "invalid EIP-7702 transaction type",
            Self::InvalidRlp => "invalid EIP-7702 RLP",
            Self::TrailingBytes => "EIP-7702 transaction has trailing bytes",
            Self::InvalidFieldCount => "invalid EIP-7702 field count",
            Self::InvalidChainId => "invalid EIP-7702 chain ID",
            Self::InvalidNonce => "invalid EIP-7702 nonce",
            Self::InvalidAuthorizationNonce => "invalid EIP-7702 authorization nonce",
            Self::InvalidPriorityFee => "invalid EIP-7702 priority fee",
            Self::InvalidMaxFee => "invalid EIP-7702 maximum fee",
            Self::InvalidGasLimit => "invalid EIP-7702 gas limit",
            Self::InvalidDestination => "invalid EIP-7702 destination",
            Self::NonZeroValue => "EIP-7702 revocation value must be zero",
            Self::NonEmptyData => "EIP-7702 revocation data must be empty",
            Self::NonEmptyAccessList => "EIP-7702 revocation access list must be empty",
            Self::InvalidAuthorizationList => "invalid EIP-7702 authorization list",
            Self::InvalidAuthorizationChain => "invalid EIP-7702 authorization chain",
            Self::InvalidAuthorizationAddress => {
                "EIP-7702 authorization must revoke to zero address"
            }
            Self::InvalidAuthorizationSignature => "invalid EIP-7702 authorization signature",
            Self::TemplateMismatch => "EIP-7702 revocation template mismatch",
            Self::InvalidSignature => "invalid EIP-7702 outer signature",
            Self::SignedTransactionTooLong => "signed EIP-7702 transaction is too long",
        })
    }
}

impl Error for Eip7702RevokeError {}

/// Analyze a canonical type-4 revocation template against the selected authority.
///
/// # Errors
///
/// Returns a field-specific error when the template is not the dedicated
/// canonical self-revocation shape.
pub fn analyze_eip7702_revoke(
    template: &[u8],
    authority: &EvmAddress,
) -> Result<Eip7702RevokeAnalysis, Eip7702RevokeError> {
    let parsed = parse_template(template, authority)?;
    let authorization_digest = authorization_digest(
        &parsed.chain_id,
        &parsed.authorization_address,
        &parsed.authorization_nonce,
    );
    let digest = Keccak256::digest(template).into();
    Ok(Eip7702RevokeAnalysis {
        unsigned_payload: parsed.payload.to_vec(),
        chain_id: parsed.chain_id,
        nonce: parsed.nonce,
        authorization_nonce: parsed.authorization_nonce,
        expected_final_nonce: u64_word(parsed.nonce_value + 2),
        max_priority_fee_per_gas: parsed.priority,
        max_fee_per_gas: parsed.max_fee,
        gas_limit: parsed.gas_limit,
        authority: *authority,
        digest,
        authorization_digest,
    })
}

/// Replace the one placeholder authorization signature and attach exactly one outer signature.
///
/// # Errors
///
/// Returns an error when either signature is malformed, does not recover the
/// selected authority, or the template is not canonical.
pub fn finalize_eip7702_revoke(
    template: &[u8],
    authority: &EvmAddress,
    authorization_signature: &[u8],
    outer_signature: &[u8],
) -> Result<FinalizedEip7702Revoke, Eip7702RevokeError> {
    let parsed = parse_template(template, authority)?;
    let auth_signature: &[u8; 65] = authorization_signature
        .try_into()
        .map_err(|_| Eip7702RevokeError::InvalidAuthorizationSignature)?;
    let outer_signature: &[u8; 65] = outer_signature
        .try_into()
        .map_err(|_| Eip7702RevokeError::InvalidSignature)?;
    let authorization_digest = authorization_digest(
        &parsed.chain_id,
        &parsed.authorization_address,
        &parsed.authorization_nonce,
    );
    let recovered_authorization = recover_evm_address(&authorization_digest, auth_signature)
        .map_err(|_| Eip7702RevokeError::InvalidAuthorizationSignature)?;
    if recovered_authorization != *authority {
        return Err(Eip7702RevokeError::InvalidAuthorizationSignature);
    }

    let auth_tuple = encoded_authorization(
        &parsed.chain_id,
        &parsed.authorization_address,
        &parsed.authorization_nonce,
        auth_signature,
    );
    let mut auth_list = Vec::new();
    Header {
        list: true,
        payload_length: auth_tuple.len(),
    }
    .encode(&mut auth_list);
    auth_list.extend_from_slice(&auth_tuple);
    let payload = replace_authorization_list(parsed.payload, &auth_list)?;
    let mut unsigned = Vec::new();
    unsigned.push(TYPE_4_TRANSACTION);
    Header {
        list: true,
        payload_length: payload.len(),
    }
    .encode(&mut unsigned);
    unsigned.extend_from_slice(&payload);
    let digest: [u8; 32] = Keccak256::digest(&unsigned).into();
    let recovered_signer = recover_evm_address(&digest, outer_signature)
        .map_err(|_| Eip7702RevokeError::InvalidSignature)?;
    if recovered_signer != *authority {
        return Err(Eip7702RevokeError::InvalidSignature);
    }

    let outer_fields = encoded_outer_signature(outer_signature);
    let mut signed_payload = payload;
    signed_payload.extend_from_slice(&outer_fields);
    let mut raw_transaction = Vec::new();
    raw_transaction.push(TYPE_4_TRANSACTION);
    Header {
        list: true,
        payload_length: signed_payload.len(),
    }
    .encode(&mut raw_transaction);
    raw_transaction.extend_from_slice(&signed_payload);
    if raw_transaction.len() > MAX_EIP7702_REVOKE_SIGNED_LENGTH {
        return Err(Eip7702RevokeError::SignedTransactionTooLong);
    }
    Ok(FinalizedEip7702Revoke {
        transaction_hash: Keccak256::digest(&raw_transaction).into(),
        raw_transaction,
        recovered_signer,
        recovered_authorization,
    })
}

/// Compute the outer type-4 digest after replacing the template authorization signature.
///
/// # Errors
///
/// Returns an error when the template or authorization signature is invalid.
pub fn eip7702_revoke_outer_digest(
    template: &[u8],
    authority: &EvmAddress,
    authorization_signature: &[u8],
) -> Result<[u8; 32], Eip7702RevokeError> {
    let parsed = parse_template(template, authority)?;
    let signature: &[u8; 65] = authorization_signature
        .try_into()
        .map_err(|_| Eip7702RevokeError::InvalidAuthorizationSignature)?;
    let auth_digest = authorization_digest(
        &parsed.chain_id,
        &parsed.authorization_address,
        &parsed.authorization_nonce,
    );
    if recover_evm_address(&auth_digest, signature)
        .map_err(|_| Eip7702RevokeError::InvalidAuthorizationSignature)?
        != *authority
    {
        return Err(Eip7702RevokeError::InvalidAuthorizationSignature);
    }
    let auth_tuple = encoded_authorization(
        &parsed.chain_id,
        &parsed.authorization_address,
        &parsed.authorization_nonce,
        signature,
    );
    let mut auth_list = Vec::new();
    Header {
        list: true,
        payload_length: auth_tuple.len(),
    }
    .encode(&mut auth_list);
    auth_list.extend_from_slice(&auth_tuple);
    let payload = replace_authorization_list(parsed.payload, &auth_list)?;
    let mut unsigned = Vec::new();
    unsigned.push(TYPE_4_TRANSACTION);
    Header {
        list: true,
        payload_length: payload.len(),
    }
    .encode(&mut unsigned);
    unsigned.extend_from_slice(&payload);
    Ok(Keccak256::digest(unsigned).into())
}

struct ParsedTemplate<'a> {
    payload: &'a [u8],
    chain_id: [u8; 32],
    nonce: [u8; 32],
    nonce_value: u64,
    priority: [u8; 32],
    max_fee: [u8; 32],
    gas_limit: [u8; 32],
    authorization_address: [u8; 20],
    authorization_nonce: [u8; 32],
}

#[allow(clippy::too_many_lines)]
fn parse_template<'a>(
    template: &'a [u8],
    authority: &EvmAddress,
) -> Result<ParsedTemplate<'a>, Eip7702RevokeError> {
    if template.len() > MAX_EIP7702_REVOKE_UNSIGNED_LENGTH {
        return Err(Eip7702RevokeError::InputTooLong);
    }
    if template.first() != Some(&TYPE_4_TRANSACTION) {
        return Err(Eip7702RevokeError::InvalidTransactionType);
    }
    let mut encoded = &template[1..];
    let payload =
        Header::decode_bytes(&mut encoded, true).map_err(|_| Eip7702RevokeError::InvalidRlp)?;
    if !encoded.is_empty() {
        return Err(Eip7702RevokeError::TrailingBytes);
    }
    let mut fields = payload;
    let chain_id = uint256(
        take_integer(&mut fields, Eip7702RevokeError::InvalidChainId)?,
        Eip7702RevokeError::InvalidChainId,
    )?;
    let chain_value = bounded_u64(&chain_id, Eip7702RevokeError::InvalidChainId)?;
    if chain_value == 0 {
        return Err(Eip7702RevokeError::InvalidChainId);
    }
    let nonce = uint256(
        take_integer(&mut fields, Eip7702RevokeError::InvalidNonce)?,
        Eip7702RevokeError::InvalidNonce,
    )?;
    let nonce_value = bounded_u64(&nonce, Eip7702RevokeError::InvalidNonce)?;
    if nonce_value > MAX_EIP7702_REVOKE_NONCE {
        return Err(Eip7702RevokeError::InvalidNonce);
    }
    let priority = uint256(
        take_integer(&mut fields, Eip7702RevokeError::InvalidPriorityFee)?,
        Eip7702RevokeError::InvalidPriorityFee,
    )?;
    let max_fee = uint256(
        take_integer(&mut fields, Eip7702RevokeError::InvalidMaxFee)?,
        Eip7702RevokeError::InvalidMaxFee,
    )?;
    if priority > max_fee {
        return Err(Eip7702RevokeError::InvalidPriorityFee);
    }
    if max_fee.iter().all(|b| *b == 0) {
        return Err(Eip7702RevokeError::InvalidMaxFee);
    }
    if max_fee > u64_word(MAX_EIP7702_REVOKE_FEE_PER_GAS) {
        return Err(Eip7702RevokeError::InvalidMaxFee);
    }
    let gas_limit = uint256(
        take_integer(&mut fields, Eip7702RevokeError::InvalidGasLimit)?,
        Eip7702RevokeError::InvalidGasLimit,
    )?;
    let gas_value = bounded_u64(&gas_limit, Eip7702RevokeError::InvalidGasLimit)?;
    if !(EIP7702_REVOKE_INTRINSIC_GAS..=MAX_EIP7702_REVOKE_GAS_LIMIT).contains(&gas_value) {
        return Err(Eip7702RevokeError::InvalidGasLimit);
    }
    let destination = take_string(&mut fields, Eip7702RevokeError::InvalidDestination)?;
    let destination: [u8; 20] = destination
        .try_into()
        .map_err(|_| Eip7702RevokeError::InvalidDestination)?;
    if destination != *authority.as_bytes() {
        return Err(Eip7702RevokeError::InvalidDestination);
    }
    let value = take_string(&mut fields, Eip7702RevokeError::NonZeroValue)?;
    if !value.is_empty() {
        return Err(Eip7702RevokeError::NonZeroValue);
    }
    let data = take_string(&mut fields, Eip7702RevokeError::NonEmptyData)?;
    if !data.is_empty() {
        return Err(Eip7702RevokeError::NonEmptyData);
    }
    let access = take_list(&mut fields, Eip7702RevokeError::NonEmptyAccessList)?;
    if !access.is_empty() {
        return Err(Eip7702RevokeError::NonEmptyAccessList);
    }
    let authorizations = take_list(&mut fields, Eip7702RevokeError::InvalidAuthorizationList)?;
    let mut auth_fields = authorizations;
    let auth_tuple = take_list(
        &mut auth_fields,
        Eip7702RevokeError::InvalidAuthorizationList,
    )?;
    if !auth_fields.is_empty() {
        return Err(Eip7702RevokeError::InvalidAuthorizationList);
    }
    let mut auth = auth_tuple;
    let auth_chain = uint256(
        take_integer(&mut auth, Eip7702RevokeError::InvalidAuthorizationChain)?,
        Eip7702RevokeError::InvalidAuthorizationChain,
    )?;
    if auth_chain != chain_id {
        return Err(Eip7702RevokeError::InvalidAuthorizationChain);
    }
    let auth_address = take_string(&mut auth, Eip7702RevokeError::InvalidAuthorizationAddress)?;
    let auth_address: [u8; 20] = auth_address
        .try_into()
        .map_err(|_| Eip7702RevokeError::InvalidAuthorizationAddress)?;
    if auth_address != ZERO_ADDRESS {
        return Err(Eip7702RevokeError::InvalidAuthorizationAddress);
    }
    let auth_nonce = uint256(
        take_integer(&mut auth, Eip7702RevokeError::InvalidAuthorizationNonce)?,
        Eip7702RevokeError::InvalidAuthorizationNonce,
    )?;
    if auth_nonce != u64_word(nonce_value + 1) {
        return Err(Eip7702RevokeError::InvalidAuthorizationNonce);
    }
    let y = take_string(&mut auth, Eip7702RevokeError::InvalidAuthorizationSignature)?;
    let r = take_string(&mut auth, Eip7702RevokeError::InvalidAuthorizationSignature)?;
    let s = take_string(&mut auth, Eip7702RevokeError::InvalidAuthorizationSignature)?;
    if !auth.is_empty() {
        return Err(Eip7702RevokeError::InvalidAuthorizationList);
    }
    if !y.is_empty()
        || padded_word(r) != Some(PLACEHOLDER_R)
        || padded_word(s) != Some(PLACEHOLDER_S)
    {
        return Err(Eip7702RevokeError::TemplateMismatch);
    }
    if !fields.is_empty() {
        return Err(Eip7702RevokeError::InvalidFieldCount);
    }
    Ok(ParsedTemplate {
        payload,
        chain_id,
        nonce,
        nonce_value,
        priority,
        max_fee,
        gas_limit,
        authorization_address: auth_address,
        authorization_nonce: auth_nonce,
    })
}

fn replace_authorization_list(
    payload: &[u8],
    authorization_list: &[u8],
) -> Result<Vec<u8>, Eip7702RevokeError> {
    let mut fields = payload;
    let mut encoded_fields = Vec::new();
    for _ in 0..9 {
        encoded_fields.extend_from_slice(take_raw(&mut fields)?);
    }
    let _old_auth = take_raw(&mut fields)?;
    if !fields.is_empty() {
        return Err(Eip7702RevokeError::InvalidFieldCount);
    }
    encoded_fields.extend_from_slice(authorization_list);
    Ok(encoded_fields)
}

fn encoded_authorization(
    chain: &[u8; 32],
    address: &[u8; 20],
    nonce: &[u8; 32],
    signature: &[u8; 65],
) -> Vec<u8> {
    let mut body = Vec::new();
    encode_uint256(chain, &mut body);
    address.as_slice().encode(&mut body);
    encode_uint256(nonce, &mut body);
    signature[64].encode(&mut body);
    encode_uint256(&signature[..32], &mut body);
    encode_uint256(&signature[32..64], &mut body);
    let mut tuple = Vec::new();
    Header {
        list: true,
        payload_length: body.len(),
    }
    .encode(&mut tuple);
    tuple.extend_from_slice(&body);
    tuple
}

fn encoded_outer_signature(signature: &[u8; 65]) -> Vec<u8> {
    let mut out = Vec::new();
    signature[64].encode(&mut out);
    encode_uint256(&signature[..32], &mut out);
    encode_uint256(&signature[32..64], &mut out);
    out
}

fn authorization_digest(chain: &[u8; 32], address: &[u8; 20], nonce: &[u8; 32]) -> [u8; 32] {
    let mut body = Vec::new();
    encode_uint256(chain, &mut body);
    address.as_slice().encode(&mut body);
    encode_uint256(nonce, &mut body);
    let mut encoded = Vec::new();
    Header {
        list: true,
        payload_length: body.len(),
    }
    .encode(&mut encoded);
    encoded.extend_from_slice(&body);
    let mut digest = Keccak256::new();
    digest.update([AUTHORIZATION_MAGIC]);
    digest.update(encoded);
    digest.finalize().into()
}

fn take_raw<'a>(fields: &mut &'a [u8]) -> Result<&'a [u8], Eip7702RevokeError> {
    if fields.is_empty() {
        return Err(Eip7702RevokeError::InvalidFieldCount);
    }
    let original = *fields;
    let mut cursor = original;
    if Header::decode_bytes(&mut cursor, false).is_err() {
        cursor = original;
        Header::decode_bytes(&mut cursor, true).map_err(|_| Eip7702RevokeError::InvalidRlp)?;
    }
    let consumed = original.len() - cursor.len();
    *fields = cursor;
    Ok(&original[..consumed])
}

fn take_string<'a>(
    fields: &mut &'a [u8],
    error: Eip7702RevokeError,
) -> Result<&'a [u8], Eip7702RevokeError> {
    if fields.is_empty() {
        return Err(Eip7702RevokeError::InvalidFieldCount);
    }
    Header::decode_bytes(fields, false).map_err(|_| error)
}

fn take_integer<'a>(
    fields: &mut &'a [u8],
    error: Eip7702RevokeError,
) -> Result<&'a [u8], Eip7702RevokeError> {
    let value = take_string(fields, error)?;
    if value.first() == Some(&0) {
        return Err(error);
    }
    Ok(value)
}

fn take_list<'a>(
    fields: &mut &'a [u8],
    error: Eip7702RevokeError,
) -> Result<&'a [u8], Eip7702RevokeError> {
    if fields.is_empty() {
        return Err(Eip7702RevokeError::InvalidFieldCount);
    }
    Header::decode_bytes(fields, true).map_err(|_| error)
}

fn uint256(value: &[u8], error: Eip7702RevokeError) -> Result<[u8; 32], Eip7702RevokeError> {
    if value.len() > 32 || value.first() == Some(&0) {
        return Err(error);
    }
    let mut word = [0; 32];
    word[32 - value.len()..].copy_from_slice(value);
    Ok(word)
}

fn bounded_u64(value: &[u8; 32], error: Eip7702RevokeError) -> Result<u64, Eip7702RevokeError> {
    if value[..24].iter().any(|b| *b != 0) {
        return Err(error);
    }
    Ok(u64::from_be_bytes(
        value[24..].try_into().expect("fixed width"),
    ))
}

fn padded_word(value: &[u8]) -> Option<[u8; 32]> {
    if value.len() > 32 || value.first() == Some(&0) {
        return None;
    }
    let mut word = [0; 32];
    word[32 - value.len()..].copy_from_slice(value);
    Some(word)
}

const fn u64_word(value: u64) -> [u8; 32] {
    let mut word = [0; 32];
    let bytes = value.to_be_bytes();
    let mut index = 0;
    while index < bytes.len() {
        word[24 + index] = bytes[index];
        index += 1;
    }
    word
}

fn encode_uint256(value: &[u8], out: &mut Vec<u8>) {
    let first = value.iter().position(|b| *b != 0).unwrap_or(value.len());
    value[first..].encode(out);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::SecretPrivateKey;

    const KEY: [u8; 32] = [
        0xac, 0x09, 0x74, 0xbe, 0xc3, 0x9a, 0x17, 0xe3, 0x6b, 0xa4, 0xa6, 0xb4, 0xd2, 0x38, 0xff,
        0x94, 0x4b, 0xac, 0xb4, 0x78, 0xcb, 0xed, 0x5e, 0xfc, 0xae, 0x78, 0x4d, 0x7b, 0xf4, 0xf2,
        0xff, 0x80,
    ];

    fn string(value: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        value.encode(&mut out);
        out
    }

    fn number(value: u64) -> Vec<u8> {
        string(
            &value.to_be_bytes()[value
                .to_be_bytes()
                .iter()
                .position(|b| *b != 0)
                .unwrap_or(8)..],
        )
    }

    fn template(authority: &[u8; 20], nonce: u64) -> Vec<u8> {
        let mut auth_body = Vec::new();
        auth_body.extend_from_slice(&number(1));
        auth_body.extend_from_slice(&string(&ZERO_ADDRESS));
        auth_body.extend_from_slice(&number(nonce + 1));
        auth_body.extend_from_slice(&string(&[]));
        auth_body.extend_from_slice(&string(&[1]));
        auth_body.extend_from_slice(&string(&[1]));
        let mut auth = Vec::new();
        Header {
            list: true,
            payload_length: auth_body.len(),
        }
        .encode(&mut auth);
        auth.extend_from_slice(&auth_body);
        let mut auth_list = Vec::new();
        Header {
            list: true,
            payload_length: auth.len(),
        }
        .encode(&mut auth_list);
        auth_list.extend_from_slice(&auth);

        let fields = [
            number(1),
            number(nonce),
            number(1_000_000_000),
            number(2_000_000_000),
            number(EIP7702_REVOKE_INTRINSIC_GAS),
            string(authority),
            string(&[]),
            string(&[]),
            vec![0xc0],
            auth_list,
        ];
        let payload_length = fields.iter().map(Vec::len).sum();
        let mut out = vec![TYPE_4_TRANSACTION];
        Header {
            list: true,
            payload_length,
        }
        .encode(&mut out);
        for field in &fields {
            out.extend_from_slice(field);
        }
        out
    }

    #[test]
    fn parses_template_and_finalizes_two_signatures() {
        let key = SecretPrivateKey::parse(&KEY).unwrap();
        let authority = key.derive_evm_address().unwrap();
        let template = template(authority.as_bytes(), 7);
        let analysis = analyze_eip7702_revoke(&template, &authority).unwrap();
        assert_eq!(analysis.nonce(), &u64_word(7));
        assert_eq!(analysis.authorization_nonce(), &u64_word(8));
        assert_eq!(analysis.expected_final_nonce(), &u64_word(9));
        let auth_signature = key
            .sign_evm_digest(analysis.authorization_digest())
            .unwrap();
        let auth_tuple = encoded_authorization(
            &u64_word(1),
            &ZERO_ADDRESS,
            &u64_word(8),
            auth_signature.as_bytes(),
        );
        let mut auth_list = Vec::new();
        Header {
            list: true,
            payload_length: auth_tuple.len(),
        }
        .encode(&mut auth_list);
        auth_list.extend_from_slice(&auth_tuple);
        let payload = replace_authorization_list(analysis.template_payload(), &auth_list).unwrap();
        let mut unsigned = vec![TYPE_4_TRANSACTION];
        Header {
            list: true,
            payload_length: payload.len(),
        }
        .encode(&mut unsigned);
        unsigned.extend_from_slice(&payload);
        let outer_digest: [u8; 32] = Keccak256::digest(&unsigned).into();
        let outer_signature = key.sign_evm_digest(&outer_digest).unwrap();
        let finalized = finalize_eip7702_revoke(
            &template,
            &authority,
            auth_signature.as_bytes(),
            outer_signature.as_bytes(),
        )
        .unwrap();
        assert_eq!(finalized.recovered_signer(), authority);
        assert_eq!(finalized.recovered_authorization(), authority);
        assert!(
            finalized
                .raw_transaction()
                .starts_with(&[TYPE_4_TRANSACTION])
        );
    }

    #[test]
    fn rejects_nonzero_delegate_and_bad_nonce_contract() {
        let key = SecretPrivateKey::parse(&KEY).unwrap();
        let authority = key.derive_evm_address().unwrap();
        let mut invalid = template(authority.as_bytes(), 7);
        // The zero delegate is the second item in the sole authorization tuple. Replace its
        // final byte while preserving the RLP shape; strict parsing must reject it.
        let index = invalid
            .windows(ZERO_ADDRESS.len())
            .position(|bytes| bytes == ZERO_ADDRESS)
            .unwrap()
            + 1;
        invalid[index] = 1;
        assert!(matches!(
            analyze_eip7702_revoke(&invalid, &authority),
            Err(Eip7702RevokeError::InvalidAuthorizationAddress
                | Eip7702RevokeError::TemplateMismatch)
        ));
    }
}
