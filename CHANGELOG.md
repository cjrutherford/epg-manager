# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## 0.9.2

### Fixed

- Watch opens with the mobile channel list on the web. Search by station, number or program, filter by category, or switch to Favorites. Drag the divider to resize the picture in landscape.
- Playback controls now sit together under the video. Choose **Channels** to hide or restore the list, or open **Guide** for the full timeline.
- The admin sidebar uses the player branding and the dashboard shows channel, listing and server totals first.

## 0.9.1

### Fixed

- On Android tablets in landscape, tap **Guide** to hide or restore the channel list. Drag its divider to resize the video. The guide shows the current program and airtime when listings are available.
- On the web, tap the layout button to choose **Side-by-Side**. Dragging the guide resizes the video without switching layouts. The app checks for a new version of the page on reload.
- **Record now** captures the rest of an airing already in progress. Completed programs no longer appear in the recording picker. Series rules also include shows already underway.

## 0.9.0

### Added

- In Watch and the DVR scheduler, select a guide listing and choose **Record entire series**. Record on this channel only or across all enabled channels. The server books future airings with the same title, including reruns, as listings arrive.
- Series rules show their channel scope and scheduled count. Stopping a rule preserves separate bookings and airings covered by another rule.

### Fixed

- Live playback on the web, Android mobile and Android TV retries interrupted streams with increasing delays. Players allow more time for buffering and a cold channel start.
- The server can restart a frozen or stopped encoder when a player refreshes the playlist. Direct MPEG-TS feeds no longer receive an incompatible HLS option.

## 0.8.0

### Added

- Android TV now has a native guide with directional navigation, playback controls and a server picker.
- Android phones support picture-in-picture playback and a redesigned player.
- The admin dashboard includes stream analysis, guide coverage and custom theme colors.
- XMLTV sources support reviewed station mappings and independent refresh intervals.

### Fixed

- Playlist imports stage changes before replacing the previous lineup and preserve channel settings on refresh.
- Matching distinguishes station feeds, recognizes MS NOW and leaves ambiguous name matches for review.
- Guide imports handle overlapping schedules and duplicate program slots. The player can recover from stalled HLS playlists.

### Upgrading

- For Android, select the **mobile** or **tv** release APK that matches your installed app. Debug APKs use a different signing key.
- Back up the data directory before updating the server. Existing source selections and manual matches stay in the database.

## [0.4.1](https://github.com/cjrutherford/epg-manager/compare/v0.4.0...v0.4.1) (2026-10-27)


### Bug Fixes

* **ci:** bump node-version to 22 for capacitor cli compatibility and enable android job on pull requests ([#6](https://github.com/cjrutherford/epg-manager/issues/6)) ([48f9f2b](https://github.com/cjrutherford/epg-manager/commit/48f9f2ba0f35f4fd307ab79e90da2429606948a3))

## [0.4.0](https://github.com/cjrutherford/epg-manager/compare/v0.3.1...v0.4.0) (2026-10-27)


### Features

* add in-app update notifications, release workflows, and compose image pinning ([e13241e](https://github.com/cjrutherford/epg-manager/commit/e13241e7e5b34bc736500d2fbdaeca73aa9466ca))
* **xml & ci:** improve xmltv compliance, gzip support, and android apk packaging in github actions ([a8a5ac9](https://github.com/cjrutherford/epg-manager/commit/a8a5ac9600eaa75efbab31529a89a8d67b4dd0e6))


### Bug Fixes

* **api:** correct xmltv timestamp formatting in channel programs and guide queries ([32da3ae](https://github.com/cjrutherford/epg-manager/commit/32da3aeab912d5e76dd765794c182ce8aa730faa))
* **ci:** pin ubuntu-24.04 runner image for playwright and e2e test compatibility ([2f3575c](https://github.com/cjrutherford/epg-manager/commit/2f3575c020fd04f1341ab0eff5ab96c0faba46e9))
* **ci:** resolve e2e fixture race condition, retry delays, and edge build platform ([80fce31](https://github.com/cjrutherford/epg-manager/commit/80fce31d31a3ea08b5fccd616e78b388d5c00511))
* **ci:** specify packages for android setup to prevent obsolete tools package lookup failure ([9785218](https://github.com/cjrutherford/epg-manager/commit/97852184297be75ca3ebf356367144a169310e70))
* **e2e:** decouple reset project order and eliminate job-queue dashboard race ([79e1ec3](https://github.com/cjrutherford/epg-manager/commit/79e1ec3e142a83f1c1d0651241d4ad2008541d45))
* **e2e:** fix dvr manual schedule timing, watch overlay controls, and job queue dashboard race ([dae3cdc](https://github.com/cjrutherford/epg-manager/commit/dae3cdc7e762e9f33c33ea84d609afad4b5664ab))
* proxy and serve playlist and epg files from advertised and legacy paths ([ea29333](https://github.com/cjrutherford/epg-manager/commit/ea293337261dd08065ccb18bee40e6a8027edb0f))
* sync disabled channels between settings and list ([827b485](https://github.com/cjrutherford/epg-manager/commit/827b485c818f291881f7f45af4fc593d785d6408))

## [0.2.0] - 2026-07-31

### Added
- **DVR System Overhaul**:
  - Persistent Series Pass Rules (`dvr_series_rules`) engine auto-scheduling upcoming episodes across EPG updates.
  - Boot partial file recovery (`cleanupStaleRecordings()`) merging `.part` files into playable MP4 media on server restarts.
  - Dynamic stream URL resolution at recording start time to prevent stale stream failures.
  - Strict channel status validation (`enabled !== 0`) across client schedule modals and backend `POST /api/dvr`.
  - In-browser playback streaming endpoint (`GET /api/dvr/stream/:filename`) and HTML5 video modal for completed server recordings.
  - Channel text search filter in DVR schedule modal for large playlists (1,000+ channels).

- **Bulletproof Live Streaming & Keepalive Engine**:
  - Increased `StreamManager` inactive stream cleanup timeout from 60s to 5 minutes (`300000ms`).
  - Added `/api/stream/keepalive/:id` endpoint and client-side 10s heartbeat ping interval in `WatchComponent`.
  - HLS.js live streaming configuration (`liveSyncDurationCount`, `liveDurationInfinity`) and watchdog stall recovery for continuous live playback.

- **Watch TV Interface & UI Polish**:
  - High-performance virtualized EPG grid supporting 1,000+ channels with sub-millisecond scrolling.
  - Unified lower-third OSD deck with live program progress bar, episode numbers, and category accents.
  - Hover-driven "Guide Layout" popout menu in lower third deck with Overlay, Side-by-Side, and Guide-Only options.
  - Custom mascot branding for app headers and fallback channel logos.
  - Expanded 5-theme color engine (Noir, Neon Cyberpunk, Arctic Ice, Sunset Gold, Emerald Synth).

- **Reliability Infrastructure & Background Pipeline**:
  - Smart Axios HTTP retry engine with exponential backoff and random jitter for HTTP `429` rate limits and network drops.
  - Persistent SQLite `sync_jobs` queue tracking job status, progress snapshots, and boot recovery.
  - Channel grab failure count decay over 24-hour windows.

---

## [0.1.0] - 2026-01-09

### Added
- Multi-source EPG processing with streaming XML parser for memory-efficient handling
- Intelligent channel matching from IPTV-ORG metadata
- Custom EPG grabbing from IPTV-ORG site scrapers with fallback support
- TVMaze metadata enrichment (genres, ratings, 7-day cache)
- Auto-disable channels with consistent grab failures (5 consecutive failures)
- Channel numbering starting at 700
- Web UI for configuration and channel management
- Scheduled automation (daily at 2 AM)
- Docker support with multi-stage build
