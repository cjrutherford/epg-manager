import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { catchError, throwError } from 'rxjs';
import { AuthService } from './auth.service';

/**
 * Attaches the admin token to API calls and handles expiry in one place.
 *
 * Before this, every one of ~45 ApiService methods built its own headers by
 * hand — two had already forgotten, and nothing handled 401 at all, so an
 * expired session degraded into silently empty panels instead of a prompt.
 */
export const authInterceptor: HttpInterceptorFn = (req, next) => {
    const auth = inject(AuthService);
    const router = inject(Router);

    const token = auth.getToken();
    const request = token && isApiRequest(req.url)
        ? req.clone({ setHeaders: { Authorization: `Bearer ${token}` } })
        : req;

    return next(request).pipe(
        catchError((error: unknown) => {
            // A private server answers signed-in but unapproved viewers with 403 access_pending.
            if (error instanceof HttpErrorResponse && error.status === 403 &&
                error.error?.error === 'access_pending' && !router.url.startsWith('/access')) {
                void router.navigate(['/access']);
            }
            if (error instanceof HttpErrorResponse && error.status === 401 && isApiRequest(req.url)) {
                // Only meaningful if we thought we were signed in. An anonymous
                // viewer hitting an admin endpoint gets the error surfaced by the
                // caller instead — no point prompting someone who never logged in.
                if (token) {
                    auth.handleSessionExpired();
                }
            }
            return throwError(() => error);
        })
    );
};

/** Auth endpoints manage their own credentials; everything else under /api gets the token. */
function isApiRequest(url: string): boolean {
    return url.startsWith('/api/') && !url.startsWith('/api/auth') && !url.startsWith('/api/viewer/');
}
