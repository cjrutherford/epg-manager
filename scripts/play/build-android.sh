#!/usr/bin/env bash
# Called from the repository root after the mobile build and Capacitor sync.
set -euo pipefail
umask 077
: "${KEYSTORE:?Missing release keystore}" "${KEYSTORE_PASSWORD:?Missing store password}"
: "${KEY_ALIAS:?Missing alias}" "${KEY_PASSWORD:?Missing key password}"
version=$(node -p "require('./package.json').version")
[[ "${GITHUB_REF_NAME:-v$version}" == "v$version" ]]
store=$(mktemp "${RUNNER_TEMP:-/tmp}/td-release.XXXXXXXX")
trap 'rm -f "$store"' EXIT
printf '%s' "$KEYSTORE" | base64 --decode > "$store"
unset KEYSTORE
export TD_RELEASE_STORE="$store"
(cd client/android && ./gradlew --no-daemon assembleMobileRelease assembleTvRelease bundleMobileRelease bundleTvRelease)
unset KEYSTORE_PASSWORD KEY_PASSWORD KEY_ALIAS TD_RELEASE_STORE

mkdir -p dist-apk dist-aab
outputs=client/android/app/build/outputs
for flavor in mobile tv; do
  apk="$outputs/apk/$flavor/release/app-$flavor-release.apk"
  bundle="$outputs/bundle/${flavor}Release/app-$flavor-release.aab"
  # jarsigner exits successfully even for unsigned files. Also check the signer.
  jarsigner -verify "$bundle" >/dev/null
  fingerprint=$(keytool -printcert -jarfile "$bundle" -rfc | openssl x509 -outform DER | sha256sum | cut -d' ' -f1)
  if [[ "$fingerprint" != "1e27dfe48badba166e78ca599e38d089c7fed3d369d97574b19b6563236a6c1c" ]]; then
    echo "Unexpected $flavor signing certificate" >&2
    exit 1
  fi
  signer=$("$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --print-certs "$apk")
  grep -Fxq "Signer #1 certificate SHA-256 digest: $fingerprint" <<< "$signer"
  cp "$apk" "dist-apk/tuner-daemon-$flavor-$version-release.apk"
  cp "$bundle" "dist-aab/tuner-daemon-$flavor-$version-release.aab"
done
