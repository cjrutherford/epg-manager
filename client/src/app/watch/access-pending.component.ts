import { Component, inject } from '@angular/core';
import { ViewerSession } from '../services/viewer-session.service';

/** Shown on a private server to a signed-in viewer the owner has not approved yet. */
@Component({
    standalone: true,
    template: `<main class="glass-card">
        <h1>Request access</h1>
        @if (viewer.session?.approval === 'denied') {
        <p role="alert">The owner of this server has declined your request.</p>
        } @else {
        <p>This server is private. Your request was sent. You will be able to watch once the owner approves it.</p>
        <p>Waiting for approval.</p>
        <button class="btn btn-primary" (click)="check()">Check again</button>
        }
        <button class="btn btn-secondary" (click)="viewer.signOut()">Sign out</button>
    </main>`,
    styles: [':host{display:grid;place-items:center;min-height:100dvh}main{max-width:26rem;padding:2rem;display:grid;gap:1rem;margin:1rem}'],
})
export class AccessPendingComponent {
    viewer = inject(ViewerSession);
    constructor() {
        void this.viewer.restore();
    }
    async check() {
        await this.viewer.restore();
        if (!this.viewer.awaitingApproval) location.replace('/watch');
    }
}
