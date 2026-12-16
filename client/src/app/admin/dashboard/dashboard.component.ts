import { RouterLink } from '@angular/router';
import { Component, OnInit, OnDestroy, ViewChild, ElementRef, AfterViewChecked, ChangeDetectorRef } from '@angular/core';
import { LucideAngularModule } from 'lucide-angular';
import { ConfirmService } from '../../services/confirm.service';
import { ModalComponent } from '../../shared/modal.component';
import { StatComponent } from '../../shared/stat.component';
import { PageHeaderComponent } from '../../shared/page-header.component';
import { SetupChecklistComponent } from '../../shared/setup-checklist.component';
import { SkeletonComponent } from '../../shared/skeleton.component';
import { CommonModule } from '@angular/common';
import { ApiService, ResetPreview, ResetScope } from '../../services/api.service';
import { SseService } from '../../services/sse.service';
import { ToastService } from '../../services/toast.service';
import { UpdateService, VersionInfo, UpdateCheck } from '../../services/update.service';
import { Subscription } from 'rxjs';

interface ResetScopeOption {
    scope: ResetScope;
    label: string;
    blurb: string;
    danger: boolean;
}

interface SyncStage {
    id: string;
    label: string;
    icon: string;
    status: 'idle' | 'active' | 'done' | 'error';
}

@Component({
    selector: 'app-dashboard',
    standalone: true,
    imports: [RouterLink, CommonModule, ModalComponent, LucideAngularModule, StatComponent, PageHeaderComponent, SetupChecklistComponent, SkeletonComponent],
    templateUrl: './dashboard.component.html',
    styleUrl: './dashboard.component.css'
})
export class DashboardComponent implements OnInit, OnDestroy, AfterViewChecked {
    @ViewChild('logContainer') logContainerRef!: ElementRef<HTMLDivElement>;

    stats: any = null;
    health: any = null;
    jobStatus: any = null;

    /**
     * True while a background job is in flight.
     *
     * `syncStarted` is the live signal — kept current by the SSE stream — where
     * `jobStatus` is only fetched once at init and goes stale immediately.
     */
    get jobRunning(): boolean {
        return this.syncStarted || !!this.jobStatus?.running;
    }
    dataState: { hasChannels: boolean; hasPrograms: boolean; hasPlaylist: boolean; lastGuideAt?: number | null; isEmpty: boolean } | null = null;
    loadError: string | null = null;
    liveStatus = 'connected';
    loading = true;
    syncStarted = false;
    progressCollapsed = true;

    get unmatched(): number {
        return Math.max(0, (this.stats?.channels?.enabled || 0) - (this.stats?.channels?.matched || 0));
    }

    get matchPercent(): number | null {
        const channels = this.stats?.channels;
        return channels?.enabled ? Math.round(100 * channels.matched / channels.enabled) : null;
    }

    get hasSourceConfigured(): boolean {
        return !!this.dataState?.hasPlaylist || !!this.dataState?.hasChannels;
    }

    get hasChannels(): boolean {
        return !!this.dataState?.hasChannels;
    }

    /** Map the server's health word onto the same semantic tones as the rest of the app. */
    get healthTone(): 'success' | 'warning' | 'danger' | 'primary' {
        const status = String(this.health?.status || '').toLowerCase();
        if (status === 'healthy' || status === 'ok' || status === 'up') return 'success';
        if (status === 'unhealthy' || status === 'down' || status === 'error') return 'danger';
        if (status === 'degraded' || status === 'warning') return 'warning';
        return 'primary';
    }

    showResetModal = false;
    resetScope: ResetScope = 'guide';
    resetPreview: ResetPreview | null = null;
    resetPreviewLoading = false;

    versionInfo: VersionInfo | null = null;
    updateInfo: UpdateCheck | null = null;
    checkingUpdate = false;
    applyingUpdate = false;

    readonly resetScopeOptions: ResetScopeOption[] = [
        {
            scope: 'guide',
            label: 'Clear guide data',
            blurb: 'Programme listings and grab history. Channels, recordings and downloaded catalogues are kept.',
            danger: false
        },
        {
            scope: 'user',
            label: 'Reset my data',
            blurb: 'Channels, settings, overrides and recordings. Downloaded catalogues are kept, so the next sync is fast.',
            danger: true
        },
        {
            scope: 'collection',
            label: 'Rebuild collection cache',
            blurb: 'Downloaded catalogues and learned source reliability. Your channels and recordings are kept.',
            danger: false
        },
        {
            scope: 'all',
            label: 'Erase everything',
            blurb: 'Every table and every cached file. The next sync starts from nothing.',
            danger: true
        }
    ];

    logs: { message: string; level: string; time: Date }[] = [];
    clockNow = Date.now();
    private clockTimer: any = null;
    progressBars: Record<string, { current: number; total: number; message: string; completed: boolean }> = {};
    shouldScrollLogs = false;

    stages: SyncStage[] = [
        { id: 'playlist', label: 'Playlist', icon: 'list', status: 'idle' },
        { id: 'metadata', label: 'Metadata', icon: 'search', status: 'idle' },
        { id: 'match', label: 'Match', icon: 'link-2', status: 'idle' },
        { id: 'grab', label: 'Guide fetch', icon: 'satellite', status: 'idle' },
        { id: 'enrich', label: 'Enrich', icon: 'clapperboard', status: 'idle' },
        { id: 'rebuild', label: 'Rebuild', icon: 'package', status: 'idle' },
    ];

    private subs: Subscription[] = [];

    constructor(
        private api: ApiService,
        private sse: SseService,
        private toast: ToastService,
        private cdr: ChangeDetectorRef,
        private confirm: ConfirmService,
        private updateService: UpdateService
    ) { }

    hasWatched = false;

    ngOnInit(): void {
        this.hasWatched = typeof localStorage !== 'undefined'
            && localStorage.getItem('tuner_daemon_has_watched') === '1';
        this.clockTimer = setInterval(() => {
            this.clockNow = Date.now();
            if (this.jobRunning) this.cdr.markForCheck();
        }, 1000);
        this.loadData();
        this.setupSseListeners();
        this.loadVersionInfo();

        // Check if sync is already running in background
        this.api.getJobStatus().subscribe(status => {
            if (status && status.running) {
                this.syncStarted = true;
                this.progressCollapsed = false;
                if (Array.isArray(status.logs) && status.logs.length > 0) {
                    this.logs = status.logs.map((entry: any) => ({
                        message: entry.message,
                        level: entry.level || entry.type || 'info',
                        time: new Date(entry.timestamp)
                    }));
                }
                if (status.progress) {
                    for (const [phase, data] of Object.entries(status.progress)) {
                        const progData = data as any;
                        this.progressBars[phase] = {
                            current: progData.current,
                            total: progData.total,
                            message: progData.message || progData.label || '',
                            completed: progData.completed || false
                        };
                        this.applyStageStatus(phase, progData.message || '', progData.completed || false);
                    }
                }
                this.cdr.markForCheck();
            }
        });
    }

    ngOnDestroy(): void {
        this.subs.forEach(s => s.unsubscribe());
        if (this.clockTimer) clearInterval(this.clockTimer);
    }

    ngAfterViewChecked(): void {
        if (this.shouldScrollLogs && this.logContainerRef) {
            const el = this.logContainerRef.nativeElement;
            el.scrollTop = el.scrollHeight;
            this.shouldScrollLogs = false;
        }
    }

    toggleProgressCollapse(): void {
        this.progressCollapsed = !this.progressCollapsed;
    }

    async loadData(): Promise<void> {
        this.loading = true;
        try {
            const [stats, health, job, dataState] = await Promise.all([
                this.api.getStats().toPromise(),
                this.api.getHealth().toPromise(),
                this.api.getJobStatus().toPromise().catch(() => null),
                this.api.getHasData().toPromise().catch(() => null)
            ]);
            this.stats = stats;
            this.health = health;
            this.jobStatus = job;
            this.dataState = dataState ?? null;
            this.loadError = null;
        } catch (e: any) {
            this.loadError = e?.status === 0
                ? 'Cannot reach the server. Check that the API is running.'
                : 'Could not load dashboard data.';
            console.error('Failed to load dashboard', e);
        } finally {
            this.loading = false;
            this.cdr.markForCheck();
        }
    }

    get isEmpty(): boolean {
        return this.dataState?.isEmpty === true && !this.syncStarted;
    }

    get guideIsStale(): boolean {
        const last = this.dataState?.lastGuideAt;
        if (!this.dataState?.hasPrograms || !last) return false;
        return Date.now() - last > 24 * 60 * 60 * 1000;
    }

    get guideIsMissing(): boolean {
        return !!this.dataState?.hasChannels && !this.dataState?.hasPrograms;
    }

    get syncElapsed(): string {
        const start = Number(this.jobStatus?.startTime);
        if (!start) return '0:00';
        const end = this.jobRunning ? this.clockNow : Number(this.jobStatus?.endTime || this.clockNow);
        const seconds = Math.max(0, Math.floor((end - start) / 1000));
        return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    }

    get overallProgress(): number {
        if (!this.jobRunning) return 100;
        // Per-phase totals are not comparable (7 playlists vs 1,495 channels),
        // so count completed stages and add the active stage's own percentage.
        const completed = this.stages.filter(stage => stage.status === 'done').length;
        const active = this.stages.find(stage => stage.status === 'active');
        const activePhase = active ? this.progressBars[active.id] : null;
        const activeFraction = activePhase && activePhase.total > 0
            ? Math.min(1, activePhase.current / activePhase.total)
            : 0;
        return Math.round(((completed + activeFraction) / this.stages.length) * 100);
    }

    get currentStageLabel(): string {
        const active = this.stages.find(stage => stage.status === 'active');
        return active?.label || (this.jobRunning ? 'Starting' : 'Idle');
    }

    get lastJobError(): string | null {
        return !this.jobRunning && this.jobStatus?.error ? String(this.jobStatus.error) : null;
    }

    get hasReliabilityNotice(): boolean {
        return !!this.loadError || this.liveStatus !== 'connected' || this.guideIsStale || this.guideIsMissing;
    }

    loadVersionInfo(): void {
        this.updateService.getVersion().subscribe({
            next: v => { this.versionInfo = v; this.cdr.markForCheck(); },
            error: () => {}
        });
        this.checkingUpdate = true;
        this.updateService.checkUpdate().subscribe({
            next: u => { this.updateInfo = u; this.checkingUpdate = false; this.cdr.markForCheck(); },
            error: () => { this.checkingUpdate = false; this.cdr.markForCheck(); }
        });
    }

    copyPullCommand(): void {
        const cmd = this.updateInfo?.pullCommand || `TAG=${this.updateInfo?.latest} docker compose pull && TAG=${this.updateInfo?.latest} docker compose up -d`;
        navigator.clipboard?.writeText(cmd).then(() => this.toast.show('Copied: ' + cmd, 'success')).catch(() => this.toast.show(cmd, 'info'));
    }

    async applyUpdate(): Promise<void> {
        if (!this.updateInfo?.latest) return;
        const confirmed = await this.confirm.ask({
            title: `Update to ${this.updateInfo.latest}?`,
            message: `This will pull ghcr.io/cjrutherford/epg-manager:${this.updateInfo.latest} inside the container (requires ENABLE_IN_APP_UPGRADE=1 and docker.sock).`,
            detail: 'If one-click is not enabled, copy the pinned command instead.',
            confirmLabel: 'Pull image'
        });
        if (!confirmed) return;
        this.applyingUpdate = true;
        this.cdr.markForCheck();
        this.updateService.applyUpdate(this.updateInfo.latest).subscribe({
            next: (res: any) => {
                this.applyingUpdate = false;
                this.toast.show(res.message || 'Image pulled. Restart with TAG=' + this.updateInfo?.latest + ' docker compose up -d', 'success');
                this.cdr.markForCheck();
            },
            error: (e) => {
                this.applyingUpdate = false;
                this.toast.show(e?.error?.error || 'Pull failed: ' + e.message, 'error');
                this.cdr.markForCheck();
            }
        });
    }

    setupSseListeners(): void {
        this.subs.push(
            this.sse.logEvents.subscribe(evt => {
                this.logs.push({ ...evt, time: new Date() });
                if (this.logs.length > 500) this.logs.splice(0, this.logs.length - 500);
                this.shouldScrollLogs = true;
                this.cdr.markForCheck();
            }),
            this.sse.progressEvents.subscribe(evt => {
                const phase = evt.phase;

                this.progressBars[phase] = {
                    current: evt.current,
                    total: evt.total,
                    message: evt.message || evt.label || '',
                    completed: evt.completed || false
                };

                this.syncStarted = true;
                this.progressCollapsed = false;

                this.applyStageStatus(phase, evt.message || evt.label || '', evt.completed || false);
                this.cdr.markForCheck();
            }),
            this.sse.status.subscribe(status => {
                this.liveStatus = status;
                this.cdr.markForCheck();
            }),
            this.sse.reportEvents.subscribe(() => {
                this.syncStarted = false;
                this.loadData();
                this.cdr.markForCheck();
            })
        );
    }

    getProgress(phase: string): number {
        const p = this.progressBars[phase];
        if (!p || p.total === 0) return 0;
        return Math.round((p.current / p.total) * 100);
    }

    get activePhases(): string[] {
        const order = ['playlist', 'metadata', 'match', 'grab', 'enrich', 'rebuild'];
        const keys = Object.keys(this.progressBars);
        return order.filter(p => keys.includes(p)).concat(keys.filter(p => !order.includes(p)));
    }

    getPhaseLabel(phase: string): string {
        const labels: Record<string, string> = {
            playlist: 'Playlist',
            metadata: 'Metadata',
            match: 'Matching',
            grab: 'Fetching guide data',
            enrich: 'Enriching',
            rebuild: 'Rebuilding files'
        };
        return labels[phase] || phase;
    }

    clearLogs(): void {
        this.logs = [];
    }

    clearCompletedProgress(): void {
        for (const phase of Object.keys(this.progressBars)) {
            if (this.progressBars[phase].completed) {
                delete this.progressBars[phase];
            }
        }
    }

    /** Called from the empty-state banner to kick off the very first sync. */
    triggerInitialSync(): void {
        this.syncStarted = true;
        this.progressCollapsed = false;
        this.resetStages();
        this.sse.connect();
        this.api.runFullSync().subscribe({
            next: () => { },
            error: (e) => {
                this.toast.show('Sync failed to start: ' + e.message, 'error');
                this.syncStarted = false;
                this.cdr.markForCheck();
            }
        });
    }

    runFullSync(): void {
        this.syncStarted = true;
        this.progressCollapsed = false;
        this.resetStages();
        // Drop the previous run's start/error before the first SSE event, or
        // the elapsed timer keeps counting from the last job.
        this.jobStatus = { ...(this.jobStatus || {}), running: true, startTime: Date.now(), endTime: null, error: null };
        this.clockNow = Date.now();
        this.sse.connect();
        this.api.runFullSync().subscribe({
            next: (res) => { if (!res.success) this.toast.show(res.message || 'Sync failed', 'error'); },
            error: (e) => this.toast.show('Sync failed: ' + e.message, 'error')
        });
    }

    async cancelSync(): Promise<void> {
        const confirmed = await this.confirm.ask({
            title: 'Cancel the running sync?',
            message: 'The sync will stop where it is, and anything queued behind it is dropped.',
            detail: 'Channels and guide data already imported are kept.',
            confirmLabel: 'Cancel sync',
            cancelLabel: 'Let it finish',
            destructive: true
        });
        if (!confirmed) return;
        this.api.cancelSync().subscribe({
            next: (res) => {
                if (res.success) {
                    this.toast.show('Cancellation request sent.', 'success');
                    setTimeout(() => this.loadData(), 1500);
                } else {
                    this.toast.show('Cancellation failed: ' + res.message, 'error');
                }
            },
            error: (e) => this.toast.show('Cancellation failed: ' + e.message, 'error')
        });
    }

    grabMissing(): void {
        this.syncStarted = true;
        this.progressCollapsed = false;
        this.resetStages();
        this.jobStatus = { ...(this.jobStatus || {}), running: true, startTime: Date.now(), endTime: null, error: null };
        this.clockNow = Date.now();
        this.sse.connect();
        this.api.grabMissing().subscribe({
            next: (res) => { },
            error: (e) => this.toast.show('Grab failed: ' + e.message, 'error')
        });
    }

    private resetStages(): void {
        this.stages.forEach(s => s.status = 'idle');
        this.progressBars = {};
    }

    private setStageActive(id: string): void {
        const s = this.stages.find(s => s.id === id);
        if (s) s.status = 'active';
    }

    private setStageDone(id: string): void {
        const s = this.stages.find(s => s.id === id);
        if (s) s.status = 'done';
    }

    private setStageError(id: string): void {
        const s = this.stages.find(s => s.id === id);
        if (s) s.status = 'error';
    }

    private applyStageStatus(phase: string, message: string, completed: boolean): void {
        const stage = this.stages.find(s => s.id === phase);
        if (!stage) return;

        // Per-phase messages include counts such as "24 failed" during normal
        // partial success. A stage is only red when the whole job fails, which
        // is surfaced by the persistent last-job banner, not by this parser.
        if (completed) {
            this.setStageDone(phase);
        } else {
            this.setStageActive(phase);
        }
        void message;
    }

    getStageClass(stage: SyncStage): string {
        return `stage-${stage.status}`;
    }

    async rebuildFiles(): Promise<void> {
        const confirmed = await this.confirm.ask({
            title: 'Rebuild the output files?',
            message: 'playlist.m3u and epg.xml will be regenerated from the database.',
            detail: 'The current files stay in place until the new ones are complete.',
            confirmLabel: 'Rebuild'
        });
        if (!confirmed) return;
        this.api.rebuildFiles().subscribe({
            next: (res) => { if (res.success) this.toast.show('Files rebuilt!', 'success'); },
            error: (e) => this.toast.show('Rebuild failed: ' + e.message, 'error')
        });
    }

    // ── Reset ───────────────────────────────────
    openResetModal(): void {
        this.showResetModal = true;
        this.resetScope = 'guide';
        this.loadResetPreview();
    }

    closeResetModal(): void {
        this.showResetModal = false;
        this.resetPreview = null;
        this.cdr.markForCheck();
    }

    selectResetScope(scope: ResetScope): void {
        this.resetScope = scope;
        this.loadResetPreview();
    }

    loadResetPreview(): void {
        this.resetPreviewLoading = true;
        this.resetPreview = null;
        this.cdr.markForCheck();
        this.api.previewReset(this.resetScope).subscribe({
            next: preview => {
                this.resetPreview = preview;
                this.resetPreviewLoading = false;
                this.cdr.markForCheck();
            },
            error: () => {
                this.resetPreviewLoading = false;
                this.cdr.markForCheck();
            }
        });
    }

    fmtBytes(bytes: number): string {
        if (!bytes) return '0 B';
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
        return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
    }

    confirmReset(): void {
        this.showResetModal = false;
        this.loading = true;
        this.api.resetSystem(this.resetScope).subscribe({
            next: (res) => {
                if (res.success) {
                    this.toast.show(`Reset complete — ${this.resetScopeLabel(this.resetScope)} cleared`, 'success');
                    this.syncStarted = false;
                    this.loadData();
                } else {
                    this.toast.show('Reset failed: ' + (res.message || 'Unknown error'), 'error');
                    this.loading = false;
                }
            },
            error: (e) => {
                // 409 means a sync is running — say so rather than "unknown error"
                this.toast.show(e?.error?.error || 'Reset failed: ' + e.message, 'error');
                this.loading = false;
            }
        });
    }

    resetScopeLabel(scope: ResetScope): string {
        switch (scope) {
            case 'guide': return 'guide data';
            case 'user': return 'your data';
            case 'collection': return 'collection cache';
            case 'all': return 'everything';
        }
    }

    formatUptime(seconds: number): string {
        const d = Math.floor(seconds / 86400);
        const h = Math.floor((seconds % 86400) / 3600);
        const m = Math.floor((seconds % 3600) / 60);
        if (d > 0) return `${d}d ${h}h`;
        if (h > 0) return `${h}h ${m}m`;
        return `${m}m`;
    }
}
