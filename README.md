# Tuner Daemon

A self-hosted, high-performance IPTV Playlist & EPG Management System featuring an automated DVR recording engine, live HLS stream proxying, intelligent channel matching, TVMaze metadata enrichment, and a modern Angular TV Watch client interface.

![Tuner Daemon Demo](demo-assets/epg-manager-demo.webp)

_Full workflow: Configure playlist & EPG sources → Real-time pipeline processing → Interactive channel mapping & overrides → High-performance TV Watch interface & DVR Manager_

---

## Key Features

### 📺 Live TV & Watch Interface
- **Appearance** opens from Theme in Admin, the palette button in Watch, or Settings on mobile. Pick one of eight presets for immediate use, or choose light or dark mode and edit both custom colors with swatches, the system picker, or six-digit hex values. Save palette keeps the pair on this device. Cancel or Escape restores your previous selection. The app adjusts rendered shades for legibility while retaining the original hex values.
- **High-Performance Virtualized EPG**: Sub-millisecond virtualized guide grid supporting 1,000+ channels and week-long EPG schedules without DOM lag.
- **Bulletproof HLS Streaming Engine**: Features a 5-minute stream keepalive engine, automated client heartbeat pings, HLS.js live sync, and watchdog stall auto-jump recovery.
- **Unified Lower-Third OSD Deck**: Cinematic bottom deck with live progress bar, episode metadata, category accents, and mascot branding.
- **Multiple Layout Modes**: Seamlessly toggle between Overlay, Side-by-Side, and Guide-Only popout views.

### 📹 DVR Recording System
- **FFmpeg Server-Side Recording Engine**: Record live streams to `.mp4` files with automatic multi-segment concatenating and error recovery.
- **Persistent Series Pass Rules**: Create `Series Rules` (`dvr_series_rules`) to automatically schedule upcoming episodes as new EPG data arrives.
- **Partial File Recovery**: Rebooting or interrupting the server automatically stitches existing `.part` files into playable partial video files rather than failing with 0 bytes.
- **Dynamic Stream URL Resolution**: Captures resolve live stream URLs from the database at execution time, preventing failures due to rotated token URLs.
- **Enabled Channel Protection**: Strict validation prevents scheduling recordings on disabled (`enabled = 0`) or hidden channels.
- **In-Browser Video Playback**: Stream and play completed server recordings directly inside the web browser or download them for offline viewing.
- **Browser Local Recordings**: Optional client-side Web Worker + IndexedDB recording for browser-only captures.

### ⚙️ EPG Processing & Playlist Management
- **Multi-Source EPG Processing**: Ingest guide data from IPTV-ORG site scrapers and global providers with priority ranking and automatic fallback.
- **Intelligent Channel Matching**: Combines exact TVG IDs, normalized string heuristics, fuzzy name matching, and manual XMLTV overrides.
- **TVMaze & TMDb Metadata Enrichment**: Real-time enrichment adding genres, ratings, episode numbers, descriptions, and high-resolution posters (cached for 7 days, no API key required!).
- **Guide health** tracks failures separately from playback. Guide failures and server restarts preserve channel switches. Previously auto-disabled channels remain available for manual restoration.
- **Stream analyzer** opens from Dashboard or Guide & matching. Scan enabled channels, filter by name, number, group or result, and retest one stream. Four concurrent checks sample public HTTP(S) media with a 12-second limit per channel. HLS checks follow a variant to a segment. Retesting an unchanged live playlist after at least four target durations (minimum 30 seconds) flags a possible stall. A working sample confirms media bytes arrived, without proving decoding or sustained playback. Missing resources, access restrictions and inconclusive checks appear separately. Private networks are skipped. Results stay in server memory until restart. Scanning never changes channel settings.
- **Persistent Background Jobs**: Background sync jobs (`sync_jobs`) log step progress via Server-Sent Events (SSE) and persist across server reboots.

---

### Guide recovery

In **Diagnostics → Channel matching**, review ambiguous candidates and use **Rematch** to pin the right guide. **Clear** removes the link until the next match pass. **Guide gaps** shows matched channels with missing listings or a failed refresh. Use **Retry guide** to refresh one ID, or **Check sources** when no enabled scraper covers it.

A routine sync skips a scraper when its last successful grab is less than six hours old and listings run continuously through the requested UTC days. Manual grabs bypass that check. Missing or partial days fall back to another provider, then alternate feeds on the same site, up to three distinct mappings per ID. **Fetch guide data** refreshes direct XMLTV feeds and scrapers and publishes the updated files. A failed refresh preserves existing slots. A channel failure counts once after all attempts, even if more than one provider failed.

To refresh a reviewed subset of a provider, import an M3U source descriptor with `fetch.includeChannels` set to a list such as `["id:WXYZ.us@HD", "name:Local Arts (720p)"]`. Use an exact TVG ID when present. For rows without an ID, use the full display name including quality and region tags. Preview and import take the first occurrence of each selected identity. A full sync refreshes local IPTV-org files such as `/files/iptv-org-playlists/raw/us_samsung.m3u` before reading the selection. Stream URL changes carry through automatically. Review renamed channels, changed IDs, and new additions separately. Omit the field to import the full feed.

For direct XMLTV feeds, set `fetch.refresh` to the provider's update interval (for example `"2h"` for short schedules). Every 15 minutes the server checks for due feeds and queues a guide refresh alongside other sync jobs. A full sync still imports the catalogue and matches new stations. Run one after adding or changing a mapping.

To select specific XMLTV stations, set `fetch.channelMap` to an object such as `{"KAAL-DT.us_locals1":"ABC.us@KAAL"}`. The key is the XMLTV channel ID and the value is the exact lineup row ID. A mapped source streams its XML and retains only selected stations. Set `fetch.maxBytes` large enough for the **uncompressed** guide. Check the provider, affiliate, language and time zone before pairing stations. Assign each lineup row to one guide source. The published guide and playlist use matching `lineup:` IDs for these entries. Manual overrides still take precedence.

Matching uses the playlist ID, the `tvg-name` alias and the displayed name. Conflicting station, market or regional feed identifiers go to review. The M3U export includes only matched channels. Review **Unmatched** after updating if a previously linked stream disappears.

For a broken upstream URL, add an optional `stream-overrides.json` in the
database directory. Key each entry by playlist channel ID. The override
applies to playback, DVR and M3U export only while the original URL matches
`replaces` exactly. Omit optional headers unless the source requires them.
Exported URLs and headers are visible to playlist readers, so keep secrets
out of this file.

```json
{
  "example.us": {
    "replaces": "https://example.org/old.m3u8",
    "url": "https://example.org/live.m3u8",
    "referrer": "https://example.org/",
    "userAgent": "ExamplePlayer"
  }
}
```


Run `npm run build && node scripts/benchmark-matching.mjs` to time matching on an isolated copy of local catalogue metadata. An optional database path overrides the default `data/local.db`. The benchmark excludes manual overrides, network calls and stream URLs.

Run `npm run bench:first-sync -- synthetic` for local XMLTV or `npm run bench:first-sync -- scraper` for cold and warm scraper runs. Both use temporary databases and skip IPTV-org downloads. Set `SKIP_IPTV_ORG_UPDATE=1` only when using a preloaded catalogue or direct feeds.

## Quick Start

### Using Docker (Recommended) – pinned GHCR image

```bash
# Pull the pinned stable image (no local build)
curl -O https://raw.githubusercontent.com/cjrutherford/epg-manager/main/docker-compose.yml
curl -O https://raw.githubusercontent.com/cjrutherford/epg-manager/main/.env.example
cp .env.example .env  # set TAG and ADMIN_PASSWORD

# TAG is pinned in docker-compose.yml (e.g. 0.10.0). Upgrade with:
TAG=0.10.0 docker compose pull && TAG=0.10.0 docker compose up -d

# Or float latest within a major:
docker pull ghcr.io/cjrutherford/epg-manager:0
```

Dev / edge (also by branch & commit):

```bash
docker pull ghcr.io/cjrutherford/epg-manager:edge
docker pull ghcr.io/cjrutherford/epg-manager:branch-main
docker pull ghcr.io/cjrutherford/epg-manager:sha-827b485
# local build (contributors)
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build -d
```

In-app: Dashboard → Version checks `/api/version` vs latest GitHub release; if `ENABLE_IN_APP_UPGRADE=1` and `/var/run/docker.sock` is mounted, one-click pull is offered, otherwise a copy-paste pinned command is shown.

### Manual Setup

```bash
# Install dependencies
npm install

# Build both client and server
npm run build --prefix client
npm run build

# Start production server
npm start
```

---

## Configuration & Usage

1. Open `http://localhost:3000` in your browser.
2. Log in using the default admin password: `admin`.
3. Configure your M3U playlist source or select from pre-configured IPTV-ORG sources.
4. Set preferred language, priority order, and EPG duration.
5. Click **Start Full Sync** to ingest channels and guide data.

---

## API Reference

The table below is generated from `src/server.ts` by
`npx ts-node scripts/generate-api-docs.ts`, and a unit test fails if the two
disagree. Do not edit it by hand — it drifted badly when it was maintained that
way, listing an endpoint that never existed and omitting most of the ones that
did.

<!-- BEGIN API TABLE -->
| Endpoint | Method | Auth | Description |
| --- | --- | --- | --- |
| `/api/auth` | POST | No | — |
| `/api/auth/logout` | POST | No | — |
| `/api/auth/status` | GET | No | — |
| `/api/categories` | GET | No | Get distinct channel categories with counts |
| `/api/channel/:id/programs` | GET | No | Full schedule for one channel (next 24h) |
| `/api/channel/:id/stream` | GET | No | Redirect to the channel's stream URL |
| `/api/channels` | GET | Yes | Get all channels (lightweight list for admin UI) |
| `/api/channels-with-programs` | GET | Yes | with-programs - Returns channels with current/next program info |
| `/api/channels/:id` | PUT | Yes | Update a channel's settings |
| `/api/channels/auto-disabled` | GET | Yes | — |
| `/api/channels/favorites` | GET | No | Get all favorite channel IDs |
| `/api/channels/favorites` | POST | No | Add channel to favorites |
| `/api/channels/favorites/:id` | DELETE | No | Remove channel from favorites |
| `/api/channels/hidden` | GET | No | Get all hidden channel IDs |
| `/api/channels/hidden` | POST | No | Hide a channel |
| `/api/channels/hidden/:id` | DELETE | No | Unhide a channel |
| `/api/channels/re-enable` | POST | Yes | enable - Re-enable auto-disabled channels |
| `/api/channels/toggle` | POST | Yes | Enable/Disable channels (supports bulk) |
| `/api/config` | GET | Yes | — |
| `/api/config` | POST | Yes | Both paths, one handler — no chance of them drifting apart again. |
| `/api/dvr` | GET | Yes | — |
| `/api/dvr` | POST | Yes | — |
| `/api/dvr/:id` | DELETE | Yes | — |
| `/api/dvr/:id/retry` | POST | Yes | Put a failed or missed recording back on the schedule. Only meaningful while the window is still open, which the classifier decides rather than the caller. |
| `/api/dvr/series-rules` | GET | Yes | ── Series Rules API ── |
| `/api/dvr/series-rules/:id` | DELETE | Yes | — |
| `/api/dvr/series-rules/run` | POST | Yes | — |
| `/api/dvr/settings` | POST | Yes | Retention and padding. These were read by the recorder from the moment retention landed but there was nowhere to set them; the defaults were the only reachable values. |
| `/api/dvr/stop/:id` | POST | Yes | — |
| `/api/dvr/storage` | GET | Yes | Volume usage, plus the share taken by recordings |
| `/api/dvr/stream/:filename` | GET | No | browser playback |
| `/api/epg-files` | GET | Yes | — |
| `/api/epg-sources` | GET | Yes | — |
| `/api/epg-sources/:key/toggle` | POST | Yes | — |
| `/api/epg-sources/sync` | POST | Yes | — |
| `/api/grab` | POST | Yes | — |
| `/api/grab-logs` | GET | Yes | — |
| `/api/grab/retry` | POST | Yes | — |
| `/api/grab/sources` | GET | Yes | — |
| `/api/guide` | GET | No | EPG guide grid data for the streaming UI |
| `/api/has-data` | GET | No | data - Lightweight check: does the system have any channel/EPG data? No auth required so the dashboard can show the empty-state prompt before login. |
| `/api/health` | GET | No | Health check endpoint |
| `/api/iptv-org/playlists` | GET | Yes | org/playlists - List local iptv-org playlists |
| `/api/iptv-org/update-playlists` | POST | Yes | org/update-playlists - Force update iptv-org playlists |
| `/api/job-status` | GET | No | — |
| `/api/jobs` | POST | Yes | Ask for any background job by name, through the one door |
| `/api/jobs/queued/:id` | DELETE | Yes | Drop one job that has not started yet |
| `/api/mapping` | GET | Yes | Get all current channels and their match status |
| `/api/match/analysis` | GET | Yes | — |
| `/api/metadata/clear-cache` | POST | Yes | cache - Clear metadata cache |
| `/api/metadata/config` | GET | Yes | — |
| `/api/metadata/config` | POST | Yes | Save metadata configuration (no API key needed) |
| `/api/metadata/enrich` | POST | Yes | Manually trigger metadata enrichment |
| `/api/metadata/override` | POST | Yes | Save a metadata override |
| `/api/metadata/refresh-data` | POST | Yes | data - Force refresh IMDb datasets |
| `/api/metadata/search-tvmaze` | POST | Yes | tvmaze - Search for shows |
| `/api/metadata/stats` | GET | Yes | Get metadata enrichment statistics |
| `/api/override` | POST | Yes | Save a manual override |
| `/api/playlists` | DELETE | Yes | Remove a playlist URL |
| `/api/playlists` | GET | Yes | List all configured playlist URLs with channel counts |
| `/api/playlists` | POST | Yes | Add a new playlist URL and import channels |
| `/api/progress` | GET | No | — |
| `/api/rebuild-files` | POST | Yes | — |
| `/api/recordings` | GET | Yes | List all recordings |
| `/api/recordings/:filename` | DELETE | Yes | Delete a recording |
| `/api/recordings/active` | GET | Yes | Get currently active/upcoming recordings |
| `/api/recordings/system` | GET | No | Public read-only DVR listing for the watch UI |
| `/api/reset` | POST | Yes | Clear a declared scope, in place |
| `/api/reset/preview` | GET | Yes | What would this scope destroy? |
| `/api/search-epg` | GET | Yes | epg - Search available EPG channels |
| `/api/select-epg` | POST | Yes | — |
| `/api/settings` | GET | Yes | Kept as an alias of /api/config. It returned a different shape of the same table, which is how the two ever came to disagree. |
| `/api/settings` | POST | Yes | — |
| `/api/sources` | GET | Yes | — |
| `/api/sources` | POST | Yes | — |
| `/api/sources/:key` | DELETE | Yes | — |
| `/api/sources/:key/priority` | POST | Yes | — |
| `/api/sources/:key/toggle` | POST | Yes | — |
| `/api/sources/catalog` | GET | Yes | Built-in sources the UI can offer to add |
| `/api/sources/export` | GET | Yes | — |
| `/api/sources/import` | POST | Yes | — |
| `/api/sources/probe` | POST | Yes | — |
| `/api/stats` | GET | No | Comprehensive statistics |
| `/api/stream/keepalive/:id` | GET | No | — |
| `/api/streams/analysis` | DELETE | Yes | Cancel the running scan and keep completed results |
| `/api/streams/analysis` | GET | Yes | memory results and progress for enabled stream checks |
| `/api/streams/analysis` | POST | Yes | Check enabled channels or a supplied list of enabled channel IDs |
| `/api/sync` | POST | Yes | Clean alias for full pipeline trigger |
| `/api/sync-playlist` | POST | Yes | — |
| `/api/sync/cancel` | POST | Yes | Cancel any running sync process |
| `/api/update/apply` | POST | Yes | one-click pull when docker.sock is mounted and ENABLE_IN_APP_UPGRADE=1 |
| `/api/update/check` | GET | No | compare pinned version vs latest GitHub release (for in-app upgrade banner) |
| `/api/version` | GET | No | pinned version + build metadata for in-app upgrade checks |
<!-- END API TABLE -->

### Generated Export Files

| Endpoint | Method | Description |
| :--- | :---: | :--- |
| `/playlist.m3u` | GET | Download processed, re-numbered M3U playlist |
| `/epg.xml` | GET | Download merged XMLTV EPG guide with TVMaze metadata |
| `/epg.xml.gz` | GET | Download gzipped XMLTV EPG guide (also served via `/guide.xml.gz`) |
| `/files/streams/*` | GET | HLS segments for an active live stream |
| `/files/recordings/*` | GET | Completed DVR recording files |
| `/files/iptv-org-playlists/*` | GET | Cached iptv-org playlists (admin only) |

---

## Releases

Versions are set in one place and propagated. `package.json`, `client/package.json`,
`client/android/app/build.gradle`, the iOS Xcode project, the tvOS XcodeGen
project, `docker-compose.yml` (pinned `TAG`) and `.env.example` used to
disagree — `0.1.0` vs `0.0.0` vs `1.0` — which makes a bug report impossible to place.

```bash
npm run version:set minor     # or patch, major, or an exact 1.4.0
npm run version:check v1.4.0  # verify every file agrees, without writing
```

Cutting a release (fully automatic):

1. Merge to `main` with conventional commits (`feat:`, `fix:`, `BREAKING CHANGE:`). On push to `main`, **Release Please** (`release-please.yml`) opens/updates a `chore: release X.Y.Z` PR that bumps all version files. Merging that PR creates tag `vX.Y.Z`.
2. The tag starts the **Release** workflow, which:
   - refuses to continue unless the tag matches every version in the repository
   - runs the unit and end-to-end suites
   - builds and pushes a pinned image to **GHCR** (`ghcr.io/cjrutherford/epg-manager:X.Y.Z`, `X.Y`, `X`, `latest` if stable), and to **Docker Hub** as `docker.io/<namespace>/epg-manager` when `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` are configured
   - builds the `mobile` and `tv` Android installers
   - publishes a GitHub Release with the installers and pinned `docker-compose.yml` + `.env.example`
   - (Apple packages are built by `apple.yml`; signing is documented in
     [`docs/apple-platforms.md`](docs/apple-platforms.md))

Dev branches push `edge`, `branch-<name>`, `branch-<name>-<sha>` and `sha-<short>` via `edge.yml` on every non-`main` push.

GHCR uses the workflow's own `GITHUB_TOKEN`, so it needs no setup. To publish
releases to Docker Hub as well, add the repository secrets `DOCKERHUB_USERNAME`
and `DOCKERHUB_TOKEN` (a Docker Hub access token with read/write permission).
Without them the release publishes to GHCR only.

Android builds are debug-signed by default, which installs by side-load without
anyone holding a release keystore. Set `ANDROID_KEYSTORE_BASE64`,
`ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD` to
produce signed release builds instead.

To build the installers locally:

```bash
npm run build:apk    # uses JAVA_HOME, or the JDK vendored under client/
```

### Android playback

On Android phones, tap **Mini player** below the video to keep watching
while using other apps. On Android 12 and later, going Home while the
player is visible and playing also requests picture-in-picture. Android must
allow picture-in-picture for Tuner Daemon. Pause first to leave without a
floating window. Tap the video for fullscreen and press Back to return.

Live channels and server recordings use Media3. Recordings saved in the
WebView’s local storage use its inline playback controls. Search by channel
number, name or program. Tap the current title to see the schedule.

Android TV uses native views and Media3. Press OK for the guide, Up or Down
to browse, OK to tune and Right for favorites and program details. Back returns
one level. Enter a channel number and press OK to tune directly.

From live TV or the guide, press **Left → OK** for the server picker. The
default is `https://teevee.christopherrutherford.net`. Choose a saved server or
add a host. The TV checks its HTTPS health endpoint before switching. For
admin access, press **Left → Admin on phone** and scan the QR code. It contains
only the active server’s admin URL. Sign in on the phone to manage the server.
The same menu includes channel groups, favorites and recordings. TV preferences
are stored locally, separately from the web app.

### iOS and Apple TV

iOS runs the same mobile bundle as the Android phone app through Capacitor. Apple TV
cannot: tvOS has no public WebView, so `client/tvos` is a native SwiftUI client
against the same REST API. It already has a server picker, channel grid and
`AVPlayer` HLS playback; the full guide and DVR are the remaining work. Both
need macOS with Xcode 16+; tvOS also needs `brew install xcodegen`.

```bash
npm run build:ios     # iOS simulator app
npm run build:tvos    # Apple TV simulator app
npm run build:apple   # both
```

`apple.yml` builds unsigned simulator artifacts on macOS CI. Signed App Store
and device packages need an Apple Developer account; see
[`docs/apple-platforms.md`](docs/apple-platforms.md) for the signing secrets,
the parity checklist and the known gaps.

---

## Live TV and optional Optimistic Tanuki integration

Touch devices open Live TV on a scrollable timeline. Swipe across to browse time, down to browse channels, or choose **Quick list**. Use **Now** to return to the current program. The player can collapse in portrait and the landscape divider adjusts the split.

Standalone operation needs no Optimistic Tanuki services. The [OT integration preview](docs/ot-integration.md) documents the proposed gateway contract, local checks and activation limits. Leave it disabled on production installations until the gateway and clients have been verified together.

## Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `DB_DIR` | `/app/data` | Path to SQLite database (`local.db`), stream cache, and recordings folder |
| `PORT` | `3000` | HTTP port for Angular frontend & static web server |
| `API_PORT` | `4000` | HTTP port for backend REST API server |
| `ADMIN_PASSWORD` | `admin` | Password required for administrative actions |

---

## Development & Testing

```bash
# Run backend in dev mode with auto-reload
npm run dev

# Run Angular client in dev mode
cd client && npm run start

# Execute backend unit test suite (189+ tests)
npm test

# Run full end-to-end Playwright tests
npm run test:e2e

# Run 5-minute stream stability E2E test
npx playwright test e2e/stream-stability.spec.ts
```

---

## License

MIT
