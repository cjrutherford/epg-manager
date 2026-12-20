# OT-connected server access levels + stale pairing records

Status: planned 2026-12-20, not started. Spans Tuner Daemon (this repo) and
Optimistic Tanuki (`cjrutherford/optimistic-tanuki`). Ship one PR per repo; merge
each after CI passes. Production epg deploys go only through the `media-stack`
repo (Portainer Git stack). OT deploys use `~/deploy-tanuki.sh sha-<short>` on
Tanuki Central.

## Current state (verified 2026-12-20)

- Production pairing works. teevee is connected as server
  `b8c4473d-086e-410e-9590-ece3dafc646b`, unlisted, connected
  2026-12-20T14:39Z. Owner profile "post lomein" was created by the
  `ensureAppProfile` fix (OT #336).
- When OT-connected, every Tuner Daemon API route, the playlist and the guide
  need an OT viewer session (`viewer-session.ts` gate, `server.ts`
  servePlaylistM3u). Admin uses the password session.
- OT gives *any* signed-in OT account a grant on first sign-in
  (`tuner-registration.ts` `activate`). There is no owner approval or
  allowlist today, so the current behaviour is effectively "any OT user".
- The old orphan record `cc6bc29d…` was revoked by hand in the `tuner-state`
  Redis. A backup is in `~/tuner-backups/` on Tanuki Central. Its origin and
  pubkey pointers already pointed at `b8c4473d`.

## Part A: access levels (user chose "Both, as levels")

A Tuner Daemon setting `ot.access`, shown in Settings → Optimistic Tanuki as a
3-way choice. The default `members` keeps today's behaviour.

| Level | Who can watch (guide, channels, live, playlist/EPG files) | Personal features (DVR, recordings, activity, social) |
|---|---|---|
| `private` | Owner, moderators and viewers the owner approved | Same set, signed in |
| `members` (default) | Any signed-in OT account | Signed in |
| `public` | Anyone, no sign-in | Signed in |

Admin stays password-only at every level. Standalone mode is unchanged.

### Tuner Daemon

- Store `ot.access` in the `settings` table and hot-apply it with no restart,
  the same way `ot.listed` works. An env override `TD_OT_ACCESS` takes
  precedence and is documented in `.env.example` and `docs/ot-integration.md`.
- **public:**
  - Let anonymous requests through the viewer gate for the read-only watch
    routes: guide, channels, now/next, stream and HLS segment routes,
    `playlist.m3u` and `epg.xml`.
  - Keep a sign-in requirement for DVR, recordings, activity, social, hidden
    recordings and anything that writes.
  - Check `playback-proof.ts`: decide whether anonymous playback skips the
    proof or uses a server-side one. Don't break signed-in proofs.
  - Rate-limit anonymous stream starts per IP.
- **private:**
  - Add a local allowlist table: viewer id, display name, status
    (pending/approved/denied), timestamps.
  - A signed-in viewer who isn't the owner, a moderator or approved gets a
    "Request access" screen, which creates a pending row.
  - Admin Settings lists pending and approved viewers with Approve, Deny and
    Remove.
  - The owner is identified from the OT session's viewer/account id, not
    `ot.owner` (that's a display name). Check what `viewer-session.ts` gets
    from OT.
- **Client:** the access selector goes in `admin/settings`. For `public`,
  phone, TV and web show the guide without forcing sign-in, with a "Sign in"
  entry for personal features. For `private`, add the request-access screen.
- **TV and mobile apps:** confirm the anonymous guide and streams work in
  `public`, and that they show a clear message in `private` before approval.

### Optimistic Tanuki

- Add `access` to the installation record. Tuner Daemon reports it on change
  through the existing installation-authenticated sync. If there's no sync
  route, add `POST /api/tuner/v1/settings` with an installation JWT, the same
  way disconnect works.
- The directory and server list show a "Public" badge, and anonymous visitors
  of a listed public server get its URL.
- No change to grants for `members`/`public`. For `private`, enforcement lives
  in Tuner Daemon; OT only displays the level.

## Part B: stale records blocking pairing (user chose "clearer error + self-serve")

- **Investigate first:** the user saw "This address is already connected to a
  different account" (`origin_in_use`), yet a pairing from the same account
  succeeded minutes later while the orphan `cc6bc29d` (owner `2e93e46f`,
  inactive) still existed. Use the auth service's pairing code and the
  `origin:` pointer history to find which step raised the error and why the
  next attempt passed. Fix the root cause rather than papering over it.
- **Error copy:** when the origin is held by another account, say so and give
  the fix: "This address is registered to another Optimistic Tanuki account.
  Sign in as that account to re-pair it, or revoke it there." Don't reveal the
  other account's identity.
- **Self-serve revoke:** the owner's OT server list gets a Revoke action
  (`manage` already supports `action: 'revoke'`; check that the UI exposes it).
- **Takeover rule:** a pairing may replace a record that is `active: false`,
  has never been activated (no grants or connections), and is older than 24h.
  Revoke the old one atomically in the same Redis eval as the new write.
  Active records are never taken over.
- **Tests:** an origin held by another account gives the clear error; an old
  never-activated record is replaced; an active record is not replaced; a
  young (<24h) inactive record is not replaced.

## Also noticed

- The server's display name on OT is `d9addc63f6cd` (the container hostname).
  Pairing should send a friendlier `client_name`, e.g. the origin's hostname
  label or an admin-set server name, with a Settings field to rename it.

## Verification

- Unit tests in both repos, the client build and `tsc`.
- End to end on production after deploy:
  - `public`: an anonymous browser plays a channel; DVR returns 401.
  - `private`: a second OT account sees Request access; after approval it
    plays.
  - `members`: today's behaviour.
