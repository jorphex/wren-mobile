//! Strict analysis and finalization for Wren's single-contract-call EIP-1559 profile.

use std::{error::Error, fmt};

use alloy_rlp::{Encodable, Header};
use sha3::{Digest, Keccak256};

use crate::rlp_integer::{bounded_u64, encode_uint256, is_zero, u64_word, uint256};
use crate::{EvmAddress, recover_evm_address};

/// Maximum accepted canonical unsigned or signed contract-call envelope length.
pub const MAX_CONTRACT_CALL_UNSIGNED_LENGTH: usize = MAX_CONTRACT_CALL_DATA_LENGTH + 256;
/// Maximum accepted canonical signed contract-call envelope length.
pub const MAX_CONTRACT_CALL_SIGNED_LENGTH: usize = MAX_CONTRACT_CALL_UNSIGNED_LENGTH;
/// Maximum calldata length admitted by the contract-call profile.
pub const MAX_CONTRACT_CALL_DATA_LENGTH: usize = 49_152;
/// Maximum sender or target code observation length.
pub const MAX_CONTRACT_CALL_CODE_LENGTH: usize = 24_576;
/// Maximum gas limit admitted by the contract-call profile.
pub const MAX_CONTRACT_CALL_GAS_LIMIT: u64 = 12_500_000;
/// Maximum fee cap admitted by the contract-call profile, in wei per gas.
pub const MAX_CONTRACT_CALL_FEE_PER_GAS: u64 = 9_999_000_000_000;
/// Maximum nonce that can be represented exactly by the application boundary.
pub const MAX_CONTRACT_CALL_NONCE: u64 = 9_007_199_254_740_991;

/// Version of the fixed native review schema derived from this analysis.
pub const CONTRACT_CALL_REVIEW_SCHEMA_VERSION: u8 = 1;
pub const CONTRACT_CALL_RISK_OPAQUE: u8 = 0x01;
pub const CONTRACT_CALL_RISK_NATIVE_VALUE: u8 = 0x02;
pub const CONTRACT_CALL_RISK_EMPTY_CALLDATA: u8 = 0x04;
pub const CONTRACT_CALL_RISK_TESTNET: u8 = 0x08;
pub const CONTRACT_CALL_RISK_DELEGATION: u8 = 0x10;
pub const CONTRACT_CALL_RISK_MAX_APPROVAL: u8 = 0x20;
pub const CONTRACT_CALL_RISK_OPERATOR_APPROVAL: u8 = 0x40;
pub const CONTRACT_CALL_TARGET_CLASS_CONTRACT: u8 = 1;
pub const CONTRACT_CALL_TARGET_CLASS_DELEGATION: u8 = 2;
pub const CONTRACT_CALL_TARGET_CLASS_CREATION: u8 = 3;

const TYPE_2_TRANSACTION: u8 = 0x02;
const MAINNET_CHAIN_ID: u64 = 1;
const SEPOLIA_CHAIN_ID: u64 = 11_155_111;
const REVIEW_COMMITMENT_DOMAIN: &[u8] = b"wren.contract-call-core-analysis.v1";
const EIP_7702_PREFIX: [u8; 3] = [0xef, 0x01, 0x00];

/// Network authority established by the native review boundary.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ContractCallAdmission {
    pub chain_id: [u8; 32],
    pub testnet: bool,
}

/// A fully validated canonical unsigned EIP-1559 contract call and its reviewed code evidence.
///
/// Fields are private so an analysis can only be constructed by [`analyze_contract_call`].
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContractCallAnalysis {
    unsigned_payload: Vec<u8>,
    chain_id: [u8; 32],
    nonce: [u8; 32],
    max_priority_fee_per_gas: [u8; 32],
    max_fee_per_gas: [u8; 32],
    gas_limit: [u8; 32],
    destination: Option<EvmAddress>,
    value: [u8; 32],
    calldata: Vec<u8>,
    calldata_hash: [u8; 32],
    target_code_hash: [u8; 32],
    digest: [u8; 32],
    review_commitment: [u8; 32],
    risk_flags: u8,
    target_class: u8,
}

impl ContractCallAnalysis {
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
    pub const fn destination(&self) -> Option<EvmAddress> {
        self.destination
    }

    #[must_use]
    pub const fn value(&self) -> &[u8; 32] {
        &self.value
    }

    #[must_use]
    pub fn calldata(&self) -> &[u8] {
        &self.calldata
    }

    #[must_use]
    pub const fn calldata_hash(&self) -> &[u8; 32] {
        &self.calldata_hash
    }

    #[must_use]
    pub const fn target_code_hash(&self) -> &[u8; 32] {
        &self.target_code_hash
    }

    /// `keccak256` of the exact canonical unsigned type-2 envelope.
    #[must_use]
    pub const fn digest(&self) -> &[u8; 32] {
        &self.digest
    }

    /// Core-owned commitment over the transaction digest and both code observations.
    #[must_use]
    pub const fn review_commitment(&self) -> &[u8; 32] {
        &self.review_commitment
    }

    #[must_use]
    pub const fn risk_flags(&self) -> u8 {
        self.risk_flags
    }

    #[must_use]
    pub const fn target_class_code(&self) -> u8 {
        self.target_class
    }
}

/// Canonical signed envelope produced from an independently revalidated contract call.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FinalizedContractCall {
    raw_transaction: Vec<u8>,
    transaction_hash: [u8; 32],
    recovered_signer: EvmAddress,
}

impl FinalizedContractCall {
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

/// Stable rejection classes for the narrow contract-call wire profile.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ContractCallError {
    InputTooLong,
    InvalidTransactionType,
    InvalidRlp,
    TrailingBytes,
    InvalidFieldCount,
    UnsupportedChain,
    InvalidNonce,
    InvalidMaxPriorityFeePerGas,
    InvalidMaxFeePerGas,
    InvalidGasLimit,
    InvalidDestination,
    InvalidValue,
    DataTooLong,
    NonEmptyAccessList,
    SenderCodePresent,
    TargetCodeMissing,
    TargetCodeTooLong,
    ReviewMismatch,
    InvalidSignature,
}

impl fmt::Display for ContractCallError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::InputTooLong => "contract call input is too long",
            Self::InvalidTransactionType => "invalid contract call transaction type",
            Self::InvalidRlp => "invalid contract call RLP",
            Self::TrailingBytes => "contract call has trailing bytes",
            Self::InvalidFieldCount => "invalid contract call field count",
            Self::UnsupportedChain => "unsupported contract call chain",
            Self::InvalidNonce => "invalid contract call nonce",
            Self::InvalidMaxPriorityFeePerGas => "invalid contract call priority fee",
            Self::InvalidMaxFeePerGas => "invalid contract call maximum fee",
            Self::InvalidGasLimit => "invalid contract call gas limit",
            Self::InvalidDestination => "invalid contract call destination",
            Self::InvalidValue => "invalid contract call value",
            Self::DataTooLong => "contract call data is too long",
            Self::NonEmptyAccessList => "contract call access list is not empty",
            Self::SenderCodePresent => "contract call sender has code",
            Self::TargetCodeMissing => "contract call target code is missing",
            Self::TargetCodeTooLong => "contract call target code is too long",
            Self::ReviewMismatch => "contract call review commitment mismatch",
            Self::InvalidSignature => "invalid contract call signature",
        })
    }
}

impl Error for ContractCallError {}

/// Analyze exact unsigned transaction bytes and exact anchored sender/target code observations.
///
/// # Errors
///
/// Returns a field-specific [`ContractCallError`] for malformed, non-canonical, unsupported, or
/// out-of-profile evidence.
pub fn analyze_contract_call(
    unsigned: &[u8],
    sender_code: &[u8],
    target_code: &[u8],
) -> Result<ContractCallAnalysis, ContractCallError> {
    analyze_contract_call_inner(unsigned, sender_code, target_code, None)
}

/// Analyze the exact call for a network selected by the native wallet.
///
/// # Errors
/// Rejects any mismatched chain id or bytes outside the contract-call profile.
pub fn analyze_admitted_contract_call(
    unsigned: &[u8],
    sender_code: &[u8],
    target_code: &[u8],
    admission: ContractCallAdmission,
) -> Result<ContractCallAnalysis, ContractCallError> {
    analyze_contract_call_inner(unsigned, sender_code, target_code, Some(admission))
}

fn analyze_contract_call_inner(
    unsigned: &[u8],
    sender_code: &[u8],
    target_code: &[u8],
    admission: Option<ContractCallAdmission>,
) -> Result<ContractCallAnalysis, ContractCallError> {
    if unsigned.len() > MAX_CONTRACT_CALL_UNSIGNED_LENGTH {
        return Err(ContractCallError::InputTooLong);
    }
    if unsigned.first() != Some(&TYPE_2_TRANSACTION) {
        return Err(ContractCallError::InvalidTransactionType);
    }

    let mut encoded_list = &unsigned[1..];
    let payload =
        Header::decode_bytes(&mut encoded_list, true).map_err(|_| ContractCallError::InvalidRlp)?;
    if !encoded_list.is_empty() {
        return Err(ContractCallError::TrailingBytes);
    }

    let mut fields = payload;
    let chain_id = take_integer(&mut fields, ContractCallError::UnsupportedChain)?;
    let nonce = take_integer(&mut fields, ContractCallError::InvalidNonce)?;
    let max_priority_fee_per_gas =
        take_integer(&mut fields, ContractCallError::InvalidMaxPriorityFeePerGas)?;
    let max_fee_per_gas = take_integer(&mut fields, ContractCallError::InvalidMaxFeePerGas)?;
    let gas_limit = take_integer(&mut fields, ContractCallError::InvalidGasLimit)?;
    let destination = take_string(&mut fields)?;
    let value = take_integer(&mut fields, ContractCallError::InvalidValue)?;
    let calldata = take_string(&mut fields)?;
    let access_list = take_list(&mut fields)?;
    if !fields.is_empty() {
        return Err(ContractCallError::InvalidFieldCount);
    }

    let chain_id = uint256(chain_id, ContractCallError::UnsupportedChain)?;
    let testnet = match admission {
        Some(scope) if scope.chain_id == chain_id && !is_zero(&chain_id) => scope.testnet,
        None if chain_id == u64_word(MAINNET_CHAIN_ID) => false,
        None if chain_id == u64_word(SEPOLIA_CHAIN_ID) => true,
        _ => return Err(ContractCallError::UnsupportedChain),
    };

    let nonce_value = bounded_u64(nonce, ContractCallError::InvalidNonce)?;
    if nonce_value > MAX_CONTRACT_CALL_NONCE {
        return Err(ContractCallError::InvalidNonce);
    }
    let nonce = u64_word(nonce_value);

    let max_priority_fee_per_gas = uint256(
        max_priority_fee_per_gas,
        ContractCallError::InvalidMaxPriorityFeePerGas,
    )?;
    let max_fee_per_gas = uint256(max_fee_per_gas, ContractCallError::InvalidMaxFeePerGas)?;
    if max_priority_fee_per_gas > max_fee_per_gas {
        return Err(ContractCallError::InvalidMaxPriorityFeePerGas);
    }
    if max_fee_per_gas > u64_word(MAX_CONTRACT_CALL_FEE_PER_GAS) {
        return Err(ContractCallError::InvalidMaxFeePerGas);
    }

    let gas_limit_value = bounded_u64(gas_limit, ContractCallError::InvalidGasLimit)?;
    if !(1..=MAX_CONTRACT_CALL_GAS_LIMIT).contains(&gas_limit_value) {
        return Err(ContractCallError::InvalidGasLimit);
    }
    let gas_limit = u64_word(gas_limit_value);

    let destination = type2_destination(destination, ContractCallError::InvalidDestination)?;
    let value = uint256(value, ContractCallError::InvalidValue)?;
    if calldata.len() > MAX_CONTRACT_CALL_DATA_LENGTH {
        return Err(ContractCallError::DataTooLong);
    }
    if !access_list.is_empty() {
        return Err(ContractCallError::NonEmptyAccessList);
    }
    let (risk_flags, target_class) = classify_review_evidence(
        sender_code,
        target_code,
        &value,
        calldata,
        testnet,
        destination.is_none(),
    )?;

    let calldata_hash = Keccak256::digest(calldata).into();
    let target_code_hash = Keccak256::digest(target_code).into();
    let digest = Keccak256::digest(unsigned).into();
    let review_commitment =
        review_commitment(&digest, sender_code, target_code, risk_flags, target_class);

    Ok(ContractCallAnalysis {
        unsigned_payload: payload.to_vec(),
        chain_id,
        nonce,
        max_priority_fee_per_gas,
        max_fee_per_gas,
        gas_limit,
        destination,
        value,
        calldata: calldata.to_vec(),
        calldata_hash,
        target_code_hash,
        digest,
        review_commitment,
        risk_flags,
        target_class,
    })
}

pub(crate) fn type2_destination<E>(bytes: &[u8], invalid: E) -> Result<Option<EvmAddress>, E> {
    if bytes.is_empty() {
        return Ok(None);
    }
    match <[u8; 20]>::try_from(bytes) {
        Ok(address) if address != [0; 20] => Ok(Some(EvmAddress::from_bytes(address))),
        _ => Err(invalid),
    }
}

fn classify_review_evidence(
    sender_code: &[u8],
    target_code: &[u8],
    value: &[u8; 32],
    calldata: &[u8],
    testnet: bool,
    creation: bool,
) -> Result<(u8, u8), ContractCallError> {
    if !sender_code.is_empty() {
        return Err(ContractCallError::SenderCodePresent);
    }
    let target_class = if creation {
        if calldata.is_empty() || !target_code.is_empty() {
            return Err(ContractCallError::InvalidDestination);
        }
        CONTRACT_CALL_TARGET_CLASS_CREATION
    } else if target_code.is_empty() {
        return Err(ContractCallError::TargetCodeMissing);
    } else if target_code.len() > MAX_CONTRACT_CALL_CODE_LENGTH {
        return Err(ContractCallError::TargetCodeTooLong);
    } else if target_code.len() == 23 && target_code.starts_with(&EIP_7702_PREFIX) {
        CONTRACT_CALL_TARGET_CLASS_DELEGATION
    } else {
        CONTRACT_CALL_TARGET_CLASS_CONTRACT
    };
    let mut risk_flags = CONTRACT_CALL_RISK_OPAQUE;
    if !is_zero(value) {
        risk_flags |= CONTRACT_CALL_RISK_NATIVE_VALUE;
    }
    if calldata.is_empty() {
        risk_flags |= CONTRACT_CALL_RISK_EMPTY_CALLDATA;
    }
    if testnet {
        risk_flags |= CONTRACT_CALL_RISK_TESTNET;
    }
    if target_class == CONTRACT_CALL_TARGET_CLASS_DELEGATION {
        risk_flags |= CONTRACT_CALL_RISK_DELEGATION;
    }
    // Only canonical two-word ABI calls qualify. Extra bytes, noncanonical
    // addresses and boolean words remain opaque. Selector recognition does not
    // prove the contract implements a token standard.
    if !creation && calldata.len() == 68 && calldata[4..16].iter().all(|byte| *byte == 0) {
        if calldata[..4] == [0x09, 0x5e, 0xa7, 0xb3]
            && calldata[36..].iter().all(|byte| *byte == 0xff)
        {
            risk_flags |= CONTRACT_CALL_RISK_MAX_APPROVAL;
        }
        if calldata[..4] == [0xa2, 0x2c, 0xb4, 0x65]
            && calldata[36..67].iter().all(|byte| *byte == 0)
            && calldata[67] == 1
        {
            risk_flags |= CONTRACT_CALL_RISK_OPERATOR_APPROVAL;
        }
    }
    Ok((risk_flags, target_class))
}

/// Reanalyze all public evidence, match the core-owned review commitment, and attach a signature.
///
/// # Errors
///
/// Returns the analyzer's exact rejection, [`ContractCallError::ReviewMismatch`], or
/// [`ContractCallError::InvalidSignature`].
pub fn finalize_contract_call(
    unsigned: &[u8],
    sender_code: &[u8],
    target_code: &[u8],
    reviewed_commitment: &[u8; 32],
    signature: &[u8],
) -> Result<FinalizedContractCall, ContractCallError> {
    let analysis = analyze_contract_call(unsigned, sender_code, target_code)?;
    finalize_reviewed_contract_call(&analysis, reviewed_commitment, signature)
}

/// Revalidate the reviewed call and its admitted chain before attaching the signature.
///
/// # Errors
/// Rejects invalid call bytes, a changed admission or commitment, and invalid signatures.
pub fn finalize_admitted_contract_call(
    unsigned: &[u8],
    sender_code: &[u8],
    target_code: &[u8],
    reviewed_commitment: &[u8; 32],
    signature: &[u8],
    admission: ContractCallAdmission,
) -> Result<FinalizedContractCall, ContractCallError> {
    let analysis = analyze_admitted_contract_call(unsigned, sender_code, target_code, admission)?;
    finalize_reviewed_contract_call(&analysis, reviewed_commitment, signature)
}

fn finalize_reviewed_contract_call(
    analysis: &ContractCallAnalysis,
    reviewed_commitment: &[u8; 32],
    signature: &[u8],
) -> Result<FinalizedContractCall, ContractCallError> {
    if analysis.review_commitment() != reviewed_commitment {
        return Err(ContractCallError::ReviewMismatch);
    }
    let signature: &[u8; 65] = signature
        .try_into()
        .map_err(|_| ContractCallError::InvalidSignature)?;
    let recovered_signer = recover_evm_address(analysis.digest(), signature)
        .map_err(|_| ContractCallError::InvalidSignature)?;

    let mut signature_fields = Vec::with_capacity(67);
    signature[64].encode(&mut signature_fields);
    encode_uint256(&signature[..32], &mut signature_fields);
    encode_uint256(&signature[32..64], &mut signature_fields);

    let payload_length = analysis.unsigned_payload.len() + signature_fields.len();
    let mut raw_transaction = Vec::with_capacity(payload_length + 4);
    raw_transaction.push(TYPE_2_TRANSACTION);
    Header {
        list: true,
        payload_length,
    }
    .encode(&mut raw_transaction);
    raw_transaction.extend_from_slice(&analysis.unsigned_payload);
    raw_transaction.extend_from_slice(&signature_fields);
    if raw_transaction.len() > MAX_CONTRACT_CALL_SIGNED_LENGTH {
        return Err(ContractCallError::InputTooLong);
    }
    let transaction_hash = Keccak256::digest(&raw_transaction).into();

    Ok(FinalizedContractCall {
        raw_transaction,
        transaction_hash,
        recovered_signer,
    })
}

fn review_commitment(
    digest: &[u8; 32],
    sender_code: &[u8],
    target_code: &[u8],
    risk_flags: u8,
    target_class: u8,
) -> [u8; 32] {
    let sender_code_hash = Keccak256::digest(sender_code);
    let target_code_hash = Keccak256::digest(target_code);
    let mut hasher = Keccak256::new();
    hasher.update(REVIEW_COMMITMENT_DOMAIN);
    hasher.update(digest);
    hasher.update(sender_code_hash);
    hasher.update(target_code_hash);
    hasher.update([risk_flags, target_class]);
    hasher.finalize().into()
}

fn take_integer<'a>(
    fields: &mut &'a [u8],
    field_error: ContractCallError,
) -> Result<&'a [u8], ContractCallError> {
    let value = take_string(fields)?;
    if value.first() == Some(&0) {
        return Err(field_error);
    }
    Ok(value)
}

fn take_string<'a>(fields: &mut &'a [u8]) -> Result<&'a [u8], ContractCallError> {
    if fields.is_empty() {
        return Err(ContractCallError::InvalidFieldCount);
    }
    Header::decode_bytes(fields, false).map_err(|_| ContractCallError::InvalidRlp)
}

fn take_list<'a>(fields: &mut &'a [u8]) -> Result<&'a [u8], ContractCallError> {
    if fields.is_empty() {
        return Err(ContractCallError::InvalidFieldCount);
    }
    Header::decode_bytes(fields, true).map_err(|_| ContractCallError::InvalidRlp)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::SecretPrivateKey;

    const TEST_PRIVATE_KEY: [u8; 32] = [
        0xac, 0x09, 0x74, 0xbe, 0xc3, 0x9a, 0x17, 0xe3, 0x6b, 0xa4, 0xa6, 0xb4, 0xd2, 0x38, 0xff,
        0x94, 0x4b, 0xac, 0xb4, 0x78, 0xcb, 0xed, 0x5e, 0xfc, 0xae, 0x78, 0x4d, 0x7b, 0xf4, 0xf2,
        0xff, 0x80,
    ];
    const TEST_ADDRESS: [u8; 20] = [
        0xf3, 0x9f, 0xd6, 0xe5, 0x1a, 0xad, 0x88, 0xf6, 0xf4, 0xce, 0x6a, 0xb8, 0x82, 0x72, 0x79,
        0xcf, 0xff, 0xb9, 0x22, 0x66,
    ];
    const SECP256K1_ORDER: [u8; 32] = [
        0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
        0xfe, 0xba, 0xae, 0xdc, 0xe6, 0xaf, 0x48, 0xa0, 0x3b, 0xbf, 0xd2, 0x5e, 0x8c, 0xd0, 0x36,
        0x41, 0x41,
    ];

    fn hex(value: &str) -> Vec<u8> {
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

    fn encoded_string(value: &[u8]) -> Vec<u8> {
        let mut encoded = Vec::new();
        value.encode(&mut encoded);
        encoded
    }

    fn encoded_u64(value: u64) -> Vec<u8> {
        let bytes = value.to_be_bytes();
        let first_nonzero = bytes
            .iter()
            .position(|byte| *byte != 0)
            .unwrap_or(bytes.len());
        encoded_string(&bytes[first_nonzero..])
    }

    fn unsigned_from_encoded_fields(fields: &[Vec<u8>]) -> Vec<u8> {
        let payload_length = fields.iter().map(Vec::len).sum();
        let mut result = vec![TYPE_2_TRANSACTION];
        Header {
            list: true,
            payload_length,
        }
        .encode(&mut result);
        for field in fields {
            result.extend_from_slice(field);
        }
        result
    }

    fn base_fields() -> Vec<Vec<u8>> {
        vec![
            encoded_string(&[1]),
            encoded_string(&[7]),
            encoded_u64(1_000_000_000),
            encoded_u64(2_265_625_000),
            encoded_u64(75_000),
            encoded_string(&hex("d8da6bf26964af9d7eed9e03e53415d37aa96045")),
            encoded_string(&[]),
            encoded_string(&[0x12, 0x34]),
            vec![0xc0],
        ]
    }

    fn analyze(unsigned: &[u8], target_code: &[u8]) -> ContractCallAnalysis {
        analyze_contract_call(unsigned, &[], target_code).unwrap()
    }

    fn high_s(low_s: &[u8]) -> [u8; 32] {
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
    fn matches_contract_call_known_answer() {
        let unsigned = hex(
            "02ea0107843b9aca0084870ab1a8830124f894d8da6bf26964af9d7eed9e03e53415d37aa9604580821234c0",
        );
        let analysis = analyze(&unsigned, &[0x60, 0x00]);
        assert_eq!(analysis.chain_id(), &u64_word(1));
        assert_eq!(analysis.nonce(), &u64_word(7));
        assert_eq!(
            analysis.max_priority_fee_per_gas(),
            &u64_word(1_000_000_000)
        );
        assert_eq!(analysis.max_fee_per_gas(), &u64_word(2_265_625_000));
        assert_eq!(analysis.gas_limit(), &u64_word(75_000));
        assert_eq!(analysis.value(), &[0; 32]);
        assert_eq!(analysis.calldata(), &[0x12, 0x34]);
        assert_eq!(
            analysis.calldata_hash().as_slice(),
            hex("56570de287d73cd1cb6092bb8fdee6173974955fdef345ae579ee9f475ea7432")
        );
        assert_eq!(
            analysis.target_code_hash().as_slice(),
            hex("07ad118d6cc8642c86c03827f276d8b791a65e5c99a3845faf186be720a1455d")
        );
        assert_eq!(
            analysis.digest().as_slice(),
            hex("6a89a481adaabcd6e1fef316e717c88b253a7b77545ab19e8f888fbf8a07c90f")
        );
        assert_eq!(
            analysis.review_commitment().as_slice(),
            hex("c7fe0f5dae0991451c8896c4842b2670530d38ed4c6a3dc0a28aebf23d0d47c0")
        );
        assert_eq!(analysis.risk_flags(), CONTRACT_CALL_RISK_OPAQUE);
        assert_eq!(
            analysis.target_class_code(),
            CONTRACT_CALL_TARGET_CLASS_CONTRACT
        );

        let key = SecretPrivateKey::parse(&TEST_PRIVATE_KEY).unwrap();
        let signature = key.sign_evm_digest(analysis.digest()).unwrap();
        let finalized = finalize_contract_call(
            &unsigned,
            &[],
            &[0x60, 0x00],
            analysis.review_commitment(),
            signature.as_bytes(),
        )
        .unwrap();
        assert_eq!(
            finalized.transaction_hash().as_slice(),
            hex("ba783c065424a112d8b6df49344d8148626c4d8c7973fcbb24bfbbcf65fa130f")
        );
        assert_eq!(finalized.recovered_signer().as_bytes(), &TEST_ADDRESS);
    }

    #[test]
    fn rejects_noncanonical_rlp_trailing_bytes_and_field_counts() {
        let valid = unsigned_from_encoded_fields(&base_fields());
        let mut trailing = valid.clone();
        trailing.push(0x80);
        assert_eq!(
            analyze_contract_call(&trailing, &[], &[1]).unwrap_err(),
            ContractCallError::TrailingBytes
        );

        let mut fields = base_fields();
        fields[1] = vec![0x81, 0x01];
        assert_eq!(
            analyze_contract_call(&unsigned_from_encoded_fields(&fields), &[], &[1]).unwrap_err(),
            ContractCallError::InvalidRlp
        );
        let mut fewer = base_fields();
        fewer.pop();
        assert_eq!(
            analyze_contract_call(&unsigned_from_encoded_fields(&fewer), &[], &[1]).unwrap_err(),
            ContractCallError::InvalidFieldCount
        );
        let mut more = base_fields();
        more.push(encoded_string(&[]));
        assert_eq!(
            analyze_contract_call(&unsigned_from_encoded_fields(&more), &[], &[1]).unwrap_err(),
            ContractCallError::InvalidFieldCount
        );

        assert_eq!(
            analyze_contract_call(&[TYPE_2_TRANSACTION, 0x80], &[], &[1]).unwrap_err(),
            ContractCallError::InvalidRlp
        );
        let payload: Vec<u8> = base_fields().iter().flatten().copied().collect();
        assert!(payload.len() < 56);
        let mut noncanonical_list = vec![
            TYPE_2_TRANSACTION,
            0xf8,
            u8::try_from(payload.len()).unwrap(),
        ];
        noncanonical_list.extend_from_slice(&payload);
        assert_eq!(
            analyze_contract_call(&noncanonical_list, &[], &[1]).unwrap_err(),
            ContractCallError::InvalidRlp
        );

        let mut leading_zero = base_fields();
        leading_zero[6] = encoded_string(&[0, 1]);
        assert_eq!(
            analyze_contract_call(&unsigned_from_encoded_fields(&leading_zero), &[], &[1])
                .unwrap_err(),
            ContractCallError::InvalidValue
        );
    }

    #[test]
    fn enforces_transaction_and_code_profile_bounds() {
        let cases = [
            (0, encoded_string(&[2]), ContractCallError::UnsupportedChain),
            (
                1,
                encoded_u64(MAX_CONTRACT_CALL_NONCE + 1),
                ContractCallError::InvalidNonce,
            ),
            (
                2,
                encoded_u64(MAX_CONTRACT_CALL_FEE_PER_GAS + 1),
                ContractCallError::InvalidMaxPriorityFeePerGas,
            ),
            (
                3,
                encoded_u64(MAX_CONTRACT_CALL_FEE_PER_GAS + 1),
                ContractCallError::InvalidMaxFeePerGas,
            ),
            (4, encoded_string(&[]), ContractCallError::InvalidGasLimit),
            (
                5,
                encoded_string(&[0; 20]),
                ContractCallError::InvalidDestination,
            ),
            (6, encoded_string(&[1; 33]), ContractCallError::InvalidValue),
            (8, vec![0xc1, 0x80], ContractCallError::NonEmptyAccessList),
        ];
        for (index, replacement, expected) in cases {
            let mut fields = base_fields();
            fields[index] = replacement;
            assert_eq!(
                analyze_contract_call(&unsigned_from_encoded_fields(&fields), &[], &[1])
                    .unwrap_err(),
                expected,
                "field {index}"
            );
        }

        let mut fields = base_fields();
        fields[4] = encoded_u64(MAX_CONTRACT_CALL_GAS_LIMIT + 1);
        assert_eq!(
            analyze_contract_call(&unsigned_from_encoded_fields(&fields), &[], &[1]).unwrap_err(),
            ContractCallError::InvalidGasLimit
        );
        assert_eq!(
            analyze_contract_call(&vec![0; MAX_CONTRACT_CALL_UNSIGNED_LENGTH + 1], &[], &[1])
                .unwrap_err(),
            ContractCallError::InputTooLong
        );
        assert_eq!(
            analyze_contract_call(&[1, 0xc0], &[], &[1]).unwrap_err(),
            ContractCallError::InvalidTransactionType
        );

        for destination_length in [19, 21] {
            let mut fields = base_fields();
            fields[5] = encoded_string(&vec![1; destination_length]);
            assert_eq!(
                analyze_contract_call(&unsigned_from_encoded_fields(&fields), &[], &[1])
                    .unwrap_err(),
                ContractCallError::InvalidDestination
            );
        }

        let mut maximum_data = base_fields();
        maximum_data[7] = encoded_string(&vec![0x55; MAX_CONTRACT_CALL_DATA_LENGTH]);
        assert!(
            analyze_contract_call(&unsigned_from_encoded_fields(&maximum_data), &[], &[1]).is_ok()
        );
        let mut excessive_data = base_fields();
        excessive_data[7] = encoded_string(&vec![0x55; MAX_CONTRACT_CALL_DATA_LENGTH + 1]);
        assert_eq!(
            analyze_contract_call(&unsigned_from_encoded_fields(&excessive_data), &[], &[1])
                .unwrap_err(),
            ContractCallError::DataTooLong
        );

        let unsigned = unsigned_from_encoded_fields(&base_fields());
        assert_eq!(
            analyze_contract_call(&unsigned, &[1], &[1]).unwrap_err(),
            ContractCallError::SenderCodePresent
        );
        assert_eq!(
            analyze_contract_call(&unsigned, &[], &[]).unwrap_err(),
            ContractCallError::TargetCodeMissing
        );
        assert!(
            analyze_contract_call(&unsigned, &[], &vec![1; MAX_CONTRACT_CALL_CODE_LENGTH]).is_ok()
        );
        assert_eq!(
            analyze_contract_call(&unsigned, &[], &vec![1; MAX_CONTRACT_CALL_CODE_LENGTH + 1])
                .unwrap_err(),
            ContractCallError::TargetCodeTooLong
        );
    }

    #[test]
    fn binds_creation_to_empty_destination_and_exact_initcode() {
        let mut fields = base_fields();
        fields[5] = encoded_string(&[]);
        let unsigned = unsigned_from_encoded_fields(&fields);
        let analysis = analyze_contract_call(&unsigned, &[], &[]).unwrap();
        assert_eq!(analysis.destination(), None);
        assert_eq!(
            analysis.target_class_code(),
            CONTRACT_CALL_TARGET_CLASS_CREATION
        );
        assert_eq!(analysis.calldata(), &[0x12, 0x34]);
        let key = SecretPrivateKey::parse(&TEST_PRIVATE_KEY).unwrap();
        let signature = key.sign_evm_digest(analysis.digest()).unwrap();
        assert!(
            finalize_contract_call(
                &unsigned,
                &[],
                &[],
                analysis.review_commitment(),
                signature.as_bytes()
            )
            .is_ok()
        );
        assert!(analyze_contract_call(&unsigned, &[], &[1]).is_err());
        fields[5] = encoded_string(&[0; 20]);
        assert!(analyze_contract_call(&unsigned_from_encoded_fields(&fields), &[], &[]).is_err());
    }

    #[test]
    fn accepts_every_inclusive_transaction_and_evidence_maximum() {
        let mut maximum = base_fields();
        maximum[0] = encoded_u64(SEPOLIA_CHAIN_ID);
        maximum[1] = encoded_u64(MAX_CONTRACT_CALL_NONCE);
        maximum[2] = encoded_u64(MAX_CONTRACT_CALL_FEE_PER_GAS);
        maximum[3] = encoded_u64(MAX_CONTRACT_CALL_FEE_PER_GAS);
        maximum[4] = encoded_u64(MAX_CONTRACT_CALL_GAS_LIMIT);
        maximum[6] = encoded_string(&[0xff; 32]);
        maximum[7] = encoded_string(&vec![0x55; MAX_CONTRACT_CALL_DATA_LENGTH]);
        let unsigned = unsigned_from_encoded_fields(&maximum);
        let target_code = vec![1; MAX_CONTRACT_CALL_CODE_LENGTH];
        let maximum = analyze(&unsigned, &target_code);
        assert_eq!(maximum.nonce(), &u64_word(MAX_CONTRACT_CALL_NONCE));
        assert_eq!(
            maximum.max_fee_per_gas(),
            &u64_word(MAX_CONTRACT_CALL_FEE_PER_GAS)
        );
        assert_eq!(maximum.gas_limit(), &u64_word(MAX_CONTRACT_CALL_GAS_LIMIT));
        assert_eq!(maximum.value(), &[0xff; 32]);

        let key = SecretPrivateKey::parse(&TEST_PRIVATE_KEY).unwrap();
        let signature = key.sign_evm_digest(maximum.digest()).unwrap();
        let finalized = finalize_contract_call(
            &unsigned,
            &[],
            &target_code,
            maximum.review_commitment(),
            signature.as_bytes(),
        )
        .unwrap();
        assert!(finalized.raw_transaction().len() <= MAX_CONTRACT_CALL_SIGNED_LENGTH);
    }

    #[test]
    fn checks_the_native_admitted_chain_during_analysis_and_finalization() {
        let mut fields = base_fields();
        fields[0] = encoded_u64(8_453);
        let unsigned = unsigned_from_encoded_fields(&fields);
        let target = &[0x60, 0];
        let admission = ContractCallAdmission {
            chain_id: u64_word(8_453),
            testnet: false,
        };
        let wrong_chain = ContractCallAdmission {
            chain_id: u64_word(1),
            ..admission
        };
        assert_eq!(
            analyze_contract_call(&unsigned, &[], target),
            Err(ContractCallError::UnsupportedChain)
        );
        assert_eq!(
            analyze_admitted_contract_call(&unsigned, &[], target, wrong_chain),
            Err(ContractCallError::UnsupportedChain)
        );
        let review = analyze_admitted_contract_call(&unsigned, &[], target, admission).unwrap();
        assert_eq!(review.chain_id(), &admission.chain_id);
        let key = SecretPrivateKey::parse(&TEST_PRIVATE_KEY).unwrap();
        let signature = key.sign_evm_digest(review.digest()).unwrap();
        let finalized = finalize_admitted_contract_call(
            &unsigned,
            &[],
            target,
            review.review_commitment(),
            signature.as_bytes(),
            admission,
        )
        .unwrap();
        assert_eq!(finalized.raw_transaction()[0], TYPE_2_TRANSACTION);
        assert_eq!(
            finalize_admitted_contract_call(
                &unsigned,
                &[],
                target,
                review.review_commitment(),
                signature.as_bytes(),
                wrong_chain,
            ),
            Err(ContractCallError::UnsupportedChain)
        );
        assert_eq!(
            finalize_admitted_contract_call(
                &unsigned,
                &[],
                target,
                review.review_commitment(),
                signature.as_bytes(),
                ContractCallAdmission {
                    testnet: true,
                    ..admission
                },
            ),
            Err(ContractCallError::ReviewMismatch)
        );
    }

    #[test]
    fn derives_ordered_risk_bits_and_commits_target_class() {
        let mut fields = base_fields();
        fields[0] = encoded_u64(SEPOLIA_CHAIN_ID);
        fields[6] = encoded_string(&[1]);
        fields[7] = encoded_string(&[]);
        let unsigned = unsigned_from_encoded_fields(&fields);
        let regular = analyze(&unsigned, &[0xef, 0x01, 0x00]);
        let mut delegation = vec![0xef, 0x01, 0x00];
        delegation.extend_from_slice(&[0x11; 20]);
        let delegated = analyze(&unsigned, &delegation);
        assert_eq!(
            regular.risk_flags(),
            CONTRACT_CALL_RISK_OPAQUE
                | CONTRACT_CALL_RISK_NATIVE_VALUE
                | CONTRACT_CALL_RISK_EMPTY_CALLDATA
                | CONTRACT_CALL_RISK_TESTNET
        );
        assert_eq!(
            regular.target_class_code(),
            CONTRACT_CALL_TARGET_CLASS_CONTRACT
        );
        assert_eq!(
            delegated.risk_flags(),
            regular.risk_flags() | CONTRACT_CALL_RISK_DELEGATION
        );
        assert_eq!(
            delegated.target_class_code(),
            CONTRACT_CALL_TARGET_CLASS_DELEGATION
        );
        assert_eq!(regular.digest(), delegated.digest());
        assert_ne!(regular.review_commitment(), delegated.review_commitment());

        for target_code in [
            vec![0xef, 0x01, 0x00],
            {
                let mut code = vec![0xef, 0x01, 0x00];
                code.extend_from_slice(&[0x11; 19]);
                code
            },
            {
                let mut code = vec![0xef, 0x01, 0x00];
                code.extend_from_slice(&[0x11; 21]);
                code
            },
        ] {
            assert_eq!(
                analyze(&unsigned, &target_code).target_class_code(),
                CONTRACT_CALL_TARGET_CLASS_CONTRACT
            );
        }
    }

    #[test]
    fn finalizer_rechecks_every_commitment_byte_and_signature_canonicality() {
        let unsigned = unsigned_from_encoded_fields(&base_fields());
        let analysis = analyze(&unsigned, &[0x60, 0x00]);
        let key = SecretPrivateKey::parse(&TEST_PRIVATE_KEY).unwrap();
        let signature = key.sign_evm_digest(analysis.digest()).unwrap();

        for index in 0..32 {
            let mut changed = *analysis.review_commitment();
            changed[index] ^= 1;
            assert_eq!(
                finalize_contract_call(
                    &unsigned,
                    &[],
                    &[0x60, 0x00],
                    &changed,
                    signature.as_bytes()
                )
                .unwrap_err(),
                ContractCallError::ReviewMismatch
            );
        }
        let mut bad_parity = *signature.as_bytes();
        bad_parity[64] = 2;
        assert_eq!(
            finalize_contract_call(
                &unsigned,
                &[],
                &[0x60, 0x00],
                analysis.review_commitment(),
                &bad_parity
            )
            .unwrap_err(),
            ContractCallError::InvalidSignature
        );
        let mut high = *signature.as_bytes();
        high[32..64].copy_from_slice(&high_s(&signature.as_bytes()[32..64]));
        assert_eq!(
            finalize_contract_call(
                &unsigned,
                &[],
                &[0x60, 0x00],
                analysis.review_commitment(),
                &high
            )
            .unwrap_err(),
            ContractCallError::InvalidSignature
        );
        let mut zero_r = *signature.as_bytes();
        zero_r[..32].fill(0);
        assert_eq!(
            finalize_contract_call(
                &unsigned,
                &[],
                &[0x60, 0x00],
                analysis.review_commitment(),
                &zero_r
            )
            .unwrap_err(),
            ContractCallError::InvalidSignature
        );
        assert_eq!(
            finalize_contract_call(
                &unsigned,
                &[],
                &[0x60, 0x00],
                analysis.review_commitment(),
                &signature.as_bytes()[..64]
            )
            .unwrap_err(),
            ContractCallError::InvalidSignature
        );

        let mut changed_fields = base_fields();
        changed_fields[6] = encoded_string(&[1]);
        assert_eq!(
            finalize_contract_call(
                &unsigned_from_encoded_fields(&changed_fields),
                &[],
                &[0x60, 0x00],
                analysis.review_commitment(),
                signature.as_bytes()
            )
            .unwrap_err(),
            ContractCallError::ReviewMismatch
        );
        assert_eq!(
            finalize_contract_call(
                &unsigned,
                &[],
                &[0x60, 0x01],
                analysis.review_commitment(),
                signature.as_bytes()
            )
            .unwrap_err(),
            ContractCallError::ReviewMismatch
        );
    }
}
