# Connecting Tuner Daemon to Optimistic Tanuki by pairing

Status: approved direction (2026-12-19). Build in two PRs: OT first or in parallel, then Tuner Daemon.

## Goal

Replace "prepare challenge → register at /tuner/register → hand-set five `TD_OT_*` env vars → restart" with one **Connect to Optimistic Tanuki** button in Admin → Settings. It works like Statocyst:

- **Browser redirect (main path):** the server has a public HTTPS origin. The admin is sent to OT, approves, and comes back connected.
- **Pairing code (fallback):** for any server, including LAN-only ones. This is the same RFC 8628 device flow the Statocyst Jellyfin plugin uses. The admin sees a code and a link with the code pre-filled, approves on OT, and the daemon polls until it gets the result.

Either way, the result is stored in the daemon's database and goes live **without a restart**. The `TD_OT_*` env vars remain as an override for headless installs. When they are set, they win and the UI shows the connection as "managed by environment".

## Shared protocol

### Installation key and proof of possession

- The daemon keeps its Ed25519 installation key in `DB_DIR/ot-installation.pem` (mode 0600), the same as today. It creates the key on first connect if it is missing.
- `public_key` is the base64url raw 32-byte Ed25519 public key.
- `proof` is a compact JWS (`alg: EdDSA`) signed by that key. The claims are:
  - `aud: "tuner-pair"`, and `iss` = the OT issuer origin.
  - `origin`: the daemon's public origin, or `""` for LAN-only.
  - `public_key`.
  - `nonce`: random, at least 128 bits.
  - `iat` and `exp`, with `exp - iat` ≤ 60s.
  - On token requests only, also `code_hash`: base64url SHA-256 of the device_code or authorization code.
- OT verifies the signature against `public_key`, `aud`, `iss`, expiry, and single use of the nonce. `proof` is sent on the start request **and** on the token request, so a stolen device_code or authorization code is useless without the key.

### Fields sent at start (both flows)

| field | notes |
|---|---|
| `client_id` | always `tuner-daemon` |
| `install` | `1`. Marks an installation-pairing request, as distinct from viewer sign-in. |
| `client_name` | server display name, ≤ 64 chars, shown on the approval page |
| `origin` | exact origin with no trailing slash. Required for redirect. Optional for device. |
| `public_key`, `proof` | as above |
| `listed` | `true`/`false`: the admin's requested listing. The approver can change it on OT. |

### Flow A: device code (pairing)

1. Daemon → `POST {issuer}/api/oauth/device/code` (form-encoded) with the fields above.
   Response: `device_code`, `user_code` (8 chars), `verification_uri`, `verification_uri_complete`, `expires_in: 600`, `interval: 5`.
2. The approver opens `verification_uri_complete` and signs in to OT. The approval page shows:
   - the server name;
   - the origin, or "home network only";
   - a key fingerprint (first 16 hex characters of SHA-256 of the raw key, grouped 4-4-4-4). The daemon admin page shows the same fingerprint, so the two can be compared.
   - a Listed/Unlisted choice.
   Approve or Deny, with CSRF protection, as on the existing device pages.
3. Daemon → `POST {issuer}/api/oauth/token` with:
   - `grant_type=urn:ietf:params:oauth:grant-type:device_code`;
   - `device_code`, `client_id=tuner-daemon`;
   - a fresh `proof` that includes `code_hash`.
   Standard responses until approval: `authorization_pending`, `slow_down`, `access_denied` or `expired_token`.
4. On success the response is the **installation result** (below).

### Flow B: browser redirect

1. The admin clicks Connect. The daemon creates `state` (random, single use, 10 min, kept in memory and bound to the admin action) and a PKCE S256 verifier. It returns the authorize URL to the admin UI, which navigates there:
   `{issuer}/api/oauth/authorize?response_type=code&client_id=tuner-daemon&install=1&redirect_uri={origin}/api/ot/connect/callback&state&code_challenge&code_challenge_method=S256&client_name&origin&public_key&listed&proof`
2. OT requires:
   - `redirect_uri` exactly equal to `origin + "/api/ot/connect/callback"`;
   - `origin` to be `https:`.
   It shows the same approval page as step 2 of flow A, then redirects back with `code` and `state`, or with `error=access_denied`.
3. The daemon's `GET /api/ot/connect/callback` checks `state` and exchanges the code: `POST {issuer}/api/oauth/token` with `grant_type=authorization_code`, `code`, `code_verifier`, `redirect_uri`, `client_id=tuner-daemon`, and a fresh `proof` with `code_hash`.
4. The token endpoint returns the installation result. The daemon stores it and redirects the browser to `/admin/settings?ot=connected`, or to `?ot=error&reason=…`.

The existing viewer sign-in (`/api/auth/ot/start` → `/api/auth/ot/callback`, without `install`) is **unchanged**.

### Installation result (token endpoint, install mode only)

```json
{ "token_type": "tuner_installation",
  "installation": { "server_id": "<uuid>", "issuer": "https://optimistic-tanuki.com",
                    "origin": "https://teevee.example" , "listed": false,
                    "owner": { "handle": "…" } } }
```

No access or refresh token is issued. The daemon authenticates later calls with its existing installation-signed JWTs (`tuner-sync`, `tuner-room`).

### OT-side rules on approval

- Create the installation in the Tuner Redis store: owner = approver, `active: true`, the key, the origin, and `listed`.
  - One installation per public key.
  - An origin already registered to a **different** owner is refused.
  - The same owner re-pairing the same origin replaces the old installation, which is marked revoked.
- **Listed** requires a public HTTPS origin that OT can reach. On approve, OT fetches `{origin}/api/ot/key` using the existing `fetchProof` safety rules: pinned public IP, port 443, no redirects, short timeout. It requires the returned `public_key` to match. If that fails, approval as listed is refused with a clear message, and Unlisted is still allowed.
- LAN-only (`origin` empty) is device flow only and always unlisted. Viewer sign-in for such a server needs an origin, so the daemon UI says "Social and viewer sign-in need a public HTTPS address" until one is set. Sync still works.
- Throttle start requests per IP. Reuse the device-flow throttles.
- **Disconnect:** `POST {issuer}/api/tuner/v1/disconnect`, authenticated by an installation JWT with `aud: "tuner-admin"`, revokes the installation. OT's existing owner settings can also revoke it.
- `/tuner/register` and `GET /api/ot/registration/:id` keep working for one release, marked deprecated.

## Tuner Daemon changes (epg-manager)

1. **Config store.** Change `connection(env)` to an `OtConnection` holder:
   - load from env first (override, read-only in the UI), otherwise from the `settings` table: `ot.issuer`, `ot.server_id`, `ot.origin`, `ot.listed`, `ot.connected_at`;
   - `get()`, `set(result)` and `clear()`, plus a change event.
2. **Hot enable.**
   - Mount the viewer, viewer-DVR, pairing and chat routes always. They read `ot.get()` per request and answer exactly as standalone does now when it is unset.
   - `startSync` and `stopSync` follow the change event.
   - Write the `.ot-connected` marker on connect.
   - Startup rule: the marker without env or DB config still refuses to start. With DB config, it is satisfied.
3. **Endpoints (admin, `requireAuth`):**
   - `GET /api/ot/connection`: state, fingerprint, whether managed by env, issuer.
   - `POST /api/ot/connect/redirect`: returns the authorize URL.
   - `POST /api/ot/connect/device`: starts device flow, returns the code and link, and polls server-side until done or expired.
   - `GET /api/ot/connect/status`: pending, connected or error, for the UI to poll.
   - `POST /api/ot/disconnect`.
   - Public: `GET /api/ot/connect/callback` and `GET /api/ot/key`.
4. **Disconnect.**
   - Call OT disconnect, ignoring network failure with a warning, then clear the DB config and stop sync.
   - Keep the `.ot-connected` marker. While it exists and the server is not connected, recordings owned by viewers stay hidden from standalone guests (admin only). Nothing private becomes public.
5. **Admin UI** (Admin → Settings → Optimistic Tanuki):
   - one Connect button: redirect when the origin is https, with "Use a pairing code instead" beneath;
   - for the code, show the user code, an "Open on Optimistic Tanuki" link, a countdown and the fingerprint;
   - when connected, show server id, listed state, owner and a Disconnect button;
   - when managed by env, show the env values read-only.
   - The prepare-challenge UI is removed.
6. **Docs:** rewrite `docs/ot-integration.md` setup around the button and keep env as the advanced option. Update `.env.example`.
7. **Tests:** jest, with OT mocked through an injected fetch:
   - device happy path, pending, denied and expired;
   - redirect: state mismatch, replayed state, error return;
   - the code exchange includes `proof` with `code_hash`;
   - env overrides DB;
   - hot enable switches `/api/viewer/session` from standalone to connected without a restart;
   - disconnect hides viewer recordings.

## OT changes (optimistic-tanuki, from origin/main in a new worktree)

1. `oauth-server.service.ts`:
   - `createDeviceCode` and `exchangeDeviceCode` accept `client_id=tuner-daemon` with `install=1` (Statocyst behaviour unchanged);
   - verify `proof`;
   - persist the pairing request: name, origin, key, requested listing, nonce;
   - on exchange return the installation result.
2. `authorize` and `exchangeCode` gain install mode for `tuner-daemon`: an exact redirect of `origin + /api/ot/connect/callback`, verification of `proof`, and the installation result instead of an access token.
3. A shared approval page (device and redirect) with the fingerprint and a Listed choice, in `oauth-server-pages.ts`.
4. In `tuner-registration.ts`, add `registerPaired(owner, request, listed)`. It reuses the store and `verifyRegistration`-style checks, and does the listed reachability fetch against `/api/ot/key`.
5. `POST /api/tuner/v1/disconnect` in `tuner.controller.ts`, using `proof()` with `aud: tuner-admin`.
6. Update the OpenAPI contract `docs/contracts/tuner-v1.openapi.yaml` and the plan `docs/plans/2026-12-18-tuner-daemon.md` (O1 LAN pairing item).
7. Tests:
   - proof verification: bad signature, replayed nonce, expired;
   - device and redirect install happy paths;
   - origin owned by someone else;
   - listed refused when the origin is unreachable;
   - disconnect;
   - Statocyst device flow regression.

## Out of scope

- Android/TV in-app viewer sign-in, beyond what exists.
- Viewer series recording.
- Deploying OT. That is the owner's call.
