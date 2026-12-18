# Tuner Daemon guide and Optimistic Tanuki social integration

Planning draft, 18 December 2026. The 32 decisions below define the intended experience. The delivery sequence and technical approach are proposals. No runtime changes are included.

See the [implementation sequence and cross-repository dependencies](2026-12-18-tuner-implementation.md). The paired OT plan is `optimistic-tanuki/docs/plans/2026-12-18-tuner-daemon.md`.

## Live TV and chat on phones and tablets

- **24.** Open Live TV on a scrollable grid with live counts beside each channel. Scroll vertically through channels and horizontally through time. Offer a quick channel list toggle.
- **25.** Pin a collapsible player above the portrait guide. Use a resizable side-by-side layout in landscape and on wide tablets.
- **26.** Open channel chat in a drawer over the guide, keeping video visible. Collapse to browse while remaining in the room.
- **27.** Tapping a live program on another channel switches immediately and leaves the old room unless there is an unsent message. In that case offer **Stay** and **Discard draft and switch**. Staying preserves the draft, playback and membership. Switching never sends the draft or joins the next room automatically.

## Server discovery, consent and private data

- **29.** OT participation is optional. Existing standalone installations stay standalone on upgrade. Offer registration during new setup and in server settings so owners can skip it and opt in later.
- **1, 2, 12.** Any OT member who proves control of a server may immediately list it in the members-only directory or keep it unlisted and distribute links or QR codes. Any signed-in OT member can watch on a participating server after consent. Listing is independent of access. Keep administration separate.
- **8, 9, 10, 11, 13.** Before first access or reconnection after revocation, require confirmation of the server name, owner, shared data, background access and retention. Each authorized server can retrieve account-wide favorites, reminders, watch history and playback progress. These are private from other viewers but accessible to authorized server operators. Signing out ends the viewing session. Sync continues until the viewer disconnects that server in OT settings. Revoke future access and keep the last local copy for reconnection. Preserve recordings and OT data.
- **6, 7.** Any signed-in member can schedule recordings within owner-defined storage and recording limits. Only the scheduler and explicitly selected OT members can play a recording. Check access on media requests as well as library listings.

- **30.** If two servers save different positions for the same episode while sync is paused, preserve both on reconnection. Ask the viewer which position to resume from when they next open that episode. Sync their choice across servers.

- **31.** For conflicting Favorites edits to the same channel, apply the viewer’s most recent change across servers regardless of reconnection order.

- **32.** For conflicting edits to the same program reminder, apply the viewer’s most recent change regardless of reconnection order. A later alert-time edit restores a canceled reminder. A later cancellation removes the edited reminder.

## Social as a core feature

- **3, 4, 16.** Reuse existing OT follows automatically. Give Social a private inbox, a program feed from followed accounts and a Now Watching section. Viewing presence is off by default and visible only to mutual follows who are entitled to see it. Recheck relationships and blocks when access changes.
- **5, 14, 15.** Default Share to private recommendations for any recipient whose OT privacy settings allow the sender. Also offer a follower post. Include a direct program link on the sender’s server. Warn and require confirmation before exposing an unlisted address. Links still require sign-in and server consent. Never embed upstream credentials or a playback token.

## Live rooms and moderation

- **16, 17, 21.** Show aggregate counts for current viewers of each channel on that server. OT hosts the room and history for each server/channel pair. Only active viewers may join. Joining explicitly places the OT name in the roster before posting. Leaving removes it without stopping playback. Keep this separate from Now Watching.
- **18, 19.** On joining, show messages since the current program started, or the last 15 minutes without guide data. Insert a divider at transitions. Keep existing participants connected with their prior scrollback. Enforce the new arrival cutoff on the gateway, including history pagination.
- **20.** Owners and their appointed OT moderators can remove messages, time out participants and issue server chat bans. Offer escalation to OT for abuse reports.
- **22, 23.** Delete messages seven days after program end, or seven days after each message was sent if no end is known. The moderation retention window does not expand viewer scrollback. Handle report evidence separately.

## Temporary OT outages

- **28.** On participating servers, already signed-in viewers keep Live TV, channel switching and previously authorized DVR access until their local session expires. Pause OT social features and synchronization during the outage. A persistent sync grant cannot extend a viewing session.

## Proposed delivery and acceptance checks

1. **Restore the guide and reserve space for chat and counts.** Reuse the web timeline in the Android mobile path, which currently renders a list and skips grid virtualization. Use the existing guide time-window API. Test touch scrolling on both axes, changing time windows, rotation, native video bounds and the quick list on phones and tablets. Treat native Android TV separately.
2. **Prove OT integration before building dependent screens.** Use meTumbl’s authorization code flow with PKCE and verified issuer and subject for sign-in. Register a dedicated client. Prototype server ownership verification, exact callback registration, mobile return and television pairing. Verify how OT resolves existing follows across app-specific profiles. Test two servers with different owners and one viewer.
3. **Separate viewer sessions, social actions and durable server access.** OT should issue a revocable grant per viewer and server limited to the four sync categories. A signed-out server must not act socially as the viewer. Prove logout, revocation during sync, offline reconnection, retained copies and cross-user isolation. Define conflict handling and portable program matching before migrating shared favorites or local history.
4. **Ship the social experience with live viewing.** Connect the inbox, feed, presence and sharing to OT. Count distinct active viewers using expiring playback sessions instead of shared stream keepalives. Use short-lived proof of current playback to authorize OT room access. Test simultaneous viewers, duplicate tabs, stale sessions, identical channel IDs on different servers, roster privacy, moderation, history cutoffs and deletion. Verify draft cancellation and confirmation with the drawer open and collapsed.
5. **Enforce media and recording permissions.** Before enabling participation, cover live routes, playlists, segments, casting, recording files and scheduling limits. Verify that forwarded private links fail for unauthorized viewers and concurrent schedules cannot exceed quotas. Preserve existing standalone installations during rollout.

6. **Exercise an OT outage.** Disconnect OT during playback. Verify channel switching and authorized DVR playback still work, private recordings remain restricted, and chat and sync pause. Check that local session expiry ends playback and blocks further requests. On recovery, recheck grants before resuming sync and require sign-in for expired viewing sessions.

7. **Verify optional registration.** Upgrade an existing standalone server and complete a fresh setup with registration skipped. Confirm both can play TV without OT and neither appears in the directory. Register later through server settings and verify that the owner's discovery choice takes effect without losing existing channels or recordings.

8. **Resolve conflicting playback positions.** Save different positions on two servers while disconnected. Reconnect in either order and verify no prompt appears until the viewer opens that episode. Show each position with its server name and viewing time. Verify that dismissing preserves both options and selecting either resumes there without prompting again for the same conflict.

9. **Verify Favorites convergence.** While sync is paused, add a favorite on one server and remove it later on another. Reconnect in both orders and verify the channel stays removed everywhere. Repeat with the addition as the later edit and verify the channel stays favorited.

10. **Verify reminder conflicts.** Pause sync before a future broadcast. Cancel the reminder on one server and later change its alert time on another. Reconnect in both orders and verify one active reminder at the edited time with no stale alert. Reverse the edit sequence and verify the reminder stays canceled everywhere and no alert fires.

## Integration boundaries to verify

The local meTumbl implementation verifies identity and discards the OT token. The inspected OT gateway requires a verified application session for social operations. Its existing app-token exchange itself requires authentication. Neither persistent sync nor room admission should be assumed to work from an identity token alone. Confirm the necessary OT changes against a running stack before committing to implementation scope.

For Favorites and reminders, preserve the original edit time for additions, changes and deletions. Verify how the sync service handles clock skew and equal timestamps so replaying the same edits in a different order gives the same result.
