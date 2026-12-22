/**
 * Derive deprecated vs sunset from shutdown dates and a small overlay.
 * Overlay fills gaps when Octavus lists a model with no deprecation payload.
 */

export const LIFECYCLE_STATUSES = new Set(['deprecated', 'sunset']);

export function startOfUtcDay(date = new Date()) {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

/**
 * @param {string | null | undefined} shutdownAt ISO date `YYYY-MM-DD`
 * @param {Date} [now]
 * @returns {'deprecated' | 'sunset' | null}
 */
export function statusFromShutdownAt(shutdownAt, now = new Date()) {
  if (typeof shutdownAt !== 'string' || !shutdownAt) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(shutdownAt)) return null;
  const shutdownMs = Date.parse(`${shutdownAt}T00:00:00Z`);
  if (Number.isNaN(shutdownMs)) return null;
  if (new Date(shutdownMs).toISOString().slice(0, 10) !== shutdownAt) return null;
  return shutdownMs <= startOfUtcDay(now) ? 'sunset' : 'deprecated';
}

/**
 * @param {{ shutdownAt?: string, status?: string } | null | undefined} overlay
 * @param {{ deprecation?: { shutdownAt?: string } | null } | null | undefined} octavus
 * @param {boolean | undefined} inOctavusCatalog
 *   `false` means the live catalog was fetched and this id is absent.
 *   `undefined` means the fetch failed; do not infer sunset from absence.
 * @param {Date} [now]
 * @param {{ status?: string, shutdownAt?: string } | null | undefined} [previous]
 *   Kept when the Octavus fetch failed and overlay/Octavus produced no status.
 * @returns {{ status?: 'deprecated' | 'sunset', shutdownAt?: string }}
 */
export function resolveLifecycle(overlay, octavus, inOctavusCatalog, now = new Date(), previous) {
  if (overlay?.shutdownAt) {
    const status = statusFromShutdownAt(overlay.shutdownAt, now);
    if (status) return { shutdownAt: overlay.shutdownAt, status };
  }
  if (LIFECYCLE_STATUSES.has(overlay?.status)) {
    return { status: overlay.status };
  }

  const octavusShutdown = octavus?.deprecation?.shutdownAt;
  if (octavusShutdown) {
    const status = statusFromShutdownAt(octavusShutdown, now);
    if (status) return { shutdownAt: octavusShutdown, status };
  }

  if (inOctavusCatalog === false) {
    return { status: 'sunset' };
  }

  if (inOctavusCatalog === undefined) {
    const fromDate = statusFromShutdownAt(previous?.shutdownAt, now);
    if (fromDate) return { shutdownAt: previous.shutdownAt, status: fromDate };
    const result = {};
    if (LIFECYCLE_STATUSES.has(previous?.status)) result.status = previous.status;
    return result;
  }

  return {};
}

export function parseLifecycleOverlay(raw) {
  const models =
    raw && typeof raw === 'object' && raw.models && typeof raw.models === 'object' ? raw.models : {};
  return models;
}
