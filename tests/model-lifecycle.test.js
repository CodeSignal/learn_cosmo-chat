import { describe, it, expect } from 'vitest';
import {
  statusFromShutdownAt,
  resolveLifecycle,
  parseLifecycleOverlay,
  effectiveStatus,
  resolveLiveModel,
  mapPickerModels,
  resolveDefaultModel,
  resolveAfterFailure,
  isUnavailableModelError,
  PROTOCOL_DEFAULT_MODEL,
} from '../lib/model-lifecycle.js';

const now = new Date('2026-12-22T12:00:00Z');

describe('statusFromShutdownAt', () => {
  it('returns sunset when the shutdown date is today or past', () => {
    expect(statusFromShutdownAt('2026-12-22', now)).toBe('sunset');
    expect(statusFromShutdownAt('2026-10-23', now)).toBe('sunset');
  });

  it('returns deprecated when the shutdown date is in the future', () => {
    expect(statusFromShutdownAt('2027-01-14', now)).toBe('deprecated');
  });

  it('returns null for missing or invalid dates', () => {
    expect(statusFromShutdownAt(null, now)).toBeNull();
    expect(statusFromShutdownAt('not-a-date', now)).toBeNull();
    expect(statusFromShutdownAt('2026-02-30', now)).toBeNull();
    expect(statusFromShutdownAt('2026-12-22T00:00:00Z', now)).toBeNull();
    expect(statusFromShutdownAt('2026/12/22', now)).toBeNull();
  });
});

describe('resolveLifecycle', () => {
  it('derives status from overlay shutdownAt before Octavus', () => {
    expect(
      resolveLifecycle(
        { shutdownAt: '2026-10-23' },
        { deprecation: { shutdownAt: '2027-01-14' } },
        true,
        now,
      ),
    ).toEqual({ status: 'sunset', shutdownAt: '2026-10-23' });
  });

  it('uses explicit overlay status when there is no overlay date', () => {
    expect(resolveLifecycle({ status: 'deprecated' }, null, true, now)).toEqual({
      status: 'deprecated',
    });
  });

  it('falls through when the overlay date is invalid', () => {
    expect(
      resolveLifecycle(
        { shutdownAt: '2026-02-30', status: 'deprecated' },
        { deprecation: { shutdownAt: '2027-01-14' } },
        true,
        now,
      ),
    ).toEqual({ status: 'deprecated' });
    expect(
      resolveLifecycle(
        { shutdownAt: 'not-a-date' },
        { deprecation: { shutdownAt: '2027-01-14' } },
        true,
        now,
      ),
    ).toEqual({ status: 'deprecated', shutdownAt: '2027-01-14' });
  });

  it('falls through to Octavus shutdownAt', () => {
    expect(
      resolveLifecycle(null, { deprecation: { shutdownAt: '2027-01-14' } }, true, now),
    ).toEqual({ status: 'deprecated', shutdownAt: '2027-01-14' });
  });

  it('falls through when the Octavus date is invalid', () => {
    expect(
      resolveLifecycle(null, { deprecation: { shutdownAt: '2026-02-30' } }, false, now),
    ).toEqual({ status: 'sunset' });
  });

  it('marks sunset when the live Octavus catalog was fetched and the id is absent', () => {
    expect(resolveLifecycle(null, null, false, now)).toEqual({ status: 'sunset' });
    expect(
      resolveLifecycle(
        { status: 'deprecated', replacementId: 'google/gemini-3.8-flash' },
        null,
        false,
        now,
      ),
    ).toEqual({ status: 'sunset', replacementId: 'google/gemini-3.8-flash' });
  });

  it('does not infer sunset when the Octavus fetch failed', () => {
    expect(resolveLifecycle(null, null, undefined, now)).toEqual({});
  });

  it('keeps the previous lifecycle when the Octavus fetch failed', () => {
    expect(
      resolveLifecycle(null, null, undefined, now, {
        status: 'sunset',
        shutdownAt: '2026-10-23',
      }),
    ).toEqual({ status: 'sunset', shutdownAt: '2026-10-23' });
    expect(resolveLifecycle(null, null, undefined, now, { status: 'sunset' })).toEqual({
      status: 'sunset',
    });
  });

  it('recomputes status from a previous shutdown date when Octavus is down', () => {
    expect(
      resolveLifecycle(null, null, undefined, now, {
        status: 'deprecated',
        shutdownAt: '2026-12-22',
      }),
    ).toEqual({ status: 'sunset', shutdownAt: '2026-12-22' });
  });

  it('does not keep previous lifecycle when Octavus lists the model as live', () => {
    expect(resolveLifecycle(null, {}, true, now, { status: 'sunset' })).toEqual({});
  });

  it('persists overlay replacementId over Octavus', () => {
    expect(
      resolveLifecycle(
        { shutdownAt: '2026-10-23', replacementId: 'openai/gpt-5.1' },
        { deprecation: { shutdownAt: '2027-01-14', replacementId: 'openai/gpt-4o' } },
        true,
        now,
      ),
    ).toEqual({
      status: 'sunset',
      shutdownAt: '2026-10-23',
      replacementId: 'openai/gpt-5.1',
    });
  });

  it('persists Octavus replacementId when the overlay has none', () => {
    expect(
      resolveLifecycle(
        null,
        { deprecation: { shutdownAt: '2027-01-14', replacementId: 'openai/gpt-5.1' } },
        true,
        now,
      ),
    ).toEqual({
      status: 'deprecated',
      shutdownAt: '2027-01-14',
      replacementId: 'openai/gpt-5.1',
    });
  });
});

describe('effectiveStatus', () => {
  it('uses shutdownAt over a stale baked status', () => {
    expect(
      effectiveStatus({ status: 'deprecated', shutdownAt: '2026-10-23' }, now),
    ).toBe('sunset');
    expect(
      effectiveStatus({ status: 'sunset', shutdownAt: '2027-01-14' }, now),
    ).toBe('deprecated');
  });

  it('uses baked sunset when there is no date', () => {
    expect(effectiveStatus({ status: 'sunset' }, now)).toBe('sunset');
  });

  it('keeps baked deprecated when there is no date', () => {
    expect(effectiveStatus({ status: 'deprecated' }, now)).toBe('deprecated');
  });
});

const catalog = {
  'openai/gpt-5': {
    status: 'sunset',
    shutdownAt: '2026-12-11',
    replacementId: 'openai/gpt-5.1',
  },
  'openai/gpt-5.1': {
    status: 'sunset',
    shutdownAt: '2026-12-11',
    replacementId: 'openai/gpt-5.6-terra',
  },
  'openai/gpt-5.6-terra': { supportsThinking: true },
  'openai/gpt-4o': {
    status: 'deprecated',
    shutdownAt: '2027-01-14',
    replacementId: 'openai/gpt-5.1',
  },
  'anthropic/claude-opus-4-7': { supportsThinking: true },
  'openai/o1': { status: 'sunset' },
};

describe('resolveLiveModel', () => {
  it('leaves deprecated and live IDs unchanged', () => {
    expect(resolveLiveModel('openai/gpt-4o', catalog, now)).toBe('openai/gpt-4o');
    expect(resolveLiveModel('openai/gpt-5.6-terra', catalog, now)).toBe('openai/gpt-5.6-terra');
  });

  it('follows a sunset chain until a live model', () => {
    expect(resolveLiveModel('openai/gpt-5', catalog, now)).toBe('openai/gpt-5.6-terra');
  });

  it('treats a stale deprecated date as sunset and upgrades', () => {
    const stale = {
      ...catalog,
      'openai/gpt-4o': {
        status: 'deprecated',
        shutdownAt: '2026-10-23',
        replacementId: 'openai/gpt-5.6-terra',
      },
    };
    expect(resolveLiveModel('openai/gpt-4o', stale, now)).toBe('openai/gpt-5.6-terra');
  });

  it('upgrades baked sunset with no date', () => {
    const withReplacement = {
      ...catalog,
      'openai/o1': { status: 'sunset', replacementId: 'openai/gpt-5.6-terra' },
    };
    expect(resolveLiveModel('openai/o1', withReplacement, now)).toBe('openai/gpt-5.6-terra');
  });

  it('falls back when the chain cycles or has no replacement', () => {
    const cyclic = {
      a: { status: 'sunset', replacementId: 'b' },
      b: { status: 'sunset', replacementId: 'a' },
      [PROTOCOL_DEFAULT_MODEL]: {},
    };
    expect(resolveLiveModel('a', cyclic, now)).toBe(PROTOCOL_DEFAULT_MODEL);
    expect(resolveLiveModel('openai/o1', catalog, now)).toBe(PROTOCOL_DEFAULT_MODEL);
  });

  it('leaves unknown IDs as-is', () => {
    expect(resolveLiveModel('openai/mystery', catalog, now)).toBe('openai/mystery');
  });
});

describe('mapPickerModels', () => {
  it('hides sunset IDs and inserts the live replacement', () => {
    expect(mapPickerModels(['openai/gpt-5', 'openai/gpt-5.6-terra'], catalog, now)).toEqual([
      'openai/gpt-5.6-terra',
    ]);
  });

  it('hides deprecated IDs unless they are in keepIds', () => {
    expect(mapPickerModels(['openai/gpt-5', 'openai/gpt-4o'], catalog, now)).toEqual([
      'openai/gpt-5.6-terra',
    ]);
    expect(
      mapPickerModels(['openai/gpt-5', 'openai/gpt-4o'], catalog, now, ['openai/gpt-4o']),
    ).toEqual(['openai/gpt-5.6-terra', 'openai/gpt-4o']);
  });

  it('maps an allowed sunset-only list to the live replacement', () => {
    expect(mapPickerModels(['openai/gpt-5'], catalog, now)).toEqual(['openai/gpt-5.6-terra']);
  });
});

describe('resolveAfterFailure', () => {
  it('follows replacementId even when the failed model is only deprecated', () => {
    expect(resolveAfterFailure('openai/gpt-4o', catalog, now)).toBe('openai/gpt-5.6-terra');
  });

  it('falls back to the first live catalog model when there is no replacement', () => {
    expect(resolveAfterFailure('openai/o1', catalog, now)).toBe(PROTOCOL_DEFAULT_MODEL);
  });

  it('returns empty when the fallback would retry the same ID', () => {
    expect(resolveAfterFailure('openai/mystery', { 'openai/mystery': {} }, now)).toBe('');
  });
});

describe('isUnavailableModelError', () => {
  it('matches create failures that name an unusable model', () => {
    expect(
      isUnavailableModelError(new Error('Failed to create agent session (400): unknown model')),
    ).toBe(true);
    expect(
      isUnavailableModelError(new Error('Failed to create agent session (404): model not found')),
    ).toBe(true);
  });

  it('leaves rate limits, auth, and 5xx alone', () => {
    expect(
      isUnavailableModelError(new Error('Failed to create agent session (429): model unavailable')),
    ).toBe(false);
    expect(
      isUnavailableModelError(new Error('Failed to create agent session (503): model unavailable')),
    ).toBe(false);
    expect(isUnavailableModelError(new Error('Failed to create agent session (401)'))).toBe(false);
  });
});

describe('resolveDefaultModel', () => {
  const picker = ['openai/gpt-4o', 'openai/gpt-5.6-terra'];

  it('keeps an explicit deprecated config model', () => {
    expect(resolveDefaultModel('openai/gpt-4o', picker, catalog, now)).toBe('openai/gpt-4o');
  });

  it('resolves an explicit sunset config model', () => {
    expect(resolveDefaultModel('openai/gpt-5', picker, catalog, now)).toBe('openai/gpt-5.6-terra');
  });

  it('prefers the first non-deprecated picker ID when config.model is unset', () => {
    expect(resolveDefaultModel('', picker, catalog, now)).toBe('openai/gpt-5.6-terra');
  });
});

describe('parseLifecycleOverlay', () => {
  it('reads the models map from an overlay file', () => {
    expect(parseLifecycleOverlay({ models: { 'openai/o1': { shutdownAt: '2026-10-23' } } })).toEqual({
      'openai/o1': { shutdownAt: '2026-10-23' },
    });
  });

  it('returns an empty map when the overlay is missing', () => {
    expect(parseLifecycleOverlay(null)).toEqual({});
  });
});
