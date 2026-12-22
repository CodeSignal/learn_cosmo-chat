/**
 * Derive deprecated vs sunset from shutdown dates and a small overlay.
 * Overlay fills gaps when Octavus lists a model with no deprecation payload.
 */

export const LIFECYCLE_STATUSES = new Set(['deprecated', 'sunset']);

/** Matches `MODEL` default in `agents/cosmo-tutor/protocol.yaml`. */
export const PROTOCOL_DEFAULT_MODEL = 'anthropic/claude-opus-4-7';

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

function trimId(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

function pickReplacementId(overlay, octavus, previous) {
  return (
    trimId(overlay?.replacementId) ||
    trimId(octavus?.deprecation?.replacementId) ||
    trimId(previous?.replacementId) ||
    undefined
  );
}

function withReplacement(result, overlay, octavus, previous) {
  const replacementId = pickReplacementId(overlay, octavus, previous);
  if (replacementId) result.replacementId = replacementId;
  return result;
}

/**
 * @param {{ shutdownAt?: string, status?: string, replacementId?: string } | null | undefined} overlay
 * @param {{ deprecation?: { shutdownAt?: string, replacementId?: string } | null } | null | undefined} octavus
 * @param {boolean | undefined} inOctavusCatalog
 *   `false` means the live catalog was fetched and this id is absent.
 *   `undefined` means the fetch failed; do not infer sunset from absence.
 * @param {Date} [now]
 * @param {{ status?: string, shutdownAt?: string, replacementId?: string } | null | undefined} [previous]
 *   Kept when the Octavus fetch failed and overlay/Octavus produced no status.
 * @returns {{ status?: 'deprecated' | 'sunset', shutdownAt?: string, replacementId?: string }}
 */
export function resolveLifecycle(overlay, octavus, inOctavusCatalog, now = new Date(), previous) {
  const attach = (result) => withReplacement(result, overlay, octavus, previous);

  if (overlay?.shutdownAt) {
    const status = statusFromShutdownAt(overlay.shutdownAt, now);
    if (status) return attach({ shutdownAt: overlay.shutdownAt, status });
  }
  if (LIFECYCLE_STATUSES.has(overlay?.status)) {
    return attach({ status: overlay.status });
  }

  const octavusShutdown = octavus?.deprecation?.shutdownAt;
  if (octavusShutdown) {
    const status = statusFromShutdownAt(octavusShutdown, now);
    if (status) return attach({ shutdownAt: octavusShutdown, status });
  }

  if (inOctavusCatalog === false) {
    return attach({ status: 'sunset' });
  }

  if (inOctavusCatalog === undefined) {
    const fromDate = statusFromShutdownAt(previous?.shutdownAt, now);
    if (fromDate) return attach({ shutdownAt: previous.shutdownAt, status: fromDate });
    const result = {};
    if (LIFECYCLE_STATUSES.has(previous?.status)) result.status = previous.status;
    return attach(result);
  }

  return attach({});
}

export function parseLifecycleOverlay(raw) {
  const models =
    raw && typeof raw === 'object' && raw.models && typeof raw.models === 'object' ? raw.models : {};
  return models;
}

/**
 * Request-time status. A shutdown date wins over a baked `status` field so a
 * stale catalog still upgrades after the date.
 * @param {{ status?: string, shutdownAt?: string } | null | undefined} entry
 * @param {Date} [now]
 * @returns {'deprecated' | 'sunset' | undefined}
 */
export function effectiveStatus(entry, now = new Date()) {
  if (!entry || typeof entry !== 'object') return undefined;
  const fromDate = statusFromShutdownAt(entry.shutdownAt, now);
  if (fromDate) return fromDate;
  if (entry.status === 'sunset' || entry.status === 'deprecated') return entry.status;
  return undefined;
}

function catalogEntry(modelId, modelsMap) {
  if (!modelsMap || typeof modelsMap !== 'object') return undefined;
  const raw = trimId(modelId);
  if (!raw) return undefined;
  return modelsMap[raw];
}

function firstLiveModel(modelsMap, now) {
  if (!modelsMap || typeof modelsMap !== 'object') return PROTOCOL_DEFAULT_MODEL;
  const defaultEntry = modelsMap[PROTOCOL_DEFAULT_MODEL];
  if (defaultEntry && effectiveStatus(defaultEntry, now) !== 'sunset') {
    return PROTOCOL_DEFAULT_MODEL;
  }
  for (const id of Object.keys(modelsMap)) {
    if (effectiveStatus(modelsMap[id], now) !== 'sunset') return id;
  }
  return PROTOCOL_DEFAULT_MODEL;
}

/**
 * Follow `replacementId` while the model is effectively sunset.
 * Unknown catalog IDs stay as-is. Cycles and missing replacements fall back
 * to the protocol default, then the first non-sunset catalog key.
 * @param {string | null | undefined} modelId
 * @param {Record<string, { status?: string, shutdownAt?: string, replacementId?: string }> | null | undefined} modelsMap
 * @param {Date} [now]
 * @param {(message: string) => void} [onWarn]
 * @returns {string}
 */
export function resolveLiveModel(modelId, modelsMap, now = new Date(), onWarn) {
  const start = trimId(modelId);
  if (!start) return firstLiveModel(modelsMap, now);

  const seen = new Set();
  let current = start;
  while (current) {
    if (seen.has(current)) {
      onWarn?.(`Replacement cycle at ${current}`);
      return firstLiveModel(modelsMap, now);
    }
    seen.add(current);
    const entry = catalogEntry(current, modelsMap);
    if (!entry || effectiveStatus(entry, now) !== 'sunset') return current;
    const next = trimId(entry.replacementId);
    if (!next) {
      onWarn?.(`Sunset model ${current} has no replacementId`);
      return firstLiveModel(modelsMap, now);
    }
    current = next;
  }
  return firstLiveModel(modelsMap, now);
}

/**
 * Map a filtered ID list through the replacement chain and drop sunset IDs.
 * @param {string[]} modelIds
 * @param {Record<string, { status?: string, shutdownAt?: string, replacementId?: string }> | null | undefined} modelsMap
 * @param {Date} [now]
 * @returns {string[]}
 */
export function mapPickerModels(modelIds, modelsMap, now = new Date()) {
  const seen = new Set();
  const out = [];
  for (const id of Array.isArray(modelIds) ? modelIds : []) {
    const live = resolveLiveModel(id, modelsMap, now);
    if (!live || seen.has(live)) continue;
    if (effectiveStatus(catalogEntry(live, modelsMap), now) === 'sunset') continue;
    seen.add(live);
    out.push(live);
  }
  return out;
}

/**
 * Picker / session default. An explicit config model is resolved through the
 * sunset chain. With no config model, prefer the first non-deprecated picker ID.
 * @param {string | null | undefined} configModel
 * @param {string[]} pickerIds
 * @param {Record<string, { status?: string, shutdownAt?: string, replacementId?: string }> | null | undefined} modelsMap
 * @param {Date} [now]
 * @returns {string}
 */
export function resolveDefaultModel(configModel, pickerIds, modelsMap, now = new Date()) {
  const picker = Array.isArray(pickerIds) ? pickerIds : [];
  const authored = trimId(configModel);
  if (authored) return resolveLiveModel(authored, modelsMap, now) || picker[0] || '';
  for (const id of picker) {
    if (effectiveStatus(catalogEntry(id, modelsMap), now) !== 'deprecated') return id;
  }
  return picker[0] || '';
}
