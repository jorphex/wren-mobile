#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
project_dir="$(cd "$script_dir/.." && pwd)"

cd "$project_dir"
WREN_QUALIFICATION_BUILD=1 npx expo prebuild --clean --platform android --no-install

cd "$project_dir/android"
./gradlew --no-daemon -PwrenQualificationBuild=true :app:assembleRelease

mkdir -p "$project_dir/artifacts"
cp "$project_dir/android/app/build/outputs/apk/release/app-release.apk" \
  "$project_dir/artifacts/wren-qualification.apk"
echo "$project_dir/artifacts/wren-qualification.apk"
