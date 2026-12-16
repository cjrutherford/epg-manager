export function filterNewQueueIds(ids: string[], seen: Set<string>): string[] {
  const fresh: string[] = [];

  for (const rawId of ids) {
    const id = rawId.trim();
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);
    fresh.push(id);
  }

  return fresh;
}

const LAST_RESORT_SITES = new Set(['epg.iptvx.one']);

export function getGrabBatchSizeForSite(site: string): number {
  return LAST_RESORT_SITES.has(site) ? 1 : 10;
}

export function prioritizeGrabSites<T extends string>(sites: T[]): T[] {
  return [...sites].sort((left, right) => {
    const leftPriority = LAST_RESORT_SITES.has(left) ? 1 : 0;
    const rightPriority = LAST_RESORT_SITES.has(right) ? 1 : 0;
    if (leftPriority !== rightPriority) {
      return leftPriority - rightPriority;
    }
    return left.localeCompare(right);
  });
}

export const SITE_FAILURE_LIMIT = 3;
export const SITE_COOLDOWN_MS = 20 * 60 * 60 * 1000;

export function siteCoolingDown(failures: number, lastAttempt: number, now = Date.now()) {
  return failures >= SITE_FAILURE_LIMIT && now - lastAttempt < SITE_COOLDOWN_MS;
}

// A site can publish several independent feeds for the same guide ID.
// Prefer a different provider for failover, then other mappings on the same site.
export function rankMappings<T extends { site: string; site_id: string }>(rows: T[], country: string) {
  const market = (row: T) => {
    const region = /\/([a-z]{2})#/i.exec(row.site_id)?.[1]?.toUpperCase();
    return !country || !region ? 1 : region === country ? 0 : 2;
  };
  const primary = new Map<string, T>();
  const seen = new Set<string>();
  const extra: T[] = [];
  for (const row of rows) {
    const key = JSON.stringify([row.site, row.site_id]);
    if (seen.has(key)) continue;
    seen.add(key);
    const current = primary.get(row.site);
    if (!current || market(row) < market(current)) {
      if (current) extra.push(current);
      primary.set(row.site, row);
    } else extra.push(row);
  }
  return [...primary.values(), ...extra].slice(0, 3);
}
