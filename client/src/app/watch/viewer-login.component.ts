import { Component, inject } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { ViewerSession } from '../services/viewer-session.service';

@Component({
    standalone: true,
    imports: [RouterLink],
    template: ` <main class="glass-card">
        <h1>Tuner Daemon</h1>
        @if (viewer.session?.mode === 'connected') {
        <p>
            This server uses Optimistic Tanuki. Review the owner, data access and retention settings before
            connecting.
        </p>
        @if (unconfirmed) {
        <p role="alert">
            Signed out locally. OT could not confirm social sign-out. On a shared device, disconnect this
            server in OT settings.
        </p>
        } @if (external) {
        <p>
            Continue in your browser at {{ external }} to keep your sign-in and playback on the same server.
        </p>
        } @if (failed) {
        <p role="alert">Sign-in was canceled or expired. Please try again.</p>
        }
        <a class="btn btn-primary" [href]="login">Sign in with Optimistic Tanuki</a>
        } @else {
        <p role="alert">Unable to check this server’s connection.</p>
        <a class="btn btn-primary" routerLink="/watch">Try again</a>
        }
        <details>
            <summary>Choose another server</summary>
            <label>Server URL <input #address type="url" placeholder="https://tv.example.org" /></label>
            <button class="btn btn-secondary" (click)="connect(address.value)">Connect</button>
            @if (invalid) {
            <p role="alert">Enter an HTTP or HTTPS server address without a path.</p>
            }
        </details>
        <a routerLink="/admin">Manage server</a>
    </main>`,
    styles: [
        ':host{display:grid;place-items:center;min-height:100dvh}main{max-width:26rem;padding:2rem;display:grid;gap:1rem;margin:1rem}',
    ],
})
export class ViewerLoginComponent {
    viewer = inject(ViewerSession);
    private query = inject(ActivatedRoute).snapshot.queryParamMap;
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
