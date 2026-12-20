import { Component, OnInit, ChangeDetectorRef, inject } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { ViewerSession } from '../services/viewer-session.service';
import { serverUrl } from '../services/server-url';

@Component({
    standalone: true,
    template: ` <main class="glass-card">
        <h1>Link a device</h1>
        @if (state === 'loading') {
        <p>Checking your sign-in…</p>
        } @else if (state === 'signed-out') {
        <p>Sign in first, then enter the code shown on your device.</p>
        <a class="btn btn-primary" [href]="login">Sign in with Optimistic Tanuki</a>
        } @else if (state === 'done') {
        <p role="status">Your device is now signed in. You can return to it.</p>
        @if (mobile) { <a class="btn btn-primary" href="tunerdaemon://sign-in">Return to Tuner Daemon</a> }
        } @else {
        <p>Enter the code shown on your device to sign it in as you.</p>
        <form (submit)="$event.preventDefault(); approve(code.value)">
            <label>
                Code
                <input
                    #code
                    [value]="initial"
                    maxlength="9"
                    autocomplete="off"
                    autocapitalize="characters"
                    spellcheck="false"
                    placeholder="XXXX-XXXX"
                />
            </label>
            <button type="submit" class="btn btn-primary" [disabled]="busy">
                {{ busy ? 'Approving…' : 'Approve' }}
            </button>
        </form>
        @if (error) {
        <p role="alert">{{ error }}</p>
        } }
    </main>`,
    styles: [
        ':host{display:grid;place-items:center;min-height:100dvh}main{max-width:26rem;padding:2rem;display:grid;gap:1rem;margin:1rem}form,label{display:grid;gap:.75rem}input{min-width:0;padding:.75rem;font-size:1.5rem;letter-spacing:.2em;text-transform:uppercase;text-align:center}',
    ],
})
export class DeviceLinkComponent implements OnInit {
    private cdr = inject(ChangeDetectorRef);
    private http = inject(HttpClient);
    private viewer = inject(ViewerSession);
    private query = inject(ActivatedRoute).snapshot.queryParamMap;
    initial = (this.query.get('code') || '').slice(0, 9);
    mobile = this.query.get('device') === 'mobile';
    state: 'loading' | 'signed-out' | 'ready' | 'done' = 'loading';
    busy = false;
    error = '';
    get login() {
        const base = serverUrl().replace(/\/$/, '');
        return base + '/api/auth/ot/start?next=link';
    }
    async ngOnInit() {
        // Retain the public approval code across the browser's OAuth redirect.
        const key = 'td_device_link';
        if (this.initial) sessionStorage.setItem(key, JSON.stringify({ code: this.initial, mobile: this.mobile, expires: Date.now() + 600000 }));
        else {
            try {
                const pending = JSON.parse(sessionStorage.getItem(key) || 'null');
                if (pending?.expires > Date.now()) { this.initial = pending.code; this.mobile = pending.mobile === true; }
            } catch { sessionStorage.removeItem(key); }
        }
        await this.viewer.restore();
        this.state = this.viewer.active ? 'ready' : 'signed-out';
        this.cdr.markForCheck();
    }
    async approve(value: string) {
        const user_code = value.trim();
        if (!user_code) {
            this.error = 'Enter the code shown on your device.';
            return;
        }
        this.busy = true;
        this.error = '';
        try {
            await firstValueFrom(this.http.post('/api/viewer/pair/approve', { user_code }));
            this.state = 'done';
            sessionStorage.removeItem('td_device_link');
        } catch (e) {
            const status = e instanceof HttpErrorResponse ? e.status : 0;
            if (status === 401) this.state = 'signed-out';
            else if (status === 404 || status === 400)
                this.error = 'That code is not valid or has expired. Check your device for a fresh code.';
            else this.error = 'Could not reach the server. Please try again.';
        } finally {
            this.busy = false;
            this.cdr.markForCheck();
        }
    }
}
