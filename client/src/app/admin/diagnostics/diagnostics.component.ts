import { StreamAnalyzerComponent } from './stream-analyzer.component';
import { ChangeDetectorRef, Component, OnInit } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { ConfirmService } from '../../services/confirm.service';
import { ModalComponent } from '../../shared/modal.component';
import { StatComponent } from '../../shared/stat.component';
import { PageHeaderComponent } from '../../shared/page-header.component';
import { StateComponent } from '../../shared/state.component';
import { SkeletonComponent } from '../../shared/skeleton.component';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ApiService } from '../../services/api.service';
import { ToastService } from '../../services/toast.service';
import { LucideAngularModule } from 'lucide-angular';

type MatchFilter = 'all' | 'matched' | 'unmatched' | 'gaps';

@Component({
    selector: 'app-diagnostics',
    standalone: true,
    imports: [StreamAnalyzerComponent, CommonModule, FormsModule, LucideAngularModule, ModalComponent, StatComponent, PageHeaderComponent, StateComponent, SkeletonComponent],
    templateUrl: './diagnostics.component.html',
    styleUrls: ['./diagnostics.component.css', '../../shared/data-table.css']
})
export class DiagnosticsComponent implements OnInit {
    activeTab: 'matches' | 'sources' | 'streams' = 'matches';
    analysis: any = null;
    /** Set when the load failed, so an error is not shown as an empty list. */
    loadError: string | null = null;
    sources: any[] = [];
    legacyDisabled: { id: string; name: string }[] = [];
    epgSources: any[] = [];
    loading = true;
    syncingSources = false;

    // Matching filter/search
    searchQuery = '';
    filterStatus: MatchFilter = 'all';
    enabledOnly = false;
    readonly pageSize = 50;
    page = 0;
    pageRows: any[] = [];
    resultCount = 0;
    counts = { all: 0, matched: 0, unmatched: 0, gaps: 0 };
    readonly filters = [
        { key: 'all', label: 'All channels', tone: 'neutral' },
        { key: 'matched', label: 'Matched', tone: 'success' },
        { key: 'unmatched', label: 'Unmatched', tone: 'warning' },
        { key: 'gaps', label: 'Guide gaps', tone: 'danger' }
    ] as const;

    // Manual Rematch Modal
    showRematchModal = false;
    selectedChannel: any = null;
    rematchQuery = '';
    rematchResults: any[] = [];
    rematchLoading = false;
    linkingId = '';
    private searchRequest = 0;

    constructor(
        private api: ApiService,
        private toast: ToastService,
        private cdr: ChangeDetectorRef,
        private confirm: ConfirmService,
        private router: Router,
        private route: ActivatedRoute
    ) { }

    ngOnInit(): void {
        const params = this.route.snapshot.queryParamMap;
        this.activeTab = params.get('tab') === 'streams' ? 'streams' : params.get('tab') === 'sources' ? 'sources' : 'matches';
        this.filterStatus = this.filters.find(f => f.key === params.get('filter'))?.key || 'all';
        this.enabledOnly = params.get('enabled') === '1';
        this.loadAll();
    }

    async loadAll(): Promise<void> {
        this.loading = true;
        this.cdr.markForCheck();
        try {
            const [analysis, sources, epgSources] = await Promise.all([
                this.api.getMatchAnalysis().toPromise(),
                this.api.getGrabSources().toPromise(),
                this.api.getEpgSources().toPromise()
            ]);
            this.loadError = null;
            this.analysis = analysis;
            this.legacyDisabled = analysis.channels.filter((ch: any) => ch.auto_disabled);
            this.updateRows(this.page);
            this.sources = sources || [];
            this.epgSources = epgSources || [];
        } catch (e: any) {
            this.loadError = e?.status === 0
                ? 'Could not reach the server.'
                : (e?.error?.error || 'Something went wrong loading the diagnostics.');
            this.toast.show('Failed to load diagnostics data: ' + e.message, 'error');
        } finally {
            this.loading = false;
            this.cdr.markForCheck();
        }
    }

    async restoreChannel(id: string) {
        try {
            await this.api.toggleChannels([id], true).toPromise();
            await this.loadAll();
        } catch {
            this.toast.show('Could not enable this channel', 'error');
        }
    }

    selectView(filter: MatchFilter, tab: 'matches' | 'sources' | 'streams' = 'matches'): void {
        this.filterStatus = filter;
        this.activeTab = tab;
        this.updateRows();
        void this.router.navigate([], {
            relativeTo: this.route, replaceUrl: true,
            queryParams: {
                tab: tab !== 'matches' ? tab : null,
                filter: filter === 'all' ? null : filter,
                enabled: this.enabledOnly ? '1' : null
            }
        });
    }

    updateRows(page = 0): void {
        const query = this.searchQuery.trim().toLowerCase();
        const counts = { all: 0, matched: 0, unmatched: 0, gaps: 0 };
        const rows = (this.analysis?.channels || []).filter((ch: any) => {
            if (this.enabledOnly && !ch.enabled) return false;
            if (query && ![ch.name, ch.matched_epg_id, ch.match_type, ch.group]
                .some(value => value?.toLowerCase().includes(query))) return false;
            counts.all++;
            const status = ch.matched_epg_id ? 'matched' : 'unmatched';
            counts[status]++;
            const gap = !!ch.matched_epg_id && (!ch.coverage?.complete || ch.failed);
            if (gap) counts.gaps++;
            return this.filterStatus === 'all' || this.filterStatus === status || (this.filterStatus === 'gaps' && gap);
        });
        this.counts = counts;
        this.resultCount = rows.length;
        this.page = Math.max(0, Math.min(page, Math.ceil(rows.length / this.pageSize) - 1));
        const start = this.page * this.pageSize;
        this.pageRows = rows.slice(start, start + this.pageSize);
    }

    clearFilters(): void {
        this.searchQuery = '';
        this.enabledOnly = false;
        this.selectView('all');
    }

    retrying: string | null = null;

    async retryGuide(ch: any): Promise<void> {
        if (this.retrying) return;
        this.retrying = ch.id;
        try {
            const result = await this.api.retryGuide(ch.id).toPromise();
            this.toast.show(result.successful ? 'Guide refreshed' : 'No new listings. Check source reliability.',
                result.successful ? 'success' : 'error');
            await this.loadAll();
        } catch (error: any) {
            this.toast.show(error.error?.error || 'Could not retry guide', 'error');
        } finally {
            this.retrying = null;
            this.cdr.markForCheck();
        }
    }

    openRematchModal(ch: any): void {
        this.selectedChannel = ch;
        this.rematchQuery = ch.name;
        this.rematchResults = [];
        this.showRematchModal = true;
        this.searchRematchEpg();
    }

    queryChanged = false;

    onQueryChanged(): void {
        this.searchRequest++;
        this.rematchLoading = false;
        this.rematchResults = [];
        this.queryChanged = true;
    }

    async searchRematchEpg(): Promise<void> {
        this.queryChanged = false;
        const request = ++this.searchRequest;
        const query = this.rematchQuery.trim();
        if (query.length < 2) {
            this.rematchLoading = false;
            this.rematchResults = [];
            return;
        }
        this.rematchLoading = true;
        this.cdr.markForCheck();
        try {
            const results = await this.api.searchEpg(query).toPromise();
            if (request !== this.searchRequest) return;
            this.rematchResults = results || [];
        } catch (e: any) {
            if (request !== this.searchRequest) return;
            this.rematchResults = [];
            this.toast.show('Search failed: ' + e.message, 'error');
        } finally {
            if (request === this.searchRequest) this.rematchLoading = false;
            this.cdr.markForCheck();
        }
    }

    async selectRematchEpg(candidate: any): Promise<void> {
        if (!this.selectedChannel || this.linkingId) return;
        const channel = this.selectedChannel;
        this.linkingId = candidate.id;
        try {
            await this.api.setOverride(channel.id, candidate.id).toPromise();
            this.toast.show(`Guide match set for '${channel.name}'`, 'success');
            if (this.selectedChannel === channel) this.showRematchModal = false;
            await this.loadAll();
        } catch (e: any) {
            this.toast.show('Failed to set guide match: ' + e.message, 'error');
        } finally {
            this.linkingId = '';
            this.cdr.markForCheck();
        }
    }

    async clearChannelMatch(ch: any): Promise<void> {
        const confirmed = await this.confirm.ask({
            title: 'Clear this guide match?',
            message: `'${ch.name}' will have no guide data until it is matched again.`,
            detail: 'The next sync may re-match it automatically.',
            confirmLabel: 'Clear match',
            destructive: true
        });
        if (!confirmed) return;
        try {
            await this.api.setOverride(ch.id, null).toPromise();
            this.toast.show(`Guide match cleared for '${ch.name}'`, 'success');
            await this.loadAll();
        } catch (e: any) {
            this.toast.show('Failed to clear match: ' + e.message, 'error');
        }
    }

    getSuccessRateClass(rate: number): string {
        if (rate >= 90) return 'text-success';
        if (rate >= 50) return 'text-warning';
        return 'text-danger';
    }

    getSuccessRate(source: any): number {
        const total = source.channels_success + source.channels_failure;
        if (total === 0) return 0;
        return Math.round((source.channels_success / total) * 100);
    }

    async toggleEpgSource(source: any): Promise<void> {
        const nextEnabled = !source.enabled;
        source.enabled = nextEnabled;
        this.cdr.markForCheck();
        try {
            await this.api.toggleEpgSource(source.key, nextEnabled).toPromise();
            this.toast.show(`${source.label || source.site} ${nextEnabled ? 'enabled' : 'disabled'}`, 'success');
        } catch (e: any) {
            source.enabled = !nextEnabled;
            this.toast.show('Failed to update guide source: ' + e.message, 'error');
        } finally {
            this.cdr.markForCheck();
        }
    }

    async syncEpgSources(): Promise<void> {
        this.syncingSources = true;
        this.cdr.markForCheck();
        try {
            await this.api.syncEpgSources().toPromise();
            this.toast.show('Guide source sync started.', 'success');
        } catch (e: any) {
            this.toast.show('Failed to start guide source sync: ' + e.message, 'error');
        } finally {
            this.syncingSources = false;
            this.cdr.markForCheck();
        }
    }
}
