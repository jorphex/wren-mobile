#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
project_dir="$(cd -P "$script_dir/.." && pwd -P)"
android_sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
if [[ -z "$android_sdk" ]]; then
  echo "ANDROID_HOME or ANDROID_SDK_ROOT is required" >&2
  exit 1
fi
export ANDROID_HOME="$android_sdk"
signing_dir="${WREN_QUALIFICATION_SIGNING_DIR:-}"
if [[ -z "$signing_dir" || "$signing_dir" != /* ]]; then
  echo "WREN_QUALIFICATION_SIGNING_DIR must be an absolute repository-external path" >&2
  exit 1
fi
if [[ -L "$signing_dir" || ! -d "$signing_dir" ]]; then
  echo "WREN_QUALIFICATION_SIGNING_DIR must be a real directory, not a symlink" >&2
  exit 1
fi
canonical_signing_dir="$(cd "$signing_dir" && pwd -P)"
case "$canonical_signing_dir/" in
  "$project_dir/"*)
    echo "Qualification signing identity must remain outside the repository" >&2
    exit 1
    ;;
esac
file_mode() {
  if stat -f '%Lp' "$1" >/dev/null 2>&1; then
    stat -f '%Lp' "$1"
  else
    stat -c '%a' "$1"
  fi
}
for signing_file in \
  wren-qualification.jks \
  store-password \
  key-password \
  certificate.sha256; do
  candidate="$canonical_signing_dir/$signing_file"
  if [[ ! -f "$candidate" || -L "$candidate" ]]; then
    echo "Qualification signing identity is incomplete or unsafe: $candidate" >&2
    exit 1
  fi
  if [[ "$(file_mode "$candidate")" != "600" ]]; then
    echo "Qualification signing identity file must have mode 600: $candidate" >&2
    exit 1
  fi
done
artifact_dir="$project_dir/artifacts"
if [[ -L "$artifact_dir" ]]; then
  echo "Qualification artifact directory must not be a symlink" >&2
  exit 1
fi
work_dir="$(mktemp -d "${TMPDIR:-/tmp}/wren-qualification-build.XXXXXX")"
cleanup() {
  rm -rf "$work_dir"
  if [[ ! -L "$artifact_dir" ]]; then
    rm -f "$artifact_dir/.wren-qualification.apk.tmp"
  fi
}
trap cleanup EXIT

export WREN_RELEASE_STORE_FILE="$canonical_signing_dir/wren-qualification.jks"
export WREN_RELEASE_STORE_PASSWORD="$(<"$canonical_signing_dir/store-password")"
export WREN_RELEASE_KEY_ALIAS="wren-qualification"
export WREN_RELEASE_KEY_PASSWORD="$(<"$canonical_signing_dir/key-password")"
expected_certificate_sha256="${WREN_QUALIFICATION_CERTIFICATE_SHA256:-}"
if [[ ! "$expected_certificate_sha256" =~ ^[0-9a-f]{64}$ ]]; then
  echo "WREN_QUALIFICATION_CERTIFICATE_SHA256 must independently pin the approved lowercase SHA-256 fingerprint" >&2
  exit 1
fi
recorded_certificate_sha256="$(tr -d '\n\r' <"$canonical_signing_dir/certificate.sha256")"
if [[ "$recorded_certificate_sha256" != "$expected_certificate_sha256" ]]; then
  echo "Qualification signing record does not match the independently approved fingerprint" >&2
  exit 1
fi
keystore_certificate_sha256="$({
  keytool -list -v \
    -alias "$WREN_RELEASE_KEY_ALIAS" \
    -keystore "$WREN_RELEASE_STORE_FILE" \
    -storepass:env WREN_RELEASE_STORE_PASSWORD
} | sed -n 's/^[[:space:]]*SHA256: //p' | tr -d ':' | tr '[:upper:]' '[:lower:]' | head -n 1)"
if [[ "$keystore_certificate_sha256" != "$expected_certificate_sha256" ]]; then
  echo "Qualification keystore does not match the approved fingerprint" >&2
  exit 1
fi
walletconnect_project_id="${EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID:-}"
if [[ ! "$walletconnect_project_id" =~ ^[0-9a-fA-F]{32}$ ]]; then
  echo "EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID must be a valid Reown project ID for qualification builds" >&2
  exit 1
fi
export NODE_ENV=production

cd "$project_dir"
node scripts/patch-react-native-screens.mjs --check
node scripts/patch-expo-sqlite.mjs --check
WREN_QUALIFICATION_BUILD=1 npx expo prebuild --clean --platform android --no-install

cd "$project_dir/android"
./gradlew \
  --no-daemon \
  --no-parallel \
  --max-workers="${WREN_GRADLE_MAX_WORKERS:-1}" \
  -PwrenQualificationBuild=true \
  :app:assembleRelease

mkdir -p "$artifact_dir"
chmod 700 "$artifact_dir"
if [[ "$(file_mode "$artifact_dir")" != "700" ]]; then
  echo "Qualification artifact directory must have mode 700" >&2
  exit 1
fi
cp "$project_dir/android/app/build/outputs/apk/release/app-release.apk" \
  "$artifact_dir/.wren-qualification.apk.tmp"
candidate_apk="$artifact_dir/.wren-qualification.apk.tmp"
chmod 600 "$candidate_apk"

android_build_tools_dir="$(
  WREN_ANDROID_BUILD_TOOLS_ROOT="$android_sdk/build-tools" node -e '
    const fs = require("node:fs");
    const root = process.env.WREN_ANDROID_BUILD_TOOLS_ROOT;
    const versions = fs.readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    if (versions.length > 0) process.stdout.write(`${root}/${versions.at(-1)}`);
  '
)"
apksigner="$android_build_tools_dir/apksigner"
if [[ ! -x "$apksigner" ]]; then
  echo "Android apksigner is required" >&2
  exit 1
fi
verification="$work_dir/apksigner.txt"
"$apksigner" verify --verbose --print-certs \
  "$candidate_apk" >"$verification"
if grep -qi "Android Debug" "$verification"; then
  echo "Qualification APK must not use the Android debug certificate" >&2
  exit 1
fi

aapt2="$android_build_tools_dir/aapt2"
if [[ ! -x "$aapt2" ]]; then
  echo "Android aapt2 is required" >&2
  exit 1
fi
permissions="$work_dir/permissions.txt"
"$aapt2" dump permissions "$candidate_apk" >"$permissions"
mapfile -t apk_permissions < <(
  sed -n "s/^[[:space:]]*uses-permission: name='\([^']*\)'.*/\1/p" "$permissions"
)
if [[ "${#apk_permissions[@]}" -eq 0 ]]; then
  echo "Could not read qualification APK permissions" >&2
  exit 1
fi
for permission in "${apk_permissions[@]}"; do
  case "$permission" in
    android.permission.ACCESS_NETWORK_STATE | \
      android.permission.ACCESS_WIFI_STATE | \
      android.permission.CAMERA | \
      android.permission.DETECT_SCREEN_CAPTURE | \
      android.permission.INTERNET | \
      android.permission.POST_NOTIFICATIONS | \
      android.permission.USE_BIOMETRIC | \
      android.permission.USE_FINGERPRINT | \
      android.permission.VIBRATE | \
      io.github.jorphex.wren.mobile.qualification.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION) ;;
    *)
      echo "Qualification APK contains unexpected permission: $permission" >&2
      exit 1
      ;;
  esac
done
for required_permission in \
  android.permission.CAMERA \
  android.permission.DETECT_SCREEN_CAPTURE \
  android.permission.INTERNET \
  android.permission.POST_NOTIFICATIONS \
  android.permission.USE_BIOMETRIC; do
  if ! printf '%s\n' "${apk_permissions[@]}" | grep -Fxq "$required_permission"; then
    echo "Qualification APK is missing required permission: $required_permission" >&2
    exit 1
  fi
done

badging="$work_dir/badging.txt"
"$aapt2" dump badging "$candidate_apk" >"$badging"
application_id="$(sed -n "s/^package: name='\([^']*\)'.*/\1/p" "$badging" | head -n 1)"
if [[ "$application_id" != "io.github.jorphex.wren.mobile.qualification" ]]; then
  echo "Qualification APK has an unexpected application ID: $application_id" >&2
  exit 1
fi

mapfile -t packaged_abis < <(
  unzip -Z1 "$candidate_apk" | sed -n 's#^lib/\([^/]*\)/.*#\1#p' | sort -u
)
if [[ "${packaged_abis[*]}" != "arm64-v8a x86_64" ]]; then
  echo "Qualification APK has unexpected ABIs: ${packaged_abis[*]}" >&2
  exit 1
fi
for abi in "${packaged_abis[@]}"; do
  if ! unzip -Z1 "$candidate_apk" "lib/$abi/libwren_core_ffi.so" >/dev/null 2>&1; then
    echo "Qualification APK is missing the Wren core for $abi" >&2
    exit 1
  fi
done

certificate_sha256="$(sed -n 's/^Signer #1 certificate SHA-256 digest: //p' "$verification" | tr -d ':' | tr '[:upper:]' '[:lower:]' | head -n 1)"
if [[ "$certificate_sha256" != "$expected_certificate_sha256" ]]; then
  echo "Qualification APK certificate does not match the approved fingerprint" >&2
  exit 1
fi
mv "$candidate_apk" "$artifact_dir/wren-qualification.apk"
chmod 600 "$artifact_dir/wren-qualification.apk"
apk_sha256="$(openssl dgst -sha256 -r "$artifact_dir/wren-qualification.apk" | awk '{print $1}')"
sidecar="$artifact_dir/wren-qualification.sha256.txt"
{
  echo "APK SHA-256: $apk_sha256"
  echo "Certificate SHA-256: $certificate_sha256"
  echo "Application ID: $application_id"
  echo "ABIs: $(IFS=,; echo "${packaged_abis[*]}")"
  echo "WalletConnect: configured"
} >"$sidecar"
chmod 600 "$sidecar"
if [[ "$(file_mode "$artifact_dir/wren-qualification.apk")" != "600" || \
  "$(file_mode "$sidecar")" != "600" ]]; then
  echo "Qualification artifacts must have mode 600" >&2
  exit 1
fi
echo "$artifact_dir/wren-qualification.apk"
echo "APK SHA-256: $apk_sha256"
echo "Certificate SHA-256: $certificate_sha256"
