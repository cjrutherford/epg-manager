import { db } from '../db';
import { emitLog, emitProgress, emitProgressComplete } from '../events';
// Imported statically. These were dynamic `import('./grabber.js')` calls, which
// do not resolve when the server runs from source under ts-node — the specifier
// points at a .js file that only exists after a build. The rejection was
// unhandled, so `npm run dev` died the moment a sync reached the grab stage.
// Neither module imports this one, so there is no cycle to avoid.
import { grabSiteBatch, cancelAllGrabProcesses } from './grabber';
import { autoScheduleSeriesRules } from '../recorder';
import { recordChannelGrabResult, type BatchGrabResult, type GrabRequest } from './grabber';
import { guideCoverage } from './guide-refresh';
import { enrichProgramsWithMetadata } from './metadata';
import { formatMemorySnapshot } from './memory';
import { guideCountry, guideLookupIds } from './guide-matching';
import { rankMappings, siteCoolingDown, filterNewQueueIds, getGrabBatchSizeForSite, prioritizeGrabSites } from './pipeline-utils';

export class PipelineQueue {
    // Group tasks by site for batched grabs
    private grabBatches = new Map<string, GrabRequest[]>();
    private alternatives = new Map<string, (GrabRequest & { site: string })[]>();
    private received = new Set<string>();
    private attempted = new Set<string>();
    private attempts = 0;
    private programs = 0;
    private fresh = 0;
    private alreadyCovered = 0;
    private partial = 0;
    private deferred = 0;
    private coolingSites = new Set<string>();
    private scanning = false;
    private finished = false;
    private enrichQueue: string[] = [];
    private isCancelled = false;
    private queuedGrabIds = new Set<string>();
    private queuedEnrichIds = new Set<string>();

    // Concurrency tracking
    private activeGrabs = 0;
    private activeEnriches = 0;
    private isProcessingGrabQueue = false;

    // Configurable limits — lowered to reduce peak memory pressure
    // during concurrent EPG grabs and TVMaze enrichment
    private readonly MAX_CONCURRENT_GRABS = 1;
    private readonly MAX_CONCURRENT_ENRICHES = 1;

    // Stats and Progress

    private totalToGrab = 0;
    /** Matched channels no enabled grab-capable source covers. */
    private noSourceIds = new Set<string>();
    private grabsCompleted = 0;
    private grabsSuccessful = 0;
    private grabsFailed = 0;

    // Share one window across channels. Starting it on the first cache miss
    // avoids charging playlist downloads or matching against the lookup time.
    private lookupDeadline?: number;
    private lookupsDeferred = false;
    private readonly allowLookup = () => {
        if (this.isCancelled) return false;
        this.lookupDeadline ??= Date.now() + 120_000;
        if (Date.now() < this.lookupDeadline) return true;
        if (!this.lookupsDeferred) {
            this.lookupsDeferred = true;
            emitLog('TVMaze lookup limit reached (2 minutes). Using cached metadata and leaving new titles pending.', 'info');
        }
        return false;
    };

    private totalToEnrich = 0;
    private enrichesCompleted = 0;
    private enrichesSuccessful = 0;

    private epgDays: string;

    // Promise management to allow awaiting the whole pipeline
    private isMatchingComplete = false;
    private resolvePipeline!: () => void;
    private pipelinePromise: Promise<void>;

    constructor(epgDays: string, private readonly force = false, private readonly targeted = false) {
        this.epgDays = epgDays;
        this.pipelinePromise = new Promise((resolve) => {
            this.resolvePipeline = resolve;
        });
    }

    public async enqueueMatched(xmltvIds: string[]) {
        if (this.isCancelled) return;
        const uniqueIds = filterNewQueueIds(xmltvIds, this.queuedGrabIds);
        if (uniqueIds.length === 0) return;

        // totalToGrab is incremented per resolved id below, not here. Counting
        // every id up front meant channels with no grab-capable source were
        // included in the denominator but never queued, so grabsCompleted could
        // never reach totalToGrab and the phase never rendered as complete (R5).
        emitLog(formatMemorySnapshot('pipeline enqueue matched', process.memoryUsage(), {
            queued: uniqueIds.length,
            totalQueued: this.totalToGrab,
            uniqueQueuedIds: this.queuedGrabIds.size
        }), 'info');

        const chunkSize = 400;
        for (let i = 0; i < uniqueIds.length; i += chunkSize) {
            const chunk = uniqueIds.slice(i, i + chunkSize);
            // Keep the requested ID for storage, coverage and provider history.
            // A provider's catalogue may still use a former station ID.
            const pairs = chunk.flatMap(id => guideLookupIds(id).map(key => [id, key]));
            // Rank enabled sources once. Fall back only for missing dates.
            const res = await db.execute({
                sql: `
                    WITH requested(id, lookup_id) AS (VALUES ${pairs.map(() => '(?,?)').join(',')})
                    SELECT requested.id AS xmltv_id, esc.site, esc.site_id, esc.lang, status.last_success, status.last_failure, health.failure_count, health.last_attempt
                    FROM requested JOIN epg_source_channels esc ON esc.xmltv_id = requested.lookup_id
                    JOIN sources es ON es.key = esc.source_key
                    LEFT JOIN site_status health ON health.site = esc.site
                    LEFT JOIN channel_grab_status status ON status.xmltv_id = requested.id
                    LEFT JOIN channel_site_status css
                      ON css.xmltv_id = requested.id AND css.site = esc.site
                    WHERE es.enabled = 1
                    AND es.grab_capable = 1
                    AND esc.site <> ''
                    AND esc.site_id <> ''
                    ORDER BY
                      CASE WHEN (COALESCE(css.success_count, 0) + COALESCE(css.failure_count, 0)) > 0
                        THEN CAST(COALESCE(css.success_count, 0) AS REAL) / (COALESCE(css.success_count, 0) + COALESCE(css.failure_count, 0))
                        ELSE 0.5
                      END DESC,
                      COALESCE(css.last_program_count, 0) DESC,
                      es.priority DESC,
                      COALESCE(es.channel_count_estimate, 0) DESC,
                      esc.site ASC, esc.site_id ASC
                `,
                args: pairs.flat()
            });
            
            if (this.isCancelled) return;
            const recent = new Set<string>();
            const cooling = new Set<string>();
            for (const row of res.rows) {
                const xmltvId = String(row.xmltv_id);
                const site = String(row.site);
                const options = this.alternatives.get(xmltvId) || [];
                if (!this.force && (this.coolingSites.has(site) ||
                    siteCoolingDown(Number(row.failure_count), Number(row.last_attempt)))) {
                    cooling.add(xmltvId);
                    continue;
                }
                options.push({ xmltvId, site, site_id: String(row.site_id), lang: String(row.lang || 'en') });
                this.alternatives.set(xmltvId, options);
                if (!this.force && Number(row.last_success) > Date.now() - 6 * 3600000 &&
                    Number(row.last_success) >= Number(row.last_failure || 0)) recent.add(xmltvId);
            }
            const check = chunk.filter(id => recent.has(id) || !this.alternatives.has(id));
            const coverage = await guideCoverage(db, check, Number(this.epgDays) || 2);
            if (this.isCancelled) return;
            for (const id of chunk) {
                const options = this.alternatives.get(id);
                if (options) this.alternatives.set(id, rankMappings(options, guideCountry(id)));
                if (!options && coverage.get(id)?.complete) {
                    this.alreadyCovered++;
                } else if (coverage.get(id)?.complete) {
                    this.fresh++;
                    this.alternatives.delete(id);
                } else if (this.queueNext(id)) {
                    this.totalToGrab++;
                } else if (cooling.has(id)) {
                    this.deferred++;
                } else {
                    this.noSourceIds.add(id);
                }
            }
        }

        this.processGrabQueue();
        this.emitGrabProgress();
    }

    private queueNext(id: string, dates?: string[]) {
        const options = this.alternatives.get(id);
        let next = options?.shift();
        while (next && this.coolingSites.has(next.site)) next = options?.shift();
        if (!next || this.isCancelled) return false;
        const { site, ...request } = next;
        const batch = this.grabBatches.get(site) || [];
        batch.push({ ...request, dates, fillGaps: this.received.has(id) });
        this.grabBatches.set(site, batch);
        return true;
    }

    private async applyResults(batch: GrabRequest[], results: BatchGrabResult[]) {
        const byId = new Map(results.map(result => [result.xmltvId, result]));
        for (const request of batch) {
            if (this.isCancelled) return;
            const id = request.xmltvId;
            const result = byId.get(id);
            if (!result?.skipped) {
                this.attempted.add(id);
                this.attempts++;
            }
            this.programs += result?.programCount || 0;
            if (result?.success) this.received.add(id);
            const missing = result?.missingDates?.length ? result.missingDates : request.dates;
            const incomplete = !result?.success || !!result.missingDates?.length;
            if (incomplete && this.queueNext(id, missing)) continue;
            this.alternatives.delete(id);
            const success = this.received.has(id);
            if (success) {
                if (incomplete) this.partial++;
                this.grabsSuccessful++;
                if (filterNewQueueIds([id], this.queuedEnrichIds).length) {
                    this.totalToEnrich++;
                    this.enrichQueue.push(id);
                }
            } else if (!this.attempted.has(id)) this.deferred++;
            else this.grabsFailed++;
            this.grabsCompleted++;
            if (this.attempted.has(id)) {
                await recordChannelGrabResult(id, success).catch(err =>
                    emitLog('Could not save guide status for ' + id + ': ' + err.message, 'warning'));
            }
        }
        this.processEnrichQueue();
    }

    private hasEnrichedExistingChannels = false;

    public async setMatchingComplete(totalScanned: number, totalMatched: number, totalUnmatched?: number) {
        if (this.isCancelled) return;

        // Finish registration before allowing a fast worker to settle the job.
        if (!this.targeted) {
            const all = await db.execute(`
                SELECT DISTINCT COALESCE(mo.epg_id, c.matched_epg_id) AS xmltv_id
                FROM channels c LEFT JOIN manual_overrides mo ON c.id = mo.channel_id
                WHERE c.enabled = 1 AND COALESCE(mo.epg_id, c.matched_epg_id, '') <> ''
            `);
            await this.enqueueMatched(all.rows.map(r => String(r.xmltv_id)));
        }
        if (this.isCancelled) return;
        this.isMatchingComplete = true;
        const unmatched = totalUnmatched !== undefined ? totalUnmatched : Math.max(0, totalScanned - totalMatched);
        emitProgressComplete('match', `Matching complete: ${totalMatched} matched, ${unmatched} unmatched (${totalScanned}/${totalScanned})`, totalScanned);

        this.emitGrabProgress();
        this.checkPipelineComplete();
    }

    private async enrichAllExistingChannels() {
        try {
            const result = await db.execute(`
                SELECT DISTINCT channel_id FROM epg_programs
                WHERE channel_id IS NOT NULL AND enriched = 0
            `);

            if (this.isCancelled) return;
            const channelIds = result.rows.map(r => String(r.channel_id)).filter(Boolean);

            if (channelIds.length === 0) {
                return;
            }

            const freshIds = filterNewQueueIds(channelIds, this.queuedEnrichIds);
            for (const id of freshIds) {
                this.totalToEnrich++;
                this.enrichQueue.push(id);
            }

            this.processEnrichQueue();
        } catch (err: any) {
            console.error('[Pipeline] Error queuing existing channels for enrichment:', err.message);
        }
    }

    public waitForCompletion(): Promise<void> {
        this.checkPipelineComplete();
        return this.pipelinePromise;
    }

    private processGrabQueue() {
        if (this.isProcessingGrabQueue || this.isCancelled) return;
        this.isProcessingGrabQueue = true;

        try {
            while (!this.isCancelled && this.activeGrabs < this.MAX_CONCURRENT_GRABS && this.grabBatches.size > 0) {
                // Pick a site that has a batch to process
                const orderedSites = prioritizeGrabSites(Array.from(this.grabBatches.keys()));
                const nextSite = orderedSites[0];
                if (!nextSite) break;

                const channels = this.grabBatches.get(nextSite)!;
                const batchSize = Math.min(channels.length, getGrabBatchSizeForSite(nextSite));
                const batch = channels.splice(0, batchSize);
                
                // If this site has no more channels, remove it from the map
                if (channels.length === 0) {
                    this.grabBatches.delete(nextSite);
                }

                this.activeGrabs++;
                this.emitGrabProgress();

                emitLog(`[Pipeline] Grabbing EPG batch for site ${nextSite} (${batch.length} channels)`, 'info');
                emitLog(formatMemorySnapshot('pipeline site batch start', process.memoryUsage(), {
                    site: nextSite,
                    batch: batch.length,
                    remainingSites: this.grabBatches.size,
                    epgDays: this.epgDays
                }), 'info');

                // Call the batched grabber
                Promise.resolve().then(() => {
                    if (this.isCancelled) {
                        this.activeGrabs--;
                        this.checkPipelineComplete();
                        return;
                    }
                    return grabSiteBatch(nextSite, batch, this.epgDays, this.force)
                        .catch(err => {
                            if (!this.isCancelled) emitLog('Grab failed for ' + nextSite + ': ' + err.message, 'warning');
                            return [];
                        })
                        .then((results: BatchGrabResult[]) => {
                            if (results.length && results.every(r => r.skipped)) {
                                this.coolingSites.add(nextSite);
                                // There may be hundreds of queued channels for a
                                // newly cooled site. Route them without forking.
                                const pending = this.grabBatches.get(nextSite) || [];
                                this.grabBatches.delete(nextSite);
                                for (const item of pending) {
                                    if (this.queueNext(item.xmltvId, item.dates)) continue;
                                    batch.push(item);
                                    results.push({ xmltvId: item.xmltvId, success: false, skipped: true });
                                }
                            }
                            return this.applyResults(batch, results);
                        })
                        .finally(() => {
                            this.activeGrabs--;
                            this.emitGrabProgress();
                            emitLog(formatMemorySnapshot('pipeline site batch complete', process.memoryUsage(), {
                                site: nextSite,
                                completed: this.grabsCompleted,
                                successful: this.grabsSuccessful,
                                failed: this.grabsFailed
                            }), 'info');
                            // Hint GC after each batch to reclaim XML parse buffers
                            if (global.gc) { try { global.gc(); } catch (_) {} }
                            this.processGrabQueue();
                            this.checkPipelineComplete();
                        });
                });
            }
        } finally {
            this.isProcessingGrabQueue = false;
        }
    }

    private emitGrabProgress() {
        if (this.isCancelled) return;
        const noSource = this.noSourceIds.size;
        const noSourceNote = [
            noSource && noSource + ' without a source',
            this.deferred && this.deferred + ' waiting for source cooldown',
            this.fresh && this.fresh + ' fresh',
            this.alreadyCovered && this.alreadyCovered + ' already covered',
            this.partial && this.partial + ' partial'
        ].filter(Boolean).map(note => ', ' + note).join('');

        if (this.totalToGrab === 0) {
            if (this.isMatchingComplete) {
                const message = 'Complete: No EPG grabs queued' + noSourceNote;
                emitProgressComplete('grab', message, 0);
            }
            return;
        }

        const isFullyDone = this.isMatchingComplete && this.activeGrabs === 0 && this.grabBatches.size === 0 && this.grabsCompleted >= this.totalToGrab;
        if (isFullyDone) {
            emitProgressComplete('grab', `Complete: ${this.grabsSuccessful} ok, ${this.grabsFailed} failed${noSourceNote} ✓`, this.totalToGrab);
        } else {
            const msg = `Grabbing: ${this.grabsCompleted}/${this.totalToGrab} (${this.grabsSuccessful} ok, ${this.grabsFailed} failed${noSourceNote})`;
            emitProgress(msg, this.grabsCompleted, this.totalToGrab, 'grab');
        }
    }

    /** Counts for the caller's report. */
    public getGrabStats() {
        return {
            attempts: this.attempts,
            programs: this.programs,
            fresh: this.fresh,
            coveredWithoutGrab: this.alreadyCovered,
            partial: this.partial,
            deferred: this.deferred,
            totalToGrab: this.totalToGrab,
            completed: this.grabsCompleted,
            successful: this.grabsSuccessful,
            failed: this.grabsFailed,
            noSource: this.noSourceIds.size,
            noSourceIds: [...this.noSourceIds]
        };
    }

    private processEnrichQueue() {
        if (this.isCancelled) return;
        if (this.totalToEnrich > 0) {
            emitProgress(`Enriching: ${this.enrichesCompleted}/${this.totalToEnrich} channels`, this.enrichesCompleted, this.totalToEnrich, 'enrich');
        }

        while (!this.isCancelled && this.activeEnriches < this.MAX_CONCURRENT_ENRICHES && this.enrichQueue.length > 0) {
            const xmltvId = this.enrichQueue.shift()!;
            this.activeEnriches++;

            enrichProgramsWithMetadata(xmltvId, this.allowLookup).then((stats) => {
                if (this.isCancelled) return;
                this.enrichesSuccessful += stats.enriched;
            }).catch((err) => {
                if (this.isCancelled) return;
                emitLog(`[Pipeline] Enrich error for ${xmltvId}: ${err.message}`, 'error');
            }).finally(() => {
                this.activeEnriches--;
                if (this.isCancelled) return;
                this.enrichesCompleted++;
                if (this.totalToEnrich > 0) {
                    emitProgress(`Enriching: ${this.enrichesCompleted}/${this.totalToEnrich} channels`, this.enrichesCompleted, this.totalToEnrich, 'enrich');
                }
                this.processEnrichQueue();
                this.checkPipelineComplete();
            });
        }
    }

    private checkPipelineComplete() {
        if (this.isCancelled || this.scanning || this.finished) return;
        if (
            this.isMatchingComplete &&
            this.grabBatches.size === 0 &&
            this.activeGrabs === 0
        ) {
            // Once all grabs finish, check if there are any remaining existing channels needing enrichment
            if (!this.targeted && !this.hasEnrichedExistingChannels) {
                this.hasEnrichedExistingChannels = true;
                this.scanning = true;
                this.enrichAllExistingChannels().finally(() => {
                    this.scanning = false;
                    this.checkPipelineComplete();
                });
                return;
            }

            if (this.enrichQueue.length === 0 && this.activeEnriches === 0) {
                this.finished = true;
                this.emitGrabProgress();
                if (this.totalToEnrich > 0) {
                    emitProgressComplete('enrich', `Checked ${this.enrichesCompleted}/${this.totalToEnrich} channels${this.lookupsDeferred ? " (remaining TVMaze lookups deferred)" : ""}`, this.totalToEnrich);
                } else {
                    emitProgressComplete('enrich', 'Complete: No pending programs to enrich ✓', 0);
                }
                emitLog(formatMemorySnapshot('pipeline complete', process.memoryUsage(), {
                    grabsCompleted: this.grabsCompleted,
                    enrichesCompleted: this.enrichesCompleted,
                    uniqueGrabIds: this.queuedGrabIds.size,
                    uniqueEnrichIds: this.queuedEnrichIds.size
                }), 'info');
                // Fresh guide data is the moment a series rule can find new
                // episodes, so run the pass here rather than making the user
                // wait for the next hourly tick.
                if (!this.targeted) autoScheduleSeriesRules()
                    .then(count => {
                        if (count > 0) emitLog(`Series rules scheduled ${count} new episode(s)`, 'info');
                    })
                    .catch(err => emitLog(`Series pass failed: ${err.message}`, 'error'));
                this.resolvePipeline();
            }
        }
    }

    public cancel() {
        this.isCancelled = true;
        this.grabBatches.clear();
        this.enrichQueue = [];
        
        // Terminate any active subprocess grab processes
        try {
            cancelAllGrabProcesses();
        } catch (err: any) {
            console.error("Error calling cancelAllGrabProcesses:", err?.message || err);
        }

        emitLog("Sync pipeline cancelled by user request.", "warning");
        emitProgress(`Cancelled`, this.grabsCompleted, this.totalToGrab, 'grab');
        emitProgress(`Cancelled`, this.enrichesCompleted, this.totalToEnrich, 'enrich');
        this.resolvePipeline();
    }
}

/** Targeted grabs never expand to the rest of the playlist. */
export async function grabMissingChannels(ids: string[], force = false) {
    const days = await db.execute("SELECT value FROM settings WHERE key = 'epg_days'");
    const queue = new PipelineQueue(String(days.rows[0]?.value || 2), force, true);
    await queue.enqueueMatched(ids);
    await queue.setMatchingComplete(ids.length, ids.length);
    await queue.waitForCompletion();
    return queue.getGrabStats();
}
