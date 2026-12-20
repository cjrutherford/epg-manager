import { nativeViewer, saveViewerToken } from '../services/native-viewer';
import { mobilePlayer } from './mobile-player';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom, timeout } from 'rxjs';
import { serverUrl } from '../services/server-url';
import { Component, OnInit, OnDestroy, ChangeDetectorRef, inject } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ViewerSession } from '../services/viewer-session.service';

interface AppPair { user_code: string; device_code: string; expires: number; origin: string; }

@Component({
    standalone: true,
    imports: [RouterLink],
    template: ` <main class="glass-card">
        <h1>Tuner Daemon</h1>
        @if (firstRun) {
        <p>Connect to your Tuner Daemon server to load its channels and guide.</p>
        } @else if (viewer.session?.mode === 'connected') {
        <p>
            This server uses Optimistic Tanuki. Review the owner, data access and retention settings before
            connecting.
        </p>
        @if (unconfirmed) {
        <p role="alert">
            Signed out locally. OT could not confirm social sign-out. On a shared device, disconnect this
            server in OT settings.
        </p>
        } @if (external && !native) {
        <p>
            Continue in your browser at {{ external }} to keep your sign-in and playback on the same server.
        </p>
        } @if (failed) {
        <p role="alert">Sign-in was canceled or expired. Please try again.</p>
        }
        @if (native) {
          <button class="btn btn-primary" (click)="signInApp()" [disabled]="starting">
            {{ starting ? 'Starting sign-in…' : 'Sign in with Optimistic Tanuki' }}
          </button>
          @if (pair) {
            <p>Approve this code in your browser to sign in to this app.</p>
            <strong>{{ pair.user_code }}</strong>
            <button class="btn btn-secondary" (click)="openBrowser()">Open sign-in browser</button>
            <p role="status">Waiting for approval…</p>
          }
          @if (appError) { <p role="alert">{{ appError }}</p> }
        } @else {
          <a class="btn btn-primary" [href]="login">Sign in with Optimistic Tanuki</a>
        }
        } @else {
        <p role="alert">Unable to check this server’s connection.</p>
        <a class="btn btn-primary" routerLink="/watch">Try again</a>
        }
        <details [open]="firstRun">
            <summary>{{ firstRun ? 'Connect to a server' : 'Choose another server' }}</summary>
            <form (submit)="$event.preventDefault(); connect(address.value)">
            <label>Server URL <input #address type="url" placeholder="https://tv.example.org" /></label>
            <button type="submit" class="btn btn-primary">Connect</button>
            </form>
            @if (invalid) {
            <p role="alert">Enter an HTTP or HTTPS server address without a path.</p>
            }
        </details>
        @if (!firstRun) { <a routerLink="/admin">Manage server</a> }
    </main>`,
    styles: [
        ':host{display:grid;place-items:center;min-height:100dvh}main{max-width:26rem;padding:2rem;display:grid;gap:1rem;margin:1rem}form,label{display:grid;gap:.75rem;margin-top:.75rem}input{min-width:0;padding:.75rem;font-size:1rem}',
    ],
})
export class ViewerLoginComponent implements OnInit, OnDestroy {
    viewer = inject(ViewerSession);
    readonly native = nativeViewer();
    private cdr = inject(ChangeDetectorRef);
    private http = inject(HttpClient);
    private router = inject(Router);
    pair?: AppPair;
    starting = false;
    appError = '';
    private timer?: ReturnType<typeof setTimeout>;
    private destroyed = false;
    private pairKey() { return 'td_pending_signin:' + serverUrl(); }
    async ngOnInit() {
        if (!this.firstRun && !this.viewer.session) {
            await this.viewer.restore();
            this.cdr.markForCheck();
        }
        if (this.destroyed || !this.native) return;
        try {
            const pair = JSON.parse(localStorage.getItem(this.pairKey()) || 'null');
            if (pair?.origin === serverUrl() && pair.expires > Date.now()) {
                this.pair = pair;
                void this.poll();
            }
        } catch { localStorage.removeItem(this.pairKey()); }
    }
    ngOnDestroy() { this.destroyed = true; clearTimeout(this.timer); }
    async signInApp() {
        if (this.starting) return;
        this.starting = true;
        this.appError = '';
        clearTimeout(this.timer);
        this.pair = undefined;
        try {
            const origin = serverUrl();
            if (new URL(origin).protocol !== 'https:') throw new Error('Use an HTTPS server to sign in.');
            const data = await firstValueFrom(this.http.post<{ user_code: string; device_code: string; expires_in: number }>(
                '/api/viewer/pair/start', {}).pipe(timeout(10000)));
            if (this.destroyed || origin !== serverUrl()) return;
            this.pair = { user_code: data.user_code, device_code: data.device_code,
                expires: Date.now() + data.expires_in * 1000, origin };
            localStorage.setItem(this.pairKey(), JSON.stringify(this.pair));
            void this.poll();
            await this.openBrowser();
        } catch { this.appError = 'Could not start sign-in. Check your HTTPS server and try again.'; }
        finally { this.starting = false; this.cdr.markForCheck(); }
    }
    async openBrowser() {
        if (!this.pair) return;
        try {
            await mobilePlayer.openSignIn({ url: this.pair.origin + '/watch/link?device=mobile&code=' +
                encodeURIComponent(this.pair.user_code) });
        } catch { this.appError = 'Could not open your browser. Try Open sign-in browser again.'; this.cdr.markForCheck(); }
    }
    private async poll() {
        const pair = this.pair;
        if (!pair || this.destroyed) return;
        if (pair.expires <= Date.now() || pair.origin !== serverUrl()) {
            this.pair = undefined;
            localStorage.removeItem('td_pending_signin:' + pair.origin);
            this.appError = 'Sign-in expired. Please try again.';
            this.cdr.markForCheck();
            return;
        }
        try {
            const result = await firstValueFrom(this.http.post<{ status: string; session_token?: string; expires?: number }>(
                '/api/viewer/pair/poll', { device_code: pair.device_code }).pipe(timeout(10000)));
            if (this.destroyed || this.pair !== pair || pair.origin !== serverUrl()) return;
            if (result.status === 'approved' && result.session_token && result.expires) {
                saveViewerToken(result.session_token, result.expires, pair.origin);
                localStorage.removeItem(this.pairKey());
                this.pair = undefined;
                await this.router.navigate(['/watch'], { queryParams: { channel: this.query.get('channel') || undefined } });
                return;
            }
            if (result.status !== 'pending') pair.expires = 0;
        } catch { /* A paused app or temporary network failure can retry until expiry. */ }
        if (!this.destroyed && this.pair === pair) this.timer = setTimeout(() => void this.poll(), 5000);
    }
    private query = inject(ActivatedRoute).snapshot.queryParamMap;
    readonly firstRun = typeof window !== 'undefined' && !serverUrl();
    invalid = false;
    connect(value: string) {
        try {
            const url = new URL(value.trim());
            if (
                !['https:', 'http:'].includes(url.protocol) ||
                url.username ||
                url.password ||
                url.search ||
                url.hash ||
                url.pathname !== '/'
            )
                throw new Error();
            localStorage.removeItem('epg_admin_token');
            localStorage.setItem('tuner_daemon_server_url', url.origin);
            location.replace('/watch');
        } catch {
            this.invalid = true;
        }
    }
    failed = this.query.has('signin');
    unconfirmed = this.query.get('socialLogout') === 'unconfirmed';
    get external(): string {
        // The Capacitor shell and a remotely selected server have different cookie origins.
        const origin = this.viewer.session?.origin;
        if (!origin || typeof window === 'undefined' || origin === location.origin) return '';
        try {
            const target = new URL(origin);
            return target.origin === origin && target.protocol === 'https:' ? target.origin : '';
        } catch {
            return '';
        }
    }
    get login() {
        return (
            this.external +
            '/api/auth/ot/start?channel=' +
            encodeURIComponent(this.query.get('channel') || '')
        );
    }
}
