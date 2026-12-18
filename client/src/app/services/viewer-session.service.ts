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
    chat?: boolean;
}

@Injectable({ providedIn: 'root' })
export class ViewerSession {
    private http = inject(HttpClient);
    session?: Session;
    get active() {
        return this.session?.mode === 'connected' && !!this.session.authenticated;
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
    signOut() {
        this.http.post('/api/viewer/logout', {}).subscribe(() => location.replace('/watch'));
    }
    update(player: string, channel: string | null) {
        return this.http.post<Record<string, number>>('/api/viewer/activity', { player, channel });
    }
}

export const viewerGuard: CanActivateFn = async (route) => {
    if (typeof window === 'undefined') return true;
    const viewer = inject(ViewerSession);
    const router = inject(Router);
    await viewer.restore();
    if (!viewer.session || (viewer.session.mode === 'connected' && !viewer.active)) {
        return router.createUrlTree(['/sign-in'], { queryParams: route.queryParams });
    }
    return true;
};
