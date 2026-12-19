import { Router } from 'express';
import type { Express } from 'express';
import type { Connection, OtConnection } from './connection';

/**
 * Mounts routes that only exist while OT is connected. The router is rebuilt
 * whenever the connection object changes, so connecting and disconnecting
 * take effect on the next request without a restart. When there is no
 * connection every request falls through untouched.
 */
export function mountWhenConnected(
    app: Express,
    ot: OtConnection,
    pick: (ot: OtConnection) => Connection | null,
    build: (router: Express, config: Connection) => void
) {
    let current: Connection | null = null;
    let router: Router | null = null;
    app.use((req, res, next) => {
        const config = pick(ot);
        if (config !== current) {
            current = config;
            router = null;
            if (config) {
                router = Router();
                build(router as unknown as Express, config);
            }
        }
        if (router) return router(req, res, next);
        next();
    });
}
