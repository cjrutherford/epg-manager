# Google Play listing drafts

## Phone and tablet

**Tuner Daemon**

Browse your server’s live guide, save favorite channels and watch recordings.

Connect to a Tuner Daemon server you have permission to use. Scroll through the
program guide to see what’s on now and what’s coming up, or switch to the quick
channel list. Search for a show, mark your favorite channels and keep watching
while you browse. Rotate your device to browse alongside the player.

Watch saved recordings where your server supports DVR. Account and social
features depend on the connected server. Channels, listings and recordings
come from your server. The app includes no channels or subscriptions.

## Android TV

**Tuner Daemon TV**

Explore live TV and recordings from your Tuner Daemon server with your remote.

Enter the HTTPS address of your Tuner Daemon server. Use your remote to
browse listings, change channels by number, open favorites and play recordings.
Switch between saved servers from the TV menu.

Requires access to a compatible server. Channels, guide information and DVR
availability depend on your server. The app includes no channels or subscriptions.

## Store assets and review access

[Phone first launch](media/play/phone-first-launch.png) was captured on the Android emulator. Use it as a review reference.

- Capture actual signed builds with a controlled, reachable demo server. Use
  only owned or licensed artwork and video. Hide private hosts, tokens, QR
  codes, account information, chat identities and personal viewing history.
- Phone shots should show the guide, quick list and landscape player. Capture
  a tablet layout separately. TV shots should show the remote focus state in
  the guide and the recording list in landscape.
- Prepare a 512 × 512 store icon, 1024 × 500 feature graphic and the required
  TV listing assets. The Android launcher banner in the app is a separate
  resource. Check [Google's asset specifications](https://support.google.com/googleplay/android-developer/answer/1078870).
- In Play Console provide an always-available reviewer server URL and steps
  for playing a test channel. Include test credentials only in App access
  if needed. Do not give reviewers administrative access to production.

## Privacy and Data safety review

Complete this inventory for both packages before making declarations. Verify
the actual production services, logs, SDKs, retention periods and controller
contact. This worksheet is not a published privacy policy.

| Flow | What to verify |
| --- | --- |
| Local preferences | Server URLs, favorites, last channel, playback preferences, device backup and removal when app data is cleared |
| Server traffic | Network address, requested streams, activity heartbeats, DVR commands, guide and media requests, server logs and deletion controls |
| Mobile web content | External artwork, stream hosts and Google Cast sender script requests, including third-party SDK data handling |
| Optional OT features | Account identifiers, consent, server access, synced viewing data, recommendations, chat, moderation evidence and retention after disconnect |
| Transport | TV uses HTTPS for server entry. Mobile accepts HTTP addresses. Do not assert universal encryption without verifying every data flow. |

Identify the developer and contact method, data uses and recipients, retention,
deletion and account controls. Publish a public privacy policy and make it
accessible in each app. Review content ratings, target audience, ads, data
safety, account deletion where applicable and moderation for user-generated
content before submission. See [Google Play user data policy](https://support.google.com/googleplay/android-developer/answer/10144311).
