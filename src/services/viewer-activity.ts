// A session can have multiple players. Count each account once per channel.
export class ViewerActivity {
    private leases = new Map<string, { viewer: string; channel: string; expires: number }>();
    update(key: string, viewer: string, channel: string | null, sessionEnd: number, now = Date.now()) {
        if (channel && sessionEnd > now) {
            this.leases.set(key, { viewer, channel, expires: Math.min(sessionEnd, now + 30000) });
        } else this.leases.delete(key);
    }
    endSession(session: string) {
        for (const key of this.leases.keys()) if (key.startsWith(session + ':')) this.leases.delete(key);
    }
    counts(now = Date.now()) {
        const channels = new Map<string, Set<string>>();
        for (const [key, lease] of this.leases) {
            if (lease.expires <= now) {
                this.leases.delete(key);
                continue;
            }
            const accounts = channels.get(lease.channel) ?? new Set<string>();
            accounts.add(lease.viewer);
            channels.set(lease.channel, accounts);
        }
        return Object.fromEntries([...channels].map(([id, viewers]) => [id, viewers.size]));
    }
}
