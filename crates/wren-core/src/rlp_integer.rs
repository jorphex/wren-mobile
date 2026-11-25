use alloy_rlp::Encodable;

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
