import { describe, it, expect } from 'vitest';
import {
  statusFromShutdownAt,
  resolveLifecycle,
  parseLifecycleOverlay,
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
