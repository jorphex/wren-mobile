//! Exact, admitted ERC-20 `transfer(address,uint256)` EIP-1559 profile.

use std::{error::Error, fmt};

use alloy_rlp::{Encodable, Header};
use sha3::{Digest, Keccak256};

use crate::{EvmAddress, recover_evm_address};

pub const MAX_ERC20_TRANSFER_UNSIGNED_LENGTH: usize = 1_024;
pub const MAX_ERC20_TRANSFER_SIGNED_LENGTH: usize = 1_024;
pub const MAX_ERC20_TRANSFER_GAS_LIMIT: u64 = 12_500_000;
pub const MAX_ERC20_TRANSFER_FEE_PER_GAS: u64 = 9_999_000_000_000;
pub const ERC20_TRANSFER_REVIEW_SCHEMA_VERSION: u8 = 1;
const TYPE_2: u8 = 2;
const TRANSFER_SELECTOR: [u8; 4] = [0xa9, 0x05, 0x9c, 0xbb];
const REVIEW_DOMAIN: &[u8] = b"wren.erc20-transfer-core-analysis.v1";

/// Fixed-width authority supplied by a native admission boundary, never derived from dapp input.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Erc20TransferAdmission {
    pub selected_signer: EvmAddress,
    pub chain_id: [u8; 32],
    pub config_fingerprint: [u8; 32],
    pub token_contract: EvmAddress,
    /// Opaque canonical fingerprint for the exact persisted token identity.
    pub token_identity: [u8; 32],
    /// Persisted token decimals used to render the exact base-unit amount.
    pub token_decimals: u8,
    /// Canonical framed preflight/review evidence fingerprint owned by the native admission layer.
    pub preflight_review_fingerprint: [u8; 32],
}

impl Erc20TransferAdmission {
    #[must_use]
    pub fn is_well_formed(&self) -> bool {
        !is_zero(&self.chain_id)
            && !is_zero_address(self.selected_signer.as_bytes())
            && !is_zero(&self.config_fingerprint)
            && !is_zero_address(self.token_contract.as_bytes())
            && !is_zero(&self.token_identity)
            && !is_zero(&self.preflight_review_fingerprint)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Erc20TransferAnalysis {
    unsigned_payload: Vec<u8>,
    chain_id: [u8; 32],
    nonce: [u8; 32],
    max_priority_fee_per_gas: [u8; 32],
    max_fee_per_gas: [u8; 32],
    gas_limit: [u8; 32],
    token_contract: EvmAddress,
    recipient: EvmAddress,
    amount: [u8; 32],
    digest: [u8; 32],
    review_commitment: [u8; 32],
}

impl Erc20TransferAnalysis {
    #[must_use]
    pub const fn chain_id(&self) -> &[u8; 32] {
        &self.chain_id
    }
    #[must_use]
    pub const fn nonce(&self) -> &[u8; 32] {
        &self.nonce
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
    pub const fn token_contract(&self) -> EvmAddress {
        self.token_contract
    }
    #[must_use]
    pub const fn recipient(&self) -> EvmAddress {
        self.recipient
    }
    #[must_use]
    pub const fn amount(&self) -> &[u8; 32] {
        &self.amount
    }
    #[must_use]
    pub const fn digest(&self) -> &[u8; 32] {
        &self.digest
    }
    #[must_use]
    pub const fn review_commitment(&self) -> &[u8; 32] {
        &self.review_commitment
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FinalizedErc20Transfer {
    raw_transaction: Vec<u8>,
    transaction_hash: [u8; 32],
    recovered_signer: EvmAddress,
}
impl FinalizedErc20Transfer {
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
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Erc20TransferError {
    InvalidAdmission,
    InputTooLong,
    InvalidTransactionType,
    InvalidRlp,
    TrailingBytes,
    InvalidFieldCount,
    InvalidChainId,
    InvalidNonce,
    InvalidMaxPriorityFeePerGas,
    InvalidMaxFeePerGas,
    InvalidGasLimit,
    InvalidTokenContract,
    NonZeroNativeValue,
    InvalidCalldata,
    NonEmptyAccessList,
    ReviewMismatch,
    InvalidSignature,
    SignerMismatch,
}
impl fmt::Display for Erc20TransferError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("invalid exact ERC-20 transfer")
    }
}
impl Error for Erc20TransferError {}

/// # Errors
///
/// Returns a field-specific error unless the bytes are one exact, admitted ERC-20 transfer.
pub fn analyze_erc20_transfer(
    unsigned: &[u8],
    admission: &Erc20TransferAdmission,
) -> Result<Erc20TransferAnalysis, Erc20TransferError> {
    if !admission.is_well_formed() {
        return Err(Erc20TransferError::InvalidAdmission);
    }
    if unsigned.len() > MAX_ERC20_TRANSFER_UNSIGNED_LENGTH {
        return Err(Erc20TransferError::InputTooLong);
    }
    if unsigned.first() != Some(&TYPE_2) {
        return Err(Erc20TransferError::InvalidTransactionType);
    }
    let mut encoded = &unsigned[1..];
    let payload =
        Header::decode_bytes(&mut encoded, true).map_err(|_| Erc20TransferError::InvalidRlp)?;
    if !encoded.is_empty() {
        return Err(Erc20TransferError::TrailingBytes);
    }
    let mut fields = payload;
    let chain = take_integer(&mut fields, Erc20TransferError::InvalidChainId)?;
    let nonce = take_integer(&mut fields, Erc20TransferError::InvalidNonce)?;
    let priority = take_integer(&mut fields, Erc20TransferError::InvalidMaxPriorityFeePerGas)?;
    let fee = take_integer(&mut fields, Erc20TransferError::InvalidMaxFeePerGas)?;
    let gas = take_integer(&mut fields, Erc20TransferError::InvalidGasLimit)?;
    let token = take_string(&mut fields)?;
    let value = take_integer(&mut fields, Erc20TransferError::NonZeroNativeValue)?;
    let data = take_string(&mut fields)?;
    let access_list = take_list(&mut fields)?;
    if !fields.is_empty() {
        return Err(Erc20TransferError::InvalidFieldCount);
    }
    let chain_id = uint256(chain, Erc20TransferError::InvalidChainId)?;
    if chain_id != admission.chain_id {
        return Err(Erc20TransferError::InvalidChainId);
    }
    let nonce = u64_word(bounded_u64(nonce, Erc20TransferError::InvalidNonce)?);
    let max_priority_fee_per_gas =
        uint256(priority, Erc20TransferError::InvalidMaxPriorityFeePerGas)?;
    let max_fee_per_gas = uint256(fee, Erc20TransferError::InvalidMaxFeePerGas)?;
    if max_priority_fee_per_gas > max_fee_per_gas {
        return Err(Erc20TransferError::InvalidMaxPriorityFeePerGas);
    }
    if max_fee_per_gas > u64_word(MAX_ERC20_TRANSFER_FEE_PER_GAS) {
        return Err(Erc20TransferError::InvalidMaxFeePerGas);
    }
    let gas_limit_value = bounded_u64(gas, Erc20TransferError::InvalidGasLimit)?;
    if !(1..=MAX_ERC20_TRANSFER_GAS_LIMIT).contains(&gas_limit_value) {
        return Err(Erc20TransferError::InvalidGasLimit);
    }
    let token_contract: [u8; 20] = token
        .try_into()
        .map_err(|_| Erc20TransferError::InvalidTokenContract)?;
    if token_contract != *admission.token_contract.as_bytes() {
        return Err(Erc20TransferError::InvalidTokenContract);
    }
    if !is_zero(&uint256(value, Erc20TransferError::NonZeroNativeValue)?) {
        return Err(Erc20TransferError::NonZeroNativeValue);
    }
    if !access_list.is_empty() {
        return Err(Erc20TransferError::NonEmptyAccessList);
    }
    let (recipient, amount) = decode_transfer_calldata(data)?;
    let digest = Keccak256::digest(unsigned).into();
    let review_commitment = commitment(&digest, admission, &recipient, &amount);
    Ok(Erc20TransferAnalysis {
        unsigned_payload: payload.to_vec(),
        chain_id,
        nonce,
        max_priority_fee_per_gas,
        max_fee_per_gas,
        gas_limit: u64_word(gas_limit_value),
        token_contract: EvmAddress(token_contract),
        recipient: EvmAddress(recipient),
        amount,
        digest,
        review_commitment,
    })
}

/// # Errors
///
/// Returns the analyzer error, commitment mismatch, invalid low-S signature, or signer mismatch.
pub fn finalize_erc20_transfer(
    unsigned: &[u8],
    admission: &Erc20TransferAdmission,
    reviewed_commitment: &[u8; 32],
    signature: &[u8],
) -> Result<FinalizedErc20Transfer, Erc20TransferError> {
    let analysis = analyze_erc20_transfer(unsigned, admission)?;
    if analysis.review_commitment() != reviewed_commitment {
        return Err(Erc20TransferError::ReviewMismatch);
    }
    let signature: &[u8; 65] = signature
        .try_into()
        .map_err(|_| Erc20TransferError::InvalidSignature)?;
    let recovered_signer = recover_evm_address(analysis.digest(), signature)
        .map_err(|_| Erc20TransferError::InvalidSignature)?;
    if recovered_signer != admission.selected_signer {
        return Err(Erc20TransferError::SignerMismatch);
    }
    let mut signature_fields = Vec::with_capacity(67);
    signature[64].encode(&mut signature_fields);
    encode_uint256(&signature[..32], &mut signature_fields);
    encode_uint256(&signature[32..64], &mut signature_fields);
    let payload_length = analysis.unsigned_payload.len() + signature_fields.len();
    let mut raw_transaction = Vec::with_capacity(payload_length + 4);
    raw_transaction.push(TYPE_2);
    Header {
        list: true,
        payload_length,
    }
    .encode(&mut raw_transaction);
    raw_transaction.extend_from_slice(&analysis.unsigned_payload);
    raw_transaction.extend_from_slice(&signature_fields);
    if raw_transaction.len() > MAX_ERC20_TRANSFER_SIGNED_LENGTH {
        return Err(Erc20TransferError::InputTooLong);
    }
    Ok(FinalizedErc20Transfer {
        transaction_hash: Keccak256::digest(&raw_transaction).into(),
        raw_transaction,
        recovered_signer,
    })
}

fn decode_transfer_calldata(data: &[u8]) -> Result<([u8; 20], [u8; 32]), Erc20TransferError> {
    if data.len() != 68 || data[..4] != TRANSFER_SELECTOR || data[4..16].iter().any(|b| *b != 0) {
        return Err(Erc20TransferError::InvalidCalldata);
    }
    let recipient: [u8; 20] = data[16..36]
        .try_into()
        .map_err(|_| Erc20TransferError::InvalidCalldata)?;
    let amount: [u8; 32] = data[36..68]
        .try_into()
        .map_err(|_| Erc20TransferError::InvalidCalldata)?;
    if is_zero_address(&recipient) {
        return Err(Erc20TransferError::InvalidCalldata);
    }
    Ok((recipient, amount))
}
fn commitment(
    digest: &[u8; 32],
    admission: &Erc20TransferAdmission,
    recipient: &[u8; 20],
    amount: &[u8; 32],
) -> [u8; 32] {
    let mut hasher = Keccak256::new();
    hasher.update(REVIEW_DOMAIN);
    hasher.update(digest);
    hasher.update(admission.selected_signer.as_bytes());
    hasher.update(admission.chain_id);
    hasher.update(admission.config_fingerprint);
    hasher.update(admission.token_contract.as_bytes());
    hasher.update(admission.token_identity);
    hasher.update([admission.token_decimals]);
    hasher.update(admission.preflight_review_fingerprint);
    hasher.update(recipient);
    hasher.update(amount);
    hasher.finalize().into()
}
fn take_integer<'a>(
    fields: &mut &'a [u8],
    error: Erc20TransferError,
) -> Result<&'a [u8], Erc20TransferError> {
    let value = take_string(fields)?;
    if value.first() == Some(&0) {
        Err(error)
    } else {
        Ok(value)
    }
}
fn take_string<'a>(fields: &mut &'a [u8]) -> Result<&'a [u8], Erc20TransferError> {
    if fields.is_empty() {
        return Err(Erc20TransferError::InvalidFieldCount);
    }
    Header::decode_bytes(fields, false).map_err(|_| Erc20TransferError::InvalidRlp)
}
fn take_list<'a>(fields: &mut &'a [u8]) -> Result<&'a [u8], Erc20TransferError> {
    if fields.is_empty() {
        return Err(Erc20TransferError::InvalidFieldCount);
    }
    Header::decode_bytes(fields, true).map_err(|_| Erc20TransferError::InvalidRlp)
}
fn uint256(value: &[u8], error: Erc20TransferError) -> Result<[u8; 32], Erc20TransferError> {
    if value.len() > 32 || value.first() == Some(&0) {
        return Err(error);
    }
    let mut word = [0; 32];
    word[32 - value.len()..].copy_from_slice(value);
    Ok(word)
}
fn bounded_u64(value: &[u8], error: Erc20TransferError) -> Result<u64, Erc20TransferError> {
    if value.len() > 8 || value.first() == Some(&0) {
        return Err(error);
    }
    let mut bytes = [0; 8];
    bytes[8 - value.len()..].copy_from_slice(value);
    Ok(u64::from_be_bytes(bytes))
}
const fn u64_word(value: u64) -> [u8; 32] {
    let mut word = [0; 32];
    let bytes = value.to_be_bytes();
    let mut index = 0;
    while index < 8 {
        word[24 + index] = bytes[index];
        index += 1;
    }
    word
}
fn is_zero(value: &[u8; 32]) -> bool {
    value.iter().all(|b| *b == 0)
}
fn is_zero_address(value: &[u8; 20]) -> bool {
    value.iter().all(|b| *b == 0)
}
fn encode_uint256(value: &[u8], out: &mut Vec<u8>) {
    let index = value.iter().position(|b| *b != 0).unwrap_or(value.len());
    value[index..].encode(out);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::SecretPrivateKey;
    fn field(value: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        value.encode(&mut out);
        out
    }
    fn tx(data: &[u8], value: &[u8], token: &[u8; 20]) -> Vec<u8> {
        let fields = [
            field(&[1]),
            field(&[]),
            field(&[1]),
            field(&[2]),
            field(&[0x52, 0x08]),
            field(token),
            field(value),
            field(data),
            vec![0xc0],
        ];
        let length = fields.iter().map(Vec::len).sum();
        let mut out = vec![2];
        Header {
            list: true,
            payload_length: length,
        }
        .encode(&mut out);
        for x in fields {
            out.extend(x);
        }
        out
    }
    fn admission(token: [u8; 20]) -> Erc20TransferAdmission {
        Erc20TransferAdmission {
            selected_signer: EvmAddress([1; 20]),
            chain_id: u64_word(1),
            config_fingerprint: [2; 32],
            token_contract: EvmAddress(token),
            token_identity: [3; 32],
            token_decimals: 18,
            preflight_review_fingerprint: [4; 32],
        }
    }
    fn hex_bytes(value: &str) -> Vec<u8> {
        assert!(value.len().is_multiple_of(2));
        value
            .as_bytes()
            .chunks_exact(2)
            .map(|pair| {
                let digit = |byte: u8| match byte {
                    b'0'..=b'9' => byte - b'0',
                    b'a'..=b'f' => byte - b'a' + 10,
                    _ => panic!("invalid test hex"),
                };
                (digit(pair[0]) << 4) | digit(pair[1])
            })
            .collect()
    }
    #[test]
    fn exact_transfer_only() {
        let token = [0x11; 20];
        let mut data = vec![0xa9, 5, 0x9c, 0xbb];
        data.extend([0; 12]);
        data.extend([0x22; 20]);
        data.extend([0; 31]);
        data.push(1);
        let valid = tx(&data, &[], &token);
        let a = analyze_erc20_transfer(&valid, &admission(token)).unwrap();
        assert_eq!(a.recipient().as_bytes(), &[0x22; 20]);
        assert_eq!(a.amount()[31], 1);
        let mut zero_data = data.clone();
        zero_data[67] = 0;
        let zero = analyze_erc20_transfer(&tx(&zero_data, &[], &token), &admission(token)).unwrap();
        assert!(zero.amount().iter().all(|byte| *byte == 0));
        for bad in [vec![], vec![0x09, 0x5e, 0xa7, 0xb3], data[..67].to_vec()] {
            assert_eq!(
                analyze_erc20_transfer(&tx(&bad, &[], &token), &admission(token)).unwrap_err(),
                Erc20TransferError::InvalidCalldata
            );
        }
        assert_eq!(
            analyze_erc20_transfer(&tx(&data, &[1], &token), &admission(token)).unwrap_err(),
            Erc20TransferError::NonZeroNativeValue
        );
    }

    #[test]
    fn production_shaped_base_usdc_transfer_is_admitted() {
        let unsigned = hex_bytes(
            "02f869822105193283608f6f82ee6194833589fcd6edb6e08f4c7c32d4f71b54bda0291380b844a9059cbb00000000000000000000000028c6c06298d514db089934071355e5743bf21d600000000000000000000000000000000000000000000000000000000000000001c0",
        );
        let mut admitted = admission(
            hex_bytes("833589fcd6edb6e08f4c7c32d4f71b54bda02913")
                .try_into()
                .unwrap(),
        );
        admitted.selected_signer = EvmAddress::from_bytes(
            hex_bytes("28c6c06298d514db089934071355e5743bf21d60")
                .try_into()
                .unwrap(),
        );
        admitted.chain_id = u64_word(8453);
        admitted.token_decimals = 6;
        let analysis = analyze_erc20_transfer(&unsigned, &admitted).unwrap();
        assert_eq!(analysis.chain_id(), &u64_word(8453));
        assert_eq!(analysis.amount()[31], 1);
        assert_eq!(analysis.recipient(), admitted.selected_signer);
    }

    #[test]
    fn finalizer_rechecks_commitment_and_recovered_signer() {
        let token = [0x11; 20];
        let mut data = vec![0xa9, 5, 0x9c, 0xbb];
        data.extend([0; 12]);
        data.extend([0x22; 20]);
        data.extend([0; 31]);
        data.push(1);
        let unsigned = tx(&data, &[], &token);
        let key = SecretPrivateKey::parse(&[
            0xac, 0x09, 0x74, 0xbe, 0xc3, 0x9a, 0x17, 0xe3, 0x6b, 0xa4, 0xa6, 0xb4, 0xd2, 0x38,
            0xff, 0x94, 0x4b, 0xac, 0xb4, 0x78, 0xcb, 0xed, 0x5e, 0xfc, 0xae, 0x78, 0x4d, 0x7b,
            0xf4, 0xf2, 0xff, 0x80,
        ])
        .unwrap();
        let mut admitted = admission(token);
        admitted.selected_signer = key.derive_evm_address().unwrap();
        let analysis = analyze_erc20_transfer(&unsigned, &admitted).unwrap();
        let mut changed_decimals = admitted;
        changed_decimals.token_decimals = 19;
        assert_ne!(
            analysis.review_commitment(),
            analyze_erc20_transfer(&unsigned, &changed_decimals)
                .unwrap()
                .review_commitment()
        );
        let mut changed_preflight = admitted;
        changed_preflight.preflight_review_fingerprint[0] ^= 1;
        assert_ne!(
            analysis.review_commitment(),
            analyze_erc20_transfer(&unsigned, &changed_preflight)
                .unwrap()
                .review_commitment()
        );
        let signature = key.sign_evm_digest(analysis.digest()).unwrap();
        assert_eq!(
            finalize_erc20_transfer(
                &unsigned,
                &admitted,
                analysis.review_commitment(),
                signature.as_bytes()
            )
            .unwrap()
            .recovered_signer(),
            admitted.selected_signer
        );
        let mut altered = *analysis.review_commitment();
        altered[0] ^= 1;
        assert_eq!(
            finalize_erc20_transfer(&unsigned, &admitted, &altered, signature.as_bytes())
                .unwrap_err(),
            Erc20TransferError::ReviewMismatch
        );
    }
}
