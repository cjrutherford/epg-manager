# Tuner Daemon implementation plan

**Goal** — Ship the guide redesign on every installation. Add an optional Optimistic Tanuki (OT) connection for social features and cross-server personalization while retaining one independently deployable Tuner Daemon server.

**Baseline** — epg-manager 2499dae, optimistic-tanuki 5e109daad. Planning only. The [32 product decisions](2026-12-18-guide-and-ot-social.md) govern behavior. The paired OT plan is `optimistic-tanuki/docs/plans/2026-12-18-tuner-daemon.md`. Task IDs below connect the two plans. Proposed names and wire contracts may change during O0.

## Ownership

| Concern | Tuner Daemon | Optimistic Tanuki |
| --- | --- | --- |
| Media | Express, local database, playlist ingestion, EPG, encoding, playback, DVR files and quotas | No video, playlist credentials or recording storage |
| Identity | Owner settings, installation key, verified viewer session, independent admin login | Installation directory and ownership, OAuth, consent, device approval, grants and revocation |
| Live activity | Count distinct current viewers per local channel, attest playback and publish schedule boundaries to OT | Room membership, sockets, messages, retention, reports, moderators and optional friend presence |
| Discovery and sharing | Render Social and open a destination link after sign-in | Follow graph, privacy checks, inbox, feed, link validation, notification delivery |
| Personalization | Viewer-specific local copy, durable pending edits and sync client | Canonical state, reconciliation, fan-out via cursors and per-installation authorization |

No direct server-to-server API, second daemon, local chat service or local OT deployment. Opening a shared link sends the viewer to the destination installation. Browser and native clients use OT for interactive social actions. Only the server’s outbound sync client runs with persistent background access.

## Installation states

| State | Expected behavior |
| --- | --- |
| Standalone, including upgrades | Existing local access, admin and DVR behavior. Guide available. No OT calls, Social tab, chat drawer or required OT configuration. |
| Registration pending | Owner sees progress. Preserve current access until explicit activation. Never advertise a partially configured server. |
| Connected | Require OT sign-in and consent for viewers. Enable Social, live chat and sync according to capabilities. Keep owner administration separate. |
| OT unreachable | Keep authorized local TV, channel switching and DVR until session expiry. Pause OT features, label them unavailable and queue local edits. No new OT sign-ins or silent guest fallback. |
| Viewer disconnects in OT | Stop that grant’s sync, retain its last private copy, require fresh consent to reconnect. Preserve recordings. A normal logout instead ends interactive access while authorized sync continues. |

## Delivery sequence

Start T1 immediately. In parallel, O0 defines contracts and T0 checks them. Then prove T2–T3 against O1–O2 on isolated servers. T4, T5 and T6 can proceed independently after that proof. T7 integrates live rooms. T8 gates broad activation. Keep all connected functionality disabled by default until the relevant boundaries pass.

### T0 — Optional adapter and version contract (O0, decisions 28–29)

- [ ] Add `src/services/ot/connection.ts`, `src/services/ot/client.ts`, `client/src/app/services/ot-capabilities.service.ts` and `src/services/ot/__tests__/connection.test.ts`. Pin OT's fixture snapshot and digest in `test/fixtures/ot-v1/`. Validate OT payloads without importing code from another checkout.
- [ ] Expose local capabilities in `src/server.ts`. Distinguish configured, reachable, signed in and sync authorized. Standalone startup must make zero OT requests. Test missing configuration, incompatible protocol, expired local session, partial outage and recovery.
- [ ] Use a bounded reconnect policy and idempotent replay. Never log grants, callback queries, private links or history. Keep UI capability checks separate from server authorization.

### T1 — Restore the guide independently (decisions 24–25)

- [ ] Extend `e2e/tablet-guide.spec.ts` and `e2e/fixture/seed.ts` with enough channels and airings for both axes. Reproduce the missing mobile timeline before implementation. Test portrait web and simulated MiniPlayer paths separately.
- [ ] Extract the timeline in `client/src/app/watch/watch.component.html` and `watch.guide.css` into `client/src/app/watch/guide-grid.component.{ts,html,css}`. Move DOM measurement, sticky headers and row virtualization with the grid. Remove the phone-only early returns that prevent active grid sizing in `watch.component.ts`. Keep playback and selected channel in the parent.
- [ ] Mount the grid by default in `phone-watch.component.{ts,html,css}` and in the responsive web shell. Retain quick list, search, filters, favorites and desktop keyboard navigation. Reuse `guide-resize.directive.ts`. Collapsing, resizing or scrolling must not retune. Load adjacent time windows from the existing guide API without replacing the playing channel or jumping the scroll position.
- [ ] Verify scrolling beyond 32 rows and the first time window, rotating, resizing, returning to now and switching the quick list. Check physical Android playback bounds through `client/android/app/src/mobile/java/net/christopherrutherford/tunerdaemon/MiniPlayer.java` before release. The browser stub proves layout logic only.

### T2 — Registration, consent and viewer identity (O1–O2, decisions 1–2, 9–13, 29)

- [ ] Add `src/services/ot/registration.ts` and `src/services/ot/viewer-session.ts`. Extend `src/db.ts` with versioned, idempotent migrations for installation metadata, viewer mappings, session hashes, grant references and expiry. Protect private keys and refresh material outside public file mounts. Keep existing `admin_sessions` separate. Never infer admin rights from an OT account.
- [ ] Wire optional setup in `client/src/app/admin/dashboard/dashboard.component.{ts,html}` and owner controls in `client/src/app/admin/settings/settings.component.{ts,html}`. Support proof of control, immediate listed or unlisted activation, direct links and QR codes. Stage activation until T3 passes. Do not change existing installations on upgrade.
- [ ] Add viewer routes in `src/server.ts` and `client/src/app/services/viewer-session.service.ts`. Bind OAuth state and PKCE to the requesting installation and intended local destination. Verify signed issuer, audience and subject before a local session. Restore web sessions with server-managed cookies. Keep admin credentials in `auth.interceptor.ts` away from OT and other origins. Prototype native return and OT device pairing for TV before rollout.
- [ ] Test denial, callback replay, wrong server, expired code, two accounts on a shared device, consent after revocation, and member access without an invitation. Never show a retained local copy to a different user.

### T3 — Local media authority, DVR and counts (decisions 1, 6–7, 16–17, 28)

- [ ] Write `src/services/__tests__/viewer-access.test.ts`. Inventory all paths in `src/server.ts`, including guide, M3U/XML exports, channel redirects, keepalive, static HLS playlists and segments, recording paths, range requests and DVR streaming. Apply connected-mode policy before static serving or encoder startup. Preserve standalone access. Check browser cookies and short-lived resource-bound playback tickets for native, casting and playlist clients. Block bypass through alternate filenames and forwarded links.
- [ ] Extend `src/db.ts`, `src/recorder.ts`, `src/services/recordings.ts` and `src/services/recording-storage.ts`. Add scheduler identity, selected recipient ACLs and transactional reservations for owner-configured limits. Keep legacy recordings owner-managed until assigned. Cover recurring jobs, concurrent scheduling, revoked shares and quota release on cancellation. Keep admin configuration protected.
- [ ] Add `src/services/viewer-activity.ts`. Track expiring authenticated playback leases separately from `src/services/stream.ts` encoder keepalive. Count distinct viewers per local channel across devices. Renew only during active playback, expire crashes and release on switch. Return aggregate counts to the guide without identities. Test two users sharing one encoder, duplicate tabs and loss of OT. Never fabricate a count when unavailable.

### T4 — Local personalization and outgoing sync (O3, decisions 8–11, 28, 30–32)

- [ ] Partition `client/src/app/services/storage.service.ts`, Favorites endpoints and `src/db.ts` by installation and viewer. Stop merging shared device values into signed-in accounts. Preserve legacy preferences separately. Scope hidden channels locally. Include isolation tests for logout, server switching and reset in `src/services/reset-scopes.ts`.
- [ ] Add `src/services/ot/sync.ts` and `src/services/ot/__tests__/sync.test.ts`. Commit local changes and pending operations together. Run a bounded worker inside the existing process. Resume from acknowledged OT cursors after restart. Keep installation keys, viewer handles and grant generations separate. Freeze the disconnected copy and reauthorize before resuming. Do not silently overwrite newer OT data on reconnect.
- [ ] Apply OT’s results for Favorites, reminders, history and playback. Show unresolved episode positions with server and time only when that episode opens. Dismissal preserves both. Submit the chosen resolution to OT. Verify both reconnection orders, restored canceled reminders, no duplicate alerts and no private data across viewers.

### T5 — Primary Social tab (O4, decisions 3–5, 14–16)

- [ ] Add `client/src/app/social/social.component.{ts,html,css}` and `client/src/app/services/ot-social.service.ts`. Mount Social in the connected watch shell so navigating to inbox, followed program feed or mutual Now Watching preserves playback. Provide loading, empty, unavailable, blocked and revoked states.
- [ ] Add Share to program details. Default to private and let OT check recipient eligibility. Offer followers only as an explicit alternative. Confirm every unlisted address disclosure. Preserve a safe program destination through authentication. Prove the recipient signs in to the sender’s installation and never receives an upstream URL.
- [ ] Keep presence off until explicitly enabled. Stop publishing on logout or playback end. Test mutual versus one-way follows, blocking, private recommendations and no accidental presence from chat.

### T6 — Playback proof and program boundaries (O0, O2, decisions 16–19)

- [ ] Add `src/services/ot/playback-proof.ts` and sibling `__tests__/playback-proof.test.ts`. Use T3’s local lease to issue short-lived proofs for OT bound to server, viewer, session and channel. Never accept a caller-supplied viewer identity. Send only required airing identifiers and UTC boundaries. Deduplicate transitions from guide refreshes.
- [ ] Test wrong channel, expired lease, identical local IDs on different servers and missing schedule data. Keep playback working when OT cannot accept a proof. Tuner Daemon stores no room transcript or moderator roster.

### T7 — Live channel drawer (O5, T1, T6, decisions 16–23, 26–27)

- [ ] Add `client/src/app/watch/channel-chat.component.{ts,html,css}` and `client/src/app/services/ot-room.service.ts`. Connect to OT using the interactive session and fresh playback proof. Require explicit join before publishing a roster entry. Never infer membership from tuning in.
- [ ] Keep video visible, overlay the guide and preserve membership on collapse. Route every channel change through one draft check. Cancel keeps playback, room and draft. Confirm discards the draft, leaves and switches. Empty draft switches immediately. Never auto-join the destination.
- [ ] Render OT history, program dividers, roster changes and scoped moderation actions. Test leave without stopping playback, stale membership, timeout, chat ban, report, channel switch with collapsed drawer and server isolation. Ensure outage recovery does not silently publish a new roster entry.

### T8 — Verification and rollout

Run the narrow matching check for each change. Proposed new tests live beside the code above or in `e2e/ot-social.spec.ts` and `e2e/channel-chat.spec.ts`. Build the client before Playwright because its fixture serves compiled output.

```sh
npm --prefix client run build
npx playwright test --config=playwright.config.ts --project=e2e e2e/tablet-guide.spec.ts
npm test -- --runInBand --runTestsByPath src/services/__tests__/viewer-access.test.ts
npm test -- --runInBand --runTestsByPath src/services/ot/__tests__/sync.test.ts
npx playwright test --config=playwright.config.ts --project=e2e e2e/ot-social.spec.ts e2e/channel-chat.spec.ts
```

Keep these fixture tests offline. Add a separate `playwright.ot.config.ts` and `e2e/connected/two-servers.spec.ts` against isolated real OT services and two Tuner instances with separate databases, keys and origins. Exclude connected specs from the offline project. Use synthetic media only. Exercise the following before discovery is enabled.

| Fixture | Required result |
| --- | --- |
| Standalone upgrade and fresh skipped setup | No OT dependency, existing media and admin access preserved, guide usable |
| A listed, B unlisted, same local channel ID | Only A discoverable. B available by link after consent. Counts, rooms and DVR access isolated. |
| Two mutual follows and a third unrelated member | Private inbox and presence obey audience changes. Room roster appears only after joining. |
| Viewer logs out, then disconnects through OT | Background sync survives logout, fails after revocation, and retained data stays private. |
| OT interrupted during playback | Local switching and authorized DVR continue until expiry. Social pauses. Reconnect rechecks permissions and resolves queued edits. |
| Shared live link and private recording link forwarded | Live access follows destination authentication. Recording playback requires the explicit ACL. |

Release the standalone guide separately. Enable OT in a private test deployment first, then opt-in setup after the connected run. Document configuration, credential rotation, recovery, rollback and supported native clients in `README.md` and `.env.example`. During rollback disable connected writes and listing before incompatible downgrades. Preserve local data and protection. Never turn an OT outage into guest access.

## First handoff

The first reviewable change here is T1 with the failing scroll regression and shared grid. The first OT change is O0 with versioned examples and validation. Before wider rollout resolve three integration risks experimentally: OT profile mapping across apps, consent and return on private networks, and playback authorization through native clients and casting. Record evidence for each against the relevant build.
