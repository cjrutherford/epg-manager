# Tuner Daemon on Google Play

A tagged **Release** produces APKs for GitHub and two signed Android App Bundles
in its `android-bundles` Actions artifact (30 days). Google Play submission is
off unless explicitly enabled. Builds and GitHub releases work during developer
verification. A Play error after publication leaves the GitHub release intact.

| App | Application ID | Internal track | Repository variable |
| --- | --- | --- | --- |
| Phone and tablet | `com.hopefulaspirationsindustries.tunerdaemon.mobile` | `qa` | `PLAY_MOBILE_INTERNAL` |
| Android TV | `com.hopefulaspirationsindustries.tunerdaemon.tv` | `tv:qa` | `PLAY_TV_INTERNAL` |

## First release for each package

1. Finish developer verification and create two apps in Play Console. Select the
   appropriate app category, countries, contact details and tester groups. Enable
   the dedicated Android TV form factor for the TV package. Use a test server
   with licensed or synthetic content and give reviewers working access details
   privately in App access. Never include admin credentials in a listing.
2. **Choose the signing key before enrolling.** In Play App Signing, use the
   option to export and upload your existing app signing key. Follow the
   Console's PEPK instructions locally for the existing PKCS12 key. Check the
   app signing certificate SHA-256 for both apps against
   `7d850daeb5e087ff221cc8ae9c590c2d2b381c7c911c069ee148fda8ee7be416`.
   A Google-generated replacement would break updates from GitHub APKs.
   Keep the offline backup. Never upload a raw keystore as an artifact.
   This pipeline signs APKs and AABs with that same certificate. If you register
   a separate upload key, implement separate AAB signing and verification first.
   See [Android signing](https://developer.android.com/studio/publish/app-signing).
3. Download `android-bundles` from the first successful **Release** containing
   these changes. Upload each `tuner-daemon-<flavor>-<version>-release.aab` to
   its own internal testing track in Play Console. Confirm the package ID,
   signing identity and version code. Complete the Console's required
   declarations and start the first internal test manually. Do not upload a
   local rehearsal bundle or reuse a version code for a different binary.
4. Install via tester opt-in links. Test a clean install, then an upgrade from
   a **lower** GitHub version with a saved server. Check phone and tablet
   rotation, Android TV launcher and D-pad, guide scrolling, live playback,
   server switching, reconnect and DVR on a controlled server. An install
   with no saved URL prompts for a server, including an upgrade that used
   only the previous implicit default. TV requires HTTPS.
5. Review the [store copy and disclosure worksheet](play-listing.md) before
   expanding access. Completing this pipeline does not submit policy forms or
   move a release to closed testing or production.

## Automatic internal testing

- In Google Cloud enable the Google Play Android Developer API. Create a service
  account and invite its email in Play Console under Users and permissions.
  Scope it to the two packages with app read access and release to testing
  tracks. Keep production rights off. See [Publisher API setup](https://developers.google.com/android-publisher/getting_started).
- The GitHub environment `google-play-internal` is configured for `v*` tags.
  Restrict tag creation to trusted maintainers
  and the release automation. Use environment reviewers if desired.
- Configure [Workload Identity Federation](https://github.com/google-github-actions/auth#setup)
  for GitHub's OIDC issuer, map the repository ID and subject, and grant
  `roles/iam.workloadIdentityUser` on the service account only to the restricted
  identity. For this repository, constrain the provider using the following
  CEL condition. Keep the repository and owner IDs in the condition.

```text
assertion.repository_id == '1131361665' &&
assertion.repository_owner_id == '9447239' &&
assertion.sub == 'repo:cjrutherford/epg-manager:environment:google-play-internal' &&
assertion.ref.startsWith('refs/tags/v') &&
assertion.workflow_ref == 'cjrutherford/epg-manager/.github/workflows/release.yml@' + assertion.ref
```

- In the environment set `PLAY_WORKLOAD_IDENTITY_PROVIDER` to the full provider
  resource name (`projects/NUMBER/locations/global/workloadIdentityPools/POOL/providers/PROVIDER`)
  and `PLAY_SERVICE_ACCOUNT` to its email. No service account JSON key is used.
- Set each ready app's switch in the table to lowercase `true` in **repository**
  Actions variables. The job condition runs before environment variables are
  available. Leave a switch unset until the first internal release exists.
  Keep `HAI_ANDROID_KEYSTORE_BASE64`, `HAI_ANDROID_KEYSTORE_PASSWORD`, `HAI_ANDROID_KEY_ALIAS`
  and `HAI_ANDROID_KEY_PASSWORD` in Actions secrets. They hold the Hopeful Aspirations
  Industries key shared with Statocyst. The older `ANDROID_*` secrets hold the retired
  EPG Manager key (`1e27dfe4…`) for the old `net.christopherrutherford.tunerdaemon.*` apps;
  workflows no longer read them, but leave them in place unless an offline backup exists. Routine CI does not consume them.
- On the next higher tag, check **Google Play internal testing** after GitHub
  publication. The job uses the [internal track identifiers](https://developers.google.com/android-publisher/tracks)
  and [edit transactions](https://developers.google.com/android-publisher/edits).
  It verifies Play's bundle checksum and version code before committing.
  Each package commits independently. Re-run only the failed job with the
  original artifacts after fixing permissions or a pending draft. A matching
  completed release is skipped. Resolve a mismatched binary with a higher tag.
- To pause future uploads, unset the corresponding repository variable.
  Manage existing tester access in Play Console. The workflow has no production
  track or promotion operation.

## Local checks

Run `python3 -B -m unittest discover -s scripts/play` for mocked API tests and
`actionlint .github/workflows/{ci,release}.yml` for workflow validation.
After a mobile web build and Capacitor sync, run the Gradle tasks from the CI
job without credentials for a packaging check. The signed release job also
checks both APK and AAB certificates. Use Google's bundletool to validate
each downloaded AAB before first submission.
