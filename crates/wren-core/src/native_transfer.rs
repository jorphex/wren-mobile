//! Strict analysis and finalization for Wren's reviewed EIP-1559 native-transfer profile.

use std::{error::Error, fmt};

use alloy_rlp::{Encodable, Header};
use sha3::{Digest, Keccak256};

use crate::{EvmAddress, recover_evm_address};

/// Maximum accepted length of an unsigned native-transfer envelope.
pub const MAX_NATIVE_TRANSFER_UNSIGNED_LENGTH: usize = 1024;
/// Maximum gas limit admitted by the native-transfer profile.
pub const MAX_NATIVE_TRANSFER_GAS_LIMIT: u64 = 12_500_000;
/// Maximum fee cap admitted by the native-transfer profile, in wei per gas.
pub const MAX_NATIVE_TRANSFER_FEE_PER_GAS: u64 = 9_999_000_000_000;

const TYPE_2_TRANSACTION: u8 = 0x02;

/// A fully validated, canonical unsigned EIP-1559 native transfer.
///
/// Fields are private so callers cannot construct or mutate an analysis without passing the exact
/// wire bytes through [`analyze_native_transfer`]. Numeric getters return fixed-width big-endian
/// values, avoiding host-width or textual conversions at the review boundary.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NativeTransferAnalysis {
    unsigned_bytes: Vec<u8>,
    unsigned_payload: Vec<u8>,
    chain_id: [u8; 32],
    nonce: [u8; 32],
    max_priority_fee_per_gas: [u8; 32],
    max_fee_per_gas: [u8; 32],
    gas_limit: [u8; 32],
    destination: EvmAddress,
    value: [u8; 32],
    digest: [u8; 32],
}

impl NativeTransferAnalysis {
    /// Exact canonical unsigned type-2 envelope that was analyzed.
    #[must_use]
    pub fn unsigned_bytes(&self) -> &[u8] {
        &self.unsigned_bytes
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

    /// `keccak256` of the exact canonical unsigned type-2 envelope.
    #[must_use]
    pub const fn digest(&self) -> &[u8; 32] {
        &self.digest
    }
}

/// Canonical signed envelope produced from an independently revalidated unsigned transfer.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FinalizedNativeTransfer {
    raw_transaction: Vec<u8>,
    transaction_hash: [u8; 32],
    recovered_signer: EvmAddress,
}

impl FinalizedNativeTransfer {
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

/// Stable rejection classes for the narrow native-transfer wire profile.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum NativeTransferError {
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
    NonEmptyData,
    NonEmptyAccessList,
    InvalidSignature,
}

impl fmt::Display for NativeTransferError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::InputTooLong => "native transfer input is too long",
            Self::InvalidTransactionType => "invalid native transfer transaction type",
            Self::InvalidRlp => "invalid native transfer RLP",
            Self::TrailingBytes => "native transfer has trailing bytes",
            Self::InvalidFieldCount => "invalid native transfer field count",
            Self::InvalidChainId => "invalid native transfer chain id",
            Self::InvalidNonce => "invalid native transfer nonce",
            Self::InvalidMaxPriorityFeePerGas => "invalid native transfer priority fee",
            Self::InvalidMaxFeePerGas => "invalid native transfer maximum fee",
            Self::InvalidGasLimit => "invalid native transfer gas limit",
            Self::InvalidDestination => "invalid native transfer destination",
            Self::InvalidValue => "invalid native transfer value",
            Self::NonEmptyData => "native transfer data is not empty",
            Self::NonEmptyAccessList => "native transfer access list is not empty",
            Self::InvalidSignature => "invalid native transfer signature",
        })
    }
}

impl Error for NativeTransferError {}

/// Analyze exact unsigned EIP-1559 bytes against Wren's native-transfer profile.
///
/// The accepted wire form is exactly
/// `0x02 || rlp([chainId, nonce, maxPriorityFeePerGas, maxFeePerGas, gasLimit, to, value,
/// data, accessList])`. RLP and integers must be canonical; calldata and the access list must be
/// empty.
///
/// # Errors
///
/// Returns a field-specific [`NativeTransferError`] when the envelope is malformed,
/// non-canonical, outside the bounded profile, or contains trailing bytes.
pub fn analyze_native_transfer(
    unsigned_bytes: &[u8],
) -> Result<NativeTransferAnalysis, NativeTransferError> {
    if unsigned_bytes.len() > MAX_NATIVE_TRANSFER_UNSIGNED_LENGTH {
        return Err(NativeTransferError::InputTooLong);
    }
    if unsigned_bytes.first() != Some(&TYPE_2_TRANSACTION) {
        return Err(NativeTransferError::InvalidTransactionType);
    }

    let mut encoded_list = &unsigned_bytes[1..];
    let payload = Header::decode_bytes(&mut encoded_list, true)
        .map_err(|_| NativeTransferError::InvalidRlp)?;
    if !encoded_list.is_empty() {
        return Err(NativeTransferError::TrailingBytes);
    }

    let mut fields = payload;
    let chain_id = take_integer(&mut fields, NativeTransferError::InvalidChainId)?;
    let nonce = take_integer(&mut fields, NativeTransferError::InvalidNonce)?;
    let max_priority_fee_per_gas = take_integer(
        &mut fields,
        NativeTransferError::InvalidMaxPriorityFeePerGas,
    )?;
    let max_fee_per_gas = take_integer(&mut fields, NativeTransferError::InvalidMaxFeePerGas)?;
    let gas_limit = take_integer(&mut fields, NativeTransferError::InvalidGasLimit)?;
    let destination = take_string(&mut fields)?;
    let value = take_integer(&mut fields, NativeTransferError::InvalidValue)?;
    let data = take_string(&mut fields)?;
    let access_list = take_list(&mut fields)?;
    if !fields.is_empty() {
        return Err(NativeTransferError::InvalidFieldCount);
    }

    let chain_id = uint256(chain_id, NativeTransferError::InvalidChainId)?;
    if is_zero(&chain_id) {
        return Err(NativeTransferError::InvalidChainId);
    }

    let nonce_u64 = bounded_u64(nonce, NativeTransferError::InvalidNonce)?;
    let nonce = u64_word(nonce_u64);

    let max_priority_fee_per_gas = uint256(
        max_priority_fee_per_gas,
        NativeTransferError::InvalidMaxPriorityFeePerGas,
    )?;
    let max_fee_per_gas = uint256(max_fee_per_gas, NativeTransferError::InvalidMaxFeePerGas)?;
    if max_priority_fee_per_gas > max_fee_per_gas {
        return Err(NativeTransferError::InvalidMaxPriorityFeePerGas);
    }
    if max_fee_per_gas > u64_word(MAX_NATIVE_TRANSFER_FEE_PER_GAS) {
        return Err(NativeTransferError::InvalidMaxFeePerGas);
    }

    let gas_limit_u64 = bounded_u64(gas_limit, NativeTransferError::InvalidGasLimit)?;
    if !(1..=MAX_NATIVE_TRANSFER_GAS_LIMIT).contains(&gas_limit_u64) {
        return Err(NativeTransferError::InvalidGasLimit);
    }
    let gas_limit = u64_word(gas_limit_u64);

    let destination: [u8; 20] = destination
        .try_into()
        .map_err(|_| NativeTransferError::InvalidDestination)?;
    if destination.iter().all(|byte| *byte == 0) {
        return Err(NativeTransferError::InvalidDestination);
    }

    let value = uint256(value, NativeTransferError::InvalidValue)?;
    if !data.is_empty() {
        return Err(NativeTransferError::NonEmptyData);
    }
    if !access_list.is_empty() {
        return Err(NativeTransferError::NonEmptyAccessList);
    }

    Ok(NativeTransferAnalysis {
        unsigned_bytes: unsigned_bytes.to_vec(),
        unsigned_payload: payload.to_vec(),
        chain_id,
        nonce,
        max_priority_fee_per_gas,
        max_fee_per_gas,
        gas_limit,
        destination: EvmAddress(destination),
        value,
        digest: Keccak256::digest(unsigned_bytes).into(),
    })
}

/// Revalidate exact unsigned bytes and attach a canonical recoverable signature.
///
/// `signature` must be exactly `r || s || yParity`, with nonzero secp256k1 scalars, canonical
/// low-S `s`, and parity zero or one. The result is the canonical 12-field signed type-2 envelope,
/// its transaction hash, and the recovered signer.
///
/// # Errors
///
/// Returns the analyzer's exact rejection or [`NativeTransferError::InvalidSignature`].
pub fn finalize_native_transfer(
    unsigned_bytes: &[u8],
    signature: &[u8],
) -> Result<FinalizedNativeTransfer, NativeTransferError> {
    let analysis = analyze_native_transfer(unsigned_bytes)?;
    let signature: &[u8; 65] = signature
        .try_into()
        .map_err(|_| NativeTransferError::InvalidSignature)?;
    let recovered_signer = recover_evm_address(analysis.digest(), signature)
        .map_err(|_| NativeTransferError::InvalidSignature)?;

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
    let transaction_hash = Keccak256::digest(&raw_transaction).into();

    Ok(FinalizedNativeTransfer {
        raw_transaction,
        transaction_hash,
        recovered_signer,
    })
}

fn take_integer<'a>(
    fields: &mut &'a [u8],
    field_error: NativeTransferError,
) -> Result<&'a [u8], NativeTransferError> {
    let value = take_string(fields)?;
    if value.first() == Some(&0) {
        return Err(field_error);
    }
    Ok(value)
}

fn take_string<'a>(fields: &mut &'a [u8]) -> Result<&'a [u8], NativeTransferError> {
    if fields.is_empty() {
        return Err(NativeTransferError::InvalidFieldCount);
    }
    Header::decode_bytes(fields, false).map_err(|_| NativeTransferError::InvalidRlp)
}

fn take_list<'a>(fields: &mut &'a [u8]) -> Result<&'a [u8], NativeTransferError> {
    if fields.is_empty() {
        return Err(NativeTransferError::InvalidFieldCount);
    }
    Header::decode_bytes(fields, true).map_err(|_| NativeTransferError::InvalidRlp)
}

fn uint256(
    value: &[u8],
    field_error: NativeTransferError,
) -> Result<[u8; 32], NativeTransferError> {
    if value.len() > 32 || value.first() == Some(&0) {
        return Err(field_error);
    }
    let mut word = [0_u8; 32];
    word[32 - value.len()..].copy_from_slice(value);
    Ok(word)
}

fn bounded_u64(value: &[u8], field_error: NativeTransferError) -> Result<u64, NativeTransferError> {
    if value.len() > 8 || value.first() == Some(&0) {
        return Err(field_error);
    }
    let mut bytes = [0_u8; 8];
    bytes[8 - value.len()..].copy_from_slice(value);
    Ok(u64::from_be_bytes(bytes))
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
            encoded_string(&[]),
            encoded_string(&[1]),
            encoded_string(&[2]),
            encoded_string(&[0x52, 0x08]),
            encoded_string(&[0x11; 20]),
            encoded_string(&[1]),
            encoded_string(&[]),
            vec![0xc0],
        ]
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
    fn matches_ethers_v6_type_2_known_answer() {
        let unsigned = hex(
            "02f001078459682f008506fc23ac008252089411111111111111111111111111111111111111118801b69b4ba574920080c0",
        );
        let expected_digest =
            hex("5a08a2946c18e2bd0aced5e1cdf86e50fd6dc21b042b061fc9520bff798b5d39");
        let signature = hex(
            "b80911fd313de07a6f7cf6685987bbeb6030e41a9d27f127957b02b286914d154d082d0b35b3d1a2cfa014aab075e55ec614b7c74088973c1b0daf92279cff3f00",
        );
        let expected_signed = hex(
            "02f87301078459682f008506fc23ac008252089411111111111111111111111111111111111111118801b69b4ba574920080c080a0b80911fd313de07a6f7cf6685987bbeb6030e41a9d27f127957b02b286914d15a04d082d0b35b3d1a2cfa014aab075e55ec614b7c74088973c1b0daf92279cff3f",
        );
        let expected_hash = hex("36829c4ba1564880e2a34c3a9a055e38bb30fac0b34e6ee15c79a982f926229c");

        let analysis = analyze_native_transfer(&unsigned).unwrap();
        assert_eq!(analysis.unsigned_bytes(), unsigned);
        assert_eq!(analysis.chain_id(), &u64_word(1));
        assert_eq!(analysis.nonce(), &u64_word(7));
        assert_eq!(
            analysis.max_priority_fee_per_gas(),
            &u64_word(1_500_000_000)
        );
        assert_eq!(analysis.max_fee_per_gas(), &u64_word(30_000_000_000));
        assert_eq!(analysis.gas_limit(), &u64_word(21_000));
        assert_eq!(analysis.destination().as_bytes(), &[0x11; 20]);
        assert_eq!(analysis.value(), &u64_word(123_456_789_000_000_000));
        assert_eq!(analysis.digest().as_slice(), expected_digest);

        let finalized = finalize_native_transfer(&unsigned, &signature).unwrap();
        assert_eq!(finalized.raw_transaction(), expected_signed);
        assert_eq!(finalized.transaction_hash().as_slice(), expected_hash);
        assert_eq!(finalized.recovered_signer().as_bytes(), &TEST_ADDRESS);
    }

    #[test]
    fn admits_a_canonical_zero_value_native_transfer() {
        let unsigned = hex(
            "02e801078459682f008506fc23ac008252089411111111111111111111111111111111111111118080c0",
        );
        let analysis = analyze_native_transfer(&unsigned).unwrap();

        assert_eq!(analysis.value(), &[0_u8; 32]);
        assert_eq!(analysis.destination().as_bytes(), &[0x11; 20]);
    }

    #[test]
    fn rejects_noncanonical_rlp_trailing_bytes_and_wrong_field_counts() {
        let valid = unsigned_from_encoded_fields(&base_fields());

        let mut trailing = valid.clone();
        trailing.push(0x80);
        assert_eq!(
            analyze_native_transfer(&trailing).unwrap_err(),
            NativeTransferError::TrailingBytes
        );

        let mut fields = base_fields();
        fields[1] = vec![0x81, 0x01];
        assert_eq!(
            analyze_native_transfer(&unsigned_from_encoded_fields(&fields)).unwrap_err(),
            NativeTransferError::InvalidRlp
        );

        let mut fields = base_fields();
        fields[1] = vec![0x00];
        assert_eq!(
            analyze_native_transfer(&unsigned_from_encoded_fields(&fields)).unwrap_err(),
            NativeTransferError::InvalidNonce
        );

        let fields = base_fields();
        let payload: Vec<u8> = fields.iter().flatten().copied().collect();
        assert!(payload.len() < 56);
        let mut long_form = vec![
            TYPE_2_TRANSACTION,
            0xf8,
            u8::try_from(payload.len()).unwrap(),
        ];
        long_form.extend_from_slice(&payload);
        assert_eq!(
            analyze_native_transfer(&long_form).unwrap_err(),
            NativeTransferError::InvalidRlp
        );

        let mut fewer = base_fields();
        fewer.pop();
        assert_eq!(
            analyze_native_transfer(&unsigned_from_encoded_fields(&fewer)).unwrap_err(),
            NativeTransferError::InvalidFieldCount
        );
        let mut more = base_fields();
        more.push(encoded_string(&[]));
        assert_eq!(
            analyze_native_transfer(&unsigned_from_encoded_fields(&more)).unwrap_err(),
            NativeTransferError::InvalidFieldCount
        );
    }

    #[test]
    fn enforces_every_native_transfer_profile_bound() {
        let cases = [
            (0, encoded_string(&[]), NativeTransferError::InvalidChainId),
            (
                1,
                encoded_string(&[1; 9]),
                NativeTransferError::InvalidNonce,
            ),
            (
                2,
                encoded_string(&[3]),
                NativeTransferError::InvalidMaxPriorityFeePerGas,
            ),
            (
                3,
                encoded_u64(9_999_000_000_001),
                NativeTransferError::InvalidMaxFeePerGas,
            ),
            (4, encoded_string(&[]), NativeTransferError::InvalidGasLimit),
            (
                5,
                encoded_string(&[0; 20]),
                NativeTransferError::InvalidDestination,
            ),
            (7, encoded_string(&[1]), NativeTransferError::NonEmptyData),
            (8, vec![0xc1, 0x80], NativeTransferError::NonEmptyAccessList),
        ];
        for (index, replacement, expected) in cases {
            let mut fields = base_fields();
            fields[index] = replacement;
            assert_eq!(
                analyze_native_transfer(&unsigned_from_encoded_fields(&fields)).unwrap_err(),
                expected,
                "field {index}"
            );
        }

        let mut fields = base_fields();
        fields[4] = encoded_u64(MAX_NATIVE_TRANSFER_GAS_LIMIT + 1);
        assert_eq!(
            analyze_native_transfer(&unsigned_from_encoded_fields(&fields)).unwrap_err(),
            NativeTransferError::InvalidGasLimit
        );

        let mut fields = base_fields();
        fields[0] = encoded_string(&[1; 33]);
        assert_eq!(
            analyze_native_transfer(&unsigned_from_encoded_fields(&fields)).unwrap_err(),
            NativeTransferError::InvalidChainId
        );

        let mut upper_bound = base_fields();
        upper_bound[3] = encoded_u64(MAX_NATIVE_TRANSFER_FEE_PER_GAS);
        upper_bound[4] = encoded_u64(MAX_NATIVE_TRANSFER_GAS_LIMIT);
        assert!(analyze_native_transfer(&unsigned_from_encoded_fields(&upper_bound)).is_ok());

        assert_eq!(
            analyze_native_transfer(&vec![0_u8; MAX_NATIVE_TRANSFER_UNSIGNED_LENGTH + 1])
                .unwrap_err(),
            NativeTransferError::InputTooLong
        );
        assert_eq!(
            analyze_native_transfer(&[1, 0xc0]).unwrap_err(),
            NativeTransferError::InvalidTransactionType
        );
    }

    #[test]
    fn finalizer_reanalyzes_and_rejects_noncanonical_signatures() {
        let unsigned = unsigned_from_encoded_fields(&base_fields());
        let key = SecretPrivateKey::parse(&TEST_PRIVATE_KEY).unwrap();
        let analysis = analyze_native_transfer(&unsigned).unwrap();
        let signature = key.sign_evm_digest(analysis.digest()).unwrap();
        assert_eq!(
            finalize_native_transfer(&unsigned, signature.as_bytes())
                .unwrap()
                .recovered_signer()
                .as_bytes(),
            &TEST_ADDRESS
        );

        let mut bad_parity = *signature.as_bytes();
        bad_parity[64] = 2;
        assert_eq!(
            finalize_native_transfer(&unsigned, &bad_parity).unwrap_err(),
            NativeTransferError::InvalidSignature
        );

        let mut high = *signature.as_bytes();
        high[32..64].copy_from_slice(&high_s(&signature.as_bytes()[32..64]));
        assert_eq!(
            finalize_native_transfer(&unsigned, &high).unwrap_err(),
            NativeTransferError::InvalidSignature
        );

        let mut zero_r = *signature.as_bytes();
        zero_r[..32].fill(0);
        assert_eq!(
            finalize_native_transfer(&unsigned, &zero_r).unwrap_err(),
            NativeTransferError::InvalidSignature
        );
        assert_eq!(
            finalize_native_transfer(&unsigned, &signature.as_bytes()[..64]).unwrap_err(),
            NativeTransferError::InvalidSignature
        );

        let mut invalid_unsigned = unsigned;
        invalid_unsigned.push(0x80);
        assert_eq!(
            finalize_native_transfer(&invalid_unsigned, signature.as_bytes()).unwrap_err(),
            NativeTransferError::TrailingBytes
        );
    }
}
