import { HttpClient } from '@angular/common/http';
import { ChangeDetectorRef, Component, OnInit, OnDestroy, Inject, PLATFORM_ID } from '@angular/core';
import { LucideAngularModule } from 'lucide-angular';
import { PageHeaderComponent } from '../../shared/page-header.component';
import { StatComponent } from '../../shared/stat.component';
import { SkeletonComponent } from '../../shared/skeleton.component';
import { ConfirmService } from '../../services/confirm.service';
import { CommonModule, isPlatformBrowser } from '@angular/common';
import { RouterLink } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { ApiService } from '../../services/api.service';
import { ToastService } from '../../services/toast.service';

@Component({
    selector: 'app-settings',
    standalone: true,
    imports: [CommonModule, FormsModule, RouterLink, LucideAngularModule, PageHeaderComponent, StatComponent, SkeletonComponent],
    templateUrl: './settings.component.html',
    styleUrl: './settings.component.css'
})
export class SettingsComponent implements OnInit, OnDestroy {
    epgDays = 2;
    savingConfig = false;
    dirty = false;

    // Channel numbering
    channelNumberingMode: string = 'auto-group';
    customRangesArray: { category: string, startNum: number }[] = [];

    preferredLang = '';
    readonly languages = [
        { code: '', label: 'Any language' },
        { code: 'en', label: 'English' },
        { code: 'es', label: 'Spanish' },
        { code: 'fr', label: 'French' },
        { code: 'de', label: 'German' },
        { code: 'it', label: 'Italian' },
        { code: 'pt', label: 'Portuguese' },
        { code: 'nl', label: 'Dutch' },
        { code: 'pl', label: 'Polish' },
        { code: 'ru', label: 'Russian' },
        { code: 'ar', label: 'Arabic' }
    ];

    // Metadata
    metadataEnabled = false;
    metadataStats: any = null;

    loading = true;
    private isBrowser: boolean;

    constructor(
        private api: ApiService,
        private http: HttpClient,
        private toast: ToastService,
        private cdr: ChangeDetectorRef,
        private confirm: ConfirmService,
        @Inject(PLATFORM_ID) platformId: Object
    ) {
        this.isBrowser = isPlatformBrowser(platformId);
    }

    // Optimistic Tanuki connection
    ot?: {
        connected: boolean; managed: boolean; issuer: string; serverId?: string; origin?: string;
        listed?: boolean; owner?: string; name?: string; connectedAt?: string; fingerprint?: string;
    };
    otListed = false;
    otBusy = false;
    otPairing?: {userCode: string; link: string; expiresAt: number; fingerprint?: string};
    otSecondsLeft = 0;
    private otTimer?: ReturnType<typeof setInterval>;

    // Access level and server name
    otAccess: 'private' | 'members' | 'public' = 'members';
    otAccessLocked = false;
    otName = '';
    otNamePlaceholder = '';
    otReport?: 'ok' | 'unsupported' | 'failed';
    otViewers: {viewer: string; name: string; status: 'pending' | 'approved' | 'denied'; updated: number}[] = [];
    readonly otAccessOptions = [
        {value: 'private' as const, label: 'Private', hint: 'Only you, moderators and viewers you approve can watch.'},
        {value: 'members' as const, label: 'Optimistic Tanuki users', hint: 'Anyone signed in with an Optimistic Tanuki account can watch.'},
        {value: 'public' as const, label: 'Public', hint: 'Anyone with the link can watch. Recording and social features still need sign-in.'},
    ];

    get otHttps() { return this.isBrowser && location.protocol === 'https:'; }

    loadOt() {
        this.http.get<NonNullable<typeof this.ot>>('/api/ot/connection').subscribe({
            next: data => { this.ot = data; this.otNamePlaceholder = data.name || ''; this.cdr.markForCheck(); },
            error: () => {},
        });
        this.http.get<any>('/api/ot/access').subscribe({
            next: a => { this.applyAccess(a); this.loadOtViewers(); },
            error: () => {},
        });
    }

    private applyAccess(a: any) {
        this.otAccess = a.access;
        this.otAccessLocked = !!a.locked;
        this.otName = a.customName || '';
        this.otNamePlaceholder = a.name || this.otNamePlaceholder;
        this.otReport = a.report;
        this.cdr.markForCheck();
    }

    private saveOtAccess(body: {access?: string; name?: string}, done: string) {
        this.http.put<any>('/api/ot/access', body).subscribe({
            next: a => {
                this.applyAccess(a);
                if (a.report === 'unsupported') this.toast.show(done + ' saved here. Optimistic Tanuki is too old to receive it yet.', 'info');
                else if (a.report === 'failed') this.toast.show(done + ' saved here. Optimistic Tanuki could not be reached.', 'warning');
                else this.toast.show(done + ' saved.', 'success');
                this.loadOtViewers();
            },
            error: err => { this.toast.show(err?.error?.error || 'Could not save.', 'warning'); this.loadOt(); },
        });
    }

    setOtAccess(level: 'private' | 'members' | 'public') {
        if (this.otAccessLocked || level === this.otAccess) return;
        this.otAccess = level;
        this.saveOtAccess({access: level}, 'Access level');
    }

    saveOtName() {
        this.saveOtAccess({name: this.otName.trim()}, 'Server name');
    }

    loadOtViewers() {
        if (this.otAccess !== 'private') { this.otViewers = []; return; }
        this.http.get<typeof this.otViewers>('/api/ot/access/viewers').subscribe({
            next: v => { this.otViewers = v; this.cdr.markForCheck(); },
            error: () => {},
        });
    }

    setOtViewer(viewer: string, status: 'approved' | 'denied') {
        this.http.post('/api/ot/access/viewers/' + encodeURIComponent(viewer), {status}).subscribe({
            next: () => this.loadOtViewers(),
            error: () => this.toast.show('Could not update that viewer.', 'warning'),
        });
    }

    removeOtViewer(viewer: string) {
        this.http.delete('/api/ot/access/viewers/' + encodeURIComponent(viewer)).subscribe({
            next: () => this.loadOtViewers(),
            error: () => this.toast.show('Could not remove that viewer.', 'warning'),
        });
    }

    private otFail(message = 'Could not reach Optimistic Tanuki.') {
        this.stopOtPolling();
        this.otBusy = false;
        this.otPairing = undefined;
        this.toast.show(message, 'warning');
        this.cdr.markForCheck();
    }

    connectRedirect() {
        this.otBusy = true;
        this.http.post<{url: string}>('/api/ot/connect/redirect', {origin: location.origin, listed: this.otListed}).subscribe({
            next: ({url}) => { location.href = url; },
            error: err => this.otFail(err?.error?.error || 'Could not start the connection.'),
        });
    }

    connectWithCode() {
        this.otBusy = true;
        const body: Record<string, unknown> = {listed: this.otListed};
        if (this.otHttps) body['origin'] = location.origin;
        this.http.post<{user_code: string; verification_uri_complete: string; expires_in: number; fingerprint?: string}>(
            '/api/ot/connect/device', body).subscribe({
            next: r => {
                this.otPairing = {userCode: r.user_code, link: r.verification_uri_complete,
                    expiresAt: Date.now() + r.expires_in * 1000, fingerprint: r.fingerprint};
                this.startOtPolling();
                this.cdr.markForCheck();
            },
            error: err => this.otFail(err?.error?.error || 'Could not start pairing.'),
        });
    }

    private startOtPolling() {
        this.stopOtPolling();
        this.otTimer = setInterval(() => {
            if (this.otPairing) {
                this.otSecondsLeft = Math.max(0, Math.round((this.otPairing.expiresAt - Date.now()) / 1000));
            }
            this.http.get<{status: string; reason?: string}>('/api/ot/connect/status').subscribe({
                next: ({status, reason}) => {
                    if (status === 'connected') {
                        this.stopOtPolling();
                        this.otBusy = false;
                        this.otPairing = undefined;
                        this.toast.show('Connected to Optimistic Tanuki.', 'success');
                        this.loadOt();
                    } else if (status === 'error') {
                        this.otFail(reason === 'access_denied' ? 'Pairing was denied.' : 'Pairing failed or expired. Try again.');
                    }
                    this.cdr.markForCheck();
                },
                error: () => {},
            });
            this.cdr.markForCheck();
        }, 2000);
    }

    private stopOtPolling() {
        if (this.otTimer) clearInterval(this.otTimer);
        this.otTimer = undefined;
    }

    async disconnectOt() {
        if (!await this.confirm.ask({
            title: 'Disconnect from Optimistic Tanuki?',
            message: 'Viewer sign-in and sync stop. Recordings made by viewers stay private to administrators.',
            confirmLabel: 'Disconnect',
            destructive: true,
        })) return;
        this.http.post<{warning?: string}>('/api/ot/disconnect', {}).subscribe({
            next: r => { if (r?.warning) this.toast.show(r.warning, 'warning'); this.loadOt(); },
            error: () => this.toast.show('Could not disconnect.', 'warning'),
        });
    }

    ngOnInit(): void {
        if (this.isBrowser) {
            this.loadOt();
            const result = new URLSearchParams(location.search);
            if (result.get('ot') === 'error') {
                this.toast.show('Optimistic Tanuki connection failed (' + (result.get('reason') || 'unknown') + ').', 'warning');
            } else if (result.get('ot') === 'connected') {
                this.toast.show('Connected to Optimistic Tanuki.', 'success');
            }
        }
        this.loadAll();
    }

    ngOnDestroy(): void {
        this.stopOtPolling();
    }

    async loadAll(): Promise<void> {
        this.loading = true;
        try {
            const [config, metaConfig] = await Promise.all([
                this.api.getConfig().toPromise().catch(() => ({})),
                this.api.getMetadataConfig().toPromise().catch(() => ({ enabled: false }))
            ]);

            this.epgDays = config?.epg_days || 2;
            this.preferredLang = config?.preferred_lang || '';
            
            // Channel Numbering
            this.channelNumberingMode = config?.channel_numbering_mode || 'auto-group';
            try {
                const ranges = JSON.parse(config?.custom_channel_ranges || '{}');
                this.customRangesArray = Object.keys(ranges).map(k => ({ category: k, startNum: ranges[k] }));
            } catch (e) {
                this.customRangesArray = [];
            }

            this.metadataEnabled = metaConfig?.enabled ?? true;
            this.dirty = false;
            if (this.metadataEnabled) this.loadMetadataStats();
        } catch (e) {
            console.error(e);
        } finally {
            this.loading = false;
            this.cdr.detectChanges();
        }
    }

    /** Per-field messages from the last rejected save, keyed by setting name. */
    fieldErrors: Record<string, string> = {};

    async saveConfig(): Promise<void> {
        this.savingConfig = true;
        try {
            const rangesObj: Record<string, number> = {};
            for (const item of this.customRangesArray) {
                if (item.category.trim()) rangesObj[item.category.trim()] = item.startNum;
            }

            // playlist_url is derived from the list server-side now, so it is
            // no longer sent as a second copy that could disagree with it.
            await this.api.saveConfig({
                epg_days: this.epgDays,
                preferred_lang: this.preferredLang,
                channel_numbering_mode: this.channelNumberingMode,
                custom_channel_ranges: JSON.stringify(rangesObj)
            }).toPromise();
            this.fieldErrors = {};
            this.dirty = false;
            this.toast.show('Configuration saved', 'success');
        } catch (e: any) {
            // The API names each offending field, so the form can point at them
            // rather than showing one opaque failure.
            const errors: { field: string; message: string }[] = e?.error?.errors || [];
            this.fieldErrors = {};
            for (const item of errors) this.fieldErrors[item.field] = item.message;

            this.toast.show(
                errors.length > 0
                    ? `Not saved — ${errors.length} setting(s) need attention`
                    : (e?.error?.error || 'Save failed'),
                'error'
            );
        }
        finally {
            this.savingConfig = false;
            this.cdr.detectChanges();
        }
    }

    addCustomRange(): void {
        this.customRangesArray.push({ category: '', startNum: 100 });
    }

    removeCustomRange(index: number): void {
        this.customRangesArray.splice(index, 1);
    }

    async toggleMetadata(): Promise<void> {
        try {
            await this.api.saveMetadataConfig({ enabled: this.metadataEnabled }).toPromise();
            if (this.metadataEnabled) this.loadMetadataStats();
            this.toast.show(this.metadataEnabled ? 'Metadata enrichment enabled' : 'Metadata enrichment disabled', 'success');
        } catch { this.toast.show('Failed to update metadata config', 'error'); }
    }

    async loadMetadataStats(): Promise<void> {
        try {
            this.metadataStats = await this.api.getMetadataStats().toPromise();
        } catch { }
    }

    async triggerEnrichment(): Promise<void> {
        try {
            const res: any = await this.api.triggerEnrichment().toPromise();
            this.toast.show(res?.message || 'Enrichment started', 'success');
        } catch { this.toast.show('Failed to start enrichment', 'error'); }
    }

    async refreshImdbData(): Promise<void> {
        const confirmed = await this.confirm.ask({
            title: 'Download the IMDb dataset?',
            message: 'This downloads a large file and can take several minutes.',
            confirmLabel: 'Download'
        });
        if (!confirmed) return;
        try {
            const res: any = await this.api.refreshImdbData().toPromise();
            this.toast.show(res?.message || 'Refresh started', 'success');
        } catch { this.toast.show('Failed to refresh IMDb data', 'error'); }
    }

    async clearCache(): Promise<void> {
        const confirmed = await this.confirm.ask({
            title: 'Clear cached metadata?',
            message: 'Artwork, ratings and episode details will be fetched again as they are needed.',
            detail: 'Your channels and guide data are not affected.',
            confirmLabel: 'Clear cache',
            destructive: true
        });
        if (!confirmed) return;
        try {
            await this.api.clearMetadataCache().toPromise();
            this.toast.show('Cache cleared', 'success');
            this.loadMetadataStats();
        } catch { this.toast.show('Failed to clear cache', 'error'); }
    }

    copyUrl(path: string): void {
        if (!this.isBrowser) return;
        const url = window.location.origin + path;
        navigator.clipboard.writeText(url).then(() => this.toast.show('Copied: ' + url, 'success'));
    }

}
