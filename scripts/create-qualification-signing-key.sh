#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
project_dir="$(cd -P "$script_dir/.." && pwd -P)"
signing_dir="${WREN_QUALIFICATION_SIGNING_DIR:-}"
if [[ -z "$signing_dir" || "$signing_dir" != /* ]]; then
  echo "WREN_QUALIFICATION_SIGNING_DIR must be an absolute repository-external path" >&2
  exit 1
fi
signing_parent="$(dirname "$signing_dir")"
if [[ ! -d "$signing_parent" ]]; then
  echo "The parent of WREN_QUALIFICATION_SIGNING_DIR must already exist" >&2
  exit 1
fi
canonical_parent="$(cd "$signing_parent" && pwd -P)"
canonical_signing_dir="$canonical_parent/$(basename "$signing_dir")"
case "$canonical_signing_dir/" in
  "$project_dir/"*)
    echo "Qualification signing identity must remain outside the repository" >&2
    exit 1
    ;;
esac
if [[ -e "$signing_dir" || -L "$signing_dir" ]]; then
  echo "Qualification signing directory already exists; refusing to replace it" >&2
  exit 1
fi

umask 077
mkdir "$canonical_signing_dir"
signing_dir="$canonical_signing_dir"
cleanup() {
  if [[ ! -f "$signing_dir/certificate.sha256" ]]; then
    rm -rf "$signing_dir"
  fi
}
trap cleanup EXIT

store_password="$(openssl rand -hex 24)"
key_password="$(openssl rand -hex 24)"
export WREN_SETUP_STORE_PASSWORD="$store_password"
export WREN_SETUP_KEY_PASSWORD="$key_password"

keytool -genkeypair \
  -alias wren-qualification \
  -dname "CN=Wren Local Qualification,O=Wren,C=XX" \
  -keyalg RSA \
  -keypass:env WREN_SETUP_KEY_PASSWORD \
  -keysize 3072 \
  -keystore "$signing_dir/wren-qualification.jks" \
  -noprompt \
  -storepass:env WREN_SETUP_STORE_PASSWORD \
  -storetype JKS \
  -validity 3650 >/dev/null

certificate_sha256="$({
  keytool -list -v \
    -alias wren-qualification \
    -keystore "$signing_dir/wren-qualification.jks" \
    -storepass:env WREN_SETUP_STORE_PASSWORD
} | sed -n 's/^[[:space:]]*SHA256: //p' | tr -d ':' | tr '[:upper:]' '[:lower:]' | head -n 1)"
if [[ ! "$certificate_sha256" =~ ^[0-9a-f]{64}$ ]]; then
  echo "Could not derive the qualification certificate fingerprint" >&2
  exit 1
fi

printf '%s' "$store_password" >"$signing_dir/store-password"
printf '%s' "$key_password" >"$signing_dir/key-password"
printf '%s\n' "$certificate_sha256" >"$signing_dir/certificate.sha256"
chmod 600 "$signing_dir"/*
echo "Created stable local qualification signing identity at $signing_dir"
echo "Certificate SHA-256: $certificate_sha256"
