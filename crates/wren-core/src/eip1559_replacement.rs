//! Dedicated analysis and finalization for reviewed EIP-1559 replacement attempts.
//!
//! This is deliberately *not* a generic transaction signer.  It accepts one signed parent and a
//! narrowly related unsigned replacement.  The parent is parsed again at finalization so a review
//! cannot be replayed against a different transaction, candidate set, selected signer, chain, or
//! configuration snapshot.

use std::{error::Error, fmt};

use alloy_rlp::{Encodable, Header};
use sha3::{Digest, Keccak256};

use crate::{EvmAddress, recover_evm_address};

pub const EIP1559_REPLACEMENT_PROFILE: &str = "eip1559-replacement-type2-v1";
pub const EIP1559_REPLACEMENT_REVIEW_SCHEMA_VERSION: u8 = 1;
/// Keep the reviewed native boundary byte-for-byte aligned with the selected application
/// envelope profile.  A replacement never gets a wider calldata allowance just because its
/// parent is signed.
pub const MAX_EIP1559_REPLACEMENT_UNSIGNED_LENGTH: usize = 1_024;
pub const MAX_EIP1559_REPLACEMENT_SIGNED_LENGTH: usize = 1_024;
pub const MAX_EIP1559_REPLACEMENT_CANDIDATE_SET_LENGTH: usize =
    1 + (32 * (2 + MAX_EIP1559_REPLACEMENT_UNSIGNED_LENGTH));
pub const MAX_EIP1559_REPLACEMENT_DATA_LENGTH: usize = 768;
pub const MAX_EIP1559_REPLACEMENT_GAS_LIMIT: u64 = 12_500_000;
pub const MAX_EIP1559_REPLACEMENT_FEE_PER_GAS: u64 = 9_999_000_000_000;
pub const MAX_EIP1559_REPLACEMENT_NONCE: u64 = 9_007_199_254_740_991;
pub const EIP1559_REPLACEMENT_CANDIDATE_MAX_COUNT: usize = 32;

const TYPE_2_TRANSACTION: u8 = 0x02;
const ANALYSIS_DOMAIN: &[u8] = b"wren.eip1559-replacement-core-analysis.v1";
const CANDIDATE_DOMAIN: &[u8] = b"wren.eip1559-replacement-candidates.v1";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Eip1559ReplacementKind {
    SpeedUp,
    Cancel,
}

impl Eip1559ReplacementKind {
    #[must_use]
    pub const fn code(self) -> u8 {
        match self {
            Self::SpeedUp => 0,
            Self::Cancel => 1,
        }
    }

    /// # Errors
    ///
    /// Returns [`Eip1559ReplacementError::InvalidKind`] for an unrecognized kind byte.
    pub fn from_code(value: u8) -> Result<Self, Eip1559ReplacementError> {
        match value {
            0 => Ok(Self::SpeedUp),
            1 => Ok(Self::Cancel),
            _ => Err(Eip1559ReplacementError::InvalidKind),
        }
    }
}

/// Fixed selected-account/configuration inputs admitted by the native boundary.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Eip1559ReplacementAdmission {
    pub selected_signer: EvmAddress,
    pub selected_chain_id: [u8; 32],
    pub config_fingerprint: [u8; 32],
    pub intent_fingerprint: [u8; 32],
}

/// Native-owned facts used to render and bind one replacement review.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Eip1559ReplacementAnalysis {
    parent_transaction_hash: [u8; 32],
    parent_unsigned_digest: [u8; 32],
    replacement_digest: [u8; 32],
    review_commitment: [u8; 32],
    candidate_commitment: [u8; 32],
    parent_signer: EvmAddress,
    parent: Type2Unsigned,
    replacement: Type2Unsigned,
    kind: Eip1559ReplacementKind,
    candidate_count: u8,
}

impl Eip1559ReplacementAnalysis {
    #[must_use]
    pub const fn parent_transaction_hash(&self) -> &[u8; 32] {
        &self.parent_transaction_hash
    }
    #[must_use]
    pub const fn parent_unsigned_digest(&self) -> &[u8; 32] {
        &self.parent_unsigned_digest
    }
    #[must_use]
    pub const fn replacement_digest(&self) -> &[u8; 32] {
        &self.replacement_digest
    }
    #[must_use]
    pub const fn review_commitment(&self) -> &[u8; 32] {
        &self.review_commitment
    }
    #[must_use]
    pub const fn candidate_commitment(&self) -> &[u8; 32] {
        &self.candidate_commitment
    }
    #[must_use]
    pub const fn parent_signer(&self) -> EvmAddress {
        self.parent_signer
    }
    #[must_use]
    pub const fn parent(&self) -> &Type2Unsigned {
        &self.parent
    }
    #[must_use]
    pub const fn replacement(&self) -> &Type2Unsigned {
        &self.replacement
    }
    #[must_use]
    pub const fn kind(&self) -> Eip1559ReplacementKind {
        self.kind
    }
    #[must_use]
    pub const fn candidate_count(&self) -> u8 {
        self.candidate_count
    }
}

/// Canonical replacement bytes which are safe only for the caller's separately controlled
/// submission path.  The native UI contract must return `broadcastable: false`.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FinalizedEip1559Replacement {
    raw_transaction: Vec<u8>,
    transaction_hash: [u8; 32],
    recovered_signer: EvmAddress,
}

impl FinalizedEip1559Replacement {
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

/// Validated canonical fields shared by an unsigned parent/candidate/replacement.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Type2Unsigned {
    bytes: Vec<u8>,
    payload: Vec<u8>,
    chain_id: [u8; 32],
    nonce: [u8; 32],
    max_priority_fee_per_gas: [u8; 32],
    max_fee_per_gas: [u8; 32],
    gas_limit: [u8; 32],
    destination: EvmAddress,
    value: [u8; 32],
    calldata: Vec<u8>,
    calldata_hash: [u8; 32],
    digest: [u8; 32],
}

impl Type2Unsigned {
    #[must_use]
    pub fn bytes(&self) -> &[u8] {
        &self.bytes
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
    pub const fn destination(&self) -> EvmAddress {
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
    pub const fn digest(&self) -> &[u8; 32] {
        &self.digest
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Eip1559ReplacementError {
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
    InvalidDestination,
    InvalidValue,
    DataTooLong,
    NonEmptyAccessList,
    InvalidParentSignature,
    InvalidAdmission,
    ParentSignerMismatch,
    ParentChainMismatch,
    ReplacementChainMismatch,
    ReplacementNonceMismatch,
    InvalidKind,
    SpeedUpMismatch,
    CancelMismatch,
    InvalidCandidates,
    ParentMissingFromCandidates,
    CandidateFeeFloor,
    ReviewMismatch,
    InvalidSignature,
}

impl fmt::Display for Eip1559ReplacementError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::InputTooLong => "replacement input is too long",
            Self::InvalidTransactionType => "invalid replacement transaction type",
            Self::InvalidRlp => "invalid replacement RLP",
            Self::TrailingBytes => "replacement has trailing bytes",
            Self::InvalidFieldCount => "invalid replacement field count",
            Self::InvalidChainId => "invalid replacement chain id",
            Self::InvalidNonce => "invalid replacement nonce",
            Self::InvalidMaxPriorityFeePerGas => "invalid replacement priority fee",
            Self::InvalidMaxFeePerGas => "invalid replacement maximum fee",
            Self::InvalidGasLimit => "invalid replacement gas limit",
            Self::InvalidDestination => "invalid replacement destination",
            Self::InvalidValue => "invalid replacement value",
            Self::DataTooLong => "replacement data is too long",
            Self::NonEmptyAccessList => "replacement access list is not empty",
            Self::InvalidParentSignature => "invalid signed parent signature",
            Self::InvalidAdmission => "invalid replacement admission",
            Self::ParentSignerMismatch => "parent signer differs from selected signer",
            Self::ParentChainMismatch => "parent chain differs from selected chain",
            Self::ReplacementChainMismatch => "replacement chain differs from parent",
            Self::ReplacementNonceMismatch => "replacement nonce differs from parent",
            Self::InvalidKind => "invalid replacement kind",
            Self::SpeedUpMismatch => "speed-up changes the parent call",
            Self::CancelMismatch => "cancel is not an empty self transfer",
            Self::InvalidCandidates => "invalid replacement candidates",
            Self::ParentMissingFromCandidates => "parent missing from replacement candidates",
            Self::CandidateFeeFloor => "replacement fee does not clear every known candidate",
            Self::ReviewMismatch => "replacement review commitment mismatch",
            Self::InvalidSignature => "invalid replacement signature",
        })
    }
}

impl Error for Eip1559ReplacementError {}

/// Analyze a dedicated EIP-1559 replacement attempt.
///
/// Candidate framing is a count byte followed by exactly that many big-endian `u16` lengths and
/// canonical unsigned type-2 envelopes. Their raw `Keccak256(unsigned)` fingerprints must be
/// strictly ascending; this makes candidate commitment independent of RPC result order. The
/// parent-derived unsigned envelope appears exactly once.
///
/// # Errors
///
/// Returns a stable field-specific error if any parent, candidate, admission, relationship, or
/// fee-floor fact differs from the reviewed replacement profile.
#[allow(clippy::too_many_arguments)]
pub fn analyze_eip1559_replacement(
    signed_parent: &[u8],
    replacement_unsigned: &[u8],
    admission: &Eip1559ReplacementAdmission,
    kind: Eip1559ReplacementKind,
    candidates: &[u8],
) -> Result<Eip1559ReplacementAnalysis, Eip1559ReplacementError> {
    let (parent, parent_hash, parent_signer) = parse_signed_parent(signed_parent)?;
    let replacement = parse_unsigned(replacement_unsigned)?;
    if is_zero(&admission.selected_chain_id)
        || is_zero(&admission.config_fingerprint)
        || is_zero(&admission.intent_fingerprint)
    {
        return Err(Eip1559ReplacementError::InvalidAdmission);
    }
    if parent_signer != admission.selected_signer {
        return Err(Eip1559ReplacementError::ParentSignerMismatch);
    }
    if parent.chain_id != admission.selected_chain_id {
        return Err(Eip1559ReplacementError::ParentChainMismatch);
    }
    if replacement.chain_id != parent.chain_id {
        return Err(Eip1559ReplacementError::ReplacementChainMismatch);
    }
    if replacement.nonce != parent.nonce {
        return Err(Eip1559ReplacementError::ReplacementNonceMismatch);
    }
    match kind {
        Eip1559ReplacementKind::SpeedUp => {
            if replacement.gas_limit != parent.gas_limit
                || replacement.destination != parent.destination
                || replacement.value != parent.value
                || replacement.calldata != parent.calldata
            {
                return Err(Eip1559ReplacementError::SpeedUpMismatch);
            }
        }
        Eip1559ReplacementKind::Cancel => {
            if replacement.destination != admission.selected_signer
                || !is_zero(&replacement.value)
                || !replacement.calldata.is_empty()
            {
                return Err(Eip1559ReplacementError::CancelMismatch);
            }
        }
    }
    let parsed_candidates = parse_candidates(candidates, &parent)?;
    let candidate_commitment = candidate_commitment(candidates);
    let priority_floor = parsed_candidates
        .iter()
        .map(|candidate| fee_u64(&candidate.max_priority_fee_per_gas))
        .max()
        .ok_or(Eip1559ReplacementError::InvalidCandidates)?;
    let maximum_floor = parsed_candidates
        .iter()
        .map(|candidate| fee_u64(&candidate.max_fee_per_gas))
        .max()
        .ok_or(Eip1559ReplacementError::InvalidCandidates)?;
    if fee_u64(&replacement.max_priority_fee_per_gas) < ceil_bump(priority_floor)
        || fee_u64(&replacement.max_fee_per_gas) < ceil_bump(maximum_floor)
    {
        return Err(Eip1559ReplacementError::CandidateFeeFloor);
    }

    let review_commitment = review_commitment(
        &parent_hash,
        &parent,
        parent_signer,
        &replacement,
        admission,
        kind,
        &candidate_commitment,
        u8::try_from(parsed_candidates.len())
            .map_err(|_| Eip1559ReplacementError::InvalidCandidates)?,
    );
    Ok(Eip1559ReplacementAnalysis {
        parent_transaction_hash: parent_hash,
        parent_unsigned_digest: parent.digest,
        replacement_digest: replacement.digest,
        review_commitment,
        candidate_commitment,
        parent_signer,
        parent,
        replacement,
        kind,
        candidate_count: u8::try_from(parsed_candidates.len())
            .map_err(|_| Eip1559ReplacementError::InvalidCandidates)?,
    })
}

/// Re-run the complete analyzer, bind the exact review commitment, and attach a canonical
/// recoverable signature to the replacement bytes.
///
/// # Errors
///
/// Returns the analyzer's original rejection, [`Eip1559ReplacementError::ReviewMismatch`], or
/// [`Eip1559ReplacementError::InvalidSignature`].
#[allow(clippy::too_many_arguments)]
pub fn finalize_eip1559_replacement(
    signed_parent: &[u8],
    replacement_unsigned: &[u8],
    admission: &Eip1559ReplacementAdmission,
    kind: Eip1559ReplacementKind,
    candidates: &[u8],
    reviewed_commitment: &[u8; 32],
    signature: &[u8],
) -> Result<FinalizedEip1559Replacement, Eip1559ReplacementError> {
    let analysis = analyze_eip1559_replacement(
        signed_parent,
        replacement_unsigned,
        admission,
        kind,
        candidates,
    )?;
    if analysis.review_commitment != *reviewed_commitment {
        return Err(Eip1559ReplacementError::ReviewMismatch);
    }
    let signature: &[u8; 65] = signature
        .try_into()
        .map_err(|_| Eip1559ReplacementError::InvalidSignature)?;
    let recovered_signer = recover_evm_address(analysis.replacement.digest(), signature)
        .map_err(|_| Eip1559ReplacementError::InvalidSignature)?;
    if recovered_signer != admission.selected_signer {
        return Err(Eip1559ReplacementError::InvalidSignature);
    }
    let raw_transaction = signed_from_unsigned(&analysis.replacement, signature);
    if raw_transaction.len() > MAX_EIP1559_REPLACEMENT_SIGNED_LENGTH {
        return Err(Eip1559ReplacementError::InputTooLong);
    }
    let transaction_hash = Keccak256::digest(&raw_transaction).into();
    Ok(FinalizedEip1559Replacement {
        raw_transaction,
        transaction_hash,
        recovered_signer,
    })
}

fn parse_signed_parent(
    bytes: &[u8],
) -> Result<(Type2Unsigned, [u8; 32], EvmAddress), Eip1559ReplacementError> {
    if bytes.len() > MAX_EIP1559_REPLACEMENT_SIGNED_LENGTH {
        return Err(Eip1559ReplacementError::InputTooLong);
    }
    if bytes.first() != Some(&TYPE_2_TRANSACTION) {
        return Err(Eip1559ReplacementError::InvalidTransactionType);
    }
    let mut input = &bytes[1..];
    let payload =
        Header::decode_bytes(&mut input, true).map_err(|_| Eip1559ReplacementError::InvalidRlp)?;
    if !input.is_empty() {
        return Err(Eip1559ReplacementError::TrailingBytes);
    }
    let mut fields = payload;
    let mut unsigned_fields = Vec::with_capacity(9);
    for _ in 0..8 {
        unsigned_fields.push(RlpItem::String(take_string(&mut fields)?));
    }
    unsigned_fields.push(RlpItem::List(take_list(&mut fields)?));
    let parity = take_integer(&mut fields, Eip1559ReplacementError::InvalidParentSignature)?;
    let r = take_integer(&mut fields, Eip1559ReplacementError::InvalidParentSignature)?;
    let s = take_integer(&mut fields, Eip1559ReplacementError::InvalidParentSignature)?;
    if !fields.is_empty() {
        return Err(Eip1559ReplacementError::InvalidFieldCount);
    }
    let parity = small_u8(parity, Eip1559ReplacementError::InvalidParentSignature)?;
    if parity > 1 {
        return Err(Eip1559ReplacementError::InvalidParentSignature);
    }
    let r = uint256(r, Eip1559ReplacementError::InvalidParentSignature)?;
    let s = uint256(s, Eip1559ReplacementError::InvalidParentSignature)?;
    let mut signature = [0_u8; 65];
    signature[..32].copy_from_slice(&r);
    signature[32..64].copy_from_slice(&s);
    signature[64] = parity;
    let unsigned_bytes = unsigned_from_items(&unsigned_fields);
    let parent = parse_unsigned(&unsigned_bytes)?;
    let signer = recover_evm_address(parent.digest(), &signature)
        .map_err(|_| Eip1559ReplacementError::InvalidParentSignature)?;
    Ok((parent, Keccak256::digest(bytes).into(), signer))
}

fn parse_unsigned(bytes: &[u8]) -> Result<Type2Unsigned, Eip1559ReplacementError> {
    if bytes.len() > MAX_EIP1559_REPLACEMENT_UNSIGNED_LENGTH {
        return Err(Eip1559ReplacementError::InputTooLong);
    }
    if bytes.first() != Some(&TYPE_2_TRANSACTION) {
        return Err(Eip1559ReplacementError::InvalidTransactionType);
    }
    let mut input = &bytes[1..];
    let payload =
        Header::decode_bytes(&mut input, true).map_err(|_| Eip1559ReplacementError::InvalidRlp)?;
    if !input.is_empty() {
        return Err(Eip1559ReplacementError::TrailingBytes);
    }
    let mut fields = payload;
    let chain_id = take_integer(&mut fields, Eip1559ReplacementError::InvalidChainId)?;
    let nonce = take_integer(&mut fields, Eip1559ReplacementError::InvalidNonce)?;
    let max_priority_fee_per_gas = take_integer(
        &mut fields,
        Eip1559ReplacementError::InvalidMaxPriorityFeePerGas,
    )?;
    let max_fee_per_gas = take_integer(&mut fields, Eip1559ReplacementError::InvalidMaxFeePerGas)?;
    let gas_limit = take_integer(&mut fields, Eip1559ReplacementError::InvalidGasLimit)?;
    let destination = take_string(&mut fields)?;
    let value = take_integer(&mut fields, Eip1559ReplacementError::InvalidValue)?;
    let calldata = take_string(&mut fields)?;
    let access_list = take_list(&mut fields)?;
    if !fields.is_empty() {
        return Err(Eip1559ReplacementError::InvalidFieldCount);
    }
    let chain_id = uint256(chain_id, Eip1559ReplacementError::InvalidChainId)?;
    if is_zero(&chain_id) {
        return Err(Eip1559ReplacementError::InvalidChainId);
    }
    let nonce_value = bounded_u64(nonce, Eip1559ReplacementError::InvalidNonce)?;
    if nonce_value > MAX_EIP1559_REPLACEMENT_NONCE {
        return Err(Eip1559ReplacementError::InvalidNonce);
    }
    let max_priority_fee_per_gas = uint256(
        max_priority_fee_per_gas,
        Eip1559ReplacementError::InvalidMaxPriorityFeePerGas,
    )?;
    let max_fee_per_gas = uint256(
        max_fee_per_gas,
        Eip1559ReplacementError::InvalidMaxFeePerGas,
    )?;
    // Fee floors operate on bounded u64 values.  Reject, rather than truncate, a wider uint256
    // before comparing it or deriving an independent 10% floor.
    if !fits_u64(&max_priority_fee_per_gas) {
        return Err(Eip1559ReplacementError::InvalidMaxPriorityFeePerGas);
    }
    if !fits_u64(&max_fee_per_gas) {
        return Err(Eip1559ReplacementError::InvalidMaxFeePerGas);
    }
    if max_priority_fee_per_gas > max_fee_per_gas {
        return Err(Eip1559ReplacementError::InvalidMaxPriorityFeePerGas);
    }
    if fee_u64(&max_fee_per_gas) > MAX_EIP1559_REPLACEMENT_FEE_PER_GAS {
        return Err(Eip1559ReplacementError::InvalidMaxFeePerGas);
    }
    let gas_limit_value = bounded_u64(gas_limit, Eip1559ReplacementError::InvalidGasLimit)?;
    if !(1..=MAX_EIP1559_REPLACEMENT_GAS_LIMIT).contains(&gas_limit_value) {
        return Err(Eip1559ReplacementError::InvalidGasLimit);
    }
    let destination: [u8; 20] = destination
        .try_into()
        .map_err(|_| Eip1559ReplacementError::InvalidDestination)?;
    if destination.iter().all(|byte| *byte == 0) {
        return Err(Eip1559ReplacementError::InvalidDestination);
    }
    let value = uint256(value, Eip1559ReplacementError::InvalidValue)?;
    if calldata.len() > MAX_EIP1559_REPLACEMENT_DATA_LENGTH {
        return Err(Eip1559ReplacementError::DataTooLong);
    }
    if !access_list.is_empty() {
        return Err(Eip1559ReplacementError::NonEmptyAccessList);
    }
    Ok(Type2Unsigned {
        bytes: bytes.to_vec(),
        payload: payload.to_vec(),
        chain_id,
        nonce: u64_word(nonce_value),
        max_priority_fee_per_gas,
        max_fee_per_gas,
        gas_limit: u64_word(gas_limit_value),
        destination: EvmAddress::from_bytes(destination),
        value,
        calldata: calldata.to_vec(),
        calldata_hash: Keccak256::digest(calldata).into(),
        digest: Keccak256::digest(bytes).into(),
    })
}

fn parse_candidates(
    frame: &[u8],
    parent: &Type2Unsigned,
) -> Result<Vec<Type2Unsigned>, Eip1559ReplacementError> {
    if frame.len() > MAX_EIP1559_REPLACEMENT_CANDIDATE_SET_LENGTH || frame.is_empty() {
        return Err(Eip1559ReplacementError::InvalidCandidates);
    }
    let count = usize::from(frame[0]);
    if !(1..=EIP1559_REPLACEMENT_CANDIDATE_MAX_COUNT).contains(&count) {
        return Err(Eip1559ReplacementError::InvalidCandidates);
    }
    let mut remaining = &frame[1..];
    let mut values = Vec::with_capacity(count);
    let mut previous_fingerprint: Option<[u8; 32]> = None;
    let mut parent_count = 0;
    for _ in 0..count {
        if remaining.len() < 2 {
            return Err(Eip1559ReplacementError::InvalidCandidates);
        }
        let length = usize::from(u16::from_be_bytes([remaining[0], remaining[1]]));
        remaining = &remaining[2..];
        if length == 0
            || length > MAX_EIP1559_REPLACEMENT_UNSIGNED_LENGTH
            || remaining.len() < length
        {
            return Err(Eip1559ReplacementError::InvalidCandidates);
        }
        let raw = &remaining[..length];
        remaining = &remaining[length..];
        let fingerprint: [u8; 32] = Keccak256::digest(raw).into();
        if previous_fingerprint.is_some_and(|value| value >= fingerprint) {
            return Err(Eip1559ReplacementError::InvalidCandidates);
        }
        let candidate = parse_unsigned(raw)?;
        if candidate.chain_id != parent.chain_id || candidate.nonce != parent.nonce {
            return Err(Eip1559ReplacementError::InvalidCandidates);
        }
        if raw == parent.bytes() {
            parent_count += 1;
        }
        previous_fingerprint = Some(fingerprint);
        values.push(candidate);
    }
    if !remaining.is_empty() {
        return Err(Eip1559ReplacementError::InvalidCandidates);
    }
    if parent_count != 1 {
        return Err(Eip1559ReplacementError::ParentMissingFromCandidates);
    }
    Ok(values)
}

#[allow(clippy::too_many_arguments)]
fn review_commitment(
    parent_hash: &[u8; 32],
    parent: &Type2Unsigned,
    parent_signer: EvmAddress,
    replacement: &Type2Unsigned,
    admission: &Eip1559ReplacementAdmission,
    kind: Eip1559ReplacementKind,
    candidate_commitment: &[u8; 32],
    candidate_count: u8,
) -> [u8; 32] {
    let mut hash = Keccak256::new();
    hash.update(ANALYSIS_DOMAIN);
    hash.update([kind.code(), candidate_count]);
    hash.update(parent_hash);
    hash.update(parent.digest());
    hash.update(replacement.digest());
    hash.update(parent_signer.as_bytes());
    hash.update(admission.selected_signer.as_bytes());
    hash.update(admission.selected_chain_id);
    hash.update(admission.config_fingerprint);
    hash.update(admission.intent_fingerprint);
    hash.update(parent.chain_id());
    hash.update(parent.nonce());
    hash.update(parent.max_priority_fee_per_gas());
    hash.update(parent.max_fee_per_gas());
    hash.update(parent.gas_limit());
    hash.update(parent.destination().as_bytes());
    hash.update(parent.value());
    hash.update(parent.calldata_hash());
    hash.update(
        u32::try_from(parent.calldata().len())
            .unwrap_or(u32::MAX)
            .to_be_bytes(),
    );
    hash.update(replacement.chain_id());
    hash.update(replacement.nonce());
    hash.update(replacement.max_priority_fee_per_gas());
    hash.update(replacement.max_fee_per_gas());
    hash.update(replacement.gas_limit());
    hash.update(replacement.destination().as_bytes());
    hash.update(replacement.value());
    hash.update(replacement.calldata_hash());
    hash.update(
        u32::try_from(replacement.calldata().len())
            .unwrap_or(u32::MAX)
            .to_be_bytes(),
    );
    hash.update(candidate_commitment);
    hash.finalize().into()
}

fn candidate_commitment(frame: &[u8]) -> [u8; 32] {
    let mut hash = Keccak256::new();
    hash.update(CANDIDATE_DOMAIN);
    hash.update(frame);
    hash.finalize().into()
}

fn signed_from_unsigned(unsigned: &Type2Unsigned, signature: &[u8; 65]) -> Vec<u8> {
    let mut signatures = Vec::with_capacity(67);
    signature[64].encode(&mut signatures);
    encode_uint256(&signature[..32], &mut signatures);
    encode_uint256(&signature[32..64], &mut signatures);
    let payload_length = unsigned.payload.len() + signatures.len();
    let mut signed = Vec::with_capacity(payload_length + 4);
    signed.push(TYPE_2_TRANSACTION);
    Header {
        list: true,
        payload_length,
    }
    .encode(&mut signed);
    signed.extend_from_slice(&unsigned.payload);
    signed.extend_from_slice(&signatures);
    signed
}

enum RlpItem<'a> {
    String(&'a [u8]),
    List(&'a [u8]),
}

fn unsigned_from_items(items: &[RlpItem<'_>]) -> Vec<u8> {
    let payload_length = items.iter().map(|value| encoded_item_length(value)).sum();
    let mut result = Vec::with_capacity(payload_length + 4);
    result.push(TYPE_2_TRANSACTION);
    Header {
        list: true,
        payload_length,
    }
    .encode(&mut result);
    for item in items {
        match item {
            RlpItem::String(value) => value.encode(&mut result),
            RlpItem::List(value) => {
                Header {
                    list: true,
                    payload_length: value.len(),
                }
                .encode(&mut result);
                result.extend_from_slice(value);
            }
        }
    }
    result
}

fn encoded_item_length(item: &RlpItem<'_>) -> usize {
    let value = match item {
        RlpItem::String(value) | RlpItem::List(value) => value,
    };
    let header = match item {
        RlpItem::String(_) => 0,
        RlpItem::List(_) => 1,
    };
    if header == 0 && value.len() == 1 && value[0] < 0x80 {
        1
    } else if value.len() < 56 {
        1 + value.len()
    } else {
        let bytes = value.len().to_be_bytes();
        let length_of_length = bytes
            .iter()
            .position(|byte| *byte != 0)
            .map_or(1, |index| bytes.len() - index);
        1 + length_of_length + value.len()
    }
}

fn take_integer<'a>(
    fields: &mut &'a [u8],
    field_error: Eip1559ReplacementError,
) -> Result<&'a [u8], Eip1559ReplacementError> {
    let value = take_string(fields)?;
    if value.first() == Some(&0) {
        return Err(field_error);
    }
    Ok(value)
}

fn take_string<'a>(fields: &mut &'a [u8]) -> Result<&'a [u8], Eip1559ReplacementError> {
    if fields.is_empty() {
        return Err(Eip1559ReplacementError::InvalidFieldCount);
    }
    Header::decode_bytes(fields, false).map_err(|_| Eip1559ReplacementError::InvalidRlp)
}

fn take_list<'a>(fields: &mut &'a [u8]) -> Result<&'a [u8], Eip1559ReplacementError> {
    if fields.is_empty() {
        return Err(Eip1559ReplacementError::InvalidFieldCount);
    }
    Header::decode_bytes(fields, true).map_err(|_| Eip1559ReplacementError::InvalidRlp)
}

fn uint256(
    value: &[u8],
    field_error: Eip1559ReplacementError,
) -> Result<[u8; 32], Eip1559ReplacementError> {
    if value.len() > 32 || value.first() == Some(&0) {
        return Err(field_error);
    }
    let mut word = [0_u8; 32];
    word[32 - value.len()..].copy_from_slice(value);
    Ok(word)
}

fn bounded_u64(
    value: &[u8],
    field_error: Eip1559ReplacementError,
) -> Result<u64, Eip1559ReplacementError> {
    if value.len() > 8 || value.first() == Some(&0) {
        return Err(field_error);
    }
    let mut bytes = [0_u8; 8];
    bytes[8 - value.len()..].copy_from_slice(value);
    Ok(u64::from_be_bytes(bytes))
}

fn small_u8(
    value: &[u8],
    field_error: Eip1559ReplacementError,
) -> Result<u8, Eip1559ReplacementError> {
    if value.len() > 1 || value.first() == Some(&0) {
        return Err(field_error);
    }
    Ok(value.first().copied().unwrap_or(0))
}

const fn u64_word(value: u64) -> [u8; 32] {
    let mut word = [0_u8; 32];
    let bytes = value.to_be_bytes();
    let mut index = 0;
    while index < bytes.len() {
        word[24 + index] = bytes[index];
        index += 1;
    }
    word
}

fn fee_u64(value: &[u8; 32]) -> u64 {
    let mut bytes = [0_u8; 8];
    bytes.copy_from_slice(&value[24..]);
    u64::from_be_bytes(bytes)
}

fn fits_u64(value: &[u8; 32]) -> bool {
    value[..24].iter().all(|byte| *byte == 0)
}

fn ceil_bump(value: u64) -> u64 {
    let quotient = value / 10;
    let remainder = value % 10;
    value
        .saturating_add(quotient)
        .saturating_add(u64::from(remainder != 0))
}

fn is_zero(value: &[u8; 32]) -> bool {
    value.iter().all(|byte| *byte == 0)
}

fn encode_uint256(value: &[u8], out: &mut Vec<u8>) {
    let first_nonzero = value
        .iter()
        .position(|byte| *byte != 0)
        .unwrap_or(value.len());
    value[first_nonzero..].encode(out);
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
    const ADDRESS: [u8; 20] = [
        0xf3, 0x9f, 0xd6, 0xe5, 0x1a, 0xad, 0x88, 0xf6, 0xf4, 0xce, 0x6a, 0xb8, 0x82, 0x72, 0x79,
        0xcf, 0xff, 0xb9, 0x22, 0x66,
    ];

    fn item(value: &[u8]) -> Vec<u8> {
        let mut output = Vec::new();
        value.encode(&mut output);
        output
    }
    fn u64_item(value: u64) -> Vec<u8> {
        item(
            &value
                .to_be_bytes()
                .iter()
                .skip_while(|byte| **byte == 0)
                .copied()
                .collect::<Vec<_>>(),
        )
    }
    fn unsigned(
        priority: u64,
        maximum: u64,
        destination: [u8; 20],
        value: u64,
        data: &[u8],
    ) -> Vec<u8> {
        let fields = vec![
            item(&[1]),
            item(&[7]),
            u64_item(priority),
            u64_item(maximum),
            u64_item(21_000),
            item(&destination),
            u64_item(value),
            item(data),
            vec![0xc0],
        ];
        let length = fields.iter().map(Vec::len).sum();
        let mut result = vec![TYPE_2_TRANSACTION];
        Header {
            list: true,
            payload_length: length,
        }
        .encode(&mut result);
        for field in fields {
            result.extend(field);
        }
        result
    }
    fn unsigned_with_raw_fees(priority: &[u8], maximum: &[u8]) -> Vec<u8> {
        let fields = vec![
            item(&[1]),
            item(&[7]),
            item(priority),
            item(maximum),
            u64_item(21_000),
            item(&[0x11; 20]),
            u64_item(1),
            item(&[]),
            vec![0xc0],
        ];
        let length = fields.iter().map(Vec::len).sum();
        let mut result = vec![TYPE_2_TRANSACTION];
        Header {
            list: true,
            payload_length: length,
        }
        .encode(&mut result);
        for field in fields {
            result.extend(field);
        }
        result
    }
    fn signed(raw: &[u8]) -> Vec<u8> {
        let key = SecretPrivateKey::parse(&KEY).unwrap();
        let tx = parse_unsigned(raw).unwrap();
        signed_from_unsigned(&tx, key.sign_evm_digest(tx.digest()).unwrap().as_bytes())
    }
    fn frame(mut values: Vec<Vec<u8>>) -> Vec<u8> {
        values.sort_by_key(|value| Keccak256::digest(value));
        let mut output = vec![u8::try_from(values.len()).unwrap()];
        for value in values {
            output.extend_from_slice(&u16::try_from(value.len()).unwrap().to_be_bytes());
            output.extend(value);
        }
        output
    }
    fn admission() -> Eip1559ReplacementAdmission {
        Eip1559ReplacementAdmission {
            selected_signer: EvmAddress::from_bytes(ADDRESS),
            selected_chain_id: u64_word(1),
            config_fingerprint: [0x11; 32],
            intent_fingerprint: [0x22; 32],
        }
    }

    #[test]
    fn analyzes_and_finalizes_speed_up_against_every_candidate() {
        let parent = unsigned(10, 100, [0x11; 20], 1, &[0xaa, 0xbb]);
        let sibling = unsigned(20, 120, [0x11; 20], 1, &[0xaa, 0xbb]);
        let replacement = unsigned(22, 132, [0x11; 20], 1, &[0xaa, 0xbb]);
        let candidates = frame(vec![parent.clone(), sibling]);
        let analyzed = analyze_eip1559_replacement(
            &signed(&parent),
            &replacement,
            &admission(),
            Eip1559ReplacementKind::SpeedUp,
            &candidates,
        )
        .unwrap();
        assert_eq!(analyzed.parent_signer().as_bytes(), &ADDRESS);
        assert_eq!(analyzed.kind(), Eip1559ReplacementKind::SpeedUp);
        assert_eq!(analyzed.candidate_count(), 2);
        let key = SecretPrivateKey::parse(&KEY).unwrap();
        let signature = key.sign_evm_digest(analyzed.replacement_digest()).unwrap();
        let result = finalize_eip1559_replacement(
            &signed(&parent),
            &replacement,
            &admission(),
            Eip1559ReplacementKind::SpeedUp,
            &candidates,
            analyzed.review_commitment(),
            signature.as_bytes(),
        )
        .unwrap();
        assert_eq!(result.recovered_signer().as_bytes(), &ADDRESS);
        assert_eq!(result.raw_transaction()[0], TYPE_2_TRANSACTION);
    }

    #[test]
    fn cancel_is_only_empty_self_transfer_and_fee_floors_are_independent() {
        let parent = unsigned(10, 100, [0x11; 20], 4, &[0xaa]);
        let replacement = unsigned(11, 110, ADDRESS, 0, &[]);
        let candidates = frame(vec![parent.clone()]);
        assert!(
            analyze_eip1559_replacement(
                &signed(&parent),
                &replacement,
                &admission(),
                Eip1559ReplacementKind::Cancel,
                &candidates
            )
            .is_ok()
        );
        let too_low_priority = unsigned(10, 110, ADDRESS, 0, &[]);
        assert_eq!(
            analyze_eip1559_replacement(
                &signed(&parent),
                &too_low_priority,
                &admission(),
                Eip1559ReplacementKind::Cancel,
                &candidates
            )
            .unwrap_err(),
            Eip1559ReplacementError::CandidateFeeFloor
        );
        let bad_target = unsigned(11, 110, [0x22; 20], 0, &[]);
        assert_eq!(
            analyze_eip1559_replacement(
                &signed(&parent),
                &bad_target,
                &admission(),
                Eip1559ReplacementKind::Cancel,
                &candidates
            )
            .unwrap_err(),
            Eip1559ReplacementError::CancelMismatch
        );
    }

    #[test]
    fn rejects_parent_or_candidate_drift_and_review_replay() {
        let parent = unsigned(10, 100, [0x11; 20], 1, &[1]);
        let replacement = unsigned(11, 110, [0x11; 20], 1, &[1]);
        let candidates = frame(vec![parent.clone()]);
        let analysis = analyze_eip1559_replacement(
            &signed(&parent),
            &replacement,
            &admission(),
            Eip1559ReplacementKind::SpeedUp,
            &candidates,
        )
        .unwrap();
        let only_other = frame(vec![replacement.clone()]);
        assert_eq!(
            analyze_eip1559_replacement(
                &signed(&parent),
                &replacement,
                &admission(),
                Eip1559ReplacementKind::SpeedUp,
                &only_other
            )
            .unwrap_err(),
            Eip1559ReplacementError::ParentMissingFromCandidates
        );
        let key = SecretPrivateKey::parse(&KEY).unwrap();
        let signature = key.sign_evm_digest(analysis.replacement_digest()).unwrap();
        assert_eq!(
            finalize_eip1559_replacement(
                &signed(&parent),
                &replacement,
                &admission(),
                Eip1559ReplacementKind::SpeedUp,
                &candidates,
                &[0; 32],
                signature.as_bytes()
            )
            .unwrap_err(),
            Eip1559ReplacementError::ReviewMismatch
        );
    }

    #[test]
    fn rejects_noncanonical_candidate_order_and_wide_fee_words() {
        let parent = unsigned(10, 100, [0x11; 20], 1, &[1]);
        let sibling = unsigned(20, 120, [0x11; 20], 1, &[1]);
        let replacement = unsigned(22, 132, [0x11; 20], 1, &[1]);
        let mut values = vec![parent.clone(), sibling];
        values.sort_by_key(|value| Keccak256::digest(value));
        values.reverse();
        let mut unordered = vec![u8::try_from(values.len()).unwrap()];
        for value in values {
            unordered.extend_from_slice(&u16::try_from(value.len()).unwrap().to_be_bytes());
            unordered.extend(value);
        }
        assert_eq!(
            analyze_eip1559_replacement(
                &signed(&parent),
                &replacement,
                &admission(),
                Eip1559ReplacementKind::SpeedUp,
                &unordered,
            )
            .unwrap_err(),
            Eip1559ReplacementError::InvalidCandidates,
        );
        let too_wide = unsigned_with_raw_fees(&[1; 9], &[1; 9]);
        assert_eq!(
            parse_unsigned(&too_wide).unwrap_err(),
            Eip1559ReplacementError::InvalidMaxPriorityFeePerGas,
        );
    }

    #[test]
    fn accepts_the_public_c_abi_replacement_fixture() {
        let parent = [
            0x02, 0xf8, 0x73, 0x01, 0x07, 0x84, 0x59, 0x68, 0x2f, 0x00, 0x85, 0x06, 0xfc, 0x23,
            0xac, 0x00, 0x82, 0x52, 0x08, 0x94, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11,
            0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x88, 0x01,
            0xb6, 0x9b, 0x4b, 0xa5, 0x74, 0x92, 0x00, 0x80, 0xc0, 0x80, 0xa0, 0xb8, 0x09, 0x11,
            0xfd, 0x31, 0x3d, 0xe0, 0x7a, 0x6f, 0x7c, 0xf6, 0x68, 0x59, 0x87, 0xbb, 0xeb, 0x60,
            0x30, 0xe4, 0x1a, 0x9d, 0x27, 0xf1, 0x27, 0x95, 0x7b, 0x02, 0xb2, 0x86, 0x91, 0x4d,
            0x15, 0xa0, 0x4d, 0x08, 0x2d, 0x0b, 0x35, 0xb3, 0xd1, 0xa2, 0xcf, 0xa0, 0x14, 0xaa,
            0xb0, 0x75, 0xe5, 0x5e, 0xc6, 0x14, 0xb7, 0xc7, 0x40, 0x88, 0x97, 0x3c, 0x1b, 0x0d,
            0xaf, 0x92, 0x27, 0x9c, 0xff, 0x3f,
        ];
        let replacement = [
            0x02, 0xf0, 0x01, 0x07, 0x84, 0x62, 0x59, 0x00, 0x80, 0x85, 0x07, 0xae, 0xf4, 0x0a,
            0x00, 0x82, 0x52, 0x08, 0x94, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11,
            0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x88, 0x01, 0xb6,
            0x9b, 0x4b, 0xa5, 0x74, 0x92, 0x00, 0x80, 0xc0,
        ];
        let (parsed_parent, _, signer) = parse_signed_parent(&parent).unwrap();
        let parsed_replacement = parse_unsigned(&replacement).unwrap();
        assert_eq!(signer.as_bytes(), &ADDRESS);
        assert_eq!(parsed_parent.chain_id, parsed_replacement.chain_id);
        assert_eq!(parsed_parent.nonce, parsed_replacement.nonce);
    }
}
