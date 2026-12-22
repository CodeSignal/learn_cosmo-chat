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
  const shutdownMs = Date.parse(`${shutdownAt}T00:00:00Z`);
  if (Number.isNaN(shutdownMs)) return null;
  return shutdownMs <= startOfUtcDay(now) ? 'sunset' : 'deprecated';
}

/**
 * @param {{ shutdownAt?: string, status?: string } | null | undefined} overlay
 * @param {{ deprecation?: { shutdownAt?: string } | null } | null | undefined} octavus
 * @param {boolean | undefined} inOctavusCatalog
 *   `false` means the live catalog was fetched and this id is absent.
 *   `undefined` means the fetch failed; do not infer sunset from absence.
 * @param {Date} [now]
 * @returns {{ status?: 'deprecated' | 'sunset', shutdownAt?: string }}
 */
export function resolveLifecycle(overlay, octavus, inOctavusCatalog, now = new Date()) {
  if (overlay?.shutdownAt) {
    const status = statusFromShutdownAt(overlay.shutdownAt, now);
    const result = { shutdownAt: overlay.shutdownAt };
    if (status) result.status = status;
    return result;
  }
  if (LIFECYCLE_STATUSES.has(overlay?.status)) {
    return { status: overlay.status };
  }

  const octavusShutdown = octavus?.deprecation?.shutdownAt;
  if (octavusShutdown) {
    const status = statusFromShutdownAt(octavusShutdown, now);
    const result = { shutdownAt: octavusShutdown };
    if (status) result.status = status;
    return result;
  }

  if (inOctavusCatalog === false) {
    return { status: 'sunset' };
  }

  return {};
}

export function parseLifecycleOverlay(raw) {
  const models =
    raw && typeof raw === 'object' && raw.models && typeof raw.models === 'object' ? raw.models : {};
  return models;
}
