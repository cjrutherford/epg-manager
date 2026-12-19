import { ChannelChatComponent } from './channel-chat.component';
import { SocialComponent } from '../social/social.component';
import { GuideGridComponent } from './guide-grid.component';
import { GuideResizeDirective } from './guide-resize.directive';
import { Component, Input, ViewChild, ElementRef, HostListener, ChangeDetectorRef, CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LucideAngularModule } from 'lucide-angular';
import { ImageFallbackDirective } from '../shared/image-fallback.directive';
import { LanguageMenuComponent } from '../shared/language-menu.component';
import { ThemeMenuComponent } from '../shared/theme-menu.component';
import type { WatchComponent, Channel } from './watch.component';
import { mobilePlayer } from './mobile-player';
import { LongPress } from './long-press';

@Component({
    selector: 'app-phone-watch',
    standalone: true,
    schemas: [CUSTOM_ELEMENTS_SCHEMA],
    imports: [ChannelChatComponent, SocialComponent, GuideGridComponent, GuideResizeDirective, LucideAngularModule, RouterLink, ImageFallbackDirective, LanguageMenuComponent, ThemeMenuComponent],
    templateUrl: './phone-watch.component.html',
    styleUrl: './phone-watch.component.css'
})
export class PhoneWatchComponent {
    @Input({required: true}) watch!: WatchComponent;
    @ViewChild('screen') screen!: ElementRef<HTMLElement>;
    @ViewChild('list') list?: ElementRef<HTMLElement>;
    @ViewChild('search') search?: ElementRef<HTMLInputElement>;
    private resize?: ResizeObserver;
    private frame = 0;
    private lastBounds = '';
    private previousChannels?: Channel[];
    private wasHidden = false;
    private wasPip = false;
    tab: 'live' | 'favorites' | 'social' | 'more' = 'live';
    query = '';
    category = '';
    searching = false;
    schedule = false;
    guideHidden = false;
    collapsed = false;
    grid = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse), (max-width: 768px)').matches;
    ngOnInit() {
        if (this.watch.touchLayout) this.grid = true;
    }
    guidePercent = 42;

    resizeGuide(width: number) {
        if (!this.watch.touchLayout) {
            this.watch.resizeChannelList(width);
            return;
        }
        const available = this.screen.nativeElement.closest('.watch-body')!.clientWidth;
        this.guidePercent = Math.max(0, Math.min(60, 100 * width / available));
    }

    /** Channel whose record action sheet is open. */
    sheet: Channel | null = null;
    private pressed: Channel | null = null;
    private press = new LongPress(() => {
        if (this.pressed) this.openSheet(this.pressed);
        this.cd.markForCheck();
    });

    pressStart(c: Channel, e: PointerEvent) {
        this.pressed = c;
        this.press.start(e.clientX, e.clientY);
    }
    pressMove(e: PointerEvent) { this.press.move(e.clientX, e.clientY); }
    pressEnd() { this.press.cancel(); }
    /** Tap handler for a channel row: ignored when it follows a long press. */
    tapTune(c: Channel) {
        if (this.press.consumeClick()) return;
        this.tune(c);
    }
    menu(c: Channel, e: Event) {
        e.preventDefault();
        this.press.cancel();
        this.openSheet(c);
    }
    openSheet(c: Channel) {
        this.sheet = c;
        requestAnimationFrame(() => document.querySelector<HTMLElement>('.sheet button')?.focus());
    }
    closeSheet() { this.sheet = null; }

    private nowMs() { return this.watch.currentTimeMs || Date.now(); }
    private stopMs(p: any) { return this.watch.parseEpgTime(p?.stop)?.getTime() ?? NaN; }
    private startMs(p: any) { return this.watch.parseEpgTime(p?.start)?.getTime() ?? NaN; }
    /** Programme that has not ended yet. */
    recordable(p: any) { return !(this.stopMs(p) <= this.nowMs()); }
    nextProgram(c: Channel) {
        const now = this.nowMs();
        return (c.programs || []).filter(p => this.startMs(p) > now).sort((a, b) => this.startMs(a) - this.startMs(b))[0] || null;
    }
    /** True when an existing recording overlaps this airing on the channel. */
    scheduled(c: Channel, p: any) {
        const s = this.startMs(p), e = this.stopMs(p);
        return (this.watch.recordingsByChannel.get(String(c.id)) || []).some(r =>
            Date.parse(r.start_time) < e && Date.parse(r.end_time) > s);
    }
    record(c: Channel, p?: any) {
        this.sheet = null;
        void this.watch.openWatchScheduleModal(c, p || undefined);
    }

    toggleSchedule() {
        this.guideHidden = false;
        this.schedule = !this.schedule;
    }
    groups: string[] = [];
    results: Channel[] = [];
    limit = 32;
    private names = new Map<string, string>();

    constructor(private cd: ChangeDetectorRef) {}

    ngAfterViewInit() {
        if (!this.watch.phone) return;
        this.resize = new ResizeObserver(() => this.position());
        this.resize.observe(this.screen.nativeElement);
        this.position();
    }
    ngOnDestroy() {
        this.resize?.disconnect();
        this.watch.videoCollapsed = false;
        cancelAnimationFrame(this.frame);
    }
    get covered() {
        if (!this.watch.phone) return false;
        const w = this.watch;
        return (this.collapsed && window.matchMedia('(orientation: portrait)').matches) || w.dvrOpen || w.serverSettingsOpen || w.showWatchScheduleModal || this.tab === 'more'
            || this.searching || w.localVideo || w.isCasting || !!w.error;
    }
    ngDoCheck() {
        const channels = this.watch.touchLayout ? this.watch.filteredChannels : this.watch.liveChannels;
        if (this.previousChannels !== channels) {
            this.previousChannels = channels;
            this.names.clear();
            const groups = new Set(this.previousChannels.flatMap(c => this.tags(c)));
            const preferred = ['News', 'Sports', 'Movies', 'Entertainment', 'Music', 'Kids'];
            this.groups = [...preferred.filter(g => groups.delete(g)), ...[...groups].sort()];
            this.filter();
        }
        if (this.wasHidden !== this.covered || this.wasPip !== this.watch.nativePip) {
            this.wasHidden = this.covered;
            this.wasPip = this.watch.nativePip;
            this.position();
        }
    }
    @HostListener('window:resize')
    @HostListener('window:pipexited')
    position() {
        if (!this.watch.phone) return;
        cancelAnimationFrame(this.frame);
        this.frame = requestAnimationFrame(() => {
            if (this.watch.nativePip || !this.screen) return;
            const {x, y, width, height} = this.screen.nativeElement.getBoundingClientRect();
            const bounds = {x, y, width, height, viewport: innerWidth, hidden: this.covered};
            const key = JSON.stringify(bounds);
            if (key !== this.lastBounds) {
                this.lastBounds = key;
                void mobilePlayer.bounds(bounds);
            }
        });
    }
    @HostListener('window:phoneback', ['$event'])
    back(event: Event) {
        const w = this.watch;
        if (w.showWatchScheduleModal) w.showWatchScheduleModal = false;
        else if (w.serverSettingsOpen) w.serverSettingsOpen = false;
        else if (w.dvrOpen) w.dvrOpen = false;
        else if (w.themePickerOpen) w.themePickerOpen = false;
        else if (this.sheet) this.closeSheet();
        else if (this.searching) this.closeSearch();
        else if (this.schedule) this.schedule = false;
        else if (this.tab !== 'live' || this.category) this.setTab('live');
        else return;
        event.preventDefault();
    }

    tags(c: Channel) {
        return (c.group_title || '').split(';').map(t => t.trim()).filter(Boolean);
    }
    setTab(tab: 'live' | 'favorites' | 'social' | 'more') {
        this.guideHidden = false;
        this.tab = tab;
        this.watch.themePickerOpen = false;
        this.query = this.category = '';
        this.schedule = this.searching = false;
        this.filter();
    }
    find() {
        if (this.tab === 'more' || this.tab === 'social') this.setTab('live');
        this.guideHidden = false;
        this.searching = true;
        this.schedule = false;
        requestAnimationFrame(() => this.search?.nativeElement.focus());
    }
    closeSearch() {
        this.searching = false;
        this.query = '';
        this.filter();
    }
    filter() {
        const q = this.query.trim().toLowerCase();
        this.results = (this.previousChannels || []).filter(c =>
            (this.tab !== 'favorites' || this.watch.isFavorite(c.id)) &&
            (!this.category || this.tags(c).includes(this.category)) &&
            (!q || c.name.toLowerCase().includes(q) || String(c.channel_number).includes(q) ||
                c.programs?.some(p => p.title?.toLowerCase().includes(q))));
        const current = this.watch.currentChannel;
        if (current && !q && !this.searching && this.tab === 'live') {
            const i = this.results.indexOf(current);
            if (i > 0) this.results.unshift(...this.results.splice(i, 1));
        }
        this.limit = 32;
        if (this.list) this.list.nativeElement.scrollTop = 0;
    }
    scroll(el: HTMLElement) {
        if (el.scrollHeight - el.scrollTop - el.clientHeight < 480) this.limit += 32;
    }
    tune(c: Channel) {
        this.watch.tuneToChannelById(c.id);
        if (this.searching) {
            this.closeSearch();
            this.category = '';
            this.filter();
        }
    }
    async favorite(c: Channel) {
        await this.watch.toggleFavorite(c.id);
        this.cd.markForCheck();
    }
    name(c: Channel) {
        if (!this.names.has(c.id)) this.names.set(c.id, c.name.replace(/(?:\s*\[.*?\]|\s*\(\d+p\))+$/i, '').trim() || c.name);
        return this.names.get(c.id)!;
    }
    control(action: 'pause' | 'resume' | 'fullscreen') {
        if (this.watch.phone) void mobilePlayer.control({action});
        else if (action === 'fullscreen') this.watch.toggleFullscreen();
        else this.watch.togglePlayback();
    }
}
