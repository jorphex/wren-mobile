//! Strict, bounded EIP-712 V3 and V4 request analysis.
//!
//! The analyser owns only untrusted typed-data bytes and an active EIP-155 chain.  Requester,
//! account, expiry, approval, and signing authority deliberately remain at the boundary layer.

use std::{
    collections::{BTreeSet, HashMap, HashSet},
    error::Error,
    fmt::{self, Write as _},
};

use sha3::{Digest, Keccak256};

pub const MAX_EIP712_V4_PAYLOAD_LENGTH: usize = 32 * 1024;
pub const MAX_EIP712_V4_CHAIN_ID_LENGTH: usize = 85;
pub const MAX_EIP712_V4_REVIEW_LENGTH: usize = 256 * 1024;
pub const MAX_EIP712_V3_PAYLOAD_LENGTH: usize = MAX_EIP712_V4_PAYLOAD_LENGTH;
pub const MAX_EIP712_V3_CHAIN_ID_LENGTH: usize = MAX_EIP712_V4_CHAIN_ID_LENGTH;
pub const MAX_EIP712_V3_REVIEW_LENGTH: usize = MAX_EIP712_V4_REVIEW_LENGTH;
const MAX_JSON_DEPTH: usize = 16;
const MAX_JSON_NODES: usize = 2_048;
const MAX_STRING_BYTES: usize = 8 * 1024;
const MAX_TYPES: usize = 64;
const MAX_FIELDS: usize = 64;
const MAX_TYPE_NAME: usize = 64;
const MAX_ARRAY: usize = 256;
const MAX_ARRAY_DIMENSIONS: usize = 4;
const MAX_BYTES: usize = 8 * 1024;

pub const EIP712_V4_RISK_DOMAIN_CHAIN_MISSING: u8 = 1;
pub const EIP712_V4_RISK_DOMAIN_CHAIN_MISMATCH: u8 = 1 << 1;
pub const EIP712_V4_RISK_VERIFYING_CONTRACT_MISSING: u8 = 1 << 2;
pub const EIP712_V4_RISK_VERIFYING_CONTRACT_ZERO: u8 = 1 << 3;
pub const EIP712_V4_RISK_NON_PRINTING_CHARACTERS: u8 = 1 << 4;

const EIP2612_MAX_UINT256: &str =
    "115792089237316195423570985008687907853269984665640564039457584007913129639935";
const PERMIT2_MAX_UINT160: &str = "1461501637330902918203684832716283019655932542975";
const PERMIT2_CANONICAL_ADDRESS: &str = "0x000000000022d473030f116ddee9f6b43ac78ba3";
const ZERO_ADDRESS: &str = "0x0000000000000000000000000000000000000000";

/// Hashes and review-safe evidence produced from an admitted V4 request.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Eip712V4Analysis {
    pub domain_separator: [u8; 32],
    pub message_hash: [u8; 32],
    pub digest: [u8; 32],
    pub risk_flags: u8,
    /// Canonical, display-safe JSON with fixed schema `version: 2`.
    pub review_json: String,
}

/// Hashes and exact-input review evidence produced from an admitted V3 request.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Eip712V3Analysis {
    pub domain_separator: [u8; 32],
    pub message_hash: [u8; 32],
    pub digest: [u8; 32],
    /// Keccak-256 over the exact caller-provided JSON bytes, including whitespace and key order.
    pub input_commitment: [u8; 32],
    pub risk_flags: u8,
    /// Canonical, display-safe JSON with fixed V3 review schema `version: 1`.
    pub review_json: String,
}

/// Stable, non-secret errors for the EIP-712 analyser.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Eip712V4Error {
    PayloadTooLarge,
    InvalidChain,
    InvalidJson,
    DuplicateJsonKey,
    JsonTooDeep,
    JsonTooComplex,
    InvalidTypedData,
    InvalidTypes,
    InvalidDomain,
    InvalidMessage,
}

impl fmt::Display for Eip712V4Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::PayloadTooLarge => "payload too large",
            Self::InvalidChain => "invalid chain",
            Self::InvalidJson => "invalid json",
            Self::DuplicateJsonKey => "duplicate json key",
            Self::JsonTooDeep => "json too deep",
            Self::JsonTooComplex => "json too complex",
            Self::InvalidTypedData => "invalid typed data",
            Self::InvalidTypes => "invalid types",
            Self::InvalidDomain => "invalid domain",
            Self::InvalidMessage => "invalid message",
        })
    }
}
impl Error for Eip712V4Error {}
pub type Eip712V3Error = Eip712V4Error;
type Result<T> = std::result::Result<T, Eip712V4Error>;

#[derive(Clone, Debug, Eq, PartialEq)]
enum Json {
    Null,
    Bool(bool),
    Num(String),
    Str(String),
    Arr(Vec<Json>),
    Obj(Vec<(String, Json)>),
}
impl Json {
    fn object(&self) -> Option<&[(String, Json)]> {
        if let Self::Obj(v) = self {
            Some(v)
        } else {
            None
        }
    }
    fn get(&self, key: &str) -> Option<&Json> {
        self.object()?
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v)
    }
}

struct Parser<'a> {
    s: &'a [u8],
    pos: usize,
    nodes: usize,
}
impl<'a> Parser<'a> {
    fn new(s: &'a [u8]) -> Self {
        Self {
            s,
            pos: 0,
            nodes: 0,
        }
    }
    fn parse(mut self) -> Result<Json> {
        self.ws()?;
        let value = self.value(0)?;
        self.ws()?;
        if self.pos == self.s.len() {
            Ok(value)
        } else {
            Err(Eip712V4Error::InvalidJson)
        }
    }
    fn value(&mut self, depth: usize) -> Result<Json> {
        if depth > MAX_JSON_DEPTH {
            return Err(Eip712V4Error::JsonTooDeep);
        }
        self.nodes += 1;
        if self.nodes > MAX_JSON_NODES {
            return Err(Eip712V4Error::JsonTooComplex);
        }
        match self.peek() {
            Some(b'{') => self.object(depth),
            Some(b'[') => self.array(depth),
            Some(b'"') => Ok(Json::Str(self.string()?)),
            Some(b't') => {
                self.literal(b"true")?;
                Ok(Json::Bool(true))
            }
            Some(b'f') => {
                self.literal(b"false")?;
                Ok(Json::Bool(false))
            }
            Some(b'n') => {
                self.literal(b"null")?;
                Ok(Json::Null)
            }
            Some(b'-' | b'0'..=b'9') => Ok(Json::Num(self.number()?)),
            _ => Err(Eip712V4Error::InvalidJson),
        }
    }
    fn object(&mut self, depth: usize) -> Result<Json> {
        self.pos += 1;
        self.ws()?;
        let mut out = Vec::new();
        if self.take(b'}') {
            return Ok(Json::Obj(out));
        }
        loop {
            if self.peek() != Some(b'"') {
                return Err(Eip712V4Error::InvalidJson);
            }
            let key = self.string()?;
            if matches!(key.as_str(), "__proto__" | "constructor" | "prototype") {
                return Err(Eip712V4Error::InvalidJson);
            }
            if out.iter().any(|(k, _): &(String, Json)| k == &key) {
                return Err(Eip712V4Error::DuplicateJsonKey);
            }
            self.ws()?;
            if !self.take(b':') {
                return Err(Eip712V4Error::InvalidJson);
            }
            self.ws()?;
            let val = self.value(depth + 1)?;
            out.push((key, val));
            self.ws()?;
            if self.take(b'}') {
                return Ok(Json::Obj(out));
            }
            if !self.take(b',') {
                return Err(Eip712V4Error::InvalidJson);
            }
            self.ws()?;
        }
    }
    fn array(&mut self, depth: usize) -> Result<Json> {
        self.pos += 1;
        self.ws()?;
        let mut out = Vec::new();
        if self.take(b']') {
            return Ok(Json::Arr(out));
        }
        loop {
            out.push(self.value(depth + 1)?);
            self.ws()?;
            if self.take(b']') {
                return Ok(Json::Arr(out));
            }
            if !self.take(b',') {
                return Err(Eip712V4Error::InvalidJson);
            }
            self.ws()?;
        }
    }
    fn string(&mut self) -> Result<String> {
        self.pos += 1;
        let mut out = String::new();
        loop {
            let byte = self.peek().ok_or(Eip712V4Error::InvalidJson)?;
            if byte == b'"' {
                self.pos += 1;
                return Ok(out);
            }
            if byte <= 0x1f {
                return Err(Eip712V4Error::InvalidJson);
            }
            if byte != b'\\' {
                let width = match byte {
                    0x20..=0x7f => 1,
                    0xc2..=0xdf => 2,
                    0xe0..=0xef => 3,
                    0xf0..=0xf4 => 4,
                    _ => return Err(Eip712V4Error::InvalidJson),
                };
                let end = self
                    .pos
                    .checked_add(width)
                    .ok_or(Eip712V4Error::InvalidJson)?;
                let encoded = self
                    .s
                    .get(self.pos..end)
                    .ok_or(Eip712V4Error::InvalidJson)?;
                let c = std::str::from_utf8(encoded).map_err(|_| Eip712V4Error::InvalidJson)?;
                let c = c.chars().next().ok_or(Eip712V4Error::InvalidJson)?;
                out.push(c);
                self.pos = end;
                continue;
            }
            self.pos += 1;
            match self.next().ok_or(Eip712V4Error::InvalidJson)? {
                b'"' => out.push('"'),
                b'\\' => out.push('\\'),
                b'/' => out.push('/'),
                b'b' => out.push('\u{8}'),
                b'f' => out.push('\u{c}'),
                b'n' => out.push('\n'),
                b'r' => out.push('\r'),
                b't' => out.push('\t'),
                b'u' => {
                    let unit = self.hex4()?;
                    let c = if (0xd800..=0xdbff).contains(&unit) {
                        if self.next() != Some(b'\\') || self.next() != Some(b'u') {
                            return Err(Eip712V4Error::InvalidJson);
                        }
                        let low = self.hex4()?;
                        if !(0xdc00..=0xdfff).contains(&low) {
                            return Err(Eip712V4Error::InvalidJson);
                        }
                        char::from_u32(
                            0x1_0000 + ((u32::from(unit) - 0xd800) << 10) + u32::from(low) - 0xdc00,
                        )
                        .ok_or(Eip712V4Error::InvalidJson)?
                    } else {
                        if (0xdc00..=0xdfff).contains(&unit) {
                            return Err(Eip712V4Error::InvalidJson);
                        }
                        char::from_u32(u32::from(unit)).ok_or(Eip712V4Error::InvalidJson)?
                    };
                    out.push(c);
                }
                _ => return Err(Eip712V4Error::InvalidJson),
            }
        }
    }
    fn hex4(&mut self) -> Result<u16> {
        let mut n = 0_u16;
        for _ in 0..4 {
            let b = self.next().ok_or(Eip712V4Error::InvalidJson)?;
            n = (n << 4)
                | match b {
                    b'0'..=b'9' => u16::from(b - b'0'),
                    b'a'..=b'f' => u16::from(b - b'a' + 10),
                    b'A'..=b'F' => u16::from(b - b'A' + 10),
                    _ => return Err(Eip712V4Error::InvalidJson),
                };
        }
        Ok(n)
    }
    fn number(&mut self) -> Result<String> {
        let start = self.pos;
        let negative = self.take(b'-');
        if negative && (self.peek().is_none() || self.peek() == Some(b'0')) {
            return Err(Eip712V4Error::InvalidJson);
        }
        match self.peek() {
            Some(b'0') => self.pos += 1,
            Some(b'1'..=b'9') => {
                self.pos += 1;
                while matches!(self.peek(), Some(b'0'..=b'9')) {
                    self.pos += 1;
                }
            }
            _ => return Err(Eip712V4Error::InvalidJson),
        }
        let t = std::str::from_utf8(&self.s[start..self.pos])
            .map_err(|_| Eip712V4Error::InvalidJson)?;
        let n: i64 = t.parse().map_err(|_| Eip712V4Error::InvalidJson)?;
        if n.unsigned_abs() > 9_007_199_254_740_991 {
            return Err(Eip712V4Error::InvalidJson);
        }
        Ok(t.to_owned())
    }
    fn literal(&mut self, x: &[u8]) -> Result<()> {
        if self.s.get(self.pos..self.pos + x.len()) == Some(x) {
            self.pos += x.len();
            Ok(())
        } else {
            Err(Eip712V4Error::InvalidJson)
        }
    }
    fn ws(&mut self) -> Result<()> {
        while let Some(b) = self.peek() {
            match b {
                b' ' | b'\n' | b'\r' | b'\t' => self.pos += 1,
                b if b.is_ascii_whitespace() => return Err(Eip712V4Error::InvalidJson),
                _ => break,
            }
        }
        Ok(())
    }
    fn peek(&self) -> Option<u8> {
        self.s.get(self.pos).copied()
    }
    fn next(&mut self) -> Option<u8> {
        let x = self.peek()?;
        self.pos += 1;
        Some(x)
    }
    fn take(&mut self, b: u8) -> bool {
        if self.peek() == Some(b) {
            self.pos += 1;
            true
        } else {
            false
        }
    }
}

#[derive(Clone, Debug)]
enum Kind {
    Bool,
    Address,
    String,
    Bytes(Option<usize>),
    Integer { bits: usize, signed: bool },
    Struct,
}
#[derive(Clone, Debug)]
struct Type {
    source: String,
    base: String,
    dims: Vec<Option<usize>>,
    kind: Kind,
}
#[derive(Clone, Debug)]
struct Field {
    name: String,
    ty: Type,
}
type Types = HashMap<String, Vec<Field>>;

fn ident(s: &str) -> bool {
    let mut c = s.bytes();
    matches!(c.next(), Some(b'A'..=b'Z' | b'a'..=b'z' | b'_' | b'$'))
        && c.all(|x| x.is_ascii_alphanumeric() || matches!(x, b'_' | b'$'))
}
fn ambiguous(s: &str) -> bool {
    matches!(s, "__proto__" | "constructor" | "prototype")
}
fn obj_exact(v: &Json, keys: &[&str]) -> bool {
    let Some(o) = v.object() else { return false };
    o.len() == keys.len() && o.iter().all(|(k, _)| keys.contains(&k.as_str()))
}
fn json_str(v: &Json) -> Option<&str> {
    if let Json::Str(s) = v { Some(s) } else { None }
}

fn parse_chain(chain: &str) -> Result<&str> {
    let d = chain
        .strip_prefix("eip155:")
        .ok_or(Eip712V4Error::InvalidChain)?;
    if chain.len() > MAX_EIP712_V4_CHAIN_ID_LENGTH
        || d.is_empty()
        || d.starts_with('0')
        || !d.bytes().all(|b| b.is_ascii_digit())
        || d.len() > 78
    {
        return Err(Eip712V4Error::InvalidChain);
    }
    let mut n = [0_u8; 32];
    decimal_bytes(d, &mut n).map_err(|()| Eip712V4Error::InvalidChain)?;
    Ok(d)
}

fn parse_type(source: &str, declared: &HashSet<String>) -> Result<Type> {
    if source.len() > MAX_TYPE_NAME * 2 {
        return Err(Eip712V4Error::InvalidTypes);
    }
    let end = source.find('[').unwrap_or(source.len());
    let base = &source[..end];
    if !ident(base) {
        return Err(Eip712V4Error::InvalidTypes);
    }
    let mut rest = &source[end..];
    let mut dims = Vec::new();
    while !rest.is_empty() {
        if !rest.starts_with('[') {
            return Err(Eip712V4Error::InvalidTypes);
        }
        let close = rest.find(']').ok_or(Eip712V4Error::InvalidTypes)?;
        let x = &rest[1..close];
        let d = if x.is_empty() {
            None
        } else if !x.starts_with('0') && x.bytes().all(|b| b.is_ascii_digit()) {
            let n: usize = x.parse().map_err(|_| Eip712V4Error::InvalidTypes)?;
            if n > MAX_ARRAY {
                return Err(Eip712V4Error::InvalidTypes);
            }
            Some(n)
        } else {
            return Err(Eip712V4Error::InvalidTypes);
        };
        dims.push(d);
        if dims.len() > MAX_ARRAY_DIMENSIONS {
            return Err(Eip712V4Error::InvalidTypes);
        }
        rest = &rest[close + 1..];
    }
    let kind = match base {
        "bool" => Kind::Bool,
        "address" => Kind::Address,
        "string" => Kind::String,
        "bytes" => Kind::Bytes(None),
        "int" | "uint" => return Err(Eip712V4Error::InvalidTypes),
        _ if base
            .strip_prefix("bytes")
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())) =>
        {
            let n: usize = base[5..].parse().map_err(|_| Eip712V4Error::InvalidTypes)?;
            if !(1..=32).contains(&n) {
                return Err(Eip712V4Error::InvalidTypes);
            }
            Kind::Bytes(Some(n))
        }
        _ if base
            .strip_prefix("uint")
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
            || base
                .strip_prefix("int")
                .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())) =>
        {
            let digits = base
                .strip_prefix("uint")
                .or_else(|| base.strip_prefix("int"))
                .unwrap();
            let bits: usize = digits.parse().map_err(|_| Eip712V4Error::InvalidTypes)?;
            if !(8..=256).contains(&bits) || !bits.is_multiple_of(8) {
                return Err(Eip712V4Error::InvalidTypes);
            }
            Kind::Integer {
                bits,
                signed: base.starts_with("int"),
            }
        }
        _ if declared.contains(base) && base != "EIP712Domain" => Kind::Struct,
        _ => return Err(Eip712V4Error::InvalidTypes),
    };
    Ok(Type {
        source: source.to_owned(),
        base: base.to_owned(),
        dims,
        kind,
    })
}

fn validate_types(v: &Json, primary: &str, allow_empty_domain: bool) -> Result<Types> {
    let o = v.object().ok_or(Eip712V4Error::InvalidTypes)?;
    if o.is_empty()
        || o.len() > MAX_TYPES
        || !o.iter().any(|(n, _)| n == "EIP712Domain")
        || !ident(primary)
        || primary == "EIP712Domain"
        || !o.iter().any(|(n, _)| n == primary)
    {
        return Err(Eip712V4Error::InvalidTypes);
    }
    let declared: HashSet<String> = o.iter().map(|(n, _)| n.clone()).collect();
    for n in &declared {
        if n.len() > MAX_TYPE_NAME || !ident(n) || ambiguous(n) || matches_builtin(n) {
            return Err(Eip712V4Error::InvalidTypes);
        }
    }
    let mut out = Types::new();
    for (name, val) in o {
        let Json::Arr(fs) = val else {
            return Err(Eip712V4Error::InvalidTypes);
        };
        if fs.len() > MAX_FIELDS {
            return Err(Eip712V4Error::InvalidTypes);
        }
        let mut used = HashSet::new();
        let mut fields = Vec::new();
        for f in fs {
            if !obj_exact(f, &["name", "type"]) {
                return Err(Eip712V4Error::InvalidTypes);
            }
            let fname = json_str(f.get("name").unwrap()).ok_or(Eip712V4Error::InvalidTypes)?;
            let ftype = json_str(f.get("type").unwrap()).ok_or(Eip712V4Error::InvalidTypes)?;
            if fname.len() > MAX_TYPE_NAME
                || !ident(fname)
                || ambiguous(fname)
                || !used.insert(fname)
            {
                return Err(Eip712V4Error::InvalidTypes);
            }
            fields.push(Field {
                name: fname.to_owned(),
                ty: parse_type(ftype, &declared)?,
            });
        }
        out.insert(name.clone(), fields);
    }
    let domain = out
        .get("EIP712Domain")
        .ok_or(Eip712V4Error::InvalidDomain)?;
    if domain.is_empty() && !allow_empty_domain {
        return Err(Eip712V4Error::InvalidDomain);
    }
    for f in domain {
        if !matches!(
            (f.name.as_str(), f.ty.source.as_str()),
            ("name" | "version", "string")
                | ("chainId", "uint256")
                | ("verifyingContract", "address")
                | ("salt", "bytes32")
        ) {
            return Err(Eip712V4Error::InvalidDomain);
        }
    }
    let mut done = HashSet::new();
    let mut visiting = HashSet::new();
    visit(primary, &out, &mut done, &mut visiting)?;
    if out.keys().any(|n| n != "EIP712Domain" && !done.contains(n)) {
        return Err(Eip712V4Error::InvalidTypes);
    }
    Ok(out)
}
fn matches_builtin(n: &str) -> bool {
    matches!(n, "bool" | "address" | "string" | "bytes" | "int" | "uint")
        || n.strip_prefix("bytes")
            .is_some_and(|x| !x.is_empty() && x.bytes().all(|b| b.is_ascii_digit()))
        || n.strip_prefix("int")
            .is_some_and(|x| x.bytes().all(|b| b.is_ascii_digit()))
        || n.strip_prefix("uint")
            .is_some_and(|x| x.bytes().all(|b| b.is_ascii_digit()))
}
fn visit(
    n: &str,
    ts: &Types,
    done: &mut HashSet<String>,
    visiting: &mut HashSet<String>,
) -> Result<()> {
    if done.contains(n) {
        return Ok(());
    }
    if !visiting.insert(n.to_owned()) {
        return Err(Eip712V4Error::InvalidTypes);
    }
    for f in ts.get(n).ok_or(Eip712V4Error::InvalidTypes)? {
        if matches!(f.ty.kind, Kind::Struct) {
            visit(&f.ty.base, ts, done, visiting)?;
        }
    }
    visiting.remove(n);
    done.insert(n.to_owned());
    Ok(())
}

fn hex(s: &str) -> Option<Vec<u8>> {
    let x = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X"))?;
    if x.len() % 2 != 0 {
        return None;
    }
    let mut out = Vec::with_capacity(x.len() / 2);
    for pair in x.as_bytes().chunks_exact(2) {
        let a = nibble(pair[0])?;
        let b = nibble(pair[1])?;
        out.push(a << 4 | b);
    }
    Some(out)
}
fn nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}
fn address(s: &str, err: Eip712V4Error) -> Result<String> {
    if s.len() != 42 || !s.starts_with("0x") || hex(s).is_none() {
        return Err(err);
    }
    let raw = &s[2..];
    let lower = raw.to_ascii_lowercase();
    let has_lower = raw.bytes().any(|x| x.is_ascii_lowercase());
    let has_upper = raw.bytes().any(|x| x.is_ascii_uppercase());
    if has_lower && has_upper {
        let h = keccak(lower.as_bytes());
        for (i, b) in raw.bytes().enumerate() {
            if b.is_ascii_alphabetic() {
                let upper = ((h[i / 2] >> (if i % 2 == 0 { 4 } else { 0 })) & 0x0f) >= 8;
                if b.is_ascii_uppercase() != upper {
                    return Err(err);
                }
            }
        }
    }
    Ok(format!("0x{lower}"))
}

fn decimal_bytes(s: &str, out: &mut [u8; 32]) -> std::result::Result<(), ()> {
    for c in s.bytes() {
        let mut carry = u16::from(c - b'0');
        for b in out.iter_mut().rev() {
            let n = u16::from(*b) * 10 + carry;
            *b = n.to_le_bytes()[0];
            carry = n >> 8;
        }
        if carry != 0 {
            return Err(());
        }
    }
    Ok(())
}
fn bytes_decimal(bytes: &[u8; 32]) -> String {
    let mut work = *bytes;
    let mut first = 0;
    while first < 32 && work[first] == 0 {
        first += 1;
    }
    if first == 32 {
        return "0".into();
    }
    let mut out = Vec::new();
    while first < 32 {
        let mut rem = 0_u16;
        for b in &mut work[first..] {
            let n = rem * 256 + u16::from(*b);
            *b = u8::try_from(n / 10).expect("quotient is a byte");
            rem = n % 10;
        }
        out.push(char::from(
            b'0' + u8::try_from(rem).expect("remainder is a decimal digit"),
        ));
        while first < 32 && work[first] == 0 {
            first += 1;
        }
    }
    out.iter().rev().collect()
}
fn integer(v: &Json, bits: usize, signed: bool) -> Result<(String, [u8; 32])> {
    let text = match v {
        Json::Num(n) => n.as_str(),
        Json::Str(s) if decimal(s, signed) => s,
        _ => return Err(Eip712V4Error::InvalidMessage),
    };
    if text.len() > 79 {
        return Err(Eip712V4Error::InvalidMessage);
    }
    let negative = text.starts_with('-');
    let digits = text.strip_prefix('-').unwrap_or(text);
    let mut mag = [0_u8; 32];
    decimal_bytes(digits, &mut mag).map_err(|()| Eip712V4Error::InvalidMessage)?;
    let first = 32 - bits / 8;
    if mag[..first].iter().any(|x| *x != 0) || (!signed && negative) {
        return Err(Eip712V4Error::InvalidMessage);
    }
    if signed {
        let leading = mag[first];
        if (!negative && leading & 0x80 != 0)
            || (negative
                && (leading > 0x80
                    || (leading == 0x80 && mag[first + 1..].iter().any(|x| *x != 0))))
        {
            return Err(Eip712V4Error::InvalidMessage);
        }
    }
    let normalized = if negative {
        format!("-{}", bytes_decimal(&mag))
    } else {
        bytes_decimal(&mag)
    };
    if negative {
        for b in &mut mag {
            *b = !*b;
        }
        for b in mag.iter_mut().rev() {
            let (n, carry) = b.overflowing_add(1);
            *b = n;
            if !carry {
                break;
            }
        }
    }
    Ok((normalized, mag))
}
fn decimal(s: &str, signed: bool) -> bool {
    let x = if signed {
        s.strip_prefix('-').unwrap_or(s)
    } else {
        s
    };
    !x.is_empty()
        && (x == "0" || (!x.starts_with('0') && x.bytes().all(|b| b.is_ascii_digit())))
        && (!s.starts_with('-') || signed && x != "0")
}

fn normalize(v: &Json, ty: &Type, dim: isize, ts: &Types, domain: bool) -> Result<Json> {
    if dim >= 0 {
        let Json::Arr(a) = v else {
            return Err(Eip712V4Error::InvalidMessage);
        };
        if a.len() > MAX_ARRAY || ty.dims[dim.cast_unsigned()].is_some_and(|n| n != a.len()) {
            return Err(Eip712V4Error::InvalidMessage);
        }
        return a
            .iter()
            .map(|x| normalize(x, ty, dim - 1, ts, domain))
            .collect::<Result<Vec<_>>>()
            .map(Json::Arr);
    }
    match &ty.kind {
        Kind::Bool => {
            if matches!(v, Json::Bool(_)) {
                Ok(v.clone())
            } else {
                Err(Eip712V4Error::InvalidMessage)
            }
        }
        Kind::Address => Ok(Json::Str(address(
            json_str(v).ok_or(Eip712V4Error::InvalidMessage)?,
            Eip712V4Error::InvalidMessage,
        )?)),
        Kind::String => {
            let s = json_str(v).ok_or(Eip712V4Error::InvalidMessage)?;
            if s.len() > MAX_STRING_BYTES {
                Err(Eip712V4Error::InvalidMessage)
            } else {
                Ok(Json::Str(s.to_owned()))
            }
        }
        Kind::Bytes(n) => {
            let s = json_str(v).ok_or(Eip712V4Error::InvalidMessage)?;
            let b = hex(s).ok_or(Eip712V4Error::InvalidMessage)?;
            if n.is_some_and(|x| x != b.len()) || n.is_none() && b.len() > MAX_BYTES {
                Err(Eip712V4Error::InvalidMessage)
            } else {
                Ok(Json::Str(format!("0x{}", s[2..].to_ascii_lowercase())))
            }
        }
        Kind::Integer { bits, signed } => Ok(Json::Str(integer(v, *bits, *signed)?.0)),
        Kind::Struct => normalize_struct(v, &ty.base, ts, domain),
    }
}
fn normalize_struct(v: &Json, name: &str, ts: &Types, domain: bool) -> Result<Json> {
    let fs = ts.get(name).ok_or(Eip712V4Error::InvalidTypes)?;
    let o = v.object().ok_or(if domain {
        Eip712V4Error::InvalidDomain
    } else {
        Eip712V4Error::InvalidMessage
    })?;
    if o.len() != fs.len() || o.iter().any(|(n, _)| !fs.iter().any(|f| f.name == *n)) {
        return Err(if domain {
            Eip712V4Error::InvalidDomain
        } else {
            Eip712V4Error::InvalidMessage
        });
    }
    let mut out = Vec::new();
    for f in fs {
        out.push((
            f.name.clone(),
            normalize(
                v.get(&f.name).unwrap(),
                &f.ty,
                f.ty.dims.len().cast_signed() - 1,
                ts,
                false,
            )?,
        ));
    }
    Ok(Json::Obj(out))
}

fn normalize_v3(
    v: &Json,
    ty: &Type,
    ts: &Types,
    domain: bool,
    path: &str,
    omitted: &mut Vec<Json>,
) -> Result<Json> {
    if !ty.dims.is_empty() {
        return Err(Eip712V4Error::InvalidTypes);
    }
    match &ty.kind {
        Kind::Struct => normalize_struct_v3(v, &ty.base, ts, domain, path, omitted),
        _ => normalize(v, ty, -1, ts, domain),
    }
}

fn normalize_struct_v3(
    v: &Json,
    name: &str,
    ts: &Types,
    domain: bool,
    path: &str,
    omitted: &mut Vec<Json>,
) -> Result<Json> {
    let fs = ts.get(name).ok_or(Eip712V4Error::InvalidTypes)?;
    let o = v.object().ok_or(if domain {
        Eip712V4Error::InvalidDomain
    } else {
        Eip712V4Error::InvalidMessage
    })?;
    if o.iter()
        .any(|(field, _)| !fs.iter().any(|f| f.name == *field))
    {
        return Err(if domain {
            Eip712V4Error::InvalidDomain
        } else {
            Eip712V4Error::InvalidMessage
        });
    }
    let mut out = Vec::new();
    for field in fs {
        let field_path = format!("{path}.{}", field.name);
        if let Some(value) = v.get(&field.name) {
            out.push((
                field.name.clone(),
                normalize_v3(value, &field.ty, ts, false, &field_path, omitted)?,
            ));
        } else {
            omitted.push(Json::Str(field_path));
        }
    }
    Ok(Json::Obj(out))
}

fn keccak(data: &[u8]) -> [u8; 32] {
    Keccak256::digest(data).into()
}
fn type_encoding(name: &str, ts: &Types) -> Result<String> {
    let mut names = BTreeSet::new();
    collect_deps(name, ts, &mut names)?;
    names.remove(name);
    let mut out = render_type(name, ts)?;
    for n in names {
        out.push_str(&render_type(&n, ts)?);
    }
    Ok(out)
}
fn collect_deps(n: &str, ts: &Types, out: &mut BTreeSet<String>) -> Result<()> {
    for f in ts.get(n).ok_or(Eip712V4Error::InvalidTypes)? {
        if matches!(f.ty.kind, Kind::Struct) && out.insert(f.ty.base.clone()) {
            collect_deps(&f.ty.base, ts, out)?;
        }
    }
    Ok(())
}
fn render_type(n: &str, ts: &Types) -> Result<String> {
    let fs = ts.get(n).ok_or(Eip712V4Error::InvalidTypes)?;
    Ok(format!(
        "{n}({})",
        fs.iter()
            .map(|f| format!("{} {}", f.ty.source, f.name))
            .collect::<Vec<_>>()
            .join(",")
    ))
}
fn hash_struct(name: &str, v: &Json, ts: &Types) -> Result<[u8; 32]> {
    let fs = ts.get(name).ok_or(Eip712V4Error::InvalidTypes)?;
    let mut data = Vec::with_capacity((fs.len() + 1) * 32);
    data.extend_from_slice(&keccak(type_encoding(name, ts)?.as_bytes()));
    for f in fs {
        data.extend_from_slice(&encode(
            v.get(&f.name).ok_or(Eip712V4Error::InvalidMessage)?,
            &f.ty,
            f.ty.dims.len().cast_signed() - 1,
            ts,
        )?);
    }
    Ok(keccak(&data))
}

fn hash_struct_v3(name: &str, v: &Json, ts: &Types) -> Result<[u8; 32]> {
    let fs = ts.get(name).ok_or(Eip712V4Error::InvalidTypes)?;
    let mut data = Vec::with_capacity((fs.len() + 1) * 32);
    data.extend_from_slice(&keccak(type_encoding(name, ts)?.as_bytes()));
    for field in fs {
        if let Some(value) = v.get(&field.name) {
            data.extend_from_slice(&encode_v3(value, &field.ty, ts)?);
        }
    }
    Ok(keccak(&data))
}

fn encode_v3(v: &Json, ty: &Type, ts: &Types) -> Result<[u8; 32]> {
    if !ty.dims.is_empty() {
        return Err(Eip712V4Error::InvalidTypes);
    }
    match &ty.kind {
        Kind::Struct => hash_struct_v3(&ty.base, v, ts),
        _ => encode(v, ty, -1, ts),
    }
}
fn encode(v: &Json, ty: &Type, dim: isize, ts: &Types) -> Result<[u8; 32]> {
    if dim >= 0 {
        let Json::Arr(a) = v else {
            return Err(Eip712V4Error::InvalidMessage);
        };
        let mut b = Vec::with_capacity(a.len() * 32);
        for x in a {
            b.extend_from_slice(&encode(x, ty, dim - 1, ts)?);
        }
        return Ok(keccak(&b));
    }
    match &ty.kind {
        Kind::Bool => {
            let mut x = [0; 32];
            if matches!(v, Json::Bool(true)) {
                x[31] = 1;
            }
            Ok(x)
        }
        Kind::Address => {
            let b = hex(json_str(v).ok_or(Eip712V4Error::InvalidMessage)?)
                .ok_or(Eip712V4Error::InvalidMessage)?;
            let mut x = [0; 32];
            x[12..].copy_from_slice(&b);
            Ok(x)
        }
        Kind::String => Ok(keccak(
            json_str(v).ok_or(Eip712V4Error::InvalidMessage)?.as_bytes(),
        )),
        Kind::Bytes(None) => Ok(keccak(
            &hex(json_str(v).ok_or(Eip712V4Error::InvalidMessage)?)
                .ok_or(Eip712V4Error::InvalidMessage)?,
        )),
        Kind::Bytes(Some(_)) => {
            let b = hex(json_str(v).ok_or(Eip712V4Error::InvalidMessage)?)
                .ok_or(Eip712V4Error::InvalidMessage)?;
            let mut x = [0; 32];
            x[..b.len()].copy_from_slice(&b);
            Ok(x)
        }
        Kind::Integer { bits, signed } => {
            let (_, x) = integer(v, *bits, *signed)?;
            Ok(x)
        }
        Kind::Struct => hash_struct(&ty.base, v, ts),
    }
}

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if u32::from(c) <= 0x1f => {
                let _ = write!(out, "\\u{:04x}", u32::from(c));
            }
            _ => out.push(c),
        }
    }
    out.push('"');
    out
}
fn display(s: &str) -> (String, bool) {
    let mut out = String::new();
    let mut changed = false;
    for c in s.chars() {
        let n = u32::from(c);
        if c == '\\' {
            out.push_str("\\\\");
        } else if n <= 0x1f
            || (0x7f..=0x9f).contains(&n)
            || matches!(n, 0x2028 | 0x2029 | 0x202a..=0x202e | 0x2066..=0x2069)
            || matches!(c, '\u{ad}' | '\u{600}'..='\u{605}' | '\u{61c}' | '\u{6dd}' | '\u{70f}' | '\u{890}'..='\u{891}' | '\u{8e2}' | '\u{180e}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2064}' | '\u{2066}'..='\u{206f}' | '\u{feff}' | '\u{fff9}'..='\u{fffb}' | '\u{110bd}' | '\u{110cd}' | '\u{13430}'..='\u{1343f}' | '\u{1bca0}'..='\u{1bca3}' | '\u{1d173}'..='\u{1d17a}' | '\u{e0001}' | '\u{e0020}'..='\u{e007f}')
        {
            let _ = write!(out, "\\u{{{n:X}}}");
            changed = true;
        } else {
            out.push(c);
        }
    }
    (out, changed)
}
fn canonical(v: &Json, safe: bool, changed: &mut bool) -> String {
    match v {
        Json::Null => "null".into(),
        Json::Bool(x) => x.to_string(),
        Json::Num(x) => x.clone(),
        Json::Str(s) => {
            let (x, c) = if safe { display(s) } else { (s.clone(), false) };
            *changed |= c;
            json_escape(&x)
        }
        Json::Arr(a) => format!(
            "[{}]",
            a.iter()
                .map(|x| canonical(x, safe, changed))
                .collect::<Vec<_>>()
                .join(",")
        ),
        Json::Obj(o) => {
            let mut x: Vec<_> = o.iter().collect();
            x.sort_by(|a, b| a.0.cmp(&b.0));
            format!(
                "{{{}}}",
                x.into_iter()
                    .map(|(k, v)| format!("{}:{}", json_escape(k), canonical(v, safe, changed)))
                    .collect::<Vec<_>>()
                    .join(",")
            )
        }
    }
}

fn exact_fields(types: &Types, name: &str, expected: &[(&str, &str)]) -> bool {
    types.get(name).is_some_and(|fields| {
        fields.len() == expected.len()
            && fields
                .iter()
                .zip(expected)
                .all(|(field, expected)| field.name == expected.0 && field.ty.source == expected.1)
    })
}

fn unrecognized_authority() -> Json {
    Json::Obj(vec![("recognized".into(), Json::Bool(false))])
}

fn recognized_authority(authority: Json) -> Json {
    Json::Obj(vec![
        ("recognized".into(), Json::Bool(true)),
        ("authority".into(), authority),
    ])
}

fn authority_string(object: &Json, key: &str) -> Result<String> {
    json_str(object.get(key).ok_or(Eip712V4Error::InvalidTypedData)?)
        .map(str::to_owned)
        .ok_or(Eip712V4Error::InvalidTypedData)
}

fn standard_token_domain(types: &Types) -> bool {
    const DOMAIN_FIELDS: &[(&str, &str)] = &[
        ("name", "string"),
        ("version", "string"),
        ("chainId", "uint256"),
        ("verifyingContract", "address"),
    ];
    exact_fields(types, "EIP712Domain", DOMAIN_FIELDS)
}

fn eip2612_permit_authority(
    primary: &str,
    types: &Types,
    domain: &Json,
    message: &Json,
) -> Result<Option<Json>> {
    const PERMIT_FIELDS: &[(&str, &str)] = &[
        ("owner", "address"),
        ("spender", "address"),
        ("value", "uint256"),
        ("nonce", "uint256"),
        ("deadline", "uint256"),
    ];

    if primary != "Permit"
        || !exact_fields(types, "Permit", PERMIT_FIELDS)
        || !standard_token_domain(types)
    {
        return Ok(None);
    }

    let owner = authority_string(message, "owner")?;
    let spender = authority_string(message, "spender")?;
    let value = authority_string(message, "value")?;
    let nonce = authority_string(message, "nonce")?;
    let deadline = authority_string(message, "deadline")?;
    let verifying_contract = authority_string(domain, "verifyingContract")?;
    let domain_chain_id = authority_string(domain, "chainId")?;
    let grants_authority = value != "0";
    let maximum_amount = value == EIP2612_MAX_UINT256;
    let mut structural_risks = Vec::new();
    if grants_authority {
        structural_risks.push(Json::Str("token-spend-authority".into()));
    }
    if maximum_amount {
        structural_risks.push(Json::Str("maximum-amount".into()));
    }
    if spender == ZERO_ADDRESS {
        structural_risks.push(Json::Str("zero-spender".into()));
    }

    Ok(Some(Json::Obj(vec![
        ("kind".into(), Json::Str("eip2612-permit".into())),
        ("version".into(), Json::Num("1".into())),
        ("owner".into(), Json::Str(owner)),
        ("spender".into(), Json::Str(spender)),
        ("value".into(), Json::Str(value)),
        ("nonce".into(), Json::Str(nonce)),
        ("deadline".into(), Json::Str(deadline)),
        ("verifyingContract".into(), Json::Str(verifying_contract)),
        ("domainChainId".into(), Json::Str(domain_chain_id)),
        ("grantsAuthority".into(), Json::Bool(grants_authority)),
        ("maximumAmount".into(), Json::Bool(maximum_amount)),
        ("structuralRisks".into(), Json::Arr(structural_risks)),
    ])))
}

fn dai_permit_authority(
    primary: &str,
    types: &Types,
    domain: &Json,
    message: &Json,
) -> Result<Option<Json>> {
    const PERMIT_FIELDS: &[(&str, &str)] = &[
        ("holder", "address"),
        ("spender", "address"),
        ("nonce", "uint256"),
        ("expiry", "uint256"),
        ("allowed", "bool"),
    ];
    if primary != "Permit"
        || !exact_fields(types, "Permit", PERMIT_FIELDS)
        || !standard_token_domain(types)
    {
        return Ok(None);
    }

    let holder = authority_string(message, "holder")?;
    let spender = authority_string(message, "spender")?;
    let nonce = authority_string(message, "nonce")?;
    let expiry = authority_string(message, "expiry")?;
    let allowed = match message.get("allowed") {
        Some(Json::Bool(value)) => *value,
        _ => return Err(Eip712V4Error::InvalidTypedData),
    };
    let verifying_contract = authority_string(domain, "verifyingContract")?;
    let domain_chain_id = authority_string(domain, "chainId")?;
    let mut structural_risks = Vec::new();
    if allowed {
        structural_risks.push(Json::Str("token-spend-authority".into()));
        structural_risks.push(Json::Str("unlimited-allowance".into()));
    }
    if spender == ZERO_ADDRESS {
        structural_risks.push(Json::Str("zero-spender".into()));
    }

    Ok(Some(Json::Obj(vec![
        ("kind".into(), Json::Str("dai-permit".into())),
        ("version".into(), Json::Num("1".into())),
        ("holder".into(), Json::Str(holder)),
        ("spender".into(), Json::Str(spender)),
        ("nonce".into(), Json::Str(nonce)),
        ("expiry".into(), Json::Str(expiry.clone())),
        ("unboundedExpiry".into(), Json::Bool(expiry == "0")),
        ("allowed".into(), Json::Bool(allowed)),
        ("verifyingContract".into(), Json::Str(verifying_contract)),
        ("domainChainId".into(), Json::Str(domain_chain_id)),
        ("grantsAuthority".into(), Json::Bool(allowed)),
        ("unlimitedAllowance".into(), Json::Bool(allowed)),
        ("structuralRisks".into(), Json::Arr(structural_risks)),
    ])))
}

fn permit2_permissions(
    value: &Json,
    batch: bool,
    allowance: bool,
) -> Result<Option<(Vec<Json>, bool, bool)>> {
    let entries: Vec<&Json> = if batch {
        let Json::Arr(entries) = value else {
            return Err(Eip712V4Error::InvalidTypedData);
        };
        if entries.is_empty() || entries.len() > MAX_ARRAY {
            return Ok(None);
        }
        entries.iter().collect()
    } else {
        vec![value]
    };
    let maximum = if allowance {
        PERMIT2_MAX_UINT160
    } else {
        EIP2612_MAX_UINT256
    };
    let mut permissions = Vec::with_capacity(entries.len());
    let mut grants_authority = false;
    let mut maximum_amount = false;
    for entry in entries {
        let token = authority_string(entry, "token")?;
        let amount = authority_string(entry, "amount")?;
        grants_authority |= amount != "0";
        maximum_amount |= amount == maximum;
        let mut projection = vec![
            ("token".into(), Json::Str(token)),
            ("amount".into(), Json::Str(amount)),
        ];
        if allowance {
            projection.push((
                "expiration".into(),
                Json::Str(authority_string(entry, "expiration")?),
            ));
            projection.push(("nonce".into(), Json::Str(authority_string(entry, "nonce")?)));
        }
        permissions.push(Json::Obj(projection));
    }
    Ok(Some((permissions, grants_authority, maximum_amount)))
}

fn permit2_shape<'a>(primary: &str, types: &'a Types) -> Option<(bool, bool, Option<&'a Field>)> {
    const PERMIT_DETAILS: &[(&str, &str)] = &[
        ("token", "address"),
        ("amount", "uint160"),
        ("expiration", "uint48"),
        ("nonce", "uint48"),
    ];
    const TOKEN_PERMISSIONS: &[(&str, &str)] = &[("token", "address"), ("amount", "uint256")];
    const PERMIT_SINGLE: &[(&str, &str)] = &[
        ("details", "PermitDetails"),
        ("spender", "address"),
        ("sigDeadline", "uint256"),
    ];
    const PERMIT_BATCH: &[(&str, &str)] = &[
        ("details", "PermitDetails[]"),
        ("spender", "address"),
        ("sigDeadline", "uint256"),
    ];
    const TRANSFER_SINGLE: &[(&str, &str)] = &[
        ("permitted", "TokenPermissions"),
        ("spender", "address"),
        ("nonce", "uint256"),
        ("deadline", "uint256"),
    ];
    const TRANSFER_BATCH: &[(&str, &str)] = &[
        ("permitted", "TokenPermissions[]"),
        ("spender", "address"),
        ("nonce", "uint256"),
        ("deadline", "uint256"),
    ];

    let (allowance, batch, witness, expected) = match primary {
        "PermitSingle" => (true, false, false, PERMIT_SINGLE),
        "PermitBatch" => (true, true, false, PERMIT_BATCH),
        "PermitTransferFrom" => (false, false, false, TRANSFER_SINGLE),
        "PermitBatchTransferFrom" => (false, true, false, TRANSFER_BATCH),
        "PermitWitnessTransferFrom" => (false, false, true, TRANSFER_SINGLE),
        "PermitBatchWitnessTransferFrom" => (false, true, true, TRANSFER_BATCH),
        _ => return None,
    };
    if !exact_fields(
        types,
        if allowance {
            "PermitDetails"
        } else {
            "TokenPermissions"
        },
        if allowance {
            PERMIT_DETAILS
        } else {
            TOKEN_PERMISSIONS
        },
    ) {
        return None;
    }

    let witness_field = if witness {
        let fields = types.get(primary)?;
        if fields.len() != expected.len() + 1
            || !fields
                .iter()
                .zip(expected)
                .all(|(field, expected)| field.name == expected.0 && field.ty.source == expected.1)
        {
            return None;
        }
        let field = &fields[expected.len()];
        if field.name != "witness"
            || field.ty.source == "TokenPermissions"
            || !field.ty.dims.is_empty()
            || !matches!(&field.ty.kind, Kind::Struct)
            || !types.contains_key(&field.ty.base)
        {
            return None;
        }
        Some(field)
    } else {
        if !exact_fields(types, primary, expected) {
            return None;
        }
        None
    };
    Some((allowance, batch, witness_field))
}

fn permit2_authority(
    primary: &str,
    types: &Types,
    domain: &Json,
    message: &Json,
) -> Result<Option<Json>> {
    const DOMAIN_FIELDS: &[(&str, &str)] = &[
        ("name", "string"),
        ("chainId", "uint256"),
        ("verifyingContract", "address"),
    ];
    if !exact_fields(types, "EIP712Domain", DOMAIN_FIELDS)
        || !matches!(domain.get("name"), Some(Json::Str(name)) if name == "Permit2")
    {
        return Ok(None);
    }
    let Some((allowance, batch, witness_field)) = permit2_shape(primary, types) else {
        return Ok(None);
    };
    let witness = witness_field.is_some();

    let permissions_key = if allowance { "details" } else { "permitted" };
    let Some((permissions, grants_authority, maximum_amount)) = permit2_permissions(
        message
            .get(permissions_key)
            .ok_or(Eip712V4Error::InvalidTypedData)?,
        batch,
        allowance,
    )?
    else {
        return Ok(None);
    };
    let spender = authority_string(message, "spender")?;
    let deadline = authority_string(message, if allowance { "sigDeadline" } else { "deadline" })?;
    let verifying_contract = authority_string(domain, "verifyingContract")?;
    let domain_chain_id = authority_string(domain, "chainId")?;
    let canonical_contract = verifying_contract == PERMIT2_CANONICAL_ADDRESS;
    let mut structural_risks = Vec::new();
    if grants_authority {
        structural_risks.push(Json::Str(
            if allowance {
                "token-spend-authority"
            } else {
                "token-transfer-authority"
            }
            .into(),
        ));
    }
    if maximum_amount {
        structural_risks.push(Json::Str("maximum-amount".into()));
    }
    if !canonical_contract {
        structural_risks.push(Json::Str("noncanonical-permit2-contract".into()));
    }
    if spender == ZERO_ADDRESS {
        structural_risks.push(Json::Str("zero-spender".into()));
    }

    let mut projection = vec![
        (
            "kind".into(),
            Json::Str(
                if allowance {
                    "permit2-allowance"
                } else {
                    "permit2-transfer"
                }
                .into(),
            ),
        ),
        ("version".into(), Json::Num("1".into())),
        ("primaryType".into(), Json::Str(primary.into())),
        ("verifyingContract".into(), Json::Str(verifying_contract)),
        ("domainChainId".into(), Json::Str(domain_chain_id)),
        ("canonicalContract".into(), Json::Bool(canonical_contract)),
        ("spender".into(), Json::Str(spender)),
        ("deadline".into(), Json::Str(deadline)),
        ("permissions".into(), Json::Arr(permissions)),
        ("batch".into(), Json::Bool(batch)),
        ("witness".into(), Json::Bool(witness)),
        ("grantsAuthority".into(), Json::Bool(grants_authority)),
        ("maximumAmount".into(), Json::Bool(maximum_amount)),
        ("structuralRisks".into(), Json::Arr(structural_risks)),
    ];
    if !allowance {
        projection.push((
            "nonce".into(),
            Json::Str(authority_string(message, "nonce")?),
        ));
    }
    if let Some(field) = witness_field {
        let witness = message
            .get("witness")
            .ok_or(Eip712V4Error::InvalidTypedData)?;
        projection.push((
            "witnessHash".into(),
            Json::Str(format!(
                "0x{}",
                hex_digest(hash_struct(&field.ty.base, witness, types)?)
            )),
        ));
    }
    Ok(Some(Json::Obj(projection)))
}

fn erc3009_authority(
    primary: &str,
    types: &Types,
    domain: &Json,
    message: &Json,
) -> Result<Option<Json>> {
    const TRANSFER_FIELDS: &[(&str, &str)] = &[
        ("from", "address"),
        ("to", "address"),
        ("value", "uint256"),
        ("validAfter", "uint256"),
        ("validBefore", "uint256"),
        ("nonce", "bytes32"),
    ];
    const CANCEL_FIELDS: &[(&str, &str)] = &[("authorizer", "address"), ("nonce", "bytes32")];
    if !standard_token_domain(types) {
        return Ok(None);
    }
    let verifying_contract = authority_string(domain, "verifyingContract")?;
    let domain_chain_id = authority_string(domain, "chainId")?;

    if primary == "CancelAuthorization" {
        if !exact_fields(types, primary, CANCEL_FIELDS) {
            return Ok(None);
        }
        return Ok(Some(Json::Obj(vec![
            ("kind".into(), Json::Str("erc3009-cancel".into())),
            ("version".into(), Json::Num("1".into())),
            ("primaryType".into(), Json::Str(primary.into())),
            (
                "authorizer".into(),
                Json::Str(authority_string(message, "authorizer")?),
            ),
            (
                "nonce".into(),
                Json::Str(authority_string(message, "nonce")?),
            ),
            ("verifyingContract".into(), Json::Str(verifying_contract)),
            ("domainChainId".into(), Json::Str(domain_chain_id)),
            ("grantsAuthority".into(), Json::Bool(false)),
            ("maximumAmount".into(), Json::Bool(false)),
            ("structuralRisks".into(), Json::Arr(Vec::new())),
        ])));
    }
    let kind = match primary {
        "TransferWithAuthorization" => "erc3009-transfer",
        "ReceiveWithAuthorization" => "erc3009-receive",
        _ => return Ok(None),
    };
    if !exact_fields(types, primary, TRANSFER_FIELDS) {
        return Ok(None);
    }
    let value = authority_string(message, "value")?;
    let grants_authority = value != "0";
    let maximum_amount = value == EIP2612_MAX_UINT256;
    let mut structural_risks = Vec::new();
    if grants_authority {
        structural_risks.push(Json::Str("token-transfer-authority".into()));
    }
    if maximum_amount {
        structural_risks.push(Json::Str("maximum-amount".into()));
    }
    Ok(Some(Json::Obj(vec![
        ("kind".into(), Json::Str(kind.into())),
        ("version".into(), Json::Num("1".into())),
        ("primaryType".into(), Json::Str(primary.into())),
        ("from".into(), Json::Str(authority_string(message, "from")?)),
        ("to".into(), Json::Str(authority_string(message, "to")?)),
        ("value".into(), Json::Str(value)),
        (
            "validAfter".into(),
            Json::Str(authority_string(message, "validAfter")?),
        ),
        (
            "validBefore".into(),
            Json::Str(authority_string(message, "validBefore")?),
        ),
        (
            "nonce".into(),
            Json::Str(authority_string(message, "nonce")?),
        ),
        ("verifyingContract".into(), Json::Str(verifying_contract)),
        ("domainChainId".into(), Json::Str(domain_chain_id)),
        ("grantsAuthority".into(), Json::Bool(grants_authority)),
        ("maximumAmount".into(), Json::Bool(maximum_amount)),
        ("structuralRisks".into(), Json::Arr(structural_risks)),
    ])))
}

fn authority_review(primary: &str, types: &Types, domain: &Json, message: &Json) -> Result<Json> {
    if let Some(authority) = eip2612_permit_authority(primary, types, domain, message)? {
        return Ok(recognized_authority(authority));
    }
    if let Some(authority) = dai_permit_authority(primary, types, domain, message)? {
        return Ok(recognized_authority(authority));
    }
    if let Some(authority) = permit2_authority(primary, types, domain, message)? {
        return Ok(recognized_authority(authority));
    }
    if let Some(authority) = erc3009_authority(primary, types, domain, message)? {
        return Ok(recognized_authority(authority));
    }
    Ok(unrecognized_authority())
}

fn type_review(types: &Types) -> Json {
    Json::Obj(
        types
            .iter()
            .map(|(name, fields)| {
                (
                    name.clone(),
                    Json::Arr(
                        fields
                            .iter()
                            .map(|field| {
                                Json::Obj(vec![
                                    ("name".into(), Json::Str(field.name.clone())),
                                    ("type".into(), Json::Str(field.ty.source.clone())),
                                ])
                            })
                            .collect(),
                    ),
                )
            })
            .collect(),
    )
}

fn generic_risks(domain: &Json, active_chain_id: &str) -> Result<u8> {
    let mut risks = 0;
    match domain.get("chainId") {
        None => risks |= EIP712_V4_RISK_DOMAIN_CHAIN_MISSING,
        Some(Json::Str(value)) if value != parse_chain(active_chain_id)? => {
            risks |= EIP712_V4_RISK_DOMAIN_CHAIN_MISMATCH;
        }
        _ => {}
    }
    match domain.get("verifyingContract") {
        None => risks |= EIP712_V4_RISK_VERIFYING_CONTRACT_MISSING,
        Some(Json::Str(value)) if value == ZERO_ADDRESS => {
            risks |= EIP712_V4_RISK_VERIFYING_CONTRACT_ZERO;
        }
        _ => {}
    }
    Ok(risks)
}

fn hex_digest(digest: [u8; 32]) -> String {
    let mut output = String::with_capacity(64);
    for byte in digest {
        let _ = write!(output, "{byte:02x}");
    }
    output
}

/// Parse, review-encode, and hash an exact V3 typed-data JSON payload.
///
/// V3 deliberately rejects every array type and every recursive type. Missing declared fields are
/// omitted from the encoded tuple exactly as `@metamask/eth-sig-util` V3 does; they are also listed
/// explicitly in the review evidence. The exact input bytes are never reconstructed for signing:
/// their Keccak-256 commitment is returned beside the V3 digest.
///
/// # Errors
///
/// Returns a bounded, stable [`Eip712V3Error`] when the chain, JSON, types, domain, or message is
/// not admitted.
pub fn analyze_eip712_v3(
    typed_data_json: &[u8],
    active_chain_id: &str,
) -> std::result::Result<Eip712V3Analysis, Eip712V3Error> {
    if typed_data_json.len() > MAX_EIP712_V3_PAYLOAD_LENGTH {
        return Err(Eip712V4Error::PayloadTooLarge);
    }
    parse_chain(active_chain_id)?;
    std::str::from_utf8(typed_data_json).map_err(|_| Eip712V4Error::InvalidJson)?;
    let root = Parser::new(typed_data_json).parse()?;
    if !obj_exact(&root, &["types", "primaryType", "domain", "message"]) {
        return Err(Eip712V4Error::InvalidTypedData);
    }
    let primary = json_str(
        root.get("primaryType")
            .ok_or(Eip712V4Error::InvalidTypedData)?,
    )
    .ok_or(Eip712V4Error::InvalidTypes)?;
    let types_value = root.get("types").ok_or(Eip712V4Error::InvalidTypedData)?;
    let types = validate_types(types_value, primary, true)?;
    if types
        .values()
        .flat_map(|fields| fields.iter())
        .any(|field| !field.ty.dims.is_empty())
    {
        return Err(Eip712V4Error::InvalidTypes);
    }

    let mut omitted = Vec::new();
    let domain = normalize_struct_v3(
        root.get("domain").ok_or(Eip712V4Error::InvalidTypedData)?,
        "EIP712Domain",
        &types,
        true,
        "domain",
        &mut omitted,
    )?;
    let message = normalize_struct_v3(
        root.get("message").ok_or(Eip712V4Error::InvalidTypedData)?,
        primary,
        &types,
        false,
        "message",
        &mut omitted,
    )?;
    let domain_separator = hash_struct_v3("EIP712Domain", &domain, &types)?;
    let message_hash = hash_struct_v3(primary, &message, &types)?;
    let mut envelope = Vec::with_capacity(66);
    envelope.extend_from_slice(b"\x19\x01");
    envelope.extend_from_slice(&domain_separator);
    envelope.extend_from_slice(&message_hash);
    let digest = keccak(&envelope);
    let input_commitment = keccak(typed_data_json);
    let mut risks = generic_risks(&domain, active_chain_id)?;
    let review = Json::Obj(vec![
        ("version".into(), Json::Num("1".into())),
        ("encoding".into(), Json::Str("V3".into())),
        (
            "inputCommitment".into(),
            Json::Str(format!("0x{}", hex_digest(input_commitment))),
        ),
        ("primaryType".into(), Json::Str(primary.into())),
        ("types".into(), type_review(&types)),
        ("domain".into(), domain),
        ("message".into(), message),
        ("omittedFields".into(), Json::Arr(omitted)),
        (
            "permit".into(),
            Json::Obj(vec![("recognized".into(), Json::Bool(false))]),
        ),
    ]);
    let mut changed = false;
    let review_json = canonical(&review, true, &mut changed);
    if review_json.len() > MAX_EIP712_V3_REVIEW_LENGTH {
        return Err(Eip712V4Error::InvalidTypedData);
    }
    if changed {
        risks |= EIP712_V4_RISK_NON_PRINTING_CHARACTERS;
    }
    Ok(Eip712V3Analysis {
        domain_separator,
        message_hash,
        digest,
        input_commitment,
        risk_flags: risks,
        review_json,
    })
}

/// Parse, normalize, review-encode, and hash a V4 typed-data JSON payload.
///
/// # Errors
///
/// Returns a bounded, stable [`Eip712V4Error`] when the chain, JSON, types, domain, or message is
/// not admitted.
pub fn analyze_eip712_v4(
    typed_data_json: &[u8],
    active_chain_id: &str,
) -> Result<Eip712V4Analysis> {
    if typed_data_json.len() > MAX_EIP712_V4_PAYLOAD_LENGTH {
        return Err(Eip712V4Error::PayloadTooLarge);
    }
    parse_chain(active_chain_id)?;
    std::str::from_utf8(typed_data_json).map_err(|_| Eip712V4Error::InvalidJson)?;
    let root = Parser::new(typed_data_json).parse()?;
    if !obj_exact(&root, &["types", "primaryType", "domain", "message"]) {
        return Err(Eip712V4Error::InvalidTypedData);
    }
    let primary_value = root
        .get("primaryType")
        .ok_or(Eip712V4Error::InvalidTypedData)?;
    let primary = json_str(primary_value).ok_or(Eip712V4Error::InvalidTypes)?;
    let types_value = root.get("types").ok_or(Eip712V4Error::InvalidTypedData)?;
    let domain_value = root.get("domain").ok_or(Eip712V4Error::InvalidTypedData)?;
    let message_value = root.get("message").ok_or(Eip712V4Error::InvalidTypedData)?;
    let types = validate_types(types_value, primary, false)?;
    let domain = normalize_struct(domain_value, "EIP712Domain", &types, true)?;
    let message = normalize_struct(message_value, primary, &types, false)?;
    let permit = authority_review(primary, &types, &domain, &message)?;
    let domain_separator = hash_struct("EIP712Domain", &domain, &types)?;
    let message_hash = hash_struct(primary, &message, &types)?;
    let mut prefix = Vec::with_capacity(66);
    prefix.extend_from_slice(b"\x19\x01");
    prefix.extend_from_slice(&domain_separator);
    prefix.extend_from_slice(&message_hash);
    let digest = keccak(&prefix);
    let mut risks = generic_risks(&domain, active_chain_id)?;
    let type_json = type_review(&types);
    let review = Json::Obj(vec![
        ("version".into(), Json::Num("2".into())),
        ("primaryType".into(), Json::Str(primary.into())),
        ("types".into(), type_json),
        ("domain".into(), domain),
        ("message".into(), message),
        ("permit".into(), permit),
    ]);
    let mut changed = false;
    let review_json = canonical(&review, true, &mut changed);
    if review_json.len() > MAX_EIP712_V4_REVIEW_LENGTH {
        return Err(Eip712V4Error::InvalidTypedData);
    }
    if changed {
        risks |= EIP712_V4_RISK_NON_PRINTING_CHARACTERS;
    }
    Ok(Eip712V4Analysis {
        domain_separator,
        message_hash,
        digest,
        risk_flags: risks,
        review_json,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    const MAIL: &[u8] = br#"{"types":{"EIP712Domain":[{"name":"name","type":"string"},{"name":"version","type":"string"},{"name":"chainId","type":"uint256"},{"name":"verifyingContract","type":"address"}],"Person":[{"name":"name","type":"string"},{"name":"wallet","type":"address"}],"Mail":[{"name":"from","type":"Person"},{"name":"to","type":"Person"},{"name":"contents","type":"string"}]},"primaryType":"Mail","domain":{"name":"Ether Mail","version":"1","chainId":1,"verifyingContract":"0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC"},"message":{"from":{"name":"Cow","wallet":"0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826"},"to":{"name":"Bob","wallet":"0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB"},"contents":"Hello, Bob!"}}"#;
    const V3_MISSING_NESTED: &[u8] = br#"{"types":{"EIP712Domain":[{"name":"chainId","type":"uint256"}],"Inner":[{"name":"label","type":"string"},{"name":"count","type":"uint256"}],"Outer":[{"name":"inner","type":"Inner"},{"name":"note","type":"string"},{"name":"flag","type":"bool"}]},"primaryType":"Outer","domain":{"chainId":1},"message":{"inner":{"label":"hello"},"flag":true}}"#;
    const V3_MISSING_STRUCT: &[u8] = br#"{"types":{"EIP712Domain":[{"name":"chainId","type":"uint256"}],"Inner":[{"name":"label","type":"string"}],"Outer":[{"name":"inner","type":"Inner"},{"name":"note","type":"string"}]},"primaryType":"Outer","domain":{"chainId":1},"message":{"note":"present"}}"#;
    const V3_EMPTY_DOMAIN: &[u8] = br#"{"types":{"EIP712Domain":[],"Ping":[{"name":"value","type":"string"}]},"primaryType":"Ping","domain":{},"message":{"value":"hello"}}"#;
    const V3_SCALARS: &[u8] = br#"{"types":{"EIP712Domain":[{"name":"chainId","type":"uint256"},{"name":"verifyingContract","type":"address"}],"Scalars":[{"name":"active","type":"bool"},{"name":"owner","type":"address"},{"name":"blob","type":"bytes"},{"name":"tag","type":"bytes4"},{"name":"delta","type":"int8"},{"name":"total","type":"uint256"},{"name":"label","type":"string"}]},"primaryType":"Scalars","domain":{"chainId":"1","verifyingContract":"0x1111111111111111111111111111111111111111"},"message":{"active":true,"owner":"0x2222222222222222222222222222222222222222","blob":"0x1234","tag":"0xdeadbeef","delta":"-7","total":"42","label":"hello"}}"#;
    const EIP2612_DOMAIN_FIELDS: &str = r#"[{"name":"name","type":"string"},{"name":"version","type":"string"},{"name":"chainId","type":"uint256"},{"name":"verifyingContract","type":"address"}]"#;
    const EIP2612_PERMIT_FIELDS: &str = r#"[{"name":"owner","type":"address"},{"name":"spender","type":"address"},{"name":"value","type":"uint256"},{"name":"nonce","type":"uint256"},{"name":"deadline","type":"uint256"}]"#;
    const DAI_PERMIT_FIELDS: &str = r#"[{"name":"holder","type":"address"},{"name":"spender","type":"address"},{"name":"nonce","type":"uint256"},{"name":"expiry","type":"uint256"},{"name":"allowed","type":"bool"}]"#;
    const PERMIT2_DOMAIN_FIELDS: &str = r#"[{"name":"name","type":"string"},{"name":"chainId","type":"uint256"},{"name":"verifyingContract","type":"address"}]"#;
    const PERMIT_DETAILS_FIELDS: &str = r#"[{"name":"token","type":"address"},{"name":"amount","type":"uint160"},{"name":"expiration","type":"uint48"},{"name":"nonce","type":"uint48"}]"#;
    const TOKEN_PERMISSIONS_FIELDS: &str =
        r#"[{"name":"token","type":"address"},{"name":"amount","type":"uint256"}]"#;
    const PERMIT_SINGLE_FIELDS: &str = r#"[{"name":"details","type":"PermitDetails"},{"name":"spender","type":"address"},{"name":"sigDeadline","type":"uint256"}]"#;
    const PERMIT_BATCH_FIELDS: &str = r#"[{"name":"details","type":"PermitDetails[]"},{"name":"spender","type":"address"},{"name":"sigDeadline","type":"uint256"}]"#;
    const PERMIT_TRANSFER_FIELDS: &str = r#"[{"name":"permitted","type":"TokenPermissions"},{"name":"spender","type":"address"},{"name":"nonce","type":"uint256"},{"name":"deadline","type":"uint256"}]"#;
    const PERMIT_BATCH_TRANSFER_FIELDS: &str = r#"[{"name":"permitted","type":"TokenPermissions[]"},{"name":"spender","type":"address"},{"name":"nonce","type":"uint256"},{"name":"deadline","type":"uint256"}]"#;
    const ERC3009_TRANSFER_FIELDS: &str = r#"[{"name":"from","type":"address"},{"name":"to","type":"address"},{"name":"value","type":"uint256"},{"name":"validAfter","type":"uint256"},{"name":"validBefore","type":"uint256"},{"name":"nonce","type":"bytes32"}]"#;
    const ERC3009_CANCEL_FIELDS: &str =
        r#"[{"name":"authorizer","type":"address"},{"name":"nonce","type":"bytes32"}]"#;
    const EIP2612_OWNER: &str = "0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826";
    const EIP2612_SPENDER: &str = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
    const EIP2612_CONTRACT: &str = "0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC";
    const TOKEN: &str = "0x1111111111111111111111111111111111111111";
    const RECIPIENT: &str = "0x2222222222222222222222222222222222222222";
    const NONCE: &str = "0xabababababababababababababababababababababababababababababababab";
    fn hx(x: [u8; 32]) -> String {
        let mut result = String::with_capacity(64);
        for byte in x {
            let _ = write!(result, "{byte:02x}");
        }
        result
    }
    fn atomic_payload(field_type: &str, raw_value: &str) -> Vec<u8> {
        format!(
            r#"{{"types":{{"EIP712Domain":[{{"name":"chainId","type":"uint256"}}],"Value":[{{"name":"value","type":"{field_type}"}}]}},"primaryType":"Value","domain":{{"chainId":1}},"message":{{"value":{raw_value}}}}}"#,
        )
        .into_bytes()
    }
    fn permit_document(
        domain_fields: &str,
        permit_fields: &str,
        domain: &str,
        message: &str,
    ) -> Vec<u8> {
        format!(
            r#"{{"types":{{"EIP712Domain":{domain_fields},"Permit":{permit_fields}}},"primaryType":"Permit","domain":{domain},"message":{message}}}"#
        )
        .into_bytes()
    }
    fn permit_payload(value: &str, spender: &str, chain: &str, contract: &str) -> Vec<u8> {
        permit_document(
            EIP2612_DOMAIN_FIELDS,
            EIP2612_PERMIT_FIELDS,
            &format!(
                r#"{{"name":"Example","version":"1","chainId":{chain},"verifyingContract":"{contract}"}}"#
            ),
            &format!(
                r#"{{"owner":"{EIP2612_OWNER}","spender":"{spender}","value":{value},"nonce":"7","deadline":"1800000060"}}"#
            ),
        )
    }
    fn typed_document(
        domain_fields: &str,
        additional_types: &str,
        primary: &str,
        domain: &str,
        message: &str,
    ) -> Vec<u8> {
        format!(
            r#"{{"types":{{"EIP712Domain":{domain_fields},{additional_types}}},"primaryType":"{primary}","domain":{domain},"message":{message}}}"#
        )
        .into_bytes()
    }
    fn permit2_document(
        primary: &str,
        support_name: &str,
        support_fields: &str,
        primary_fields: &str,
        message: &str,
    ) -> Vec<u8> {
        typed_document(
            PERMIT2_DOMAIN_FIELDS,
            &format!(r#""{support_name}":{support_fields},"{primary}":{primary_fields}"#),
            primary,
            &format!(
                r#"{{"name":"Permit2","chainId":"1","verifyingContract":"{PERMIT2_CANONICAL_ADDRESS}"}}"#
            ),
            message,
        )
    }
    type Permit2Case = (Vec<u8>, &'static str, &'static str, bool, bool);

    fn permit2_allowance_message() -> String {
        format!(
            r#"{{"details":{{"token":"{TOKEN}","amount":"{PERMIT2_MAX_UINT160}","expiration":"281474976710655","nonce":"7"}},"spender":"{EIP2612_SPENDER}","sigDeadline":"1800000060"}}"#
        )
    }

    fn permit2_basic_cases() -> Vec<Permit2Case> {
        let allowance_batch = format!(
            r#"{{"details":[{{"token":"{TOKEN}","amount":"42","expiration":"100","nonce":"7"}},{{"token":"{RECIPIENT}","amount":"0","expiration":"200","nonce":"8"}}],"spender":"{EIP2612_SPENDER}","sigDeadline":"1800000060"}}"#
        );
        let transfer = format!(
            r#"{{"permitted":{{"token":"{TOKEN}","amount":"{EIP2612_MAX_UINT256}"}},"spender":"{EIP2612_SPENDER}","nonce":"9","deadline":"1800000060"}}"#
        );
        let transfer_batch = format!(
            r#"{{"permitted":[{{"token":"{TOKEN}","amount":"42"}},{{"token":"{RECIPIENT}","amount":"0"}}],"spender":"{EIP2612_SPENDER}","nonce":"9","deadline":"1800000060"}}"#
        );
        vec![
            (
                permit2_document(
                    "PermitSingle",
                    "PermitDetails",
                    PERMIT_DETAILS_FIELDS,
                    PERMIT_SINGLE_FIELDS,
                    &permit2_allowance_message(),
                ),
                "PermitSingle",
                "permit2-allowance",
                false,
                false,
            ),
            (
                permit2_document(
                    "PermitBatch",
                    "PermitDetails",
                    PERMIT_DETAILS_FIELDS,
                    PERMIT_BATCH_FIELDS,
                    &allowance_batch,
                ),
                "PermitBatch",
                "permit2-allowance",
                true,
                false,
            ),
            (
                permit2_document(
                    "PermitTransferFrom",
                    "TokenPermissions",
                    TOKEN_PERMISSIONS_FIELDS,
                    PERMIT_TRANSFER_FIELDS,
                    &transfer,
                ),
                "PermitTransferFrom",
                "permit2-transfer",
                false,
                false,
            ),
            (
                permit2_document(
                    "PermitBatchTransferFrom",
                    "TokenPermissions",
                    TOKEN_PERMISSIONS_FIELDS,
                    PERMIT_BATCH_TRANSFER_FIELDS,
                    &transfer_batch,
                ),
                "PermitBatchTransferFrom",
                "permit2-transfer",
                true,
                false,
            ),
        ]
    }

    fn permit2_witness_cases() -> Vec<Permit2Case> {
        let witness_type = r#"[{"name":"salt","type":"bytes32"}]"#;
        [
            (
                "PermitWitnessTransferFrom",
                PERMIT_TRANSFER_FIELDS,
                format!(
                    r#"{{"permitted":{{"token":"{TOKEN}","amount":"42"}},"spender":"{EIP2612_SPENDER}","nonce":"9","deadline":"1800000060","witness":{{"salt":"{NONCE}"}}}}"#
                ),
                false,
            ),
            (
                "PermitBatchWitnessTransferFrom",
                PERMIT_BATCH_TRANSFER_FIELDS,
                format!(
                    r#"{{"permitted":[{{"token":"{TOKEN}","amount":"42"}}],"spender":"{EIP2612_SPENDER}","nonce":"9","deadline":"1800000060","witness":{{"salt":"{NONCE}"}}}}"#
                ),
                true,
            ),
        ]
        .into_iter()
        .map(|(primary, fields, message, batch)| {
            let fields = format!(
                r#"{},{{"name":"witness","type":"Order"}}]"#,
                fields.strip_suffix(']').unwrap()
            );
            (
                typed_document(
                    PERMIT2_DOMAIN_FIELDS,
                    &format!(
                        r#""TokenPermissions":{TOKEN_PERMISSIONS_FIELDS},"Order":{witness_type},"{primary}":{fields}"#
                    ),
                    primary,
                    &format!(
                        r#"{{"name":"Permit2","chainId":"1","verifyingContract":"{PERMIT2_CANONICAL_ADDRESS}"}}"#
                    ),
                    &message,
                ),
                primary,
                "permit2-transfer",
                batch,
                true,
            )
        })
        .collect()
    }

    fn assert_generic_authority(payload: &[u8]) {
        let analysis = analyze_eip712_v4(payload, "eip155:1").unwrap();
        assert!(
            analysis
                .review_json
                .contains(r#""permit":{"recognized":false}"#),
            "{}",
            analysis.review_json
        );
    }
    #[test]
    fn mail_known_answer() {
        assert_eq!(
            hx(keccak(b"cccccccccccccccccccccccccccccccccccccccc")),
            "c18a7560a9d83c8bebc3a7835c39c92c7734607a362b91ed2a3129fe89cd4392"
        );
        assert!(
            address(
                "0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC",
                Eip712V4Error::InvalidMessage
            )
            .is_ok()
        );
        assert!(
            address(
                "0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826",
                Eip712V4Error::InvalidMessage
            )
            .is_ok()
        );
        let a = analyze_eip712_v4(MAIL, "eip155:1").unwrap();
        assert_eq!(
            a.review_json,
            r#"{"domain":{"chainId":"1","name":"Ether Mail","verifyingContract":"0xcccccccccccccccccccccccccccccccccccccccc","version":"1"},"message":{"contents":"Hello, Bob!","from":{"name":"Cow","wallet":"0xcd2a3d9f938e13cd947ec05abc7fe734df8dd826"},"to":{"name":"Bob","wallet":"0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}},"permit":{"recognized":false},"primaryType":"Mail","types":{"EIP712Domain":[{"name":"name","type":"string"},{"name":"version","type":"string"},{"name":"chainId","type":"uint256"},{"name":"verifyingContract","type":"address"}],"Mail":[{"name":"from","type":"Person"},{"name":"to","type":"Person"},{"name":"contents","type":"string"}],"Person":[{"name":"name","type":"string"},{"name":"wallet","type":"address"}]},"version":2}"#
        );
        assert_eq!(
            hx(a.domain_separator),
            "f2cee375fa42b42143804025fc449deafd50cc031ca257e0b194a650a912090f"
        );
        assert_eq!(
            hx(a.message_hash),
            "c52c0ee5d84264471806290a3f2c4cecfc5490626bf912d01f240d7a274b371e"
        );
        assert_eq!(
            hx(a.digest),
            "be609aee343fb3c4b28e1df9e632fca64fcfaede20f02e86244efddf30957bd2"
        );
    }

    #[test]
    fn v3_missing_nested_fields_match_desktop_eth_sig_util() {
        let nested = analyze_eip712_v3(V3_MISSING_NESTED, "eip155:1").unwrap();
        assert_eq!(
            hx(nested.domain_separator),
            "2d9145f2f941cb14d4c738374c6ebde69c75a737e93da5905ee040bab57e46a8"
        );
        assert_eq!(
            hx(nested.message_hash),
            "70990d70c37776a6977a9b8e79790940b16d185a3f6a9e88c92e9d52f5cac376"
        );
        assert_eq!(
            hx(nested.digest),
            "27102216d371e13f80d628eb4d0c630b875e5cf6e149f0dc31cae65370f0bbae"
        );
        assert_eq!(
            hx(nested.input_commitment),
            "4ecc7cb7314b9c54f57924548ddcc4a39d6557e4898fc517f8fd0e29727bb600"
        );
        assert!(
            nested
                .review_json
                .contains(r#""omittedFields":["message.inner.count","message.note"]"#)
        );
        assert!(nested.review_json.contains(r#""encoding":"V3""#));
        assert!(nested.review_json.ends_with(r#""version":1}"#));

        let missing_struct = analyze_eip712_v3(V3_MISSING_STRUCT, "eip155:1").unwrap();
        assert_eq!(
            hx(missing_struct.message_hash),
            "c1852a85dabdf71575e2746c6cbb825a418a4c54df59ad85f6e5c72135f4f373"
        );
        assert_eq!(
            hx(missing_struct.digest),
            "6b6e706da4f5014406d94afb682d1168642cd89e2a05d16916b99aad8ef12368"
        );
        assert_eq!(
            hx(missing_struct.input_commitment),
            "821ffa4042d9310ea445353459b73da77c5643afdcb9e20949aedbbc61fddd80"
        );
        assert!(
            missing_struct
                .review_json
                .contains(r#""omittedFields":["message.inner"]"#)
        );

        let empty_domain = analyze_eip712_v3(V3_EMPTY_DOMAIN, "eip155:1").unwrap();
        assert_eq!(
            hx(empty_domain.domain_separator),
            "6192106f129ce05c9075d319c1fa6ea9b3ae37cbd0c1ef92e2be7137bb07baa1"
        );
        assert_eq!(
            hx(empty_domain.message_hash),
            "3856bf07eab8a66d9e28f83cd13960783e81a1d52a2a416e9b882651386a0e71"
        );
        assert_eq!(
            hx(empty_domain.digest),
            "024991fcb9276f61a55f6e338c38a180a74b42251e42ecb4f43cf4a4ae58ec8b"
        );
        assert_eq!(
            empty_domain.risk_flags,
            EIP712_V4_RISK_DOMAIN_CHAIN_MISSING | EIP712_V4_RISK_VERIFYING_CONTRACT_MISSING
        );
    }

    #[test]
    fn v3_scalar_vector_matches_desktop_eth_sig_util() {
        let analysis = analyze_eip712_v3(V3_SCALARS, "eip155:1").unwrap();
        assert_eq!(
            hx(analysis.domain_separator),
            "f0dcfe86ad4a409690a57dbaae9b1e14c5ea1750a48271a0a3a6037a8100624d"
        );
        assert_eq!(
            hx(analysis.message_hash),
            "e48f5a0d2a2053d227f0563a5c162a1cff43d2cbe2954c7a586b6c5b6cf19335"
        );
        assert_eq!(
            hx(analysis.digest),
            "7ed5a3f94fefc6e46d670606644abd1fd425c053abb52b4ff79c301f2a687047"
        );
        assert_eq!(
            hx(analysis.input_commitment),
            "97ce5bf8c6885cd980c265cff63d6f8ce6787a02daadb866999bd2db1ab3cb16"
        );
        assert_eq!(analysis.risk_flags, 0);
        assert!(analysis.review_json.contains(r#""delta":"-7""#));
        assert!(analysis.review_json.contains(r#""tag":"0xdeadbeef""#));
        assert!(analysis.review_json.contains(r#""omittedFields":[]"#));
    }

    #[test]
    fn v3_is_exact_input_bound_and_rejects_v4_only_or_ambiguous_shapes() {
        let spaced = format!(" {}\n", std::str::from_utf8(V3_SCALARS).unwrap());
        let compact = analyze_eip712_v3(V3_SCALARS, "eip155:1").unwrap();
        let spaced = analyze_eip712_v3(spaced.as_bytes(), "eip155:1").unwrap();
        assert_eq!(compact.digest, spaced.digest);
        assert_ne!(compact.input_commitment, spaced.input_commitment);
        assert_ne!(compact.review_json, spaced.review_json);

        let array = br#"{"types":{"EIP712Domain":[{"name":"chainId","type":"uint256"}],"Values":[{"name":"items","type":"uint256[]"}]},"primaryType":"Values","domain":{"chainId":1},"message":{"items":[1]}}"#;
        assert_eq!(
            analyze_eip712_v3(array, "eip155:1"),
            Err(Eip712V4Error::InvalidTypes)
        );
        let recursive = br#"{"types":{"EIP712Domain":[{"name":"chainId","type":"uint256"}],"Node":[{"name":"next","type":"Node"}]},"primaryType":"Node","domain":{"chainId":1},"message":{}}"#;
        assert_eq!(
            analyze_eip712_v3(recursive, "eip155:1"),
            Err(Eip712V4Error::InvalidTypes)
        );
        let duplicate =
            br#"{"types":{},"types":{},"primaryType":"Value","domain":{},"message":{}}"#;
        assert_eq!(
            analyze_eip712_v3(duplicate, "eip155:1"),
            Err(Eip712V4Error::DuplicateJsonKey)
        );
        assert_eq!(
            analyze_eip712_v3(&vec![b' '; MAX_EIP712_V3_PAYLOAD_LENGTH + 1], "eip155:1"),
            Err(Eip712V4Error::PayloadTooLarge)
        );
        let complex = format!("[{}]", vec!["0"; MAX_JSON_NODES].join(","));
        assert_eq!(
            analyze_eip712_v3(complex.as_bytes(), "eip155:1"),
            Err(Eip712V4Error::JsonTooComplex)
        );
        let deeply_nested = format!(
            "{}0{}",
            "[".repeat(MAX_JSON_DEPTH + 1),
            "]".repeat(MAX_JSON_DEPTH + 1)
        );
        assert_eq!(
            analyze_eip712_v3(deeply_nested.as_bytes(), "eip155:1"),
            Err(Eip712V4Error::JsonTooDeep)
        );
    }

    #[test]
    fn eip2612_projection_matches_the_canonical_typescript_vector() {
        let string_values = permit_payload(r#""42""#, EIP2612_SPENDER, r#""1""#, EIP2612_CONTRACT);
        let number_values = permit_payload("42", EIP2612_SPENDER, "1", EIP2612_CONTRACT);
        let analysis = analyze_eip712_v4(&string_values, "eip155:1").unwrap();
        let numeric_analysis = analyze_eip712_v4(&number_values, "eip155:1").unwrap();

        assert_eq!(analysis.domain_separator, numeric_analysis.domain_separator);
        assert_eq!(analysis.message_hash, numeric_analysis.message_hash);
        assert_eq!(analysis.digest, numeric_analysis.digest);
        assert_eq!(analysis.review_json, numeric_analysis.review_json);
        assert_eq!(analysis.risk_flags, 0);
        assert_eq!(
            hx(analysis.domain_separator),
            "92de5481d92d2ebd37b3116f2e9c40e35eb267a77156b3a7c9bb5ad9d446a6e5"
        );
        assert_eq!(
            hx(analysis.message_hash),
            "55b34c47d6fd65f171baf1b52f58848214b81e7933b15b530d182647aad9a9f9"
        );
        assert_eq!(
            hx(analysis.digest),
            "cccecfd06c12f22250c6261ab31b941f9f64a935ebe24234b2d781754a53ca91"
        );
        assert!(analysis.review_json.contains(
            r#""permit":{"authority":{"deadline":"1800000060","domainChainId":"1","grantsAuthority":true,"kind":"eip2612-permit","maximumAmount":false,"nonce":"7","owner":"0xcd2a3d9f938e13cd947ec05abc7fe734df8dd826","spender":"0xd8da6bf26964af9d7eed9e03e53415d37aa96045","structuralRisks":["token-spend-authority"],"value":"42","verifyingContract":"0xcccccccccccccccccccccccccccccccccccccccc","version":1},"recognized":true}"#
        ));
        assert!(analysis.review_json.ends_with(r#""version":2}"#));
    }

    #[test]
    fn eip2612_structural_risks_cover_zero_maximum_and_zero_spender() {
        let zero = analyze_eip712_v4(
            &permit_payload(r#""0""#, ZERO_ADDRESS, "1", EIP2612_CONTRACT),
            "eip155:1",
        )
        .unwrap();
        assert!(
            zero.review_json.contains(
                r#""grantsAuthority":false,"kind":"eip2612-permit","maximumAmount":false"#
            )
        );
        assert!(
            zero.review_json
                .contains(r#""structuralRisks":["zero-spender"]"#)
        );

        let maximum = analyze_eip712_v4(
            &permit_payload(
                &format!(r#""{EIP2612_MAX_UINT256}""#),
                EIP2612_SPENDER,
                "1",
                EIP2612_CONTRACT,
            ),
            "eip155:1",
        )
        .unwrap();
        assert!(maximum.review_json.contains(r#""maximumAmount":true"#));
        assert!(
            maximum
                .review_json
                .contains(r#""structuralRisks":["token-spend-authority","maximum-amount"]"#)
        );
        assert!(!maximum.review_json.contains("expired"));
    }

    #[test]
    fn eip2612_near_matches_remain_generic_typed_data() {
        let reordered_permit = r#"[{"name":"spender","type":"address"},{"name":"owner","type":"address"},{"name":"value","type":"uint256"},{"name":"nonce","type":"uint256"},{"name":"deadline","type":"uint256"}]"#;
        let extra_permit = r#"[{"name":"owner","type":"address"},{"name":"spender","type":"address"},{"name":"value","type":"uint256"},{"name":"nonce","type":"uint256"},{"name":"deadline","type":"uint256"},{"name":"witness","type":"bytes32"}]"#;
        let missing_permit = r#"[{"name":"owner","type":"address"},{"name":"spender","type":"address"},{"name":"value","type":"uint256"},{"name":"deadline","type":"uint256"}]"#;
        let reordered_domain = r#"[{"name":"version","type":"string"},{"name":"name","type":"string"},{"name":"chainId","type":"uint256"},{"name":"verifyingContract","type":"address"}]"#;
        let extra_domain = r#"[{"name":"name","type":"string"},{"name":"version","type":"string"},{"name":"chainId","type":"uint256"},{"name":"verifyingContract","type":"address"},{"name":"salt","type":"bytes32"}]"#;
        let missing_domain = r#"[{"name":"name","type":"string"},{"name":"chainId","type":"uint256"},{"name":"verifyingContract","type":"address"}]"#;
        let standard_domain = format!(
            r#"{{"name":"Example","version":"1","chainId":1,"verifyingContract":"{EIP2612_CONTRACT}"}}"#
        );
        let standard_message = format!(
            r#"{{"owner":"{EIP2612_OWNER}","spender":"{EIP2612_SPENDER}","value":"42","nonce":"7","deadline":"1800000060"}}"#
        );
        let cases = [
            permit_document(
                EIP2612_DOMAIN_FIELDS,
                reordered_permit,
                &standard_domain,
                &standard_message,
            ),
            permit_document(
                EIP2612_DOMAIN_FIELDS,
                extra_permit,
                &standard_domain,
                &standard_message.replace(
                    r#""deadline":"1800000060""#,
                    &format!(
                        r#""deadline":"1800000060","witness":"0x{}""#,
                        "00".repeat(32)
                    ),
                ),
            ),
            permit_document(
                EIP2612_DOMAIN_FIELDS,
                missing_permit,
                &standard_domain,
                &standard_message.replace(r#","nonce":"7""#, ""),
            ),
            permit_document(
                reordered_domain,
                EIP2612_PERMIT_FIELDS,
                &standard_domain,
                &standard_message,
            ),
            permit_document(
                extra_domain,
                EIP2612_PERMIT_FIELDS,
                &standard_domain.replace(
                    r#""verifyingContract":"0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC""#,
                    &format!(
                        r#""verifyingContract":"{EIP2612_CONTRACT}","salt":"0x{}""#,
                        "11".repeat(32)
                    ),
                ),
                &standard_message,
            ),
            permit_document(
                missing_domain,
                EIP2612_PERMIT_FIELDS,
                &standard_domain.replace(r#","version":"1""#, ""),
                &standard_message,
            ),
        ];
        for case in cases {
            let analysis = analyze_eip712_v4(&case, "eip155:1").unwrap();
            assert!(
                analysis
                    .review_json
                    .contains(r#""permit":{"recognized":false}"#)
            );
        }
    }

    #[test]
    fn dai_is_recognized_without_changing_eip2612_and_wrong_permit2_domain_is_generic() {
        let domain = format!(
            r#"{{"name":"Example","version":"1","chainId":1,"verifyingContract":"{EIP2612_CONTRACT}"}}"#
        );
        let dai = permit_document(
            EIP2612_DOMAIN_FIELDS,
            r#"[{"name":"holder","type":"address"},{"name":"spender","type":"address"},{"name":"nonce","type":"uint256"},{"name":"expiry","type":"uint256"},{"name":"allowed","type":"bool"}]"#,
            &domain,
            &format!(
                r#"{{"holder":"{EIP2612_OWNER}","spender":"{EIP2612_SPENDER}","nonce":"7","expiry":"1800000060","allowed":true}}"#
            ),
        );
        let permit2 = format!(
            r#"{{"types":{{"EIP712Domain":{EIP2612_DOMAIN_FIELDS},"PermitDetails":[{{"name":"token","type":"address"}},{{"name":"amount","type":"uint160"}},{{"name":"expiration","type":"uint48"}},{{"name":"nonce","type":"uint48"}}],"PermitSingle":[{{"name":"details","type":"PermitDetails"}},{{"name":"spender","type":"address"}},{{"name":"sigDeadline","type":"uint256"}}]}},"primaryType":"PermitSingle","domain":{domain},"message":{{"details":{{"token":"{EIP2612_CONTRACT}","amount":"42","expiration":"1800000060","nonce":"7"}},"spender":"{EIP2612_SPENDER}","sigDeadline":"1800000060"}}}}"#
        );
        let dai = analyze_eip712_v4(&dai, "eip155:1").unwrap();
        assert!(dai.review_json.contains(r#""kind":"dai-permit""#));
        assert!(!dai.review_json.contains(r#""kind":"eip2612-permit""#));
        let permit2 = analyze_eip712_v4(permit2.as_bytes(), "eip155:1").unwrap();
        assert!(
            permit2
                .review_json
                .contains(r#""permit":{"recognized":false}"#)
        );
    }

    #[test]
    fn dai_projection_binds_authority_replay_expiry_and_domain() {
        let domain = format!(
            r#"{{"name":"Dai Stablecoin","version":"1","chainId":"1","verifyingContract":"{EIP2612_CONTRACT}"}}"#
        );
        let payload = permit_document(
            EIP2612_DOMAIN_FIELDS,
            DAI_PERMIT_FIELDS,
            &domain,
            &format!(
                r#"{{"holder":"{EIP2612_OWNER}","spender":"{EIP2612_SPENDER}","nonce":"7","expiry":"0","allowed":true}}"#
            ),
        );
        let analysis = analyze_eip712_v4(&payload, "eip155:1").unwrap();
        assert_eq!(
            hx(analysis.digest),
            "0978fa94e4a9a60e5d551244f0a35a619ee538d5ec194a7711e15d4f3eda26d3"
        );
        assert!(analysis.review_json.contains(
            r#""permit":{"authority":{"allowed":true,"domainChainId":"1","expiry":"0","grantsAuthority":true,"holder":"0xcd2a3d9f938e13cd947ec05abc7fe734df8dd826","kind":"dai-permit","nonce":"7","spender":"0xd8da6bf26964af9d7eed9e03e53415d37aa96045","structuralRisks":["token-spend-authority","unlimited-allowance"],"unboundedExpiry":true,"unlimitedAllowance":true,"verifyingContract":"0xcccccccccccccccccccccccccccccccccccccccc","version":1},"recognized":true}"#
        ));
        assert!(!analysis.review_json.contains("expired"));
        assert!(!analysis.review_json.contains("signerMatches"));
    }

    #[test]
    fn permit2_exact_allowance_transfer_batch_and_witness_forms_are_projected() {
        for (payload, primary, kind, batch, witness) in permit2_basic_cases()
            .into_iter()
            .chain(permit2_witness_cases())
        {
            let analysis = analyze_eip712_v4(&payload, "eip155:1").unwrap_or_else(|error| {
                panic!(
                    "{primary}: {error:?}: {}",
                    String::from_utf8_lossy(&payload)
                )
            });
            assert!(analysis.review_json.contains(r#""recognized":true"#));
            assert!(
                analysis
                    .review_json
                    .contains(&format!(r#""kind":"{kind}""#))
            );
            assert!(
                analysis
                    .review_json
                    .contains(&format!(r#""primaryType":"{primary}""#))
            );
            assert!(
                analysis
                    .review_json
                    .contains(&format!(r#""batch":{batch}"#))
            );
            assert!(
                analysis
                    .review_json
                    .contains(&format!(r#""witness":{witness}"#))
            );
            assert!(analysis.review_json.contains(r#""domainChainId":"1""#));
            assert!(analysis.review_json.contains(r#""canonicalContract":true"#));
            assert!(!analysis.review_json.contains("expired"));
            if witness {
                assert!(analysis.review_json.contains(
                    r#""witnessHash":"0xc7d88a23fb64f69ce4d63ca83499557c40d6361cdf0936e2a727cf98b32191e0""#
                ));
            }
        }
    }

    #[test]
    fn permit2_projection_binds_replay_maximum_and_contract_risks() {
        let allowance = permit2_allowance_message();
        let single = analyze_eip712_v4(
            &permit2_document(
                "PermitSingle",
                "PermitDetails",
                PERMIT_DETAILS_FIELDS,
                PERMIT_SINGLE_FIELDS,
                &allowance,
            ),
            "eip155:1",
        )
        .unwrap();
        assert_eq!(
            hx(single.digest),
            "6af5d11d53bd223c0381ff19c570f6a134495af0ef14dbbae9a132e0a02cba5c"
        );
        assert!(single.review_json.contains(&format!(
            r#""permissions":[{{"amount":"{PERMIT2_MAX_UINT160}","expiration":"281474976710655","nonce":"7","token":"{TOKEN}"}}]"#
        )));
        assert!(
            single
                .review_json
                .contains(r#""structuralRisks":["token-spend-authority","maximum-amount"]"#)
        );

        let noncanonical_zero_spender = String::from_utf8(permit2_document(
            "PermitSingle",
            "PermitDetails",
            PERMIT_DETAILS_FIELDS,
            PERMIT_SINGLE_FIELDS,
            &allowance,
        ))
        .unwrap()
        .replace(PERMIT2_CANONICAL_ADDRESS, EIP2612_CONTRACT)
        .replace(EIP2612_SPENDER, ZERO_ADDRESS);
        let noncanonical_zero_spender =
            analyze_eip712_v4(noncanonical_zero_spender.as_bytes(), "eip155:1").unwrap();
        assert!(
            noncanonical_zero_spender
                .review_json
                .contains(r#""canonicalContract":false"#)
        );
        assert!(noncanonical_zero_spender.review_json.contains(
            r#""structuralRisks":["token-spend-authority","maximum-amount","noncanonical-permit2-contract","zero-spender"]"#
        ));
    }

    #[test]
    fn erc3009_exact_transfer_receive_and_cancel_forms_are_projected() {
        let domain = format!(
            r#"{{"name":"USD Coin","version":"2","chainId":"1","verifyingContract":"{EIP2612_CONTRACT}"}}"#
        );
        let transfer_message = format!(
            r#"{{"from":"{EIP2612_OWNER}","to":"{RECIPIENT}","value":"{EIP2612_MAX_UINT256}","validAfter":"100","validBefore":"200","nonce":"{NONCE}"}}"#
        );
        for (primary, kind) in [
            ("TransferWithAuthorization", "erc3009-transfer"),
            ("ReceiveWithAuthorization", "erc3009-receive"),
        ] {
            let payload = typed_document(
                EIP2612_DOMAIN_FIELDS,
                &format!(r#""{primary}":{ERC3009_TRANSFER_FIELDS}"#),
                primary,
                &domain,
                &transfer_message,
            );
            let analysis = analyze_eip712_v4(&payload, "eip155:1").unwrap();
            assert!(
                analysis
                    .review_json
                    .contains(&format!(r#""kind":"{kind}""#))
            );
            assert!(
                analysis
                    .review_json
                    .contains(r#""structuralRisks":["token-transfer-authority","maximum-amount"]"#)
            );
            assert!(analysis.review_json.contains(r#""validAfter":"100""#));
            assert!(analysis.review_json.contains(r#""validBefore":"200""#));
            assert!(
                analysis
                    .review_json
                    .contains(&format!(r#""nonce":"{NONCE}""#))
            );
            assert!(!analysis.review_json.contains("notYetValid"));
            assert!(!analysis.review_json.contains("signerMatches"));
        }
        let cancel = typed_document(
            EIP2612_DOMAIN_FIELDS,
            &format!(r#""CancelAuthorization":{ERC3009_CANCEL_FIELDS}"#),
            "CancelAuthorization",
            &domain,
            &format!(r#"{{"authorizer":"{EIP2612_OWNER}","nonce":"{NONCE}"}}"#),
        );
        let cancel = analyze_eip712_v4(&cancel, "eip155:1").unwrap();
        assert!(cancel.review_json.contains(r#""kind":"erc3009-cancel""#));
        assert!(cancel.review_json.contains(r#""grantsAuthority":false"#));
        assert_eq!(
            hx(cancel.digest),
            "1fca072c3192b5096661013ac4d2948061651d9b1bb2abd738604771240cc2ed"
        );
    }

    #[test]
    fn dai_near_matches_are_generic() {
        let standard_domain = format!(
            r#"{{"name":"Example","version":"1","chainId":"1","verifyingContract":"{EIP2612_CONTRACT}"}}"#
        );
        let reordered_dai = r#"[{"name":"spender","type":"address"},{"name":"holder","type":"address"},{"name":"nonce","type":"uint256"},{"name":"expiry","type":"uint256"},{"name":"allowed","type":"bool"}]"#;
        assert_generic_authority(&permit_document(
            EIP2612_DOMAIN_FIELDS,
            reordered_dai,
            &standard_domain,
            &format!(
                r#"{{"holder":"{EIP2612_OWNER}","spender":"{EIP2612_SPENDER}","nonce":"7","expiry":"10","allowed":true}}"#
            ),
        ));
        let extra_dai = DAI_PERMIT_FIELDS.replace(']', r#",{"name":"witness","type":"bytes32"}]"#);
        assert_generic_authority(&permit_document(
            EIP2612_DOMAIN_FIELDS,
            &extra_dai,
            &standard_domain,
            &format!(
                r#"{{"holder":"{EIP2612_OWNER}","spender":"{EIP2612_SPENDER}","nonce":"7","expiry":"10","allowed":true,"witness":"{NONCE}"}}"#
            ),
        ));
    }

    #[test]
    fn permit2_near_matches_are_generic_and_recursive_witnesses_are_rejected() {
        let permit2_domain = format!(
            r#"{{"name":"Permit2","chainId":"1","verifyingContract":"{PERMIT2_CANONICAL_ADDRESS}"}}"#
        );
        let reordered_single = r#"[{"name":"spender","type":"address"},{"name":"details","type":"PermitDetails"},{"name":"sigDeadline","type":"uint256"}]"#;
        let allowance_message = format!(
            r#"{{"details":{{"token":"{TOKEN}","amount":"42","expiration":"100","nonce":"7"}},"spender":"{EIP2612_SPENDER}","sigDeadline":"1800000060"}}"#
        );
        assert_generic_authority(&permit2_document(
            "PermitSingle",
            "PermitDetails",
            PERMIT_DETAILS_FIELDS,
            reordered_single,
            &allowance_message,
        ));
        assert_generic_authority(&permit2_document(
            "PermitBatch",
            "PermitDetails",
            PERMIT_DETAILS_FIELDS,
            PERMIT_BATCH_FIELDS,
            &format!(
                r#"{{"details":[],"spender":"{EIP2612_SPENDER}","sigDeadline":"1800000060"}}"#
            ),
        ));
        let ambiguous_witness = format!(
            r#"{},{{"name":"witness","type":"TokenPermissions"}}]"#,
            PERMIT_TRANSFER_FIELDS.strip_suffix(']').unwrap()
        );
        assert_generic_authority(&typed_document(
            PERMIT2_DOMAIN_FIELDS,
            &format!(
                r#""TokenPermissions":{TOKEN_PERMISSIONS_FIELDS},"PermitWitnessTransferFrom":{ambiguous_witness}"#
            ),
            "PermitWitnessTransferFrom",
            &permit2_domain,
            &format!(
                r#"{{"permitted":{{"token":"{TOKEN}","amount":"42"}},"spender":"{EIP2612_SPENDER}","nonce":"9","deadline":"1800000060","witness":{{"token":"{RECIPIENT}","amount":"1"}}}}"#
            ),
        ));
        let array_witness = format!(
            r#"{},{{"name":"witness","type":"Order[]"}}]"#,
            PERMIT_TRANSFER_FIELDS.strip_suffix(']').unwrap()
        );
        assert_generic_authority(&typed_document(
            PERMIT2_DOMAIN_FIELDS,
            &format!(
                r#""TokenPermissions":{TOKEN_PERMISSIONS_FIELDS},"Order":[{{"name":"salt","type":"bytes32"}}],"PermitWitnessTransferFrom":{array_witness}"#
            ),
            "PermitWitnessTransferFrom",
            &permit2_domain,
            &format!(
                r#"{{"permitted":{{"token":"{TOKEN}","amount":"42"}},"spender":"{EIP2612_SPENDER}","nonce":"9","deadline":"1800000060","witness":[{{"salt":"{NONCE}"}}]}}"#
            ),
        ));
        let wrong_name = permit2_document(
            "PermitSingle",
            "PermitDetails",
            PERMIT_DETAILS_FIELDS,
            PERMIT_SINGLE_FIELDS,
            &allowance_message,
        );
        let wrong_name = String::from_utf8(wrong_name)
            .unwrap()
            .replace(r#""name":"Permit2""#, r#""name":"Permit Two""#);
        assert_generic_authority(wrong_name.as_bytes());

        let recursive_witness = format!(
            r#"{},{{"name":"witness","type":"Order"}}]"#,
            PERMIT_TRANSFER_FIELDS.strip_suffix(']').unwrap()
        );
        let recursive = typed_document(
            PERMIT2_DOMAIN_FIELDS,
            &format!(
                r#""TokenPermissions":{TOKEN_PERMISSIONS_FIELDS},"Order":[{{"name":"next","type":"Order"}}],"PermitWitnessTransferFrom":{recursive_witness}"#
            ),
            "PermitWitnessTransferFrom",
            &permit2_domain,
            &format!(
                r#"{{"permitted":{{"token":"{TOKEN}","amount":"42"}},"spender":"{EIP2612_SPENDER}","nonce":"9","deadline":"1800000060","witness":{{"next":{{}}}}}}"#
            ),
        );
        assert_eq!(
            analyze_eip712_v4(&recursive, "eip155:1"),
            Err(Eip712V4Error::InvalidTypes)
        );
    }

    #[test]
    fn erc3009_near_matches_are_generic() {
        let standard_domain = format!(
            r#"{{"name":"Example","version":"1","chainId":"1","verifyingContract":"{EIP2612_CONTRACT}"}}"#
        );
        let reordered_erc_domain = r#"[{"name":"version","type":"string"},{"name":"name","type":"string"},{"name":"chainId","type":"uint256"},{"name":"verifyingContract","type":"address"}]"#;
        let transfer_message = format!(
            r#"{{"from":"{EIP2612_OWNER}","to":"{RECIPIENT}","value":"42","validAfter":"100","validBefore":"200","nonce":"{NONCE}"}}"#
        );
        assert_generic_authority(&typed_document(
            reordered_erc_domain,
            &format!(r#""TransferWithAuthorization":{ERC3009_TRANSFER_FIELDS}"#),
            "TransferWithAuthorization",
            &standard_domain,
            &transfer_message,
        ));
        let minimal_erc_domain = r#"[{"name":"chainId","type":"uint256"},{"name":"verifyingContract","type":"address"}]"#;
        assert_generic_authority(&typed_document(
            minimal_erc_domain,
            &format!(r#""TransferWithAuthorization":{ERC3009_TRANSFER_FIELDS}"#),
            "TransferWithAuthorization",
            &format!(r#"{{"chainId":"1","verifyingContract":"{EIP2612_CONTRACT}"}}"#),
            &transfer_message,
        ));
        let reordered_erc = r#"[{"name":"to","type":"address"},{"name":"from","type":"address"},{"name":"value","type":"uint256"},{"name":"validAfter","type":"uint256"},{"name":"validBefore","type":"uint256"},{"name":"nonce","type":"bytes32"}]"#;
        assert_generic_authority(&typed_document(
            EIP2612_DOMAIN_FIELDS,
            &format!(r#""TransferWithAuthorization":{reordered_erc}"#),
            "TransferWithAuthorization",
            &standard_domain,
            &transfer_message,
        ));
    }

    #[test]
    fn recognized_permit_keeps_generic_domain_risks() {
        let analysis = analyze_eip712_v4(
            &permit_payload(r#""42""#, EIP2612_SPENDER, "2", ZERO_ADDRESS),
            "eip155:1",
        )
        .unwrap();
        assert!(analysis.review_json.contains(r#""recognized":true"#));
        assert_eq!(
            analysis.risk_flags,
            EIP712_V4_RISK_DOMAIN_CHAIN_MISMATCH | EIP712_V4_RISK_VERIFYING_CONTRACT_ZERO
        );
    }

    #[test]
    fn parser_errors_and_bounds() {
        assert_eq!(
            analyze_eip712_v4(b"{\"types\":{},\"types\":{}}", "eip155:1"),
            Err(Eip712V4Error::DuplicateJsonKey)
        );
        assert_eq!(
            analyze_eip712_v4(&vec![b' '; MAX_EIP712_V4_PAYLOAD_LENGTH + 1], "eip155:1"),
            Err(Eip712V4Error::PayloadTooLarge)
        );
        assert_eq!(
            analyze_eip712_v4(MAIL, "eip155:01"),
            Err(Eip712V4Error::InvalidChain)
        );

        assert_eq!(
            Parser::new(br#"{"\u0074ypes":{},"types":{}}"#).parse(),
            Err(Eip712V4Error::DuplicateJsonKey)
        );
        for invalid in [
            br#"{"x":"\ud800"}"#.as_slice(),
            br#"{"x":-0}"#,
            br#"{"x":1.0}"#,
            br#"{"x":1e0}"#,
            br#"{"x":9007199254740992}"#,
            b"\xef\xbb\xbf{}",
            b"{\"x\":\x0bnull}",
        ] {
            assert_eq!(
                Parser::new(invalid).parse(),
                Err(Eip712V4Error::InvalidJson)
            );
        }

        let maximum_depth = format!("{}null{}", "[".repeat(16), "]".repeat(16));
        assert!(Parser::new(maximum_depth.as_bytes()).parse().is_ok());
        let excessive_depth = format!("{}null{}", "[".repeat(17), "]".repeat(17));
        assert_eq!(
            Parser::new(excessive_depth.as_bytes()).parse(),
            Err(Eip712V4Error::JsonTooDeep)
        );

        let maximum_nodes = format!("[{}]", vec!["null"; MAX_JSON_NODES - 1].join(","));
        assert!(Parser::new(maximum_nodes.as_bytes()).parse().is_ok());
        let excessive_nodes = format!("[{}]", vec!["null"; MAX_JSON_NODES].join(","));
        assert_eq!(
            Parser::new(excessive_nodes.as_bytes()).parse(),
            Err(Eip712V4Error::JsonTooComplex)
        );
    }

    #[test]
    fn atomic_values_are_strictly_typed_bounded_and_canonical() {
        for (field_type, raw_value) in [
            ("bool", "false"),
            ("int8", "-128"),
            ("int8", "127"),
            ("uint8", "255"),
            (
                "uint256",
                r#""115792089237316195423570985008687907853269984665640564039457584007913129639935""#,
            ),
            ("bytes", r#""0x""#),
            ("bytes1", r#""0xff""#),
            ("bytes1", r#""0XFF""#),
            ("string", r#""hello""#),
            ("address", r#""0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826""#),
        ] {
            assert!(
                analyze_eip712_v4(&atomic_payload(field_type, raw_value), "eip155:1").is_ok(),
                "rejected valid {field_type} value {raw_value}"
            );
        }
        for (field_type, raw_value) in [
            ("bool", r#""false""#),
            ("bool", "0"),
            ("int8", "-129"),
            ("int8", "128"),
            ("uint8", "-1"),
            ("uint8", "256"),
            (
                "uint256",
                r#""115792089237316195423570985008687907853269984665640564039457584007913129639936""#,
            ),
            ("bytes", r#""hello""#),
            ("bytes1", r#""0xffff""#),
            ("address", r#""0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD827""#),
        ] {
            assert_eq!(
                analyze_eip712_v4(&atomic_payload(field_type, raw_value), "eip155:1"),
                Err(Eip712V4Error::InvalidMessage),
                "accepted invalid {field_type} value {raw_value}"
            );
        }
        for alias in ["int", "uint"] {
            assert_eq!(
                analyze_eip712_v4(&atomic_payload(alias, "1"), "eip155:1"),
                Err(Eip712V4Error::InvalidTypes)
            );
        }
        let uppercase_bytes =
            analyze_eip712_v4(&atomic_payload("bytes1", r#""0XFF""#), "eip155:1").unwrap();
        assert!(uppercase_bytes.review_json.contains(r#""value":"0xff""#));

        let maximum_string = format!(r#""{}""#, "a".repeat(MAX_STRING_BYTES));
        assert!(analyze_eip712_v4(&atomic_payload("string", &maximum_string), "eip155:1").is_ok());
        let excessive_string = format!(r#""{}""#, "a".repeat(MAX_STRING_BYTES + 1));
        assert_eq!(
            analyze_eip712_v4(&atomic_payload("string", &excessive_string), "eip155:1"),
            Err(Eip712V4Error::InvalidMessage)
        );

        let maximum_bytes = format!(r#""0x{}""#, "aa".repeat(MAX_BYTES));
        assert!(analyze_eip712_v4(&atomic_payload("bytes", &maximum_bytes), "eip155:1").is_ok());
        let excessive_bytes = format!(r#""0x{}""#, "aa".repeat(MAX_BYTES + 1));
        assert_eq!(
            analyze_eip712_v4(&atomic_payload("bytes", &excessive_bytes), "eip155:1"),
            Err(Eip712V4Error::InvalidMessage)
        );
    }

    #[test]
    fn review_display_is_injective_and_risks_are_context_bound() {
        let control =
            analyze_eip712_v4(&atomic_payload("string", r#""\u0000""#), "eip155:1").unwrap();
        let literal =
            analyze_eip712_v4(&atomic_payload("string", r#""\\u{0}""#), "eip155:1").unwrap();
        assert_ne!(control.review_json, literal.review_json);
        assert_ne!(
            control.risk_flags & EIP712_V4_RISK_NON_PRINTING_CHARACTERS,
            0
        );
        assert_eq!(
            literal.risk_flags & EIP712_V4_RISK_NON_PRINTING_CHARACTERS,
            0
        );

        let missing = br#"{"types":{"EIP712Domain":[{"name":"name","type":"string"}],"Value":[]},"primaryType":"Value","domain":{"name":"Wren"},"message":{}}"#;
        let missing = analyze_eip712_v4(missing, "eip155:1").unwrap();
        assert_eq!(
            missing.risk_flags,
            EIP712_V4_RISK_DOMAIN_CHAIN_MISSING | EIP712_V4_RISK_VERIFYING_CONTRACT_MISSING
        );

        let mismatch_zero = br#"{"types":{"EIP712Domain":[{"name":"chainId","type":"uint256"},{"name":"verifyingContract","type":"address"}],"Value":[]},"primaryType":"Value","domain":{"chainId":2,"verifyingContract":"0x0000000000000000000000000000000000000000"},"message":{}}"#;
        let mismatch_zero = analyze_eip712_v4(mismatch_zero, "eip155:1").unwrap();
        assert_eq!(
            mismatch_zero.risk_flags,
            EIP712_V4_RISK_DOMAIN_CHAIN_MISMATCH | EIP712_V4_RISK_VERIFYING_CONTRACT_ZERO
        );
    }
    #[test]
    fn invalid_domain_and_display() {
        let mut x = String::from_utf8(MAIL.to_vec()).unwrap();
        x = x.replace(
            "\"chainId\":1,\"verifyingContract\"",
            "\"verifyingContract\"",
        );
        assert_eq!(
            analyze_eip712_v4(x.as_bytes(), "eip155:1").unwrap_err(),
            Eip712V4Error::InvalidDomain
        );
        let x = String::from_utf8(MAIL.to_vec())
            .unwrap()
            .replace("Hello, Bob!", "x\\u202Ey\\\\u{202E}");
        let a = analyze_eip712_v4(x.as_bytes(), "eip155:1").unwrap();
        assert_ne!(a.risk_flags & EIP712_V4_RISK_NON_PRINTING_CHARACTERS, 0);
        assert!(a.review_json.contains("\\\\u{202E}"));
    }

    #[test]
    fn display_escapes_the_pinned_unicode_format_control_set() {
        let format_control_range_edges = [
            0x00ad, 0x0600, 0x0605, 0x061c, 0x06dd, 0x070f, 0x0890, 0x0891, 0x08e2, 0x180e, 0x200b,
            0x200f, 0x202a, 0x202e, 0x2060, 0x2064, 0x2066, 0x206f, 0xfeff, 0xfff9, 0xfffb,
            0x110bd, 0x110cd, 0x13430, 0x1343f, 0x1bca0, 0x1bca3, 0x1d173, 0x1d17a, 0xe0001,
            0xe0020, 0xe007f,
        ];
        for code_point in format_control_range_edges {
            let character = char::from_u32(code_point).unwrap();
            let (escaped, changed) = display(&character.to_string());
            assert!(changed, "U+{code_point:04X} was not marked unsafe");
            assert_eq!(escaped, format!("\\u{{{code_point:X}}}"));
        }
        assert_eq!(display("\\"), ("\\\\".into(), false));
        assert_eq!(display("\u{fff8}"), ("\u{fff8}".into(), false));
    }

    #[test]
    fn reversed_domain_and_nested_arrays_are_hashed_strictly() {
        let reversed = String::from_utf8(MAIL.to_vec())
            .unwrap()
            .replace(
                r#"[{"name":"name","type":"string"},{"name":"version","type":"string"},{"name":"chainId","type":"uint256"},{"name":"verifyingContract","type":"address"}]"#,
                r#"[{"name":"verifyingContract","type":"address"},{"name":"chainId","type":"uint256"},{"name":"version","type":"string"},{"name":"name","type":"string"}]"#,
            );
        let normal = analyze_eip712_v4(MAIL, "eip155:1").unwrap();
        let reversed = analyze_eip712_v4(reversed.as_bytes(), "eip155:1").unwrap();
        assert_ne!(normal.domain_separator, reversed.domain_separator);
        assert_eq!(
            hx(reversed.domain_separator),
            "e401449d1639d21bde6715c5ef0174c21b5c18b25cc5f2532b4ed8f439117aeb"
        );
        assert_eq!(
            hx(reversed.message_hash),
            "c52c0ee5d84264471806290a3f2c4cecfc5490626bf912d01f240d7a274b371e"
        );
        assert_eq!(
            hx(reversed.digest),
            "9715a377b111f22762d1e40388cdd6861d1480afbc89a4f9c09869451666e7e7"
        );

        let nested = br#"{
          "types": {
            "EIP712Domain": [{"name":"chainId","type":"uint256"}],
            "Matrix": [{"name":"entries","type":"uint256[2][3]"}]
          },
          "primaryType": "Matrix",
          "domain": {"chainId": 1},
          "message": {"entries": [[1,2],[3,4],[5,6]]}
        }"#;
        let nested_analysis = analyze_eip712_v4(nested, "eip155:1").unwrap();
        assert_eq!(
            hx(nested_analysis.domain_separator),
            "2d9145f2f941cb14d4c738374c6ebde69c75a737e93da5905ee040bab57e46a8"
        );
        assert_eq!(
            hx(nested_analysis.message_hash),
            "85f1a3c8594e39974a800cc261fcfb7d19e1afd53abb9e51f0ac974d63be43b4"
        );
        assert_eq!(
            hx(nested_analysis.digest),
            "aa1148e7003f12548669d7d4801d227eaff0394e410ab1f0c388a00988da74c5"
        );
        let wrong_shape = String::from_utf8(nested.to_vec())
            .unwrap()
            .replace("[[1,2],[3,4],[5,6]]", "[[1,2],[3,4]]");
        assert_eq!(
            analyze_eip712_v4(wrong_shape.as_bytes(), "eip155:1"),
            Err(Eip712V4Error::InvalidMessage)
        );
    }
}
