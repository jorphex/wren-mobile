use alloy_rlp::{Encodable, Header};

fn padded_integer<const N: usize>(value: &[u8]) -> Option<[u8; N]> {
    if value.len() > N || value.first() == Some(&0) {
        return None;
    }
    let mut word = [0; N];
    word[N - value.len()..].copy_from_slice(value);
    Some(word)
}

pub(super) fn padded_word(value: &[u8]) -> Option<[u8; 32]> {
    padded_integer(value)
}

pub(super) fn uint256<E>(value: &[u8], error: E) -> Result<[u8; 32], E> {
    padded_word(value).ok_or(error)
}

pub(super) fn bounded_u64<E>(value: &[u8], error: E) -> Result<u64, E> {
    padded_integer(value).map(u64::from_be_bytes).ok_or(error)
}

pub(super) fn u64_word(value: u64) -> [u8; 32] {
    let mut word = [0; 32];
    word[24..].copy_from_slice(&value.to_be_bytes());
    word
}

pub(super) fn is_zero(value: &[u8]) -> bool {
    value.iter().all(|byte| *byte == 0)
}

pub(super) fn encode_uint256(value: &[u8], out: &mut Vec<u8>) {
    let index = value
        .iter()
        .position(|byte| *byte != 0)
        .unwrap_or(value.len());
    value[index..].encode(out);
}

pub(super) fn take_string<'a, E>(
    fields: &mut &'a [u8],
    empty_error: E,
    rlp_error: E,
) -> Result<&'a [u8], E> {
    if fields.is_empty() {
        return Err(empty_error);
    }
    Header::decode_bytes(fields, false).map_err(|_| rlp_error)
}

pub(super) fn take_integer<'a, E>(
    fields: &mut &'a [u8],
    empty_error: E,
    rlp_error: E,
    field_error: E,
) -> Result<&'a [u8], E> {
    let value = take_string(fields, empty_error, rlp_error)?;
    if value.first() == Some(&0) {
        return Err(field_error);
    }
    Ok(value)
}

pub(super) fn take_list<'a, E>(
    fields: &mut &'a [u8],
    empty_error: E,
    rlp_error: E,
) -> Result<&'a [u8], E> {
    if fields.is_empty() {
        return Err(empty_error);
    }
    Header::decode_bytes(fields, true).map_err(|_| rlp_error)
}

pub(super) fn encode_signed_envelope(
    tx_type: u8,
    unsigned_payload: &[u8],
    signature: &[u8; 65],
) -> Vec<u8> {
    let mut signature_fields = Vec::with_capacity(67);
    signature[64].encode(&mut signature_fields);
    encode_uint256(&signature[..32], &mut signature_fields);
    encode_uint256(&signature[32..64], &mut signature_fields);

    let payload_length = unsigned_payload.len() + signature_fields.len();
    let mut raw_transaction = Vec::with_capacity(payload_length + 4);
    raw_transaction.push(tx_type);
    Header {
        list: true,
        payload_length,
    }
    .encode(&mut raw_transaction);
    raw_transaction.extend_from_slice(unsigned_payload);
    raw_transaction.extend_from_slice(&signature_fields);
    raw_transaction
}
