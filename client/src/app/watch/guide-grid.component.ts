import { Component, ElementRef, EventEmitter, Input, Output, ViewChild, inject } from '@angular/core';
import { Subscription } from 'rxjs';
import { ApiService } from '../services/api.service';
import type { Channel, WatchComponent } from './watch.component';

const SLOT = 30 * 60_000;
const WIDTH = 144;
const ROW = 66;
const PAGE = 6 * SLOT;

@Component({
    selector: 'app-guide-grid',
    standalone: true,
    templateUrl: './guide-grid.component.html',
    styleUrl: './guide-grid.component.css',
})
export class GuideGridComponent {
    @Input({ required: true }) watch!: WatchComponent;
    @Input({ required: true }) channels: Channel[] = [];
    @Input() start = 0;
    @Input() end = 0;
    @Output() tune = new EventEmitter<Channel>();
    @ViewChild('viewport', { static: true }) viewport!: ElementRef<HTMLElement>;
    private api = inject(ApiService);
    private observer?: ResizeObserver;
    private request?: Subscription;
    private extra = new Map<string, Channel['programs']>();
    private until = 0;
    private cache = new WeakMap<Channel, ReturnType<GuideGridComponent['layout']>>();
    readonly rowHeight = ROW;
    readonly slotWidth = WIDTH;
    first = 0;
    count = 18;
    slots: string[] = [];
    loading = false;
    failed = false;

    ngOnChanges(changes: Record<string, unknown>) {
        this.cache = new WeakMap();
        if (changes['start'] || changes['end']) {
            this.request?.unsubscribe();
            this.extra.clear();
            this.loading = this.failed = false;
            this.until = this.end;
            this.buildSlots();
            if (this.viewport) this.viewport.nativeElement.scrollLeft = 0;
        }
        if (this.first >= this.channels.length) this.first = 0;
    }
    ngAfterViewInit() {
        this.observer = new ResizeObserver(() => this.measure());
        this.observer.observe(this.viewport.nativeElement);
    }
    ngOnDestroy() {
        this.observer?.disconnect();
        this.request?.unsubscribe();
    }
    measure() {
        const el = this.viewport.nativeElement;
        this.first = Math.max(0, Math.floor(el.scrollTop / ROW) - 5);
        this.count = Math.ceil(el.clientHeight / ROW) + 12;
        if (el.scrollLeft > 0 && el.scrollWidth - el.scrollLeft - el.clientWidth < WIDTH && !this.failed) {
            this.more();
        }
    }
    private buildSlots() {
        this.slots = [];
        if (!this.start) return;
        for (let t = this.start; t < this.until; t += SLOT) {
            const date = new Date(t);
            this.slots.push(
                (date.getHours() === 0 && date.getMinutes() < 30
                    ? date.toLocaleDateString([], { weekday: 'short' }) + ' '
                    : '') + this.watch.fmtTime(date)
            );
        }
    }
    more() {
        if (this.loading || !this.until) return;
        const from = this.until;
        this.loading = true;
        this.failed = false;
        this.request = this.api
            .getGuide({ start: new Date(from).toISOString(), hours: PAGE / 3600000 })
            .subscribe({
                next: (data) => {
                    for (const ch of data.channels as Channel[]) {
                        // An airing crossing the page boundary is already present.
                        const additions = ch.programs.filter((p) => this.time(p.start) >= from);
                        const key = String(ch.id);
                        if (additions.length)
                            this.extra.set(key, [...(this.extra.get(key) || []), ...additions]);
                    }
                    this.cache = new WeakMap();
                    this.until = from + PAGE;
                    this.buildSlots();
                    this.loading = false;
                },
                error: () => {
                    this.failed = true;
                    this.loading = false;
                },
            });
    }
    now() {
        const el = this.viewport.nativeElement;
        if (this.watch.currentTimeMs < this.start || this.watch.currentTimeMs >= this.until) {
            this.watch.guideNow();
        } else el.scrollLeft = Math.max(0, this.x(this.watch.currentTimeMs) - 30);
    }
    x(time: number) {
        return ((time - this.start) / SLOT) * WIDTH;
    }
    private time(value: string) {
        return this.watch.parseEpgTime(value)?.getTime() ?? NaN;
    }
    airings(channel: Channel) {
        const cached = this.cache.get(channel);
        if (cached) return cached;
        const items = this.layout(channel);
        this.cache.set(channel, items);
        return items;
    }
    private layout(channel: Channel) {
        const programs = [...channel.programs, ...(this.extra.get(channel.id) || [])];
        return programs
            .filter((p) => !p.isPlaceholder)
            .map((program) => {
                const start = this.time(program.start);
                const stop = this.time(program.stop);
                const left = Math.max(0, this.x(start));
                const width = this.x(Math.min(stop, this.until)) - left;
                return { program, start, stop, left, width };
            })
            .filter((p) => p.width > 0);
    }
    choose(channel: Channel, program: any, start: number) {
        if (start <= Date.now()) this.tune.emit(channel);
        else void this.watch.openWatchScheduleModal(channel, program);
    }
}
