import { clearViewerToken } from './native-viewer';
import { serverUrl } from './server-url';
import { ToastService } from './toast.service';
import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { CanActivateFn, Router } from '@angular/router';
import { firstValueFrom, timeout } from 'rxjs';

interface Session {
    mode: 'standalone' | 'connected';
    authenticated?: boolean;
    viewer?: string;
    expires?: number;
    serverId?: string;
    listed?: boolean;
    issuer?: string;
    origin?: string;
    chat?: boolean;
    /** Who the server lets in. Absent on older servers, which behave as 'members'. */
    access?: 'private' | 'members' | 'public';
    /** On a private server, this viewer's standing. */
    approval?: 'approved' | 'pending' | 'denied';
}

@Injectable({ providedIn: 'root' })
export class ViewerSession {
    private http = inject(HttpClient);
    session?: Session;
    get active() {
        return this.session?.mode === 'connected' && !!this.session.authenticated;
    }
    /** True when anonymous visitors may watch, so sign-in is optional. */
    get optionalSignIn() {
        return this.session?.mode === 'connected' && this.session.access === 'public';
    }
    get awaitingApproval() {
        return this.session?.mode === 'connected' && !!this.session.authenticated &&
            !!this.session.approval && this.session.approval !== 'approved';
    }
    async restore() {
        try {
            this.session = await firstValueFrom(
                this.http.get<Session>('/api/viewer/session').pipe(timeout(5000))
            );
        } catch (error) {
            // Older standalone installations predate viewer sessions.
            if (error instanceof HttpErrorResponse && error.status === 404)
                this.session = { mode: 'standalone' };
            else this.session = undefined;
        }
    }
    private toast = inject(ToastService);
    private leaving = false;

    async social(path: 'inbox' | 'feed' | 'watching' | 'recommendations' | 'logout', body?: object) {
        const { issuer, serverId, viewer } = this.session ?? {};
        if (!this.active || !issuer || !serverId || !viewer) throw new Error('Sign in to use OT');
        const response = await fetch(issuer + '/api/tuner/v1/' + path, {
            credentials: 'include',
            redirect: 'error',
            signal: AbortSignal.timeout(path === 'logout' ? 3000 : 8000),
            method: body ? 'POST' : 'GET',
            headers: {
                'X-Tuner-Server': serverId,
                'X-Tuner-Viewer': viewer,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
        });
        if (!response.ok) throw response;
        return response;
    }

    async signOut() {
        if (this.leaving) return;
        this.leaving = true;
        // Local access must end even when OT is offline. Keep the separate background grant.
        const remote = this.social('logout', {}).then(
            () => true,
            () => false
        );
        try {
            await firstValueFrom(this.http.post('/api/viewer/logout', {}).pipe(timeout(8000)));
            clearViewerToken();
            location.replace((await remote) ? '/watch' : '/watch?socialLogout=unconfirmed');
        } catch {
            this.leaving = false;
            this.toast.show('This server could not sign you out. Please retry.', 'error');
        }
    }
    update(player: string, channel: string | null) {
        return this.http.post<Record<string, number>>('/api/viewer/activity', { player, channel });
    }
}

export const viewerGuard: CanActivateFn = async (route) => {
    if (typeof window === 'undefined') return true;
    const viewer = inject(ViewerSession);
    const router = inject(Router);
    if (!serverUrl()) return router.createUrlTree(['/sign-in']);
    await viewer.restore();
    if (viewer.awaitingApproval) return router.createUrlTree(['/access']);
    if (!viewer.session || (viewer.session.mode === 'connected' && !viewer.active && !viewer.optionalSignIn)) {
        return router.createUrlTree(['/sign-in'], { queryParams: route.queryParams });
    }
    return true;
};
