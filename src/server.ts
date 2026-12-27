import { mountRegistration } from './services/ot/registration';
import { mountOtPairing } from './services/ot/pairing';
import { hiddenFromGuests, mountHiddenRecordings, notViewerOwned } from './services/ot/hidden-recordings';
import { startSync } from './services/ot/sync';
import { OtConnection } from './services/ot/connection';
import { reportInstallation } from './services/ot/access';
import { mountViewers } from './services/ot/viewer-session';
import { mountViewerDvr, recordingAccess } from './services/ot/viewer-dvr';
import { StreamAnalyzer } from './services/stream-analyzer';
import { streamSource, readStreamOverrides } from './services/stream-overrides';
import { isRefreshDue, type SourceDescriptor } from './services/sources/descriptor';
import { guideCoverage, guideTime } from './services/guide-refresh';
import './services/patch-axios';
import express from 'express';
import { initDb, db, DB_DIR, getSetting, setSetting } from './db';
// Playlist service removed
import axios from 'axios';
import { parse } from 'iptv-playlist-parser';
// Playlist service removed
import { getEpgFiles, processEpg, matchChannelsToIptvOrg, generatePlaylistAndEpg, buildLocalPlaylist, cleanupEpgData, invalidateIptvOrgCache } from './services/epg';
import { updateIptvOrgData } from './services/iptv-org';
import { getAutoDisabledChannels, reEnableChannels, cancelAllGrabProcesses } from './services/grabber';
import { updateIptvOrgPlaylists } from './services/iptv-org-playlists';
import { enrichProgramsWithMetadata, getEnrichmentStats, clearMetadataCache, isEnrichmentEnabled, refreshImdbData, searchTVMaze, searchTVMazeShows, normalizeTitle } from './services/metadata';
import { PipelineQueue, grabMissingChannels } from './services/pipeline';
import {
    getJobStatus, startJob, completeJob, requestJobCancel, loadLastJobStateOnBoot,
    registerJobRunner, requestJob, cancelQueuedJob, clearJobQueue
} from './job';
import { DEFAULT_SYNC_CRON, describeCron, isValidCron, nextCronRun, resolveSyncCron } from './services/cron-schedule';
import { isJobKind, JOB_LABELS } from './services/job-queue';
import {
    applyDefaults, getSettingDefinition, serializeSetting, summariseErrors, validateSettings
} from './services/settings-schema';
import { eventBus, emitLog, emitProgress, emitProgressComplete } from './events';
import { startRecordingScheduler, stopRecordingScheduler, drainRecordings, cancelRecording as cancelRec, getRecordingFilePath, checkScheduledRecordings, startRecording, stopRecording, safeRecordingPath, getFreeSpaceBytes, getVolumeUsage, getRetentionPolicy, getRecordingPadding, autoScheduleSeriesRules } from './recorder';
import { RETENTION_MODES, formatBytes, meetsFreeSpaceFloor } from './services/recording-storage';
import { toIsoTime } from './services/series-rules';
import { classifySchedule, parseWindow } from './services/dvr-lifecycle';
import { StreamManager, setMaxActiveStreams } from './services/stream';
import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';
import * as crypto from 'crypto';
import { tui } from './services/tui';
import { formatMemorySnapshot } from './services/memory';
import { buildPlaylistImportIndexes, createPlaylistChannelRecord, type PlaylistChannelRow } from './services/playlist-import';
import { beginChannelStaging, clearAllChannelStaging, commitChannelStaging, discardChannelStaging, stageChannelRows } from './services/channel-staging';
import { clearAllStaging } from './services/sources/staging';
import { describePlaylist } from './services/playlist-metadata';
import { mapSystemRecordingRow } from './services/recordings';
import { dedupeChannelsForDisplay } from './services/channel-dedup';
import { setOpenCorsHeaders } from './http-headers';
import { rankEpgSources } from './services/epg-sources';
import { redactUrl } from './services/sources/descriptor';
import { getBuiltInCatalog, getFastSources } from './services/sources/catalog';
import { createAdapterContext, createProbeContext, getAdapter, registerBuiltInAdapters } from './services/sources';
import { persistProgrammes } from './services/sources/adapters/xmltv';
import { addSource, exportSources, getSourceDescriptor, importSources, listSources, recordSourceSync, removeSource, setSourceEnabled, setSourcePriority, syncPlaylistSources } from './services/sources/registry';
import { normalizeDescriptor, validateDescriptor } from './services/sources/descriptor';
import { checkScopeCoverage, isResetScope, planReset } from './services/reset-scopes';
import {
    checkThrottle,
    generateToken,
    hashToken,
    isSessionValid,
    isWeakPassword,
    passwordMatches,
    pruneAttemptStates,
    pruneExpiredSessions,
    registerFailure,
    registerSuccess,
    type LoginAttemptState
} from './services/sessions';

function summarizePlaylistScope(items: Array<{ importedCount?: number; channelCountEstimate?: number | null }>) {
    const selectedCount = items.length;
    const importedChannels = items.reduce((sum, item) => sum + Number(item.importedCount || 0), 0);
    const estimatedChannels = items.reduce((sum, item) => sum + Number(item.channelCountEstimate || 0), 0);
    return { selectedCount, importedChannels, estimatedChannels };
}

import schedule from 'node-cron';

const app = express();
const PORT = parseInt(process.env.API_PORT || '4000', 10);
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin';

app.set('trust proxy', true);

// Enable CORS for API clients
app.use((req: any, res: any, next: any) => {
    setOpenCorsHeaders(req, res);
    if (req.method === 'OPTIONS') {
        res.sendStatus(204);
        return;
    }
    next();
});
// Bounded server-side job log. The dashboard used to lose every line before
// the reload, even though the job was still running.
const recentJobLogs: Array<{ type?: string; message: string; timestamp: number }> = [];
eventBus.on('log', (entry: any) => {
    recentJobLogs.push({ type: entry.type, message: entry.message, timestamp: entry.timestamp || Date.now() });
    if (recentJobLogs.length > 500) recentJobLogs.splice(0, recentJobLogs.length - 500);
});

app.use(express.json());

// Environment variables win. Otherwise pairing stores the connection in the settings table.
const ot = new OtConnection({
    env: process.env,
    store: { get: getSetting, set: setSetting },
    keyFile: path.join(DB_DIR, 'ot-installation.pem'),
});
const otMarker = path.join(DB_DIR, '.ot-connected');
const hideViewerRecordings = hiddenFromGuests(ot, () => fs.existsSync(otMarker), hasValidSession);
mountRegistration(app, requireAuth, DB_DIR, ot);
mountOtPairing(app, requireAuth, { ot, dir: DB_DIR, weakPassword: () => isWeakPassword(ADMIN_PASSWORD), onPaired: () => reportInstallation(ot) });
mountViewers(app, db, ot, hasValidSession);
mountViewerDvr(app, db, checkScheduledRecordings, { cancel: cancelRec, stop: stopRecording }, ot);
mountHiddenRecordings(app, db, hideViewerRecordings);

// Backend runs purely as an API server

// Players refresh the redirect target directly. Restart a lost encoder here too.
const serveLiveStream = async (req: express.Request, res: express.Response, next: express.NextFunction) => {
    res.set('Cache-Control', 'no-store');
    try {
        const channelId = req.params.id;
        const chRes = await db.execute({
            sql: `SELECT url FROM channels WHERE id = ? AND enabled = 1`,
            args: [channelId]
        });

        if (chRes.rows.length === 0 || !chRes.rows[0].url) {
            return res.status(404).json({ error: 'Channel not found or disabled' });
        }

        const hlsUrl = await StreamManager.startStream(channelId, String(chRes.rows[0].url));
        if (req.path.startsWith('/files/')) return next();
        res.redirect(302, hlsUrl);
    } catch (e: any) {
        res.set('Retry-After', '3');
        if (e?.code === 'STREAM_LIMIT') {
            return res.status(503).json({ error: e.message, code: e.code });
        }
        res.status(503).json({ error: 'Stream temporarily unavailable' });
    }
};

// GET /api/channel/:id/stream - Redirect to the channel's stream URL
app.get('/api/channel/:id/stream', serveLiveStream);
app.get('/files/streams/:id/index.m3u8', serveLiveStream);

app.use('/files/streams/:id', (req, res, next) => {
    StreamManager.keepAlive(req.params.id);
    next();
});
app.get('/api/stream/keepalive/:id', (req: any, res: any) => {
    StreamManager.keepAlive(req.params.id);
    res.json({ success: true, timestamp: Date.now() });
});
// Recordings are served by a validated handler, registered ahead of the static
// mount below. express.static resolves `recordings/../local.db` inside its own
// root and would happily serve it, so this route has to win the match.
app.get('/files/recordings/:filename', (req: any, res: any) => {
    const filePath = safeRecordingPath(req.params.filename);
    if (!filePath) {
        return res.status(400).json({ error: "Invalid recording filename" });
    }
    if (!fs.existsSync(filePath)) {
        return res.status(404).json({ error: "Recording not found" });
    }

    res.header('Content-Type', 'video/mp4');
    res.header('Content-Disposition', `inline; filename="${path.basename(filePath)}"`);
    res.sendFile(filePath);
});

// ── /files: explicitly scoped, never the whole data directory ──
//
// This used to be `express.static(DB_DIR)`, which served local.db — settings,
// playlist URLs with any embedded credentials, the full schedule — to anyone.
// Each subtree is now mounted deliberately, and anything not listed 404s.

// Viewer scope: HLS segments the player fetches directly.
app.use('/files/streams', express.static(path.join(DB_DIR, 'streams'), {
    setHeaders: (res, file) => res.setHeader('Cache-Control', file.endsWith('.m3u8') ? 'no-store' : 'no-cache')
}));

// Admin scope: the iptv-org playlist catalogue browsed from Settings.
// Import reads these off disk, so this mount is for browsing only.
app.use('/files/iptv-org-playlists', requireAuth, express.static(path.join(DB_DIR, 'iptv-org-playlists')));

// Output playlist and guide files (accessible at root or /files/ for backward compatibility)
const servePlaylistM3u = async (req: express.Request, res: express.Response) => {
    // Public servers share the playlist with anyone; otherwise it stays admin-only while connected.
    if (ot.viewer() && ot.access() !== 'public' && !hasValidSession(req)) return res.sendStatus(403);
    const m3uPath = path.join(DB_DIR, 'playlist.m3u');
    if (fs.existsSync(m3uPath)) {
        setOpenCorsHeaders(req, res);
        res.header('Content-Type', 'audio/x-mpegurl; charset=utf-8');
        // The file carries upstream provider URLs (possibly with credentials). Anyone
        // other than the admin on a connected server gets local stream URLs instead.
        if (ot.viewer() && !hasValidSession(req)) {
            res.header('Cache-Control', 'no-store');
            return res.send(await buildLocalPlaylist(`${req.protocol}://${req.get('host')}`));
        }
        res.sendFile(m3uPath);
    } else {
        res.status(404).send("Not generated yet");
    }
};

const serveEpgXml = async (req: express.Request, res: express.Response) => {
    const epgPath = path.join(DB_DIR, 'epg.xml');
    const gzPath = path.join(DB_DIR, 'epg.xml.gz');
    if (!fs.existsSync(epgPath)) {
        return res.status(404).send("Not generated yet");
    }

    setOpenCorsHeaders(req, res);
    const acceptEncoding = req.headers['accept-encoding'] || '';
    if (typeof acceptEncoding === 'string' && acceptEncoding.includes('gzip') && fs.existsSync(gzPath)) {
        res.header('Content-Type', 'application/xml; charset=utf-8');
        res.header('Content-Encoding', 'gzip');
        return res.sendFile(gzPath);
    }

    res.header('Content-Type', 'application/xml; charset=utf-8');
    return res.sendFile(epgPath);
};

const serveEpgXmlGz = async (req: express.Request, res: express.Response) => {
    const gzPath = path.join(DB_DIR, 'epg.xml.gz');
    setOpenCorsHeaders(req, res);
    if (fs.existsSync(gzPath)) {
        res.header('Content-Type', 'application/gzip');
        res.header('Content-Disposition', 'inline; filename="epg.xml.gz"');
        return res.sendFile(gzPath);
    }

    const epgPath = path.join(DB_DIR, 'epg.xml');
    if (fs.existsSync(epgPath)) {
        res.header('Content-Type', 'application/gzip');
        res.header('Content-Disposition', 'inline; filename="epg.xml.gz"');
        const gzip = zlib.createGzip({ level: 6 });
        return fs.createReadStream(epgPath).pipe(gzip).pipe(res);
    }

    res.status(404).send("Not generated yet");
};

app.get(['/playlist.m3u', '/channels.m3u', '/files/playlist.m3u', '/files/channels.m3u'], servePlaylistM3u);
app.get(['/epg.xml', '/guide.xml', '/files/epg.xml', '/files/guide.xml'], serveEpgXml);
app.get(['/epg.xml.gz', '/guide.xml.gz', '/files/epg.xml.gz', '/files/guide.xml.gz'], serveEpgXmlGz);

// Anything else under /files is not public data.
app.use('/files', (req: any, res: any) => {
    res.status(404).json({ error: 'Not found' });
});


// ── Sessions ──────────────────────────────────
//
// Sessions live in SQLite so a restart no longer silently signs everyone out,
// with an in-memory index (tokenHash -> expiresAt) so the hot path stays a map
// lookup rather than a query per request. Tokens are stored hashed.

const SESSION_TTL_MS = Math.max(1, parseInt(process.env.SESSION_TTL_HOURS || '168', 10)) * 60 * 60 * 1000;
const sessionIndex = new Map<string, number>();
const loginAttempts = new Map<string, LoginAttemptState>();

async function loadSessionsOnBoot(): Promise<void> {
    try {
        const now = Date.now();
        await db.execute({ sql: 'DELETE FROM admin_sessions WHERE expires_at <= ?', args: [now] });
        const result = await db.execute('SELECT token_hash, expires_at FROM admin_sessions');
        for (const row of result.rows) {
            sessionIndex.set(String(row.token_hash), Number(row.expires_at));
        }
        if (sessionIndex.size > 0) {
            // console, not emitLog: this runs before tui.init() and would not be rendered
            console.log(`[Auth] Restored ${sessionIndex.size} active session(s).`);
        }
    } catch (e: any) {
        console.error('[Auth] Failed to load sessions:', e.message);
    }
}

async function sweepSessions(): Promise<void> {
    const now = Date.now();
    const expired = pruneExpiredSessions(sessionIndex, now);
    pruneAttemptStates(loginAttempts, now);
    if (expired.length === 0) return;
    try {
        await db.execute({ sql: 'DELETE FROM admin_sessions WHERE expires_at <= ?', args: [now] });
        console.log(`[Auth] Expired ${expired.length} session(s).`);
    } catch (e: any) {
        console.error('[Auth] Failed to sweep sessions:', e.message);
    }
}

async function createSession(): Promise<{ token: string; expiresAt: number }> {
    const token = generateToken();
    const tokenHash = hashToken(token);
    const now = Date.now();
    const expiresAt = now + SESSION_TTL_MS;

    await db.execute({
        sql: 'INSERT OR REPLACE INTO admin_sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)',
        args: [tokenHash, now, expiresAt]
    });
    sessionIndex.set(tokenHash, expiresAt);
    return { token, expiresAt };
}

async function destroySession(token: string): Promise<void> {
    const tokenHash = hashToken(token);
    sessionIndex.delete(tokenHash);
    try {
        await db.execute({ sql: 'DELETE FROM admin_sessions WHERE token_hash = ?', args: [tokenHash] });
    } catch (e: any) {
        console.error('[Auth] Failed to delete session:', e.message);
    }
}

function bearerToken(req: any): string | null {
    const header = req.headers.authorization;
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null;
    const token = header.slice(7).trim();
    return token || null;
}

/** True when the request carries a live session. Expired tokens are evicted on sight. */
function hasValidSession(req: any): boolean {
    const token = bearerToken(req);
    if (!token) return false;

    const tokenHash = hashToken(token);
    const expiresAt = sessionIndex.get(tokenHash);
    if (isSessionValid(expiresAt, Date.now())) return true;

    if (expiresAt !== undefined) {
        sessionIndex.delete(tokenHash);
        db.execute({ sql: 'DELETE FROM admin_sessions WHERE token_hash = ?', args: [tokenHash] })
            .catch(() => { /* best effort */ });
    }
    return false;
}

// ── Auth endpoints ────────────────────────────

app.post('/api/auth', async (req: any, res: any) => {
    const clientKey = String(req.ip || req.socket?.remoteAddress || 'unknown');
    const now = Date.now();

    // Throttle before touching the password, so guessing costs time
    const verdict = checkThrottle(loginAttempts.get(clientKey), now);
    if (!verdict.allowed) {
        const seconds = Math.ceil(verdict.retryAfterMs / 1000);
        res.setHeader('Retry-After', String(seconds));
        return res.status(429).json({
            error: `Too many failed attempts. Try again in ${Math.ceil(seconds / 60)} minute(s).`
        });
    }

    if (!passwordMatches(req.body?.password, ADMIN_PASSWORD)) {
        loginAttempts.set(clientKey, registerFailure(loginAttempts.get(clientKey), now));
        return res.status(401).json({ error: 'Invalid password' });
    }

    loginAttempts.set(clientKey, registerSuccess());
    try {
        const { token, expiresAt } = await createSession();
        res.json({ success: true, token, expiresAt });
    } catch (e: any) {
        console.error('[Auth] Failed to create session:', e.message);
        res.status(500).json({ error: 'Could not start a session' });
    }
});

app.get('/api/auth/status', (req: any, res: any) => {
    if (hasValidSession(req)) {
        return res.json({ authenticated: true });
    }
    res.json({ authenticated: false, required: true });
});

app.post('/api/auth/logout', async (req: any, res: any) => {
    const token = bearerToken(req);
    if (token) await destroySession(token);
    res.json({ success: true });
});

// ── Auth middleware for admin routes ──────────
function requireAuth(req: any, res: any, next: any) {
    if (hasValidSession(req)) return next();
    res.status(401).json({ error: 'Authentication required. Please log in at /admin/' });
}

export let activePipeline: PipelineQueue | null = null;

/**
 * Perform a full automation cycle:
 * 1. Refresh playlist from source
 * 2. Download and parse selected EPG sources
 * 3. Update IPTV-ORG metadata and match channels
 * 4. Custom grab missing guide data
 * 5. Generate final M3U and XML files
 */
/**
 * Pull programmes from every enabled guide source.
 *
 * Guide descriptors were accepted and stored, but the full pipeline never
 * called the adapters' `fetchGuide`, so a configured XMLTV source contributed
 * channels and no programmes. Whole-feed kinds share one fetch between
 * `syncCatalog` and `fetchGuide` through the adapter context, so this is one
 * network request per source.
 */
async function syncGuideSources(days: number, selected?: Set<string>, signal?: AbortSignal): Promise<{ sources: number; programmes: number }> {
    registerBuiltInAdapters();
    const sources = (await listSources()).filter(source => source.enabled && source.provides.includes('guide') && (!selected || selected.has(source.key)));
    let importedSources = 0;
    let importedProgrammes = 0;

    for (const source of sources) {
        if (getJobStatus().cancelRequested) break;
        const descriptor = await getSourceDescriptor(source.key);
        if (!descriptor || descriptor.kind === 'scraper-repo') continue;
        const adapter = getAdapter(descriptor.kind);
        if (!adapter?.fetchGuide) {
            await recordSourceSync(source.key, {
                status: 'failed',
                error: `The ${descriptor.kind} adapter cannot fetch guide data`
            });
            emitLog(`${source.label}: adapter cannot fetch guide data`, 'warning');
            continue;
        }

        const started = Date.now();
        const heartbeat = setInterval(() => {
            emitLog(`Importing guide: ${source.label} (${Math.floor((Date.now() - started) / 1000)}s elapsed)`, 'info');
        }, 30_000);
        try {
            const cached = await db.execute({
                sql: 'SELECT 1 FROM epg_programs WHERE source = ? AND stop > ? LIMIT 1',
                args: [source.key, guideTime(Date.now())]
            });
            emitLog(`Importing guide: ${source.label}`, 'info');
            const ctx = createAdapterContext(source.key, {
                signal,
                readValidators: cached.rows.length > 0,
                useValidators: descriptor.fetch.conditional !== false
            });
            let channels: Array<{ id: string; displayName: string; icon: string }> = [];
            if (adapter.syncCatalog) {
                const catalog = await adapter.syncCatalog(descriptor, ctx);
                channels = catalog.rows.map(row => ({
                    id: row.xmltvId,
                    displayName: row.name,
                    icon: ''
                }));
            }

            const programmes = [];
            for await (const programme of adapter.fetchGuide(descriptor, [], { days }, ctx)) {
                programmes.push(programme);
            }

            if (ctx.lastFetchNotModified) {
                await recordSourceSync(source.key, { status: 'success' });
                emitLog(`${source.label}: guide unchanged since the last fetch`, 'info');
                continue;
            }

            if (channels.length === 0) {
                const ids = [...new Set(programmes.map(programme => programme.channelId))];
                channels = ids.map(id => ({ id, displayName: id, icon: '' }));
            }

            const stored = await persistProgrammes(source.key, channels, programmes);
            if (stored.programmes) await ctx.commitValidators();
            invalidateIptvOrgCache();
            importedSources++;
            importedProgrammes += stored.programmes;
            await recordSourceSync(source.key, {
                rows: stored.programmes,
                status: stored.programmes > 0 ? 'success' : 'empty'
            });
            emitLog(`${source.label}: imported ${stored.programmes} programme(s) from ${stored.channels} channel(s)`, 'info');
        } catch (e: any) {
            if (signal?.aborted) throw e;
            await recordSourceSync(source.key, { status: 'failed', error: e.message });
            emitLog(`${source.label}: guide import failed — ${e.message}`, 'warning');
        } finally {
            clearInterval(heartbeat);
        }
    }

    emitProgressComplete('grab', `Imported ${importedProgrammes} programme(s) from ${importedSources} guide source(s)`, importedSources);
    return { sources: importedSources, programmes: importedProgrammes };
}

// Short FAST schedules expire between full syncs. Use the shared queue so
// the XMLTV refresh never races another import or output file rebuild.
async function dueGuides() {
    const due = new Set<string>();
    for (const source of await listSources()) {
        if (!source.enabled || source.kind !== 'xmltv' || !source.provides.includes('guide')) continue;
        const d = await getSourceDescriptor(source.key);
        if (d && isRefreshDue(d, source.lastSyncAt, Date.now(), source.lastSyncStatus === 'failed')) due.add(source.key);
    }
    return due;
}

async function runGuideRefresh() {
    await startJob('guide_refresh');
    try {
        const due = await dueGuides();
        const imported = await syncGuideSources(Number(await getSetting('epg_days')) || 2, due);
        if (getJobStatus().cancelRequested) throw new Error('Guide refresh cancelled');
        if (imported.programmes) {
            await cleanupEpgData();
            await generatePlaylistAndEpg();
        }
        const stats = {
            channelsProcessed: 0, programsProcessed: imported.programmes,
            channelsMatched: 0, totalChannels: 0, customGrabCount: 0,
            filesGenerated: imported.programmes ? ['playlist.m3u', 'epg.xml', 'epg.xml.gz'] : []
        };
        await completeJob(stats);
        eventBus.emit('report', stats);
    } catch (e: any) {
        await completeJob(null, e.message);
        eventBus.emit('report', { error: e.message });
    }
}

let fullSyncController: AbortController | undefined;

export async function runFullSync() {
    const controller = new AbortController();
    fullSyncController = controller;
    recentJobLogs.length = 0;
    await startJob('full_sync');
    try {
        if (getJobStatus().cancelRequested) throw new Error("Sync cancelled by user");
        emitLog("Starting full automation cycle...", "info");

        // Refresh iptv-org playlists first to make sure any imported local iptv-org playlists have fresh URLs
        try {
            emitLog("Updating local iptv-org playlists...", "info");
            if (process.env.SKIP_IPTV_ORG_UPDATE !== '1') await updateIptvOrgPlaylists(controller.signal);
        } catch (e: any) {
            emitLog(`Failed to update iptv-org playlists: ${e.message}`, "warning");
        }

        controller.signal.throwIfAborted();
        // 1. Refresh Playlists (multi-playlist support)
        const playlistUrls = await playlistInputs();

        if (playlistUrls.length > 0) {
            let failures = 0;
            emitLog(`Refreshing ${playlistUrls.length} playlist(s)...`, "info");
            emitProgress(`Refreshing ${playlistUrls.length} playlist(s)...`, 0, playlistUrls.length, 'playlist');
            for (let i = 0; i < playlistUrls.length; i++) {
                const source = playlistUrls[i];
                if (getJobStatus().cancelRequested) throw new Error("Sync cancelled by user");
                try {
                    emitLog(`Loading playlist: ${source.label}`, "info");
                    await updatePlaylist(source);
                    emitProgress(`Loaded playlist ${i + 1}/${playlistUrls.length}`, i + 1, playlistUrls.length, 'playlist');
                } catch (e: any) {
                    failures++;
                    emitLog(`Failed to load playlist ${source.label}: ${e.message}`, "error");
                }
            }
            if (failures === playlistUrls.length) throw new Error('All playlist imports failed. Previous channels were retained.');
            emitProgressComplete('playlist', failures ? `${failures} playlist imports failed` : 'Playlist refresh complete', playlistUrls.length - failures);
        } else {
            emitLog("No playlist configured.", "warning");
            emitProgressComplete('playlist', 'No playlist configured', 0);
        }

        if (getJobStatus().cancelRequested) throw new Error("Sync cancelled by user");
        emitLog("Updating IPTV-ORG metadata and matching channels...", "info");
        emitProgress('Updating IPTV-ORG metadata...', 0, 1, 'metadata');
        if (process.env.SKIP_IPTV_ORG_UPDATE !== '1') await updateIptvOrgData(controller.signal);
        invalidateIptvOrgCache(); // matching cache now stale — will reload on next matchChannelsToIptvOrg call

        if (getJobStatus().cancelRequested) throw new Error("Sync cancelled by user");
        const daysResult = await db.execute("SELECT value FROM settings WHERE key = 'epg_days'");
        const epgDays = daysResult.rows.length > 0 ? String(daysResult.rows[0].value) : '2';

        // Direct guide sources (XMLTV and similar) are independent of the
        // scraper matching that follows; import them before matching so the
        // first sync produces programmes as well as channels.
        emitLog('Importing configured guide sources...', 'info');
        await syncGuideSources(Number(epgDays) || 2, undefined, controller.signal);
        if (getJobStatus().cancelRequested) throw new Error('Sync cancelled by user');

        // Commit all channel matches before starting child-process writers.
        // setMatchingComplete queues the distinct enabled IDs from the database.
        await matchChannelsToIptvOrg(undefined, () => !!getJobStatus().cancelRequested);
        if (getJobStatus().cancelRequested) throw new Error('Sync cancelled by user');
        const pipeline = new PipelineQueue(epgDays);
        activePipeline = pipeline;

        // Get total enabled channel count from channels table
        const totalChannelsRes = await db.execute(`
            SELECT COUNT(*) as c, COUNT(NULLIF(COALESCE(m.epg_id,c.matched_epg_id),'')) AS matched
            FROM channels c LEFT JOIN manual_overrides m ON m.channel_id=c.id WHERE c.enabled=1`);
        const matchedCount = Number(totalChannelsRes.rows[0].matched);
        const totalChannelsCount = Number(totalChannelsRes.rows[0].c);
        const unmatchedCount = Math.max(0, totalChannelsCount - matchedCount);

        // Tell the pipeline no more matches are coming
        await pipeline.setMatchingComplete(totalChannelsCount, matchedCount, unmatchedCount);

        // Wait for all grab batches AND enrichment to finish
        emitLog(`Waiting for background EPG grabs and metadata enrichment to finish...`, "info");
        await pipeline.waitForCompletion();

        if (getJobStatus().cancelRequested) throw new Error("Sync cancelled by user");

        // 4. (Enrichment is now handled concurrently by the streaming pipeline)
        let enrichmentStats = null;
        if (await isEnrichmentEnabled()) {
            // PipelineQueue handles it, get global stats to emit
            enrichmentStats = await getEnrichmentStats();
        }

        // 5. Cleanup and Generate Final Files
        emitProgress('Cleaning up EPG data...', 0, 3, 'rebuild');
        await cleanupEpgData();
        emitProgress('Cleanup complete. Preparing final files...', 1, 3, 'rebuild');
        emitLog("Generating final M3U and XML files...", "info");
        emitProgress('Generating final M3U and XML files...', 2, 3, 'rebuild');
        const result = await generatePlaylistAndEpg();
        emitProgressComplete('rebuild', 'Final M3U and XML files generated', 3);

        // 6. Complete
        const totalChannels = await db.execute("SELECT COUNT(*) as c FROM channels");
        const stats: any = {
            channelsProcessed: result.epgChannels,
            programsProcessed: result.epgPrograms,
            channelsMatched: result.playlistCount,
            totalChannels: Number(totalChannels.rows[0].c),
            filesGenerated: ['playlist.m3u', 'epg.xml', 'epg.xml.gz'],
            grab: pipeline.getGrabStats(),
            customGrabCount: pipeline.getGrabStats().completed
        };
        if (enrichmentStats) {
            stats.enrichment = enrichmentStats;
        }
        await completeJob(stats);
        eventBus.emit('report', stats);
        emitLog(`Automation cycle complete! ${result.playlistCount} channels matched and exported.`, "success");

    } catch (e: any) {
        if (getJobStatus().cancelRequested) {
            await completeJob(null);
            eventBus.emit('report', { cancelled: true });
            return;
        }
        activePipeline?.cancel();
        emitLog(`Automation failed: ${e.message} `, "error");
        console.error("Full sync error:", e);
        await completeJob(null, e.message);
        eventBus.emit('report', { error: e.message });
    } finally {
        fullSyncController = undefined;
        activePipeline = null;
    }
}


// ── Automation cadence ───────────────────────
//
// The expression comes from settings, and everything the UI reports about the
// schedule is derived from it. It used to be a literal here and two unrelated
// literals in /api/job-status, so changing one changed nothing else.

let syncCronExpression = DEFAULT_SYNC_CRON;
let syncCronTask: { stop: () => void } | null = null;

export function getSyncCronExpression(): string {
    return syncCronExpression;
}

export async function applySyncSchedule(expression?: string): Promise<string> {
    const resolved = resolveSyncCron(expression ?? await getSetting('sync_cron'));

    if (syncCronTask) {
        syncCronTask.stop();
        syncCronTask = null;
    }

    syncCronExpression = resolved;
    syncCronTask = schedule.schedule(resolved, () => {
        const outcome = requestJob('full_sync', 'schedule');
        emitLog(`Scheduled automation cycle: ${outcome.message}`, 'info');
    });

    return resolved;
}

// Kept as an alias of /api/config. It returned a different shape of the same
// table, which is how the two ever came to disagree.
app.get('/api/settings', requireAuth, async (req: any, res: any) => {
    try {
        res.json(await readConfiguration());
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/channels-with-programs - Returns channels with current/next program info
app.get('/api/channels-with-programs', requireAuth, async (req: any, res: any) => {
    try {
        const now = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000';

        const result = await db.execute(`
SELECT
c.*,
    COALESCE(mo.epg_id, c.matched_epg_id) as effective_epg_id,
    MAX(p.title) as current_program_title,
    MAX(p.sub_title) as current_program_subtitle,
    MAX(p.episode_num) as current_program_episode,
    MAX(p.icon) as current_program_icon,
    MAX(p.start) as current_program_start,
    MAX(p.stop) as current_program_stop,
    MAX(p.category) as current_program_category
            FROM channels c
            LEFT JOIN manual_overrides mo ON c.id = mo.channel_id
            LEFT JOIN epg_programs p ON COALESCE(mo.epg_id, c.matched_epg_id) = p.channel_id
                AND p.start <= '${now}' AND p.stop > '${now}'
            GROUP BY c.id
            ORDER BY c.channel_number, c.name
    `);

        res.json(result.rows);
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/job-status', (req, res) => {
    const expression = getSyncCronExpression();
    const next = nextCronRun(expression);
    res.json({
        ...getJobStatus(),
        schedule: {
            expression,
            description: describeCron(expression),
            nextRunAt: next ? next.toISOString() : null
        },
        // Kept for the existing dashboard card, but derived rather than hardcoded.
        daily: describeCron(expression),
        logs: recentJobLogs.slice(-500)
    });
});

// Playlist endpoints removed

app.get('/api/epg-files', requireAuth, async (req: any, res: any) => {
    try {
        const files = await getEpgFiles();
        res.json(files);
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/grab-logs', requireAuth, async (req: any, res: any) => {
    try {
        const result = await db.execute("SELECT * FROM grab_logs ORDER BY timestamp DESC LIMIT 1000");
        res.json(result.rows);
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});


app.get('/api/progress', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const sendEvent = (event: string, data: any) => {
        res.write(`event: ${event}\n`);
        res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    res.write(': connected\n\n');
    const heartbeat = setInterval(() => {
        res.write(`: keep-alive ${Date.now()}\n\n`);
    }, 15000);

    const onLog = (log: any) => sendEvent('log', log);
    const onProgress = (prog: any) => sendEvent('progress', prog);
    const onReport = (report: any) => sendEvent('report', report);

    eventBus.on('log', onLog);
    eventBus.on('progress', onProgress);
    eventBus.on('report', onReport);

    req.on('close', () => {
        clearInterval(heartbeat);
        eventBus.off('log', onLog);
        eventBus.off('progress', onProgress);
        eventBus.off('report', onReport);
    });
});

app.post('/api/select-epg', requireAuth, async (req: any, res: any) => {
    // Legacy endpoint, now triggers full sync
    runFullSync().catch(e => console.error("API triggered sync failed:", e));
    res.json({ success: true, message: "Sync started in background." });
});

// POST /api/sync/cancel - Cancel any running sync process
app.post('/api/sync/cancel', requireAuth, async (req: any, res: any) => {
    const status = getJobStatus();
    if (!status.running) {
        return res.json({ success: false, message: "No sync job is currently running." });
    }
    emitLog("Sync cancellation requested by user...", "warning");
    requestJobCancel();
    fullSyncController?.abort();
    if (activePipeline) {
        activePipeline.cancel();
    } else {
        // Fallback for non-pipeline background grabs. Statically imported: the
        // dynamic `.js` specifier did not resolve when running from source.
        try {
            cancelAllGrabProcesses();
        } catch (err: any) {
            console.error("Error calling cancelAllGrabProcesses:", err?.message || err);
        }
    }

    // Cancelling means "stop what is happening", not "stop this one and start
    // the next", so anything waiting is dropped too.
    const dropped = clearJobQueue();
    if (dropped.length > 0) {
        emitLog(`Also dropped ${dropped.length} queued job(s).`, "warning");
    }

    res.json({
        success: true,
        message: dropped.length > 0
            ? `Cancellation initiated; ${dropped.length} queued job(s) dropped.`
            : "Sync cancellation initiated.",
        droppedQueued: dropped.length
    });
});

// DELETE /api/jobs/queued/:id - Drop one job that has not started yet
app.delete('/api/jobs/queued/:id', requireAuth, (req: any, res: any) => {
    const removed = cancelQueuedJob(String(req.params.id));
    if (!removed) {
        return res.status(404).json({ error: 'No queued job with that id (it may have already started).' });
    }
    emitLog(`Removed queued job: ${JOB_LABELS[removed.kind]}`, 'info');
    res.json({ success: true, removed: { id: removed.id, kind: removed.kind, label: JOB_LABELS[removed.kind] } });
});

// POST /api/jobs - Ask for any background job by name, through the one door
app.post('/api/jobs', requireAuth, (req: any, res: any) => {
    const kind = req.body?.kind;
    if (!isJobKind(kind)) {
        return res.status(400).json({ error: `kind must be one of: ${Object.keys(JOB_LABELS).join(', ')}` });
    }
    const outcome = requestJob(kind);
    res.json({ success: outcome.decision !== 'rejected', message: outcome.message, decision: outcome.decision });
});

// POST /api/sync - Clean alias for full pipeline trigger
app.post('/api/sync', requireAuth, async (req: any, res: any) => {
    const outcome = requestJob('full_sync');
    res.json({ success: outcome.decision !== 'rejected', message: outcome.message, decision: outcome.decision });
});

// POST /api/sync-playlist - Reload playlist only (no match/grab/enrich) — runs in background
/**
 * Reload every configured playlist. Previously inlined in the endpoint, which
 * meant only that endpoint could run it and only when nothing else was going on.
 */
async function runPlaylistReload(): Promise<void> {
    const urls = await playlistInputs();
    if (urls.length === 0) {
        emitLog('No playlist URL configured; nothing to reload.', 'warning');
        return;
    }

    await startJob('playlist_reload');
    try {
        emitLog(`Reloading ${urls.length} playlist(s)...`, "info");
        emitProgress("Reloading playlists...", 0, urls.length, 'playlist');

        let total = 0;
        let failed = 0;
        for (let i = 0; i < urls.length; i++) {
            const url = urls[i];
            try {
                emitLog(`Reloading playlist: ${url.label}`, "info");
                total += await updatePlaylist(url);
            } catch (e: any) {
                failed++;
                emitLog(`Failed to reload ${url.label}: ${e.message}`, "error");
            }
            emitProgress(`Reloaded ${i + 1}/${urls.length}`, i + 1, urls.length, 'playlist');
        }

        if (failed === urls.length) throw new Error('All playlist imports failed. Previous channels were retained.');
        const summary = failed > 0
            ? `Playlist reload complete: ${total} channels from ${urls.length - failed}/${urls.length} playlist(s)`
            : `Playlist reload complete: ${total} channels imported`;
        emitLog(summary, failed > 0 ? "warning" : "success");
        emitProgressComplete('playlist', summary, urls.length);

        const stats = {
            channelsProcessed: total,
            programsProcessed: 0,
            channelsMatched: 0,
            totalChannels: total,
            filesGenerated: [],
            customGrabCount: 0
        };
        await completeJob(stats);
        eventBus.emit('report', stats);
    } catch (e: any) {
        emitLog(`Playlist reload failed: ${e.message}`, "error");
        await completeJob(null, e.message);
    }
}

app.post('/api/sync-playlist', requireAuth, async (req: any, res: any) => {
    try {
        const urls = await playlistInputs();
        if (urls.length === 0) {
            return res.status(400).json({ error: "No playlist URL configured." });
        }
        const outcome = requestJob('playlist_reload');
        res.json({ success: outcome.decision !== 'rejected', message: outcome.message, decision: outcome.decision });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

/** Grab guide data for every matched, enabled channel. */
async function runGrab(): Promise<void> {
    const matched = await db.execute(`
        SELECT DISTINCT COALESCE(mo.epg_id, c.matched_epg_id) as xmltv_id
        FROM channels c
        LEFT JOIN manual_overrides mo ON c.id = mo.channel_id
        WHERE (c.matched_epg_id IS NOT NULL OR mo.epg_id IS NOT NULL)
        AND c.enabled = 1
    `);
    const ids = matched.rows.map(r => String(r.xmltv_id)).filter(Boolean);

    await startJob('grab');
    try {
        const daysResult = await db.execute("SELECT value FROM settings WHERE key = 'epg_days'");
        const epgDays = daysResult.rows.length > 0 ? String(daysResult.rows[0].value) : '2';

        const direct = await syncGuideSources(Number(epgDays) || 2);
        if (getJobStatus().cancelRequested) throw new Error('Grab cancelled by user');
        const pipeline = new PipelineQueue(epgDays, true, true);
        activePipeline = pipeline;

        emitProgressComplete('match', `Match stage skipped (using ${ids.length} existing channel matches)`, ids.length);
        await pipeline.enqueueMatched(ids);
        await pipeline.setMatchingComplete(ids.length, ids.length, 0);

        await pipeline.waitForCompletion();
        if (getJobStatus().cancelRequested) throw new Error('Grab cancelled by user');
        const grab = pipeline.getGrabStats();
        await generatePlaylistAndEpg();

        let enrichmentStats = null;
        if (await isEnrichmentEnabled()) {
            enrichmentStats = await getEnrichmentStats();
        }

        const stats: any = {
            grab,
            direct,
            channelsProcessed: ids.length,
            programsProcessed: direct.programmes + grab.programs,
            channelsMatched: ids.length,
            totalChannels: ids.length,
            filesGenerated: ['playlist.m3u', 'epg.xml', 'epg.xml.gz'],
            customGrabCount: grab.completed
        };
        if (enrichmentStats) {
            stats.enrichment = enrichmentStats;
        }
        await completeJob(stats);
        eventBus.emit('report', stats);
    } catch (err: any) {
        if (getJobStatus().cancelRequested) {
            await completeJob(null);
            eventBus.emit('report', { cancelled: true });
            return;
        }
        activePipeline?.cancel();
        console.error("Grab failed:", err);
        emitLog(`Grab failed: ${err.message}`, "error");
        await completeJob(null, err.message);
    } finally {
        activePipeline = null;
    }
}

app.post('/api/grab', requireAuth, async (req: any, res: any) => {
    try {
        const outcome = requestJob('grab');
        res.json({ success: outcome.decision !== 'rejected', message: outcome.message, decision: outcome.decision });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/grab/sources', requireAuth, async (req: any, res: any) => {
    try {
        const siteStatusRes = await db.execute("SELECT * FROM site_status");
        const channelSiteStatsRes = await db.execute(`
            SELECT site, 
                   SUM(success_count) as total_success, 
                   SUM(failure_count) as total_failure, 
                   AVG(last_program_count) as avg_programs
            FROM channel_site_status
            GROUP BY site
        `);
        
        const siteMap = new Map();
        for (const row of siteStatusRes.rows) {
            siteMap.set(row.site, {
                site: row.site,
                last_attempt: row.last_attempt,
                last_success: row.last_success,
                overall_failure_count: row.failure_count,
                channels_success: 0,
                channels_failure: 0,
                avg_programs: 0
            });
        }
        
        for (const row of channelSiteStatsRes.rows) {
            const site = String(row.site);
            if (!siteMap.has(site)) {
                siteMap.set(site, {
                    site,
                    last_attempt: null,
                    last_success: null,
                    overall_failure_count: 0,
                    channels_success: 0,
                    channels_failure: 0,
                    avg_programs: 0
                });
            }
            const s = siteMap.get(site);
            s.channels_success = Number(row.total_success) || 0;
            s.channels_failure = Number(row.total_failure) || 0;
            s.avg_programs = Math.round(Number(row.avg_programs) || 0);
        }
        
        res.json(Array.from(siteMap.values()));
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

/** Pull the fetch url out of a stored descriptor for display, if present. */
function safeConfigUrl(configJson: string): string {
    try {
        const parsed = JSON.parse(configJson);
        return typeof parsed?.fetch?.url === 'string' ? parsed.fetch.url : '';
    } catch {
        return '';
    }
}

app.get('/api/epg-sources', requireAuth, async (req: any, res: any) => {
    try {
        const result = await db.execute(`
            SELECT
                es.*,
                COALESCE(SUM(css.success_count), 0) as channels_success,
                COALESCE(SUM(css.failure_count), 0) as channels_failure,
                COALESCE(AVG(NULLIF(css.last_program_count, 0)), 0) as avg_programs,
                MAX(css.last_attempt) as last_attempt
            FROM sources es
            LEFT JOIN epg_source_channels esc ON esc.source_key = es.key
            LEFT JOIN channel_site_status css
                ON css.xmltv_id = esc.xmltv_id AND css.site = esc.site
            GROUP BY es.key
        `);
        const sources = rankEpgSources(result.rows.map((row: any) => ({
            key: String(row.key),
            provider: String(row.provider),
            site: String(row.site),
            label: String(row.label || row.site),
            enabled: Number(row.enabled) === 1,
            priority: Number(row.priority) || 0,
            grab_capable: Number(row.grab_capable) === 1,
            channelCountEstimate: row.channel_count_estimate === null || row.channel_count_estimate === undefined ? null : Number(row.channel_count_estimate),
            importedRows: Number(row.imported_rows) || 0,
            last_sync_at: row.last_sync_at ? Number(row.last_sync_at) : null,
            last_sync_status: row.last_sync_status || null,
            last_error: row.last_error || null,
            kind: row.kind || null,
            provides: row.provides ? String(row.provides).split(',') : [],
            // Never let a credential-bearing url reach the client.
            configUrl: row.config_json ? redactUrl(safeConfigUrl(String(row.config_json))) : null,
            hasCredentials: !!row.credential_ref,
            notes: row.notes || '',
            channels_success: Number(row.channels_success) || 0,
            channels_failure: Number(row.channels_failure) || 0,
            avg_programs: Math.round(Number(row.avg_programs) || 0),
            last_attempt: row.last_attempt ? Number(row.last_attempt) : null
        })));
        res.json(sources);
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/epg-sources/:key/toggle', requireAuth, async (req: any, res: any) => {
    try {
        const key = String(req.params.key);
        const enabled = req.body?.enabled === true || req.body?.enabled === 1;
        const result = await db.execute({
            sql: `UPDATE sources SET enabled = ? WHERE key = ?`,
            args: [enabled ? 1 : 0, key]
        });
        invalidateIptvOrgCache();
        res.json({ success: true, updated: result.rowsAffected || 0 });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/epg-sources/sync', requireAuth, async (req: any, res: any) => {
    try {
        updateIptvOrgData()
            .then(() => invalidateIptvOrgCache())
            .catch((e: any) => emitLog(`EPG source sync failed: ${e.message}`, 'error'));
        res.json({ success: true, message: 'EPG source sync started in background.' });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/grab/retry', requireAuth, async (req: any, res: any) => {
    try {
        if (getJobStatus().running) return res.status(409).json({ error: 'A sync is already running.' });
        const channel = await db.execute({
            sql: `SELECT COALESCE(m.epg_id,c.matched_epg_id) AS guide
                  FROM channels c LEFT JOIN manual_overrides m ON m.channel_id=c.id WHERE c.id=?`,
            args: [String(req.body.channel_id || '')]
        });
        const id = channel.rows[0]?.guide;
        if (!id) return res.status(404).json({ error: 'No guide match for that channel.' });
        res.json(await grabMissingChannels([String(id)], true));
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

const streamAnalyzer = new StreamAnalyzer();
// Latest in-memory results and progress for enabled stream checks
app.get('/api/streams/analysis', requireAuth, (_req, res) => {
    res.json(streamAnalyzer.snapshot());
});
// Cancel the running scan and keep completed results
app.delete('/api/streams/analysis', requireAuth, (_req, res) => {
    streamAnalyzer.cancel();
    res.json(streamAnalyzer.snapshot());
});
// Check enabled channels or a supplied list of enabled channel IDs
app.post('/api/streams/analysis', requireAuth, async (req, res) => {
    const ids = req.body?.ids;
    if (ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string'))) {
        res.status(400).json({error: 'Choose at least one valid channel.'});
        return;
    }
    try {
        const selected = ids && new Set<string>(ids);
        const rows = (await db.execute('SELECT id, url FROM channels WHERE enabled = 1')).rows;
        const rules = readStreamOverrides();
        const inputs = rows.filter(row => !selected || selected.has(String(row.id)))
            .map(row => ({id: String(row.id), ...streamSource(String(row.id), String(row.url), rules)}));
        if (!inputs.length) return res.status(400).json({error: 'No enabled channels selected.'});
        if (!streamAnalyzer.start(inputs)) return res.status(409).json({error: 'A scan is already running.'});
        res.status(202).json(streamAnalyzer.snapshot());
    } catch {
        res.status(500).json({error: 'Could not start the stream scan.'});
    }
});

app.get('/api/match/analysis', requireAuth, async (req: any, res: any) => {
    try {
        const channelsRes = await db.execute(`
            SELECT c.id, c.name, c.group_title, c.enabled, c.channel_number,
                COALESCE(m.epg_id,c.matched_epg_id) AS matched_epg_id,
                CASE WHEN m.epg_id IS NOT NULL THEN 'Manual Override' ELSE c.match_type END AS match_type,
                st.last_success, st.last_failure, st.consecutive_failures, st.auto_disabled,
                EXISTS (SELECT 1 FROM epg_source_channels e JOIN sources s ON s.key=e.source_key
                    WHERE e.xmltv_id=COALESCE(m.epg_id,c.matched_epg_id)
                    AND s.enabled=1 AND s.grab_capable=1 AND e.site<>'' AND e.site_id<>'') AS can_grab
            FROM channels c LEFT JOIN manual_overrides m ON m.channel_id=c.id
            LEFT JOIN channel_grab_status st ON st.xmltv_id=COALESCE(m.epg_id,c.matched_epg_id)`);
        const channels = channelsRes.rows;
        const ids = [...new Set(channels.map(ch => String(ch.matched_epg_id || '')).filter(Boolean))];
        const coverage = await guideCoverage(db, ids, Number(await getSetting('epg_days')) || 2);
        
        const total = channels.length;
        let matchedCount = 0;
        const typeBreakdown: Record<string, number> = {};
        
        for (const ch of channels) {
            if (ch.matched_epg_id) {
                matchedCount++;
                let type = 'Auto Matched';
                const matchTypeStr = String(ch.match_type || '');
                if (matchTypeStr.includes('Manual Override')) type = 'Manual Override';
                else if (matchTypeStr.includes('Exact ID')) type = 'Exact ID Match';
                else if (matchTypeStr.includes('Normalized ID')) type = 'Normalized ID Match';
                else if (matchTypeStr.includes('Exact Name')) type = 'Exact Name Match';
                else if (matchTypeStr.includes('Word-Order')) type = 'Word-Order Match';
                else if (matchTypeStr.includes('Fuzzy')) type = 'Fuzzy Match';
                
                typeBreakdown[type] = (typeBreakdown[type] || 0) + 1;
            } else {
                typeBreakdown['Unmatched'] = (typeBreakdown['Unmatched'] || 0) + 1;
            }
        }
        
        res.json({
            metrics: {
                total,
                matched: matchedCount,
                unmatched: total - matchedCount,
                match_rate: total > 0 ? Math.round((matchedCount / total) * 100) : 0
            },
            type_breakdown: typeBreakdown,
            channels: channels.map(ch => ({
                id: ch.id,
                name: ch.name,
                group: ch.group_title,
                number: ch.channel_number,
                matched_epg_id: ch.matched_epg_id,
                match_type: ch.match_type,
                can_grab: !!ch.can_grab,
                last_refresh: ch.last_success,
                failed: Number(ch.consecutive_failures) > 0,
                auto_disabled: !ch.enabled && !!ch.auto_disabled,
                coverage: coverage.get(String(ch.matched_epg_id)) || null,
                enabled: ch.enabled
            }))
        });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

/**
 * Regenerate the output files. This used to run inline in the request with no
 * concurrency check at all, so a rebuild could rewrite playlist.m3u and epg.xml
 * while a sync was midway through generating them.
 */
async function runRebuild(): Promise<void> {
    await startJob('rebuild');
    try {
        emitLog('Rebuilding output files...', 'info');
        await cleanupEpgData();
        const result = await generatePlaylistAndEpg();
        emitLog('Rebuild complete.', 'success');
        await completeJob({
            channelsProcessed: 0,
            programsProcessed: 0,
            channelsMatched: 0,
            totalChannels: 0,
            filesGenerated: (result as any)?.files || [],
            customGrabCount: 0
        });
    } catch (e: any) {
        console.error("Manual rebuild failed:", e);
        emitLog(`Rebuild failed: ${e.message}`, 'error');
        await completeJob(null, e.message);
    }
}

app.post('/api/rebuild-files', requireAuth, async (req: any, res: any) => {
    const outcome = requestJob('rebuild');
    res.json({ success: outcome.decision !== 'rejected', message: outcome.message, decision: outcome.decision });
});

/** Bytes on disk for a file or directory under DB_DIR, 0 when absent. */
function measurePath(target: string): number {
    try {
        const stat = fs.statSync(target);
        if (stat.isFile()) return stat.size;
        if (!stat.isDirectory()) return 0;
        let total = 0;
        for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
            total += measurePath(path.join(target, entry.name));
        }
        return total;
    } catch (_) {
        return 0;
    }
}

// GET /api/reset/preview?scope=... - What would this scope destroy?
app.get('/api/reset/preview', requireAuth, async (req: any, res: any) => {
    try {
        const scope = req.query.scope;
        if (!isResetScope(scope)) {
            return res.status(400).json({ error: "Unknown reset scope. Expected one of: guide, user, collection, all." });
        }

        const plan = planReset(scope);
        const tables: { table: string; rows: number }[] = [];
        for (const table of plan.tables) {
            try {
                const result = await db.execute(`SELECT COUNT(*) as c FROM ${table}`);
                tables.push({ table, rows: Number(result.rows[0].c) });
            } catch (_) {
                // Table not present in this database — nothing to clear.
            }
        }

        const paths = [...plan.files, ...plan.dirs]
            .map(name => ({ name, bytes: measurePath(path.join(DB_DIR, name)) }))
            .filter(entry => entry.bytes > 0);

        res.json({
            scope,
            summary: plan.summary,
            totalRows: tables.reduce((sum, entry) => sum + entry.rows, 0),
            totalBytes: paths.reduce((sum, entry) => sum + entry.bytes, 0),
            tables: tables.filter(entry => entry.rows > 0),
            paths
        });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/reset - Clear a declared scope, in place
app.post('/api/reset', requireAuth, async (req: any, res: any) => {
    try {
        const scope = req.body?.scope;
        if (!isResetScope(scope)) {
            return res.status(400).json({ error: "Unknown reset scope. Expected one of: guide, user, collection, all." });
        }

        // A reset mid-sync would race the pipeline writing into the tables
        // being cleared, and leave the job pointing at rows that no longer exist.
        if (getJobStatus().running) {
            return res.status(409).json({
                error: "A sync is currently running. Cancel it before resetting."
            });
        }

        const plan = planReset(scope);
        emitLog(`Resetting scope '${scope}'...`, "warning");

        // Truncate in place. The database file is never unlinked — the libsql
        // client holds it open, and deleting it would leave every subsequent
        // write going to an unlinked inode.
        let clearedTables = 0;
        for (const table of plan.tables) {
            try {
                await db.execute(`DELETE FROM ${table}`);
                clearedTables++;
            } catch (_) { /* table may not exist in this database */ }
        }
        emitLog(`Cleared ${clearedTables} table(s).`, "info");

        for (const name of plan.files) {
            const target = path.join(DB_DIR, name);
            try { if (fs.existsSync(target)) fs.unlinkSync(target); } catch (_) {}
        }
        for (const name of plan.dirs) {
            const target = path.join(DB_DIR, name);
            try {
                if (fs.existsSync(target)) {
                    fs.rmSync(target, { recursive: true, force: true });
                    emitLog(`Removed ${name}/`, "info");
                }
            } catch (_) {}
        }

        // Reclaim the freed pages without dropping the connection.
        try { await db.execute("VACUUM"); } catch (_) {}

        emitLog(`Reset complete (${scope}).`, "success");
        res.json({ success: true, scope, clearedTables });
    } catch (e: any) {
        console.error("Reset failed:", e);
        res.status(500).json({ error: e.message });
    }
});



/**
 * Every table must belong to exactly one reset scope. A table added to the
 * schema without being classified would silently survive every reset, so it is
 * surfaced at boot rather than discovered when someone's wipe leaves data behind.
 */
async function verifyResetScopeCoverage() {
    try {
        const result = await db.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
        );
        const liveTables = result.rows.map(row => String(row.name));
        const coverage = checkScopeCoverage(liveTables);

        if (coverage.unassigned.length > 0) {
            emitLog(
                `Reset scopes do not cover: ${coverage.unassigned.join(', ')}. These tables would survive every reset — classify them in reset-scopes.ts.`,
                "warning"
            );
        }
        if (coverage.duplicated.length > 0) {
            emitLog(`Reset scopes list these tables more than once: ${coverage.duplicated.join(', ')}.`, "warning");
        }
    } catch (e: any) {
        console.error("Reset scope coverage check failed:", e.message);
    }
}

let stopViewerSync: (() => void) | undefined;
async function startServer() {
    emitLog("Initializing database...", "info");
    await initDb();
    // Losing OT configuration must not turn previously private recordings into public files.
    await ot.load();
    if (ot.get() && isWeakPassword(ADMIN_PASSWORD)) throw new Error('Set a strong ADMIN_PASSWORD before connecting to OT');
    if (!ot.get() && fs.existsSync(otMarker)) {
        throw new Error('This database was connected to OT. Restore installation configuration before serving media.');
    }
    // Connecting at runtime marks the database; sync follows the connection without a restart.
    const follow = () => {
        stopViewerSync?.();
        stopViewerSync = undefined;
        const config = ot.get(), file = ot.keyFile();
        if (!config) return;
        if (!fs.existsSync(otMarker)) fs.writeFileSync(otMarker, '1', {flag:'wx',mode:0o600});
        if (file && fs.existsSync(file)) stopViewerSync = startSync(db, config, file);
    };
    ot.on('change', follow);
    follow();

    // Older databases register playlists during the schema backfill. Reconcile
    // labels and add/remove entries from the live configuration on every boot,
    // so the registry always matches settings.
    await syncPlaylistSources(await getConfiguredPlaylistUrls());

    await loadLastJobStateOnBoot();

    // One registration point for everything the queue can run.
    registerJobRunner('full_sync', runFullSync);
    registerJobRunner('playlist_reload', runPlaylistReload);
    registerJobRunner('grab', runGrab);
    registerJobRunner('guide_refresh', runGuideRefresh);
    schedule.schedule('*/15 * * * *', async () => {
        try {
            if ((await dueGuides()).size) requestJob('guide_refresh', 'schedule');
        } catch (e: any) {
            emitLog('Guide scheduling failed: ' + e.message, 'warning');
        }
    });
    registerJobRunner('rebuild', runRebuild);

    const cron = await applySyncSchedule();
    emitLog(`Automation schedule: ${describeCron(cron)}`, 'info');

    await applyOperationalSettings();
    await verifyResetScopeCoverage();
    await loadSessionsOnBoot();

    // Drop staging rows left behind by a process that died mid-import. They are
    // inert (a swap only reads its own source), but they should not accumulate.
    try {
        const [channelRows, catalogRows] = await Promise.all([
            clearAllChannelStaging(),
            clearAllStaging()
        ]);
        if (channelRows > 0 || catalogRows > 0) {
            console.log(`[Db] Cleared ${channelRows} orphaned channel and ${catalogRows} catalogue staging row(s).`);
        }
    } catch (e: any) {
        console.error('[Db] Staging cleanup failed:', e.message);
    }

    // Expire stale sessions and throttle records hourly
    setInterval(() => { void sweepSessions(); }, 60 * 60 * 1000);

    // Initialize TUI
    tui.init();

    // Emitted after the TUI is up so it is actually rendered, and mirrored to
    // stderr so it survives in container logs regardless of the TUI.
    if (isWeakPassword(ADMIN_PASSWORD)) {
        const warning = `SECURITY: ADMIN_PASSWORD is still the default ("${ADMIN_PASSWORD}"). Anyone who can reach this server can administer it — set ADMIN_PASSWORD to something private.`;
        emitLog(warning, 'warning');
        console.warn(`[Auth] ${warning}`);
    }

    // Catch-all 404 for unhandled API/File requests
    app.use((req: express.Request, res: express.Response) => {
        res.status(404).json({ error: 'Not found' });
    });

    httpServer = app.listen(PORT, () => {
        emitLog(`Server running on port ${PORT} `, "success");
    });

    // Start DVR recording scheduler
    startRecordingScheduler();

    emitLog("Server ready. Waiting for user-triggered sync.", "info");
}

startServer().catch(err => {
    console.error("Critical server failure:", err);
    process.exit(1);
});

// ── Graceful shutdown ─────────────────────────
let httpServer: import('http').Server | null = null;
let shutdownInProgress = false;

/** Upper bound on the whole drain; SIGKILL follows if we exceed it. */
const SHUTDOWN_GRACE_MS = parseInt(process.env.SHUTDOWN_GRACE_MS || '30000', 10);
const RECORDING_DRAIN_MS = Math.max(1000, SHUTDOWN_GRACE_MS - 8000);

/**
 * Stop accepting work, let in-flight recordings finalise, then exit.
 *
 * ffmpeg writes a playable MP4 when it receives SIGINT, so draining turns what
 * used to be a salvage job on next boot into an ordinary completed recording.
 */
async function shutdown(signal: string): Promise<void> {
    if (shutdownInProgress) return;
    shutdownInProgress = true;
    console.log(`Received ${signal}, shutting down gracefully...`);

    // Last resort: never hang a container stop.
    const forceExit = setTimeout(() => {
        console.error(`[Shutdown] Grace period of ${SHUTDOWN_GRACE_MS}ms exceeded; forcing exit.`);
        process.exit(1);
    }, SHUTDOWN_GRACE_MS);
    forceExit.unref();

    try {
        // 1. Stop taking on new work
        stopViewerSync?.();
        stopRecordingScheduler();
        if (activePipeline) {
            activePipeline.cancel();
        }

        // 2. Stop serving; in-flight requests are allowed to finish
        if (httpServer) {
            await new Promise<void>(resolve => httpServer!.close(() => resolve()));
            console.log('[Shutdown] HTTP server closed.');
        }

        // 3. Finalise recordings — the part that actually matters
        await drainRecordings(RECORDING_DRAIN_MS);

        // 4. Kill transcodes and release their scratch directories
        StreamManager.stopAll();

        // 5. Close the database last, once nothing else can write
        try {
            db.close();
            console.log('[Shutdown] Database closed.');
        } catch (e: any) {
            console.error('[Shutdown] Error closing database:', e.message);
        }
    } catch (e: any) {
        console.error('[Shutdown] Error during graceful shutdown:', e.message);
    }

    clearTimeout(forceExit);
    console.log('[Shutdown] Complete.');
    process.exit(0);
}

process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
process.on('SIGINT', () => { void shutdown('SIGINT'); });

// Background work must not be able to kill the server. An unhandled rejection
// in a job used to terminate the process outright — a broken dynamic import in
// the grab stage took the whole server down mid-sync, and the only evidence was
// a stack trace in the log. Report it, mark the job failed, keep serving.
process.on('unhandledRejection', (reason: any) => {
    const message = reason?.message || String(reason);
    console.error('[Server] Unhandled rejection in background work:', reason);
    emitLog(`Background job failed unexpectedly: ${message}`, 'error');
    if (getJobStatus().running) {
        completeJob(null, message).catch(() => { /* best effort */ });
    }
});

process.on('uncaughtException', (error: Error) => {
    console.error('[Server] Uncaught exception:', error);

    // Some failures are not survivable and must not be swallowed. A port
    // already in use is the clearest: the process stays up, serves nothing,
    // and anything waiting on the port sees whatever else is listening there —
    // which is exactly how an e2e run ended up testing an unrelated nginx.
    const fatalCodes = ['EADDRINUSE', 'EACCES', 'EADDRNOTAVAIL'];
    if (fatalCodes.includes((error as NodeJS.ErrnoException).code || '')) {
        console.error(`[Server] ${(error as NodeJS.ErrnoException).code} is fatal at startup; exiting.`);
        process.exit(1);
    }

    emitLog(`Unexpected error: ${error.message}`, 'error');
    if (getJobStatus().running) {
        completeJob(null, error.message).catch(() => { /* best effort */ });
    }
});

/** The numbering modes epg.ts knows how to apply. */
const CHANNEL_NUMBERING_MODES = ['list', 'auto-group', 'custom-ranges'] as const;
const DEFAULT_CHANNEL_NUMBERING_MODE = 'auto-group';

function isChannelNumberingMode(value: unknown): boolean {
    return typeof value === 'string' && (CHANNEL_NUMBERING_MODES as readonly string[]).includes(value);
}

// GET /api/config - Unified config
/**
 * The configuration, in the one shape every caller gets.
 *
 * `/api/settings` and `/api/config` used to return overlapping, differently
 * defaulted views of the same table: one applied the enrichment default and the
 * other did not, one parsed `playlist_urls` into an array and the other returned
 * the raw JSON string. Both now go through the schema.
 */
async function readConfiguration(): Promise<Record<string, unknown>> {
    const settingsRes = await db.execute("SELECT key, value FROM settings");
    const rows: Record<string, string | null> = {};
    for (const row of settingsRes.rows) {
        rows[String(row.key)] = row.value === null ? null : String(row.value);
    }

    const config = applyDefaults(rows);

    // Derived, never stored twice: `playlist_url` was written alongside
    // `playlist_urls` on every save, so the two could disagree about which
    // playlist was "the" one.
    const urls = Array.isArray(config.playlist_urls) ? config.playlist_urls as string[] : [];
    config.playlist_url = urls[0] || '';

    // Legacy field, still returned so older clients do not break.
    config.epg_urls = [];

    // Reported from the live schedule rather than the stored string, so a value
    // that failed to apply cannot be reported as if it had.
    config.sync_cron = getSyncCronExpression();

    return config;
}

app.get('/api/config', requireAuth, async (req: any, res: any) => {
    try {
        res.json(await readConfiguration());
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

/**
 * Save configuration. One validated path for every setting.
 *
 * This used to destructure six named fields, write each with its own ad-hoc
 * check, and silently drop anything it did not recognise — which is how the
 * channel numbering controls came to report success while saving nothing (S19).
 * The schema decides what exists, what type it is and what counts as valid.
 */
const saveConfiguration = async (req: any, res: any) => {
    try {
        const body = { ...(req.body || {}) };

        // `playlist_url` is derived from `playlist_urls` on read, so accept it
        // from older clients by folding it into the list rather than storing a
        // second copy that can disagree.
        if (body.playlist_url && !Array.isArray(body.playlist_urls)) {
            const existing = await getConfiguredPlaylistUrls();
            body.playlist_urls = existing.includes(body.playlist_url)
                ? existing
                : [...existing, body.playlist_url];
        }
        delete body.playlist_url;
        delete body.epg_urls; // legacy, ignored

        const result = validateSettings(body);
        if (!result.ok) {
            // Field-level, so a form can mark the offending inputs instead of
            // showing one opaque failure.
            return res.status(400).json({
                error: summariseErrors(result.errors),
                errors: result.errors
            });
        }

        for (const [key, value] of Object.entries(result.values)) {
            const definition = getSettingDefinition(key)!;
            await db.execute({
                sql: "INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
                args: [key, serializeSetting(definition, value)]
            });
        }

        // Playlists are configuration, but they are also sources. Reconcile the
        // registry in the same save so a selected playlist appears on Sources
        // without waiting for a restart.
        await syncPlaylistSources(await getConfiguredPlaylistUrls());

        // The cadence takes effect immediately; nothing here needs a restart.
        if (result.values.sync_cron !== undefined) {
            await applySyncSchedule(String(result.values.sync_cron));
            emitLog(`Automation schedule changed to: ${describeCron(String(result.values.sync_cron))}`, 'info');
        }

        if (result.values.max_active_streams !== undefined) {
            await applyOperationalSettings();
        }

        res.json({ success: true, config: await readConfiguration() });
    } catch (e: any) {
        console.error(e);
        res.status(500).json({ error: e.message });
    }
};

// Both paths, one handler — no chance of them drifting apart again.
app.post('/api/config', requireAuth, saveConfiguration);
app.post('/api/settings', requireAuth, saveConfiguration);

// GET /api/mapping - Get all current channels and their match status
app.get('/api/mapping', requireAuth, async (req: any, res: any) => {
    try {
        // Get all channels and their manual overrides
        const channelsRes = await db.execute(`
SELECT
c.*,
    mo.epg_id as override_epg_id,
    CASE WHEN mo.epg_id IS NOT NULL THEN 1 ELSE 0 END as is_overridden
            FROM channels c
            LEFT JOIN manual_overrides mo ON c.id = mo.channel_id
            ORDER BY c.match_type DESC, c.name ASC
    `);

        // To get current program, we need to compare with current time
        // EPG format: 20231223120000 +0000
        const now = new Date();
        const nowStr = now.toISOString().replace(/[-:T]/g, '').slice(0, 14) + " +0000";

        // Optimization: Get current programs for all matched channels
        // We'll do this in a second query to avoid a massive join that might be slow
        const programsRes = await db.execute({
            sql: `
                SELECT channel_id, title 
                FROM epg_programs
                WHERE start <= ? AND stop > ?
    `,
            args: [nowStr, nowStr]
        });

        const progMap = new Map();
        for (const p of programsRes.rows) {
            progMap.set(String(p.channel_id), String(p.title));
        }

        // Also get icons from epg_channels if missing in channel
        const epgIconsRes = await db.execute("SELECT id, icon FROM epg_channels");
        const iconMap = new Map();
        for (const r of epgIconsRes.rows) {
            if (r.icon) iconMap.set(String(r.id), String(r.icon));
        }

        // GET LATEST GRAB STATUS
        const grabLogsRes = await db.execute(`
                SELECT xmltv_id, success, message, timestamp 
                FROM grab_logs 
                WHERE id IN(SELECT MAX(id) FROM grab_logs GROUP BY xmltv_id)
            `);
        const statusMap = new Map();
        for (const r of grabLogsRes.rows) {
            statusMap.set(String(r.xmltv_id), {
                success: Boolean(r.success),
                message: String(r.message),
                timestamp: Number(r.timestamp)
            });
        }

        const rows = channelsRes.rows.map(row => {
            const matchedId = (row.is_overridden ? row.override_epg_id : row.matched_epg_id) as string;
            return {
                ...row,
                current_program: matchedId ? (progMap.get(matchedId) || 'No Program Data') : null,
                epg_icon: matchedId ? iconMap.get(matchedId) : null,
                last_grab: matchedId ? statusMap.get(matchedId) : null
            };
        });

        res.json(rows);
    } catch (e: any) {
        console.error(e);
        res.status(500).json({ error: e.message });
    }
});

// POST /api/override - Save a manual override
app.post('/api/override', requireAuth, async (req: any, res: any) => {
    try {
        const { channel_id, epg_id } = req.body;
        if (!channel_id) throw new Error("Missing channel_id");

        if (epg_id) {
            await db.execute({
                sql: "INSERT OR REPLACE INTO manual_overrides (channel_id, epg_id) VALUES (?, ?)",
                args: [channel_id, epg_id]
            });
            // Immediately grab EPG data for the newly matched channel in the background.
            // This avoids having to wait for the next full sync.
            (async () => {
                try {
                    emitLog(`Grabbing EPG for newly matched channel: ${epg_id}`, "info");
                    await grabMissingChannels([String(epg_id)], true);
                    emitLog(`EPG grab complete for: ${epg_id}`, "success");
                } catch (e: any) {
                    emitLog(`EPG grab failed for ${epg_id}: ${e.message}`, "error");
                }
            })();
        } else {
            await db.batch([
                { sql: 'DELETE FROM manual_overrides WHERE channel_id = ?', args: [channel_id] },
                { sql: 'UPDATE channels SET matched_epg_id=NULL, match_type=NULL WHERE id=?', args: [channel_id] }
            ], 'write');
        }
        res.json({ success: true });
    } catch (e: any) {
        console.error(e);
        res.status(500).json({ error: e.message });
    }
});

// POST /api/channels/toggle - Enable/Disable channels (supports bulk)
app.post('/api/channels/toggle', requireAuth, async (req: any, res: any) => {
    try {
        const { ids, enabled } = req.body;
        if (!ids || !Array.isArray(ids)) throw new Error("Missing or invalid ids array");

        const newStatus = enabled ? 1 : 0;
        const placeholders = ids.map(() => "?").join(",");

        await db.execute({
            sql: `UPDATE channels SET enabled = ? WHERE id IN(${placeholders})`,
            args: [newStatus, ...ids]
        });

        if (newStatus === 1) {
            // Check if any of these newly enabled channels need guide data
            const missing = await db.execute({
                sql: `
                    SELECT DISTINCT COALESCE(mo.epg_id, c.matched_epg_id) as xmltv_id 
                    FROM channels c
                    LEFT JOIN manual_overrides mo ON c.id = mo.channel_id
                    LEFT JOIN epg_programs p ON COALESCE(mo.epg_id, c.matched_epg_id) = p.channel_id
                    WHERE c.id IN (${placeholders})
                    AND (c.matched_epg_id IS NOT NULL OR mo.epg_id IS NOT NULL)
                    AND p.channel_id IS NULL
                `,
                args: [...ids]
            });
            const grabIds = missing.rows.map(r => String(r.xmltv_id));
            if (grabIds.length > 0) {
                grabMissingChannels(grabIds, true).catch(err => {
                    console.error("Grab on toggle failed:", err);
                });
            }
        }

        res.json({ success: true });
    } catch (e: any) {
        console.error(e);
        res.status(500).json({ error: e.message });
    }
});

// GET /api/channels - Get all channels (lightweight list for admin UI)
app.get('/api/channels', requireAuth, async (req: any, res: any) => {
    try {
        const result = await db.execute(`
            SELECT 
                c.*,
                mo.epg_id as override_epg_id,
                CASE WHEN mo.epg_id IS NOT NULL THEN 1 ELSE 0 END as is_overridden
            FROM channels c
            LEFT JOIN manual_overrides mo ON c.id = mo.channel_id
            ORDER BY c.channel_number, c.name
        `);
        res.json(result.rows);
    } catch (e: any) {
        console.error(e);
        res.status(500).json({ error: e.message });
    }
});

// PUT /api/channels/:id - Update a channel's settings
app.put('/api/channels/:id', requireAuth, async (req: any, res: any) => {
    try {
        const channelId = req.params.id;
        const { name, url, tvg_id, tvg_logo, group_title, channel_number, enabled } = req.body;

        const updates: string[] = [];
        const args: any[] = [];

        if (name !== undefined) { updates.push("name = ?"); args.push(name); }
        if (url !== undefined) { updates.push("url = ?"); args.push(url); }
        if (tvg_id !== undefined) { updates.push("tvg_id = ?"); args.push(tvg_id); }
        if (tvg_logo !== undefined) { updates.push("tvg_logo = ?"); args.push(tvg_logo); }
        if (group_title !== undefined) { updates.push("group_title = ?"); args.push(group_title); }
        if (channel_number !== undefined) { updates.push("channel_number = ?"); args.push(channel_number); }
        if (enabled !== undefined) { updates.push("enabled = ?"); args.push(enabled ? 1 : 0); }

        if (updates.length === 0) {
            return res.status(400).json({ error: "No fields to update" });
        }

        args.push(channelId);
        await db.execute({
            sql: `UPDATE channels SET ${updates.join(", ")} WHERE id = ?`,
            args
        });

        res.json({ success: true });
    } catch (e: any) {
        console.error(e);
        res.status(500).json({ error: e.message });
    }
});

// GET /api/channels/favorites - Get all favorite channel IDs
app.get('/api/channels/favorites', async (req, res) => {
    try {
        const result = await db.execute("SELECT channel_id, created_at FROM channel_favorites ORDER BY created_at DESC");
        res.json(result.rows.map(r => r.channel_id));
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// Favourites and hidden channels are viewer-scope display preferences, not
// system configuration. Reads were already public; the writes required an admin
// token and failed silently for anyone watching, so the state quietly diverged
// per device. Both directions are now viewer scope.

// POST /api/channels/favorites - Add channel to favorites
app.post('/api/channels/favorites', async (req: any, res: any) => {
    try {
        const { channel_id } = req.body;
        if (!channel_id) {
            return res.status(400).json({ error: "Missing channel_id" });
        }
        await db.execute({
            sql: "INSERT OR REPLACE INTO channel_favorites (channel_id) VALUES (?)",
            args: [channel_id]
        });
        res.json({ success: true });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// DELETE /api/channels/favorites/:id - Remove channel from favorites
app.delete('/api/channels/favorites/:id', async (req: any, res: any) => {
    try {
        const channelId = req.params.id;
        await db.execute({
            sql: "DELETE FROM channel_favorites WHERE channel_id = ?",
            args: [channelId]
        });
        res.json({ success: true });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/channels/hidden - Get all hidden channel IDs
app.get('/api/channels/hidden', async (req, res) => {
    try {
        const result = await db.execute("SELECT channel_id, created_at FROM channel_hidden ORDER BY created_at DESC");
        res.json(result.rows.map(r => r.channel_id));
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/channels/hidden - Hide a channel
app.post('/api/channels/hidden', async (req: any, res: any) => {
    try {
        const { channel_id } = req.body;
        if (!channel_id) {
            return res.status(400).json({ error: "Missing channel_id" });
        }
        await db.execute({
            sql: "INSERT OR REPLACE INTO channel_hidden (channel_id) VALUES (?)",
            args: [channel_id]
        });
        res.json({ success: true });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// DELETE /api/channels/hidden/:id - Unhide a channel
app.delete('/api/channels/hidden/:id', async (req: any, res: any) => {
    try {
        const channelId = req.params.id;
        await db.execute({
            sql: "DELETE FROM channel_hidden WHERE channel_id = ?",
            args: [channelId]
        });
        res.json({ success: true });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/iptv-org/playlists - List local iptv-org playlists
app.get('/api/iptv-org/playlists', requireAuth, async (req: any, res: any) => {
    try {
        const targetDir = path.join(DB_DIR, 'iptv-org-playlists');
        if (!fs.existsSync(targetDir)) {
            await updateIptvOrgPlaylists();
        }
        
        // Built-in presets come from the source catalogue — one list, not the
        // three hand-copied ones this used to be.
        const playlists: any[] = getFastSources().map(source => ({
            ...describePlaylist(source.fetch.url || ''),
            name: `${source.label} (All Channels)`,
            url: source.fetch.url,
            label: source.label,
            category: source.category,
            provider: source.id.replace(/^fast-/, ''),
            channelCountEstimate: source.channelCountEstimate
        }));
        const folders = ['countries', 'categories', 'languages', 'regions'];
        
        for (const folder of folders) {
            const folderPath = path.join(targetDir, folder);
            if (fs.existsSync(folderPath)) {
                const files = fs.readdirSync(folderPath).filter(f => f.endsWith('.m3u'));
                files.forEach(f => {
                    const url = `/files/iptv-org-playlists/${folder}/${f}`;
                    const meta = describePlaylist(url);
                    playlists.push({
                        ...meta,
                        name: f.replace('.m3u', '').toUpperCase() + ` (${folder})`
                    });
                });
            }
        }
        res.json(playlists);
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// ── Sources API ───────────────────────────────
// Backs the Sources screen: both source families, probe-before-write, and
// portable descriptors.

app.get('/api/sources', requireAuth, async (req: any, res: any) => {
    try {
        res.json(await listSources());
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

/**
 * Inspect a source without writing anything. Runs on a probe context so it
 * does not store conditional validators — otherwise the first real sync after
 * adding would answer 304 and the source would look empty.
 */
app.post('/api/sources/probe', requireAuth, async (req: any, res: any) => {
    try {
        const descriptor = req.body?.descriptor || req.body;
        const validation = validateDescriptor(descriptor);
        if (!validation.valid) {
            return res.status(400).json({ ok: false, errors: validation.errors });
        }

        registerBuiltInAdapters();
        const normalized = normalizeDescriptor(descriptor);
        const adapter = getAdapter(normalized.kind);
        if (!adapter) {
            return res.status(400).json({
                ok: false,
                errors: [`No adapter is registered for kind "${normalized.kind}"`]
            });
        }

        const result = await adapter.probe(normalized, createProbeContext(normalized.id));
        res.json(result);
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

app.post('/api/sources', requireAuth, async (req: any, res: any) => {
    try {
        const result = await addSource(req.body?.descriptor || req.body);
        if (!result.ok) {
            return res.status(400).json({ error: (result.errors || []).join('; '), errors: result.errors });
        }
        res.json({ success: true, key: result.key });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/sources/:key/toggle', requireAuth, async (req: any, res: any) => {
    try {
        const enabled = req.body?.enabled === true || req.body?.enabled === 1;
        const updated = await setSourceEnabled(String(req.params.key), enabled);
        if (!updated) return res.status(404).json({ error: 'Source not found' });
        invalidateIptvOrgCache();
        res.json({ success: true, enabled });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/sources/:key/priority', requireAuth, async (req: any, res: any) => {
    try {
        const priority = Number(req.body?.priority);
        if (!Number.isFinite(priority)) {
            return res.status(400).json({ error: 'priority must be a number' });
        }
        const updated = await setSourcePriority(String(req.params.key), priority);
        if (!updated) return res.status(404).json({ error: 'Source not found' });
        res.json({ success: true, priority });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.delete('/api/sources/:key', requireAuth, async (req: any, res: any) => {
    try {
        const result = await removeSource(String(req.params.key));
        if (!result.removed) return res.status(404).json({ error: 'Source not found' });
        emitLog(`Removed source ${req.params.key} and ${result.programmes} programme(s) it supplied.`, 'info');
        res.json({ success: true, programmesRemoved: result.programmes });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/sources/export', requireAuth, async (req: any, res: any) => {
    try {
        res.json({ version: 1, exportedAt: new Date().toISOString(), sources: await exportSources() });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/sources/import', requireAuth, async (req: any, res: any) => {
    try {
        const descriptors = Array.isArray(req.body?.sources) ? req.body.sources : req.body;
        if (!Array.isArray(descriptors)) {
            return res.status(400).json({ error: 'Expected an array of descriptors, or { sources: [...] }' });
        }
        res.json(await importSources(descriptors));
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/sources/catalog - Built-in sources the UI can offer to add
app.get('/api/sources/catalog', requireAuth, async (req: any, res: any) => {
    try {
        const configured = await db.execute("SELECT key, config_json FROM sources");
        const configuredUrls = new Set<string>();
        for (const row of configured.rows) {
            if (!row.config_json) continue;
            try {
                const url = JSON.parse(String(row.config_json))?.fetch?.url;
                if (url) configuredUrls.add(String(url));
            } catch (_) { /* skip unparseable descriptors */ }
        }

        res.json(getBuiltInCatalog().map(source => ({
            id: source.id,
            kind: source.kind,
            label: source.label,
            provides: source.provides,
            category: source.category,
            host: source.host,
            url: source.fetch.url,
            channelCountEstimate: source.channelCountEstimate,
            added: configuredUrls.has(source.fetch.url || '')
        })));
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/iptv-org/update-playlists - Force update iptv-org playlists
app.post('/api/iptv-org/update-playlists', requireAuth, async (req: any, res: any) => {
    try {
        await updateIptvOrgPlaylists();
        res.json({ success: true });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/playlists - List all configured playlist URLs with channel counts
app.get('/api/playlists', requireAuth, async (req: any, res: any) => {
    try {
        const urls = await getConfiguredPlaylistUrls();
        const activeUrl = urls[0];

        // Get channel counts per source_url
        const counts = await db.execute('SELECT source_url, COUNT(*) as count FROM channels GROUP BY source_url');
        const countMap = new Map(counts.rows.map(r => [String(r.source_url), Number(r.count)]));
        const playlists = urls.map(url => ({
            ...describePlaylist(url, countMap.get(url) || 0),
            count: countMap.get(url) || 0,
            active: url === activeUrl
        }));

        res.json({
            items: playlists,
            summary: summarizePlaylistScope(playlists)
        });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/playlists - Add a new playlist URL and import channels
app.post('/api/playlists', requireAuth, async (req: any, res: any) => {
    try {
        const { url } = req.body;
        if (!url) {
            return res.status(400).json({ error: "Missing playlist URL" });
        }

        // Validate URL format
        try {
            new URL(url);
        } catch (_) {
            return res.status(400).json({ error: "Invalid URL format" });
        }

        // Get current playlist URLs
        const urls = await getConfiguredPlaylistUrls();

        // Check if already exists
        if (urls.includes(url)) {
            return res.status(400).json({ error: "Playlist URL already exists" });
        }

        // Add to list
        urls.push(url);
        await db.execute({
            sql: "INSERT OR REPLACE INTO settings (key, value) VALUES ('playlist_urls', ?)",
            args: [JSON.stringify(urls)]
        });

        // Also set as active playlist_url if first one
        if (urls.length === 1) {
            await db.execute({
                sql: "INSERT OR REPLACE INTO settings (key, value) VALUES ('playlist_url', ?)",
                args: [url]
            });
        }

        await syncPlaylistSources(urls);
        // Import channels in background
        (async () => {
            try {
                emitLog("Importing channels from new playlist", "info");
                const count = await updatePlaylist(configuredPlaylist(url));
                emitLog(`Imported ${count} channels from ${url}`, "success");
            } catch (e: any) {
                emitLog(`Failed to import playlist ${url}: ${e.message}`, "error");
            }
        })();

        res.json({ success: true, message: "Playlist added, importing channels in background." });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// DELETE /api/playlists - Remove a playlist URL
app.delete('/api/playlists', requireAuth, async (req: any, res: any) => {
    try {
        const { url } = req.query;
        if (!url) {
            return res.status(400).json({ error: "Missing playlist URL" });
        }

        const urlStr = Array.isArray(url) ? url[0] : url;

        // Get current playlist URLs
        const urls = await getConfiguredPlaylistUrls();

        const index = urls.indexOf(urlStr);
        if (index === -1) {
            return res.status(404).json({ error: "Playlist URL not found" });
        }

        // Remove from list
        urls.splice(index, 1);
        await db.execute({
            sql: "INSERT OR REPLACE INTO settings (key, value) VALUES ('playlist_urls', ?)",
            args: [JSON.stringify(urls)]
        });

        await syncPlaylistSources(urls);
        // Delete channels from this source
        await db.execute({
            sql: "DELETE FROM channels WHERE source_url = ?",
            args: [urlStr]
        });

        // Clear active playlist if it was the removed one
        const activeUrl = await getSetting('playlist_url');
        if (activeUrl === urlStr) {
            const newActive = urls.length > 0 ? urls[0] : null;
            await db.execute({
                sql: "INSERT OR REPLACE INTO settings (key, value) VALUES ('playlist_url', ?)",
                args: [newActive]
            });
        }

        res.json({ success: true });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// ── DVR Endpoints ─────────────────────────────

app.get('/api/dvr', requireAuth, async (req: any, res: any) => {
    try {
        const result = await db.execute("SELECT * FROM scheduled_recordings ORDER BY start_time DESC");
        res.json(result.rows);
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/dvr', requireAuth, async (req: any, res: any) => {
    try {
        const {
            channel_id,
            channel_name,
            program_title,
            start_time: requestedStart,
            end_time: requestedEnd,
            stream_url,
            thumbnail,
            sub_title,
            episode_num,
            description,
            rating,
            category,
            record_series,
            series_scope = 'channel'
        } = req.body;

        if (!channel_id) {
            return res.status(400).json({ error: 'Channel ID is required' });
        }

        if (record_series && (!['channel', 'guide'].includes(series_scope) ||
            typeof program_title !== 'string' || !program_title.trim())) {
            return res.status(400).json({ error: 'A series needs a guide title and a valid channel scope' });
        }

        // Validate channel exists and is enabled
        const chanCheck = await db.execute({
            sql: 'SELECT enabled, name, url FROM channels WHERE id = ?',
            args: [channel_id],
        });
        if (chanCheck.rows.length === 0) {
            return res.status(404).json({ error: 'Channel not found' });
        }
        if (chanCheck.rows[0].enabled === 0) {
            return res.status(400).json({ error: 'Cannot schedule recording on a disabled channel' });
        }

        const start_time = toIsoTime(requestedStart);
        const end_time = toIsoTime(requestedEnd);
        const window = parseWindow(start_time, end_time);
        if (!window) return res.status(400).json({ error: 'Invalid recording times' });
        if (window.endMs <= Date.now()) {
            return res.status(400).json({ error: 'That programme has already finished' });
        }

        // Tell the user now, rather than letting the recording fail at start time
        const retention = await getRetentionPolicy();
        const freeBytes = getFreeSpaceBytes();
        if (!meetsFreeSpaceFloor(freeBytes, retention.minFreeBytes)) {
            return res.status(507).json({
                code: 'INSUFFICIENT_STORAGE',
                error: `Not enough free space to record: ${formatBytes(freeBytes)} available, ${formatBytes(retention.minFreeBytes)} required. Delete some recordings and try again.`
            });
        }

        const resolvedChannelName = channel_name || (chanCheck.rows[0].name as string);
        const resolvedStreamUrl = stream_url || (chanCheck.rows[0].url as string);

        // One transaction keeps the selected airing and its rule together. Reusing
        // an already booked airing must still allow adding a broader series rule.
        const ruleArgs = [series_scope, channel_id, program_title];
        const ruleQuery = `SELECT id FROM dvr_series_rules WHERE scope = ?
            AND (scope = 'guide' OR channel_id = ?) AND LOWER(TRIM(series_title)) = LOWER(TRIM(?))
            ORDER BY id LIMIT 1`;
        const results = await db.batch([
            ...(record_series ? [{
                sql: `INSERT INTO dvr_series_rules (channel_id, series_title, scope)
                      SELECT ?, TRIM(?), ? WHERE NOT EXISTS (${ruleQuery})`,
                args: [channel_id, program_title, series_scope, ...ruleArgs]
            }, { sql: ruleQuery, args: ruleArgs }] : []),
            {
                sql: `INSERT INTO scheduled_recordings (
                    channel_id, channel_name, program_title, start_time, end_time, stream_url,
                    thumbnail, sub_title, episode_num, description, rating, category, status, series_rule_id
                ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ${record_series ? '(' + ruleQuery + ')' : 'NULL'}
                  WHERE NOT EXISTS (SELECT 1 FROM scheduled_recordings
                    WHERE channel_id = ? AND LOWER(TRIM(program_title)) = LOWER(TRIM(?))
                    AND start_time = ? AND status != 'failed')`,
                args: [
                    channel_id, resolvedChannelName, program_title, start_time, end_time, resolvedStreamUrl,
                    thumbnail || null, sub_title || null, episode_num || null, description || null,
                    rating || null, category || null, ...(record_series ? ruleArgs : []),
                    channel_id, program_title, start_time
                ]
            }
        ], 'write');
        if (!record_series && !results[0].rowsAffected) {
            return res.status(409).json({ error: 'A recording for this program is already scheduled' });
        }
        // Start the selected airing before expanding a potentially large series.
        // This also lets the first refresh see recording instead of scheduled.
        await checkScheduledRecordings();
        const seriesEpisodesScheduled = record_series
            ? await autoScheduleSeriesRules(Number(results[1].rows[0].id)) : 0;

        res.json({ success: true, seriesEpisodesScheduled });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/recordings/system - Public read-only DVR listing for the watch UI
app.get('/api/recordings/system', async (req: any, res: any) => {
    try {
        const viewer = res.locals.viewer;
        const result = await db.execute({sql: `
            SELECT
                sr.*,
                ${viewer ? 'EXISTS(SELECT 1 FROM viewer_recordings WHERE recording=sr.id AND owner=?) AS owned,' : ''}

                c.name as channel_fallback_name,
                c.tvg_logo as channel_logo,
                ep.icon as program_icon
            FROM scheduled_recordings sr
            LEFT JOIN channels c ON c.id = sr.channel_id
            LEFT JOIN manual_overrides mo ON mo.channel_id = sr.channel_id
            LEFT JOIN epg_programs ep
                ON ep.channel_id = COALESCE(mo.epg_id, c.matched_epg_id)
                AND ep.title = sr.program_title
                AND ep.start = strftime('%Y%m%d%H%M%S', sr.start_time) || ' +0000'
            ${viewer ? 'WHERE ' + recordingAccess : hideViewerRecordings(req, res) ? 'WHERE ' + notViewerOwned : ''}
            ORDER BY sr.start_time DESC
        `, args: viewer ? [viewer, viewer, viewer] : []});
        res.json(result.rows.map((row: any) => ({...mapSystemRecordingRow(row), ...(viewer ? {owned:!!row.owned} : {})})));
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// Stream completed DVR recording file for in-browser playback
app.get('/api/dvr/stream/:filename', async (req: any, res: any) => {
    try {
        const filePath = safeRecordingPath(req.params.filename);
        if (!filePath) {
            return res.status(400).json({ error: 'Invalid recording filename' });
        }
        if (!fs.existsSync(filePath)) {
            return res.status(404).send('Recording file not found');
        }
        res.sendFile(filePath);
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// ── Series Rules API ──
app.get('/api/dvr/series-rules', requireAuth, async (req: any, res: any) => {
    try {
        // upcoming_count tells the user the rule is actually doing something;
        // a rule with zero upcoming episodes is the symptom they need to see.
        const result = await db.execute(`
            SELECT r.*, c.name as channel_name,
                   (SELECT COUNT(*) FROM scheduled_recordings sr
                     WHERE sr.series_rule_id = r.id
                       AND sr.status = 'scheduled') AS upcoming_count
            FROM dvr_series_rules r
            LEFT JOIN channels c ON c.id = r.channel_id
            ORDER BY r.created_at DESC
        `);
        res.json(result.rows);
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.delete('/api/dvr/series-rules/:id', requireAuth, async (req: any, res: any) => {
    try {
        const id = parseInt(req.params.id);
        const cancel = req.query.cancelUpcoming === '1' || req.query.cancelUpcoming === 'true';
        // Preserve manual bookings. If another rule covers this showing, hand
        // ownership to it instead of cancelling and rebooking on the next pass.
        const [removed, , deleted] = await db.batch([
            { sql: 'DELETE FROM dvr_series_rules WHERE id = ?', args: [id] },
            {
                sql: `UPDATE scheduled_recordings AS sr SET series_rule_id = COALESCE((
                    SELECT MIN(r.id) FROM dvr_series_rules r
                    WHERE (r.scope = 'guide' OR r.channel_id = sr.channel_id)
                      AND LOWER(TRIM(r.series_title)) = LOWER(TRIM(sr.program_title))
                ), ?) WHERE sr.series_rule_id = ? AND sr.status = 'scheduled'`,
                args: [cancel ? id : null, id]
            },
            { sql: "DELETE FROM scheduled_recordings WHERE series_rule_id = ? AND status = 'scheduled'", args: [id] }
        ], 'write');
        if (!removed.rowsAffected) return res.status(404).json({ error: 'No such series rule' });
        const cancelled = deleted.rowsAffected;
        res.json({ success: true, cancelled });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/dvr/series-rules/run', requireAuth, async (req: any, res: any) => {
    try {
        const scheduled = await autoScheduleSeriesRules();
        res.json({ success: true, scheduled });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/dvr/stop/:id', requireAuth, async (req: any, res: any) => {
    try {
        const id = parseInt(req.params.id);
        await stopRecording(id);
        res.json({ success: true });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.delete('/api/dvr/:id', requireAuth, async (req: any, res: any) => {
    try {
        const id = parseInt(req.params.id);
        await cancelRec(id);
        res.json({ success: true });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/dvr/:id/retry - Put a failed or missed recording back on the schedule.
// Only meaningful while the window is still open, which the classifier decides
// rather than the caller.
app.post('/api/dvr/:id/retry', requireAuth, async (req: any, res: any) => {
    try {
        const id = parseInt(req.params.id);
        const result = await db.execute({
            sql: 'SELECT status, start_time, end_time FROM scheduled_recordings WHERE id = ?',
            args: [id],
        });
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'No such recording' });
        }

        const rec = result.rows[0];
        if (rec.status !== 'failed' && rec.status !== 'missed') {
            return res.status(409).json({ error: `Only a failed or missed recording can be retried (this one is ${rec.status})` });
        }

        const verdict = classifySchedule(
            parseWindow(rec.start_time as string, rec.end_time as string),
            Date.now(),
            await getRecordingPadding()
        );
        if (verdict.action === 'missed') {
            return res.status(409).json({ error: 'That programme has finished — there is nothing left to record' });
        }

        await db.execute({
            sql: "UPDATE scheduled_recordings SET status = 'scheduled', error_message = NULL WHERE id = ?",
            args: [id],
        });
        await checkScheduledRecordings();

        res.json({ success: true });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/dvr/settings - Retention and padding.
// These were read by the recorder from the moment retention landed but there
// was nowhere to set them; the defaults were the only reachable values.
app.post('/api/dvr/settings', requireAuth, async (req: any, res: any) => {
    try {
        const { retention_mode, retention_days, size_budget_gb, min_free_gb,
                padding_start_seconds, padding_end_seconds } = req.body || {};

        const writes: Array<[string, string]> = [];

        if (retention_mode !== undefined) {
            if (!RETENTION_MODES.includes(retention_mode)) {
                return res.status(400).json({ error: `retention_mode must be one of: ${RETENTION_MODES.join(', ')}` });
            }
            writes.push(['dvr_retention_mode', String(retention_mode)]);
        }

        const numeric: Array<[string, any, string, number]> = [
            ['dvr_retention_days', retention_days, 'retention_days', 1],
            ['dvr_size_budget_gb', size_budget_gb, 'size_budget_gb', 1],
            ['dvr_min_free_gb', min_free_gb, 'min_free_gb', 0],
            ['dvr_padding_start_seconds', padding_start_seconds, 'padding_start_seconds', 0],
            ['dvr_padding_end_seconds', padding_end_seconds, 'padding_end_seconds', 0]
        ];

        for (const [key, raw, label, min] of numeric) {
            if (raw === undefined) continue;
            const value = Number(raw);
            if (!Number.isFinite(value) || value < min) {
                return res.status(400).json({ error: `${label} must be a number of at least ${min}` });
            }
            writes.push([key, String(Math.floor(value))]);
        }

        for (const [key, value] of writes) {
            await db.execute({
                sql: 'INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)',
                args: [key, value]
            });
        }

        res.json({
            success: true,
            retention: await getRetentionPolicy(),
            padding: await getRecordingPadding()
        });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/dvr/storage - Volume usage, plus the share taken by recordings
app.get('/api/dvr/storage', requireAuth, async (req: any, res: any) => {
    try {
        const recordingsDir = path.join(DB_DIR, 'recordings');
        let recordingsBytes = 0;
        if (fs.existsSync(recordingsDir)) {
            const files = fs.readdirSync(recordingsDir).filter(f => f.endsWith('.mp4') || f.includes('.part'));
            for (const f of files) {
                try {
                    recordingsBytes += fs.statSync(path.join(recordingsDir, f)).size;
                } catch (_) {}
            }
        }

        // usedBytes/totalBytes describe the volume, so the gauge reflects real
        // disk pressure rather than the recordings folder in isolation.
        const { totalBytes, freeBytes, usedBytes } = getVolumeUsage();
        const policy = await getRetentionPolicy();

        res.json({
            usedBytes,
            totalBytes,
            freeBytes,
            recordingsBytes,
            retention: {
                mode: policy.mode,
                maxAgeDays: policy.maxAgeDays,
                minFreeBytes: policy.minFreeBytes,
                budgetBytes: policy.budgetBytes
            },
            padding: await getRecordingPadding()
        });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/recordings - List all recordings
app.get('/api/recordings', requireAuth, async (req: any, res: any) => {
    try {
        const recordingsDir = path.join(DB_DIR, 'recordings');
        
        if (!fs.existsSync(recordingsDir)) {
            return res.json([]);
        }
        
        const files = fs.readdirSync(recordingsDir)
            .filter(f => f.endsWith('.mp4'))
            .map(f => {
                const filePath = path.join(recordingsDir, f);
                const stats = fs.statSync(filePath);
                return {
                    filename: f,
                    size: stats.size,
                    created: stats.birthtime.toISOString(),
                    url: `/files/recordings/${f}`
                };
            })
            .sort((a, b) => new Date(b.created).getTime() - new Date(a.created).getTime());
        
        res.json(files);
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// DELETE /api/recordings/:filename - Delete a recording
app.delete('/api/recordings/:filename', requireAuth, async (req: any, res: any) => {
    try {
        const filePath = safeRecordingPath(req.params.filename);
        if (!filePath) {
            return res.status(400).json({ error: "Invalid recording filename" });
        }
        if (!fs.existsSync(filePath)) {
            return res.status(404).json({ error: "Recording not found" });
        }

        fs.unlinkSync(filePath);
        res.json({ success: true });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/search-epg - Search available EPG channels
app.get('/api/search-epg', requireAuth, async (req: any, res: any) => {
    try {
        const q = req.query.q as string;
        if (!q || q.length < 2) return res.json([]);

        // An override links a guide ID, so show the best provider once per ID.
        const term = '%' + q.trim() + '%';
        const result = await db.execute({
            sql: `WITH candidates AS (
                    SELECT e.xmltv_id AS id, e.name AS display_name, e.site, e.source_key, s.priority
                    FROM epg_source_channels e JOIN sources s ON s.key = e.source_key
                    WHERE s.enabled = 1 AND s.grab_capable = 1 AND (e.name LIKE ? OR e.xmltv_id LIKE ?)
                    UNION ALL
                    SELECT e.id, e.display_name, s.label, e.source, s.priority
                    FROM epg_channels e JOIN sources s ON s.key = e.source
                    WHERE s.enabled = 1 AND (e.display_name LIKE ? OR e.id LIKE ?)
                ), ranked AS (
                    SELECT *, ROW_NUMBER() OVER (PARTITION BY id ORDER BY priority DESC, site, display_name) AS rank
                    FROM candidates
                )
                SELECT id, display_name, site, source_key FROM ranked WHERE rank = 1
                ORDER BY (id = ? COLLATE NOCASE) DESC, (display_name = ? COLLATE NOCASE) DESC,
                         priority DESC, display_name, id LIMIT 50`,
            args: [term, term, term, term, q.trim(), q.trim()]
        });

        res.json(result.rows);
    } catch (e: any) {
        console.error(e);
        res.status(500).json({ error: e.message });
    }
});

// ============================================
// IMDb Metadata Enrichment API Endpoints
// (No API key required - uses free IMDb datasets)
// ============================================

// GET /api/metadata/stats - Get metadata enrichment statistics
app.get('/api/metadata/stats', requireAuth, async (req: any, res: any) => {
    try {
        const stats = await getEnrichmentStats();
        const enabled = await isEnrichmentEnabled();
        res.json({ ...stats, enabled });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/metadata/enrich - Manually trigger metadata enrichment
app.post('/api/metadata/enrich', requireAuth, async (req: any, res: any) => {
    try {
        const enabled = await isEnrichmentEnabled();
        if (!enabled) {
            return res.status(400).json({
                error: 'Metadata enrichment is not enabled. Enable it in configuration first.'
            });
        }

        // Run in background
        enrichProgramsWithMetadata().catch(err => {
            console.error("Manual enrichment failed:", err);
            emitLog(`Enrichment failed: ${err.message} `, "error");
        });

        res.json({ success: true, message: 'Enrichment started in background.' });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/metadata/clear-cache - Clear metadata cache
app.post('/api/metadata/clear-cache', requireAuth, async (req: any, res: any) => {
    try {
        await clearMetadataCache();
        res.json({ success: true });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/metadata/refresh-data - Force refresh IMDb datasets
app.post('/api/metadata/refresh-data', requireAuth, async (req: any, res: any) => {
    try {
        // Run in background since it's a large download
        refreshImdbData().catch(err => {
            console.error("IMDb data refresh failed:", err);
            emitLog(`IMDb refresh failed: ${err.message} `, "error");
        });

        res.json({ success: true, message: 'IMDb data refresh started in background.' });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/metadata/config - Save metadata configuration (no API key needed)
app.post('/api/metadata/config', requireAuth, async (req: any, res: any) => {
    try {
        const { enabled } = req.body;

        if (enabled !== undefined) {
            await db.execute({
                sql: "INSERT OR REPLACE INTO settings (key, value) VALUES ('metadata_enrichment_enabled', ?)",
                args: [enabled ? 'true' : 'false']
            });
        }

        res.json({ success: true });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/metadata/config', requireAuth, async (req: any, res: any) => {
    try {
        const enabledRes = await db.execute("SELECT value FROM settings WHERE key = 'metadata_enrichment_enabled'");
        const stats = await getEnrichmentStats();

        res.json({
            enabled: enabledRes.rows.length > 0 && enabledRes.rows[0].value === 'true',
            ...stats
        });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

/**
 * Fetch and update playlist channels from URL
 * Supports multiple playlists - merges and deduplicates channels
 */
/** Every configured playlist url, preferring the array and falling back to the legacy single key. */
/**
 * Push settings that live in module state into the modules that use them, so a
 * saved value takes effect without a restart. `MAX_ACTIVE_STREAMS` was an
 * environment variable only — reachable to whoever ran the container, and to
 * nobody else.
 */
async function applyOperationalSettings(): Promise<void> {
    const config = await readConfiguration();
    const requested = Number(config.max_active_streams);
    const applied = setMaxActiveStreams(requested);
    if (applied !== requested) {
        // Mirrored to the console: at boot this runs before tui.init(), so an
        // emitLog alone would never be rendered.
        const message = `Stream limit stays at ${applied}: MAX_ACTIVE_STREAMS is set in the environment (setting asks for ${requested}).`;
        console.warn(`[Config] ${message}`);
        emitLog(message, 'warning');
    } else {
        console.log(`[Config] Stream limit: ${applied} concurrent transcodes.`);
    }
}

async function getConfiguredPlaylistUrls(): Promise<string[]> {
    const urlsStr = await getSetting('playlist_urls');
    let urls: string[] = [];
    try { urls = urlsStr ? JSON.parse(urlsStr) : []; } catch (_) { urls = []; }

    // `playlist_url` is no longer written — it is derived from this list on
    // read. Still consulted here so a database written by an older build does
    // not lose its playlist.
    const legacy = await getSetting('playlist_url');
    if (legacy && !urlsStr) urls.push(legacy);

    return Array.isArray(urls) ? urls.map(url => String(url || '').trim()).filter(Boolean) : [];
}

function configuredPlaylist(url: string): SourceDescriptor {
    return {id: 'playlist:' + url, kind: 'm3u', label: 'Configured playlist', provides: ['channels'],
        enabled: true, priority: 0, fetch: {url, timeoutMs: 30000}};
}

// Full sync and playlist-only reload must see the same enabled inputs.
// The registry stores redacted display URLs, so fetch the original descriptor.
async function playlistInputs(): Promise<SourceDescriptor[]> {
    const configured = await getConfiguredPlaylistUrls();
    const sources = await listSources();
    const byKey = new Map(sources.map(source => [source.key, source]));
    const inputs = new Map<string, SourceDescriptor>();
    for (const url of configured) {
        const source = configuredPlaylist(url);
        const record = byKey.get(source.id);
        if (record && !record.enabled) continue;
        if (record) source.label = record.label;
        inputs.set(url, source);
    }
    for (const source of sources) {
        if (!source.enabled || !source.provides.includes('channels') || source.key.startsWith('playlist:')) continue;
        if (source.kind !== 'm3u' && source.kind !== 'bundle') continue;
        const descriptor = await getSourceDescriptor(source.key);
        const url = descriptor?.fetch.url;
        if (descriptor && url && !inputs.has(url)) inputs.set(url, descriptor);
    }
    return [...inputs.values()];
}

async function updatePlaylist(source: SourceDescriptor) {
    const sourceKey = source.id;
    const url = source.fetch.url!;
    try {
        emitLog(formatMemorySnapshot('playlist import start', process.memoryUsage(), { source: source.label }), 'info');
        registerBuiltInAdapters();
        const adapter = getAdapter(source.kind);
        if (!adapter?.fetchLineup) throw new Error('No playlist adapter registered');

        // Cache existing channel state so user settings (enabled, EPG matches,
        // channel numbers) survive the refresh.
        const currentData = await db.execute("SELECT id, name, url, enabled, matched_epg_id, match_type, channel_number, source_url, tvg_id FROM channels");
        const indexes = buildPlaylistImportIndexes(currentData.rows as any[], url);
        const ctx = createAdapterContext(sourceKey, {
            useValidators: source.fetch.conditional !== false,
            readValidators: currentData.rows.some(row => row.source_url === url)
        });

        // Rows stream into staging and are swapped in only once the whole
        // playlist has parsed. The previous implementation deleted this
        // source's channels first, so an interrupted import left them gone.
        await beginChannelStaging(url);

        let count = 0;
        let pendingRows: PlaylistChannelRow[] = [];
        const INSERT_BATCH_SIZE = 250;

        const flushRows = async () => {
            if (pendingRows.length === 0) return;
            await stageChannelRows(pendingRows);
            pendingRows = [];
        };

        for await (const item of adapter.fetchLineup(source, ctx)) {
            const record = createPlaylistChannelRecord({
                name: item.name,
                url: item.url,
                tvgId: item.tvgId,
                tvgName: item.tvgName,
                tvgLogo: item.tvgLogo,
                groupTitle: item.groupTitle
            }, indexes, url, count + 1);

            pendingRows.push(record.row);
            count++;

            if (pendingRows.length >= INSERT_BATCH_SIZE) {
                await flushRows();
            }
        }

        await flushRows();

        // A 304 means the playlist is unchanged — not that it is empty.
        if (ctx.lastFetchNotModified) {
            await discardChannelStaging(url);
            const existing = await db.execute({
                sql: 'SELECT COUNT(*) as c FROM channels WHERE source_url = ?',
                args: [url]
            });
            const kept = Number(existing.rows[0]?.c || 0);
            await recordSourceSync(sourceKey, { rows: kept, status: 'success' });
            emitLog(`Playlist unchanged since last fetch; keeping ${kept} channel(s).`, 'info');
            return kept;
        }

        const swap = await commitChannelStaging(url);
        if (!swap.swapped) throw new Error(swap.reason || 'Import kept previous channels');
        if (count > 0) await ctx.commitValidators();

        await recordSourceSync(sourceKey, { rows: count, status: count > 0 ? 'success' : 'empty' });
        emitLog(formatMemorySnapshot('playlist import complete', process.memoryUsage(), { source: source.label, imported: count }), 'info');
        emitLog(`Updated playlist. Total channels: ${count}`, "success");
        return count;
    } catch (e: any) {
        // The live channel set is untouched — staging is discarded instead.
        await discardChannelStaging(url).catch(() => { /* best effort */ });
        await recordSourceSync(sourceKey, { status: 'failed', error: e.message }).catch(() => { /* best effort */ });
        console.error("Playlist update failed:", e);
        emitLog(`Playlist update failed: ${e.message}`, "error");
        throw e;
    }
}


// POST /api/metadata/search-tvmaze - Search for shows
app.post('/api/metadata/search-tvmaze', requireAuth, async (req: any, res: any) => {
    try {
        const { query } = req.body;
        if (!query) throw new Error("Missing query");
        const results = await searchTVMazeShows(query);
        res.json(results);
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/metadata/override - Save a metadata override
app.post('/api/metadata/override', requireAuth, async (req: any, res: any) => {
    try {
        const { title, tvmaze_id, show_name, genres, rating } = req.body;
        if (!title) throw new Error("Missing title");

        const normalized = normalizeTitle(title);

        if (tvmaze_id) {
            await db.execute({
                sql: "INSERT OR REPLACE INTO metadata_overrides (title_normalized, tvmaze_id, show_name, genres, rating) VALUES (?, ?, ?, ?, ?)",
                args: [normalized, tvmaze_id, show_name, genres, rating]
            });

            // Also update the programs immediately? 
            // The enrichment process will pick it up on next run, but maybe we should apply it now?
            // Let's at least mark matching programs as not enriched so they get picked up? 
            // Or just allow re-enrichment.
            await db.execute({
                sql: "UPDATE epg_programs SET enriched = 0 WHERE title = ?",
                args: [title]
            });
        } else {
            await db.execute({
                sql: "DELETE FROM metadata_overrides WHERE title_normalized = ?",
                args: [normalized]
            });
        }
        res.json({ success: true });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// ============================================
// Production-Ready API Endpoints
// ============================================

// GET /api/health - Health check endpoint
app.get('/api/health', async (req, res) => {
    try {
        const [channelCount, programCount, lastSync] = await Promise.all([
            db.execute("SELECT COUNT(*) as c FROM channels WHERE enabled = 1"),
            db.execute("SELECT COUNT(*) as c FROM epg_programs"),
            db.execute("SELECT MAX(timestamp) as ts FROM grab_logs")
        ]);

        res.json({
            status: 'healthy',
            channels: Number(channelCount.rows[0].c),
            programs: Number(programCount.rows[0].c),
            lastGrab: lastSync.rows[0].ts ? new Date(Number(lastSync.rows[0].ts)).toISOString() : null,
            uptime: process.uptime()
        });
    } catch (e: any) {
        res.status(500).json({ status: 'unhealthy', error: e.message });
    }
});

// GET /api/version - pinned version + build metadata for in-app upgrade checks
app.get('/api/version', (req, res) => {
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const pkg = require('../package.json');
        res.json({
            version: pkg.version || null,
            commit: process.env.GIT_SHA || process.env.GITHUB_SHA || null,
            buildTime: process.env.BUILD_TIME || null
        });
    } catch (e: any) {
        res.json({ version: null, commit: null, buildTime: null });
    }
});

// GET /api/update/check - compare pinned version vs latest GitHub release (for in-app upgrade banner)
app.get('/api/update/check', async (req, res) => {
    try {
        const pkg = require('../package.json');
        const current = String(pkg.version || '0.0.0');
        // Fetch latest release from GitHub (cached, no auth)
        const resp = await axios.get('https://api.github.com/repos/cjrutherford/epg-manager/releases/latest', {
            headers: { 'Accept': 'application/vnd.github+json', 'User-Agent': 'tuner-daemon-update-check' },
            timeout: 5000
        });
        const latestTag = String(resp.data?.tag_name || resp.data?.name || '').replace(/^v/, '');
        const latest = latestTag || null;
        const updateAvailable = latest ? latest !== current : false;
        res.json({
            current,
            latest,
            updateAvailable,
            releaseUrl: resp.data?.html_url || null,
            publishedAt: resp.data?.published_at || null,
            // Pinned pull command for docs/UI
            pullCommand: latest ? `TAG=${latest} docker compose pull && TAG=${latest} docker compose up -d` : null,
            inContainerUpgradeEnabled: process.env.ENABLE_IN_APP_UPGRADE === '1'
        });
    } catch (e: any) {
        // GitHub API may be rate-limited or offline – don't fail the page
        try {
            const pkg = require('../package.json');
            res.json({ current: pkg.version || null, latest: null, updateAvailable: false, error: e.message });
        } catch {
            res.json({ current: null, latest: null, updateAvailable: false, error: e.message });
        }
    }
});

// POST /api/update/apply - one-click pull when docker.sock is mounted and ENABLE_IN_APP_UPGRADE=1
app.post('/api/update/apply', requireAuth, async (req: any, res: any) => {
    if (process.env.ENABLE_IN_APP_UPGRADE !== '1') {
        return res.status(403).json({ error: 'In-container upgrade is disabled. Set ENABLE_IN_APP_UPGRADE=1 and mount /var/run/docker.sock:ro' });
    }
    const tag = String(req.body?.tag || '').trim();
    if (!tag) return res.status(400).json({ error: 'Missing tag' });
    // Basic semver / edge validation
    if (!/^[\w.\-]+$/.test(tag)) return res.status(400).json({ error: 'Invalid tag' });
    const image = `ghcr.io/cjrutherford/epg-manager:${tag}`;
    try {
        const { execSync } = require('child_process');
        // Use docker CLI if available inside container (requires docker.sock)
        execSync(`docker pull ${image}`, { timeout: 120000, stdio: 'pipe' });
        res.json({ success: true, message: `Pulled ${image}. Run: TAG=${tag} docker compose up -d on the host to restart.` });
    } catch (e: any) {
        res.status(500).json({ error: e.message || String(e) });
    }
});

// GET /api/stats - Comprehensive statistics
app.get('/api/stats', async (req, res) => {
    try {
        const stats = await Promise.all([
            db.execute("SELECT COUNT(*) as c FROM channels"),
            db.execute("SELECT COUNT(*) as c FROM channels WHERE enabled = 1"),
            db.execute(`SELECT COUNT(*) as c FROM channels c LEFT JOIN manual_overrides m ON m.channel_id=c.id
                        WHERE COALESCE(m.epg_id,c.matched_epg_id,'') <> '' AND c.enabled = 1`),
            db.execute("SELECT COUNT(*) as c FROM epg_programs"),
            db.execute("SELECT COUNT(DISTINCT channel_id) as c FROM epg_programs"),
            db.execute(`SELECT COUNT(*) as c FROM channels c LEFT JOIN manual_overrides m ON m.channel_id=c.id
                        JOIN channel_grab_status g ON g.xmltv_id=COALESCE(m.epg_id,c.matched_epg_id)
                        WHERE c.enabled=0 AND g.auto_disabled=1`),
            db.execute("SELECT COUNT(*) as c FROM tvmaze_cache"),
            db.execute("SELECT COUNT(*) as c FROM epg_programs WHERE enriched = 1")
        ]);

        res.json({
            channels: {
                total: Number(stats[0].rows[0].c),
                enabled: Number(stats[1].rows[0].c),
                matched: Number(stats[2].rows[0].c),
                autoDisabled: Number(stats[5].rows[0].c)
            },
            programs: {
                total: Number(stats[3].rows[0].c),
                channels: Number(stats[4].rows[0].c),
                enriched: Number(stats[7].rows[0].c)
            },
            metadata: {
                cachedShows: Number(stats[6].rows[0].c)
            }
        });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/has-data - Lightweight check: does the system have any channel/EPG data?
// No auth required so the dashboard can show the empty-state prompt before login.
app.get('/api/has-data', async (req, res) => {
    try {
        const [ch, prog, playlistSources, grabTs, sourceTs] = await Promise.all([
            db.execute("SELECT COUNT(*) as c FROM channels"),
            db.execute("SELECT COUNT(*) as c FROM epg_programs"),
            db.execute(`SELECT 1 FROM sources WHERE enabled = 1 AND kind IN ('m3u','bundle')
                        AND provides LIKE '%channels%' LIMIT 1`),
            db.execute("SELECT MAX(timestamp) as ts FROM grab_logs WHERE success = 1"),
            db.execute("SELECT MAX(last_sync_at) as ts FROM sources WHERE enabled = 1 AND provides LIKE '%guide%' AND last_sync_status IN ('success', 'empty')")
        ]);
        const lastGuideAt = Math.max(
            Number(grabTs.rows[0]?.ts || 0),
            Number(sourceTs.rows[0]?.ts || 0)
        ) || null;
        res.json({
            hasChannels: Number(ch.rows[0].c) > 0,
            hasPrograms: Number(prog.rows[0].c) > 0,
            hasPlaylist: playlistSources.rows.length > 0,
            lastGuideAt,
            isEmpty: Number(ch.rows[0].c) === 0 && Number(prog.rows[0].c) === 0
        });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});
app.get('/api/channels/auto-disabled', requireAuth, async (req: any, res: any) => {
    try {
        const channels = await getAutoDisabledChannels();
        res.json(channels);
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/channels/re-enable - Re-enable auto-disabled channels
app.post('/api/channels/re-enable', requireAuth, async (req: any, res: any) => {
    try {
        const { xmltv_ids } = req.body;
        if (!xmltv_ids || !Array.isArray(xmltv_ids)) {
            throw new Error("Missing or invalid xmltv_ids array");
        }

        const count = await reEnableChannels(xmltv_ids);
        res.json({ success: true, count });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// ============================================
// Streaming UI API Endpoints
// ============================================

// GET /api/categories - Get distinct channel categories with counts
app.get('/api/categories', async (req, res) => {
    try {
        const result = await db.execute(`
            SELECT group_title, COUNT(*) as count 
            FROM channels 
            WHERE enabled = 1 AND group_title IS NOT NULL AND group_title != ''
            GROUP BY group_title 
            ORDER BY group_title ASC
    `);
        res.json(result.rows);
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/guide - EPG guide grid data for the streaming UI
app.get('/api/guide', async (req, res) => {
    try {
        const startParam = req.query.start as string;
        const hours = parseInt(req.query.hours as string) || 3;
        const category = req.query.category as string;
        const categoriesParam = req.query.categories as string; // comma-separated multi-select

        // Calculate time window
        const startTime = startParam ? new Date(startParam) : new Date();
        const endTime = new Date(startTime.getTime() + hours * 60 * 60 * 1000);

        // Format times for EPG comparison (YYYYMMDDHHMMSS +0000)
        const fmtTime = (d: Date) => {
            return d.toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000';
        };
        const startStr = fmtTime(startTime);
        const endStr = fmtTime(endTime);
        const nowStr = fmtTime(new Date());

        // Get enabled channels with stream URLs
        let channelQuery = `
SELECT
c.id, c.name, c.group_title, c.url, c.tvg_id, c.tvg_logo, c.channel_number,
    COALESCE(mo.epg_id, c.matched_epg_id) as effective_epg_id
            FROM channels c
            LEFT JOIN manual_overrides mo ON c.id = mo.channel_id
            WHERE c.enabled = 1 AND c.url IS NOT NULL AND c.url != ''
    `;
        const args: any[] = [];

        // Support multi-category filtering (comma-separated)
        if (categoriesParam) {
            const cats = categoriesParam.split(',').map(c => c.trim()).filter(Boolean);
            if (cats.length > 0) {
                const placeholders = cats.map(() => '?').join(',');
                channelQuery += ` AND c.group_title IN(${placeholders})`;
                args.push(...cats);
            }
        } else if (category && category !== 'all') {
            channelQuery += ` AND c.group_title = ? `;
            args.push(category);
        }

        channelQuery += ` ORDER BY c.channel_number ASC, c.name ASC`;

        const channelsRes = await db.execute({ sql: channelQuery, args });
        const displayRows = dedupeChannelsForDisplay(channelsRes.rows as any[]);

        // Collect all EPG IDs to fetch programs in one query
        const epgIds = [...new Set(displayRows
            .map(c => String(c.effective_epg_id || ''))
            .filter(Boolean))];

        // Get programs in the time window for all channels
        const programsMap = new Map<string, any[]>();
        if (epgIds.length > 0) {
            // SQLite has a bound-variable limit (often 999). A library with
            // 1,000+ matched channels produced a 500 here because the single
            // IN(...) list exceeded it. Query in bounded chunks and merge.
            const CHUNK = 400;
            for (let offset = 0; offset < epgIds.length; offset += CHUNK) {
                const chunk = epgIds.slice(offset, offset + CHUNK);
                const placeholders = chunk.map(() => '?').join(',');
                const programsRes = await db.execute({
                    sql: `
                        SELECT channel_id, title, desc, sub_title, episode_num,
    category, rating, icon, start, stop, tmdb_poster
                        FROM epg_programs
                        WHERE channel_id IN(${placeholders})
                        AND stop > ? AND start < ?
    ORDER BY start ASC
            `,
                    args: [...chunk, startStr, endStr]
                });

                for (const prog of programsRes.rows) {
                    const chId = String(prog.channel_id);
                    if (!programsMap.has(chId)) programsMap.set(chId, []);
                    programsMap.get(chId)!.push(prog);
                }
            }
        }

        // Also get EPG channel icons
        const epgIconsRes = await db.execute("SELECT id, icon FROM epg_channels");
        const iconMap = new Map<string, string>();
        for (const r of epgIconsRes.rows) {
            if (r.icon) iconMap.set(String(r.id), String(r.icon));
        }

        // Build response
        const channels = displayRows.map(c => {
            const epgId = c.effective_epg_id ? String(c.effective_epg_id) : null;
            const programs = epgId ? (programsMap.get(epgId) || []) : [];
            const currentProg = programs.find((p: any) => p.start <= nowStr && p.stop > nowStr);

            return {
                id: c.id,
                name: c.name,
                group_title: c.group_title,
                channel_number: c.channel_number,
                logo: c.tvg_logo || (epgId ? iconMap.get(epgId) : null) || null,
                stream_url: `/api/channel/${c.id}/stream`,
                epg_id: epgId,
                current_program: currentProg ? {
                    title: currentProg.title,
                    description: currentProg.desc,
                    sub_title: currentProg.sub_title,
                    episode_num: currentProg.episode_num,
                    start: currentProg.start,
                    stop: currentProg.stop,
                    icon: currentProg.icon || currentProg.tmdb_poster,
                    category: currentProg.category,
                } : null,
                programs: programs.map((p: any) => ({
                    title: p.title,
                    description: p.desc,
                    sub_title: p.sub_title,
                    episode_num: p.episode_num,
                    start: p.start,
                    stop: p.stop,
                    icon: p.icon || p.tmdb_poster,
                    category: p.category,
                    rating: p.rating,
                }))
            };
        });

        res.json({
            start: startTime.toISOString(),
            end: endTime.toISOString(),
            channels
        });
    } catch (e: any) {
        console.error("Guide API error:", e);
        res.status(500).json({ error: e.message });
    }
});

// GET /api/channel/:id/programs - Full schedule for one channel (next 24h)
app.get('/api/channel/:id/programs', async (req, res) => {
    try {
        const channelId = req.params.id;

        // Get the channel and its effective EPG ID
        const chRes = await db.execute({
            sql: `
                SELECT c.id, c.name, c.group_title, c.channel_number, c.tvg_logo, COALESCE(mo.epg_id, c.matched_epg_id) as effective_epg_id
                FROM channels c
                LEFT JOIN manual_overrides mo ON c.id = mo.channel_id
                WHERE c.id = ?
    `,
            args: [channelId]
        });

        if (chRes.rows.length === 0) {
            return res.status(404).json({ error: 'Channel not found' });
        }

        const channel = chRes.rows[0];
        const epgId = channel.effective_epg_id ? String(channel.effective_epg_id) : null;

        if (!epgId) {
            return res.json({ channel, programs: [] });
        }

        const now = new Date();
        const end = new Date(now.getTime() + 24 * 60 * 60 * 1000);
        const fmtTime = (d: Date) => d.toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000';

        const programsRes = await db.execute({
            sql: `
                SELECT title, desc, sub_title, episode_num, category,
    rating, icon, start, stop, tmdb_poster
                FROM epg_programs
                WHERE channel_id = ? AND stop > ? AND start < ?
    ORDER BY start ASC
            `,
            args: [epgId, fmtTime(now), fmtTime(end)]
        });

        res.json({
            channel: {
                id: channel.id,
                name: channel.name,
                group_title: channel.group_title,
                channel_number: channel.channel_number,
                logo: channel.tvg_logo,
                stream_url: `/api/channel/${channel.id}/stream`,
            },
            programs: programsRes.rows.map(p => ({
                title: p.title,
                description: p.desc,
                sub_title: p.sub_title,
                episode_num: p.episode_num,
                start: p.start,
                stop: p.stop,
                icon: p.icon || p.tmdb_poster,
                category: p.category,
                rating: p.rating,
            }))
        });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/recordings/active - Get currently active/upcoming recordings
app.get('/api/recordings/active', requireAuth, async (req: any, res: any) => {
    try {
        const result = await db.execute(
            `SELECT * FROM scheduled_recordings WHERE status IN('scheduled', 'recording') ORDER BY start_time ASC`
        );
        res.json(result.rows);
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});
