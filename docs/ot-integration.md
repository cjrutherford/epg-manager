# Optional Optimistic Tanuki connection

## Status and ownership

The OT implementation is available on the Optimistic Tanuki `feat/tuner-daemon` branch. Enable the matching gateway, authentication, profile, social and chat-collector services with `TUNER_ENABLED=true` and a dedicated `TUNER_REDIS_URL`. Verify `/api/tuner/v1/capabilities` before connecting. The standalone guide works independently. Use staging until public HTTPS, cross-site cookies and playback have been verified in your deployment.

Tuner Daemon remains one Express service plus its existing Angular client. It owns media, viewer sessions, activity counts, DVR permissions and a local data copy. OT owns registration, consent, social identity and audiences, moderation, history windows, room retention, discovery and sync reconciliation. There is no Tuner-to-Tuner replication or video relay.

## Staging setup

1. Use an isolated database, a strong administrator password and synthetic media. Leave all TD_OT variables and TD_PUBLIC_ORIGIN unset to run standalone. No viewer sign-in is required in that mode.
2. Under **Admin → Settings → Optimistic Tanuki**, enter the public HTTPS origin and select listed or unlisted. Preparing a challenge creates a private Ed25519 key in DB_DIR/ot-installation.pem with mode 0600. Keep that file private and out of logs, public mounts and version control. The pending challenge expires in ten minutes or on process restart. Preparation alone leaves access unchanged.
3. The OT owner portal at /tuner/register receives origin and challenge. OT fetches /api/ot/registration/{challenge} from the verified origin, checks expiry, challenge reuse, public key and signature over the UTF-8 JSON array [issuer, origin, id, listed, expires], and binds the authenticated owner. Use TD_OT_REGISTRATION_ISSUER to select a staging portal. Do not list the server until it confirms protection.
4. After OT issues an installation ID, set TD_OT_ISSUER, TD_PUBLIC_ORIGIN, TD_OT_SERVER_ID, TD_OT_KEY_FILE and TD_OT_LISTED together. The first two are exact origins without a trailing slash. The key path is inside the container. The listing flag must match OT. A missing signing key disables chat proofs and background sync. Restart to activate. The dashboard reflects local configuration, not successful gateway verification.
5. Verify registration, sign-in, consent denial, protected media and directory visibility before allowing users. Sign-in grants all consenting OT members live playback, including anyone who receives an unlisted link. Review proxy access logs to ensure OAuth callback query strings are suppressed.

A connected data directory contains a .ot-connected marker. Losing configuration stops startup to protect private recordings. For rollback restore the working configuration or restore a pre-connection backup into an isolated data directory. Never point an older unrestricted application at the connected data directory.

## Sign-in and logout

The server advertises its canonical origin in the viewer session response. For a remote HTTPS server the Android shell opens sign-in in the device browser. Playback continues on that server's site in the browser. The native app does not receive the viewer cookie. A shared channel is preserved through the callback. On a shared device, sign out before switching users.

Local sign-out also requests OT interactive logout. OT checks the browser cookie, registered Origin, installation ID and viewer digest. If OT cannot confirm within three seconds, local logout still completes and a warning offers disconnect in OT settings. Signing out leaves authorized background sync in place. Disconnecting stops it. A change to unlisted in OT triggers a confirmation before a recommendation can be delivered, even if the daemon still thinks the server is listed.

## Gateway handoff

- OAuth uses /api/oauth/authorize, token and jwks.json, client ID and scope tuner-daemon, S256 PKCE and an exact /api/auth/ot/callback. Require a signed EdDSA JWT with issuer, audience, client_id, sub, server_id, consent=true, iat and exp. The viewer key is base64url SHA-256 of the JSON array [issuer, serverId, sub]. Never use an email or handle as an identity key. The local HttpOnly session lasts 24 hours. Sign-out clears that session. A live OT session and the server's sync authorization are separate.
- A signed sync_generation enables the server-bound grant. The generation is a reference, never an independent bearer credential. POST /api/tuner/v1/sync carries viewer, generation, cursor and operations signed with a 30-second installation JWT (audience tuner-sync, bodyHash over the exact request). OT must verify signature, body, nonce, viewer binding and grant generation each time. Return cursor, acknowledged operation IDs and resolved changes. HTTP 410 revokes future sync without erasing the copy. Transient failures back off to five minutes. OT must reject duplicate proofs and replayed operations.
- The local client writes favorite, history, reminder and progress changes. Only channels with an EPG match have portable Favorites. The current match key for a recording is EPG ID and airing start, so reruns at different times cannot yet be matched as one episode. OT must preserve edit time, return latest edits for Favorites and reminders, and supply competing positions in value.choices with revision, server, editedAt and seconds. The viewer’s choice includes resolves. Test clock skew, stale cursor recovery and a third concurrent edit before release.
- The Social tab calls /api/tuner/v1/{inbox,feed,watching} with browser credentials, X-Tuner-Server and X-Tuner-Viewer. Responses contain items with id, name, title and optional HTTPS url. POST recommendations takes audience, recipient, channel, title, start and confirmedUnlisted. OT resolves a verified destination and checks recipient privacy. POST watching requests mutual visibility with a 30-second lifetime or clears it. OT must bind the interactive session to the same account and enforce origin, block, mute, privacy and follow checks itself. Validate cross-site cookie behavior in each supported browser.
- For room admission, the local server requires a recent successful HLS segment response and signs a 30-second tuner-room proof. OT must independently match the viewer, channel, installation, session, expiry and nonce. See [room client](../client/src/app/services/ot-room.service.ts) for the /chat namespace, tuner:join, renew, message, roster, send, remove, action and closed events. The client disconnects on leave. OT must enforce role changes, viewer expiry, program dividers, join history boundaries, report handling and seven-day deletion.

## Local limits and remaining verification

- TD_VIEWER_MAX_JOBS defaults to 5 scheduled or active recordings per viewer. TD_VIEWER_MAX_MINUTES defaults to 240 per airing. TD_VIEWER_MAX_BYTES defaults to 10 GiB of existing recorded files per viewer. The byte check is an admission check. A recording in progress may exceed it. Viewer schedules are single-airing only. Administrators retain separate recording management. File sharing uses an installation-specific member code in the Recordings panel.
- Reminder alerts currently run while Watch is open. The local copy refreshes during viewing. The guide uses a separate responsive timeline in the shared mobile and web browsing pane, preserving the original desktop guide. The Android 14 emulator verified timeline swipes, player collapse and quick-list switching with synthetic guide data and a test-only package. Native video playback remains unverified. OT login is currently same-origin web only. Device pairing, native cookie transfer, casting, external player tickets, actual QR registration and live two-server verification remain outstanding.
- Run the focused tests from the repository root. They do not contact a production OT installation.

```sh
npm run build
npm --prefix client run build
npm test -- --runInBand --runTestsByPath src/services/ot/__tests__/*.test.ts src/services/__tests__/reset-scopes.test.ts
npx playwright test --config=playwright.config.ts --project=e2e e2e/tablet-guide.spec.ts e2e/ot-social.spec.ts
```
