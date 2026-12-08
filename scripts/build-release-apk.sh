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

signing_dir="${WREN_RELEASE_SIGNING_DIR:-}"
if [[ -z "$signing_dir" || "$signing_dir" != /* ]]; then
  echo "WREN_RELEASE_SIGNING_DIR must be an absolute repository-external path" >&2
  exit 1
fi
if [[ -L "$signing_dir" || ! -d "$signing_dir" ]]; then
  echo "WREN_RELEASE_SIGNING_DIR must be a real directory, not a symlink" >&2
  exit 1
fi
canonical_signing_dir="$(cd "$signing_dir" && pwd -P)"
case "$canonical_signing_dir/" in
  "$project_dir/"*)
    echo "Release signing identity must remain outside the repository" >&2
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
  wren-release.p12 \
  store-password \
  key-password \
  certificate.sha256; do
  candidate="$canonical_signing_dir/$signing_file"
  if [[ ! -f "$candidate" || -L "$candidate" ]]; then
    echo "Release signing identity is incomplete or unsafe: $candidate" >&2
    exit 1
  fi
  if [[ "$(file_mode "$candidate")" != "600" ]]; then
    echo "Release signing identity file must have mode 600: $candidate" >&2
    exit 1
  fi
done

app_version="$(node -e 'const fs = require("node:fs"); const app = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); process.stdout.write(app.expo.version);' "$project_dir/app.json")"
if [[ ! "$app_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$ ]]; then
  echo "Invalid app version in app.json: $app_version" >&2
  exit 1
fi

artifact_dir="$project_dir/artifacts"
if [[ -L "$artifact_dir" ]]; then
  echo "Artifact directory must not be a symlink" >&2
  exit 1
fi
apk_name="Wren-${app_version}-android-arm64.apk"

work_dir="$(mktemp -d "${TMPDIR:-/tmp}/wren-release-build.XXXXXX")"
cleanup() {
  rm -rf "$work_dir"
  if [[ ! -L "$artifact_dir" ]]; then
    rm -f "$artifact_dir/.${apk_name}.tmp"
  fi
}
trap cleanup EXIT

export WREN_RELEASE_STORE_FILE="$canonical_signing_dir/wren-release.p12"
export WREN_RELEASE_STORE_PASSWORD="$(<"$canonical_signing_dir/store-password")"
export WREN_RELEASE_KEY_ALIAS="wren-release"
export WREN_RELEASE_KEY_PASSWORD="$(<"$canonical_signing_dir/key-password")"

expected_certificate_sha256="${WREN_RELEASE_CERTIFICATE_SHA256:-}"
if [[ ! "$expected_certificate_sha256" =~ ^[0-9a-f]{64}$ ]]; then
  echo "WREN_RELEASE_CERTIFICATE_SHA256 must independently pin the approved lowercase SHA-256 fingerprint" >&2
  exit 1
fi
recorded_certificate_sha256="$(tr -d '\n\r' <"$canonical_signing_dir/certificate.sha256")"
if [[ "$recorded_certificate_sha256" != "$expected_certificate_sha256" ]]; then
  echo "Release signing record does not match the independently approved fingerprint" >&2
  exit 1
fi
keystore_certificate_sha256="$({
  keytool -list -v \
    -alias "$WREN_RELEASE_KEY_ALIAS" \
    -keystore "$WREN_RELEASE_STORE_FILE" \
    -storepass:env WREN_RELEASE_STORE_PASSWORD
} | sed -n 's/^[[:space:]]*SHA256: //p' | tr -d ':' | tr '[:upper:]' '[:lower:]' | head -n 1)"
if [[ "$keystore_certificate_sha256" != "$expected_certificate_sha256" ]]; then
  echo "Release keystore does not match the approved fingerprint" >&2
  exit 1
fi

walletconnect_project_id="${EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID:-}"
if [[ ! "$walletconnect_project_id" =~ ^[0-9a-fA-F]{32}$ ]]; then
  echo "EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID must be a valid Reown project ID for release builds" >&2
  exit 1
fi
export NODE_ENV=production

cd "$project_dir"
node scripts/patch-native-dependencies.mjs --check
WREN_QUALIFICATION_BUILD=0 npx expo prebuild --clean --platform android --no-install

cd "$project_dir/android"
./gradlew \
  --no-daemon \
  --no-parallel \
  --max-workers="${WREN_GRADLE_MAX_WORKERS:-1}" \
  -PwrenQualificationBuild=false \
  -PreactNativeArchitectures=arm64-v8a \
  :app:assembleRelease

mkdir -p "$artifact_dir"
chmod 700 "$artifact_dir"
cp "$project_dir/android/app/build/outputs/apk/release/app-release.apk" \
  "$artifact_dir/.${apk_name}.tmp"
candidate_apk="$artifact_dir/.${apk_name}.tmp"
chmod 644 "$candidate_apk"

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
  echo "Release APK must not use the Android debug certificate" >&2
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
  echo "Could not read release APK permissions" >&2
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
      io.github.jorphex.wren.mobile.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION) ;;
    *)
      echo "Release APK contains unexpected permission: $permission" >&2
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
    echo "Release APK is missing required permission: $required_permission" >&2
    exit 1
  fi
done

badging="$work_dir/badging.txt"
"$aapt2" dump badging "$candidate_apk" >"$badging"
application_id="$(sed -n "s/^package: name='\([^']*\)'.*/\1/p" "$badging" | head -n 1)"
if [[ "$application_id" != "io.github.jorphex.wren.mobile" ]]; then
  echo "Release APK has an unexpected application ID: $application_id" >&2
  exit 1
fi

mapfile -t packaged_abis < <(
  unzip -Z1 "$candidate_apk" | sed -n 's#^lib/\([^/]*\)/.*#\1#p' | sort -u
)
if [[ "${packaged_abis[*]}" != "arm64-v8a" ]]; then
  echo "Release APK has unexpected ABIs: ${packaged_abis[*]}" >&2
  exit 1
fi
if ! unzip -Z1 "$candidate_apk" "lib/arm64-v8a/libwren_core_ffi.so" >/dev/null 2>&1; then
  echo "Release APK is missing the Wren core for arm64-v8a" >&2
  exit 1
fi

certificate_sha256="$(sed -n 's/^Signer #1 certificate SHA-256 digest: //p' "$verification" | tr -d ':' | tr '[:upper:]' '[:lower:]' | head -n 1)"
if [[ "$certificate_sha256" != "$expected_certificate_sha256" ]]; then
  echo "Release APK certificate does not match the approved fingerprint" >&2
  exit 1
fi

mv "$candidate_apk" "$artifact_dir/$apk_name"
apk_sha256="$(openssl dgst -sha256 -r "$artifact_dir/$apk_name" | awk '{print $1}')"
printf '%s  %s\n' "$apk_sha256" "$apk_name" >"$artifact_dir/SHA256SUMS"
chmod 644 "$artifact_dir/$apk_name" "$artifact_dir/SHA256SUMS"

echo "$artifact_dir/$apk_name"
echo "APK SHA-256: $apk_sha256"
echo "Certificate SHA-256: $certificate_sha256"
echo "Application ID: $application_id"
echo "ABIs: ${packaged_abis[*]}"
