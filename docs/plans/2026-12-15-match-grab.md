# Channel matching and EPG reliability implementation plan

**Goal** — Keep a usable guide through failed refreshes, avoid silently accepting a wrong station, and show how to resolve gaps.

**Architecture** — Keep the streaming TypeScript pipeline, SQLite storage, Fuse.js candidate search and Angular admin. Share the decisions about match confidence, source selection and programme writes across entry points. Keep network calls outside database transactions.

**Evidence** — Static review on 15 December. The November run in [the previous review](../match-grab-enrich-review.md) ended at 560 of 825 after 11m 30s when cancelled. That is historical context. Establish a fresh baseline before setting speed targets for live sources.

## 1. Protect the last usable schedule

In `src/services/grabber.ts` the batch and single-channel paths delete IPTV-org listings before fetching replacements (around lines 558 and 811). An empty response or a cancelled batch can leave a previously populated guide blank.

- [ ] Add `src/services/__tests__/guide-refresh.test.ts` with a temporary database, two channels, two days, overlapping XMLTV data and a fake grabber. Reproduce an empty response, timeout, cancellation, invalid times and a failed write.
- [ ] Extract a shared writer in `src/services/guide-refresh.ts`. Validate and deduplicate one channel-day at a time. Atomically replace only scraper slots covered by valid incoming programmes. Preserve untouched days, gaps, other sources and unaffected channels. Check overnight programmes and repeated imports.
- [ ] Run `npm test -- --runInBand guide-refresh.test.ts`. Verify failure leaves prior rows intact, partial success updates only covered slots and a repeated refresh creates no duplicates. Check the exported XMLTV as well as row counts.

## 2. Make repeat matching trustworthy

Both match paths in `src/services/epg.ts` append “Confirmed” to stored matches (around lines 408 and 677). The latter gives them a score of 5 against an acceptance threshold of 0.58. A previous automatic guess can beat new evidence.

- [ ] Extend `src/services/__tests__/epg.process.test.ts` with two consecutive syncs. Give a fuzzy match a better exact ID on the second run. Repeat with a manual override, then clear it through the behavior in `src/server.ts` at /api/override.
- [ ] Treat explicit overrides as authoritative. Keep automatic results separate and rescore them on refresh. Preserve missing manual targets for review. Ignore legacy confirmation suffixes as proof of user action.
- [ ] Add labeled fixtures to `src/services/__tests__/matching-scoring.test.ts` for regional affiliates, east/west feeds, country conflicts, aliases and identical names in reversed source order. Keep the top two distinct IDs and reasons. Send ambiguous results to review. Calibrate the minimum score and winning margin against the fixtures before changing defaults.
- [ ] Run `npm test -- --runInBand 'epg.process.test.ts|matching-scoring.test.ts'`. Require stable results across source order, zero incorrect automatic assignments on the labeled conflict cases, and unchanged correct exact matches. Record correct, incorrect, ambiguous and missed counts separately.

## 3. Recover from source failures without double counting

`src/services/pipeline.ts` selects one row per ID. Manual overrides use a separate failover loop in `src/services/grabber.ts`. Full sync in `src/server.ts` also starts asynchronous enqueue work without awaiting it. Test the completion race with a delayed source lookup.

- [ ] Extend `src/services/__tests__/pipeline-accounting.test.ts` with a delayed last batch, duplicate IDs, unavailable sites, an empty primary followed by a healthy backup, exhausted sources and mid-retry cancellation.
- [ ] Await source registration in the match callback and final flush in `src/services/epg.ts` and `src/server.ts`. Keep fetches concurrent. Reconcile enabled channels, effective matched IDs and raw playlist IDs separately. A channel with imported XMLTV coverage can already have a usable guide even without a scraper.
- [ ] Share ranked, enabled source candidates between manual and scheduled grabs. Try each distinct eligible source at most once for missing days within a bounded retry budget. Respect site cooldowns, concurrency limits and cancellation. Record site attempts individually and update channel failure streaks only once after exhaustion.
- [ ] Run `npm test -- --runInBand pipeline-accounting.test.ts`. A failed primary and successful backup must yield two attempts, one success and no channel failure. No work may start after cancellation or finish after the final report.

## 4. Give users a way to fix gaps

- [ ] Return structured outcomes in `src/services/pipeline.ts` and `src/server.ts`. Replace the grab-only report's placeholder zero programme count with observed totals. Separate enabled playlist rows from unique guide IDs. Report current coverage, gaps over the requested horizon, retained listings and last successful refresh.
- [ ] Update `client/src/app/admin/diagnostics/diagnostics.component.ts` and its HTML template. Show the leading candidates and evidence for ambiguous matches, a source action for missing providers and a targeted retry for failed IDs. Keep manual decisions visible after reload.
- [ ] Add a fixture-backed case to `e2e/ux.spec.ts`. Run `npx playwright test --project=e2e e2e/ux.spec.ts -g 'guide recovery'`. Confirm a match, reload, retry a failed ID and verify the guide fills without fetching healthy channels.

## 5. Measure performance and release in stages

- [ ] Before implementation and after integration, run `npm run build && npm run bench:first-sync -- synthetic` on the same machine. Record elapsed time and coverage. The existing clean-install target is under two minutes. The synthetic XMLTV run alone cannot establish scraper performance.
- [ ] Extend `scripts/benchmark-first-sync.mjs` with deterministic slow, empty and healthy scraper fixtures. Compare cold and warm runs, time to first usable guide, total duration, peak memory, requests and covered channel-hours. Skip already covered windows on routine refresh with a freshness limit and an explicit force option.
- [ ] Ship guide preservation independently. Gate match-policy changes on the labeled cases and retry changes on the accounting checks. Tune concurrency only if timings identify queueing as the bottleneck. Keep live-provider benchmarks separate and use an isolated database.
