import { Component, ChangeDetectorRef, Input, OnChanges, OnDestroy } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subscription, Observable } from 'rxjs';
import { ApiService, StreamReport } from '../../services/api.service';

type Channel = { id: string; name: string; number: number; group: string; enabled: number };

@Component({
    selector: 'app-stream-analyzer', standalone: true, imports: [FormsModule, DatePipe],
    templateUrl: './stream-analyzer.component.html', styleUrl: './stream-analyzer.component.css'
})
export class StreamAnalyzerComponent implements OnChanges, OnDestroy {
    @Input() channels: Channel[] = [];
    report: StreamReport = {running: false, completed: 0, total: 0, results: []};
    readonly filters = ['all', 'broken', 'restricted', 'uncertain', 'working', 'unchecked'] as const;
    counts: Record<string,number> = {};
    filter = 'all';
    query = '';
    busy = false;
    error = '';
    page = 0;
    readonly size = 40;
    rows: Channel[] = [];
    results = new Map<string, StreamReport['results'][number]>();
    private timer?: ReturnType<typeof setTimeout>;
    private request?: Subscription;

    constructor(public api: ApiService, private cd: ChangeDetectorRef) {}
    ngOnChanges() { this.refresh(); this.load(this.api.streamReport()); }
    ngOnDestroy() { clearTimeout(this.timer); this.request?.unsubscribe(); }

    load(source: Observable<StreamReport>, action = false) {
        clearTimeout(this.timer);
        this.request?.unsubscribe();
        this.busy = action;
        this.error = '';
        this.request = source.subscribe({
            next: report => {
                this.busy = false;
                this.report = report;
                this.results = new Map(report.results.map(r => [r.id, r]));
                this.refresh(this.page);
                if (report.running) this.timer = setTimeout(() => this.load(this.api.streamReport()), 2000);
                this.cd.markForCheck();
            },
            error: e => {
                this.busy = false;
                this.error = e.error?.error || 'Could not reach the stream analyzer.';
                this.cd.markForCheck();
            }
        });
    }

    refresh(page = 0) {
        const term = this.query.trim().toLowerCase();
        this.counts = Object.fromEntries(this.filters.map(f => [f, 0]));
        this.rows = this.channels.filter(ch => {
            if (!ch.enabled || ![ch.name, ch.group, ch.number].join(' ').toLowerCase().includes(term)) return false;
            const state = this.results.get(ch.id)?.state || 'unchecked';
            this.counts['all']++;
            this.counts[state]++;
            return this.filter === 'all' || this.filter === state;
        });
        this.page = Math.max(0, Math.min(page, Math.ceil(this.rows.length / this.size) - 1));
    }

    scan(channel?: Channel) {
        const ids = channel ? [channel.id] : this.query.trim() || this.filter !== 'all' ? this.rows.map(ch => ch.id) : undefined;
        this.load(this.api.scanStreams(ids), true);
    }
}
