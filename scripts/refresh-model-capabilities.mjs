#!/usr/bin/env node
/**
 * Refresh model-capabilities.json from OpenRouter + Octavus provider heuristics.
 *
 * Usage:
 *   node scripts/refresh-model-capabilities.mjs
 *
 * Reads current-models.txt, fetches OpenRouter thinking flags and the Octavus
 * catalog (shutdown dates), and writes model-capabilities.json. On OpenRouter
 * failure, exits non-zero and leaves the existing snapshot untouched.
 *
 * Note: OpenRouter under-reports some models (e.g. Amazon Nova Premier has no
 * `reasoning` flag but still emits tagged <thinking> CoT when Octavus THINKING
 * is on). Override those with `thinkingModels` in chat-config.json.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalizeModelId,
  openRouterEntrySupportsThinking,
  providerHeuristicSupportsThinking,
} from '../lib/model-capabilities.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const MODELS_FILE = path.join(ROOT, 'current-models.txt');
const OUT_FILE = path.join(ROOT, 'model-capabilities.json');
const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
const OCTAVUS_MODELS_URL = 'https://octavus.ai/api/models';

// Official provider lifecycle when Octavus has no shutdownAt. Checked 2026-12-22
// against OpenAI, Anthropic, Google, and SpaceXSI deprecation pages.
const OFFICIAL_STATUS = {
  'anthropic/claude-opus-4': 'sunset',
  'anthropic/claude-opus-4-1': 'sunset',
  'anthropic/claude-opus-4-5': 'deprecated',
  'anthropic/claude-sonnet-4': 'sunset',
  'anthropic/claude-sonnet-4-5': 'sunset',
  'google/gemini-2.0-flash': 'sunset',
  'google/gemini-2.0-flash-lite': 'sunset',
  'google/gemini-2.5-flash': 'sunset',
  'google/gemini-2.5-pro': 'sunset',
  'google/gemini-2.5-pro-preview': 'sunset',
  'google/gemini-3-pro-preview': 'sunset',
  'google/gemini-3.1-flash-lite': 'deprecated',
  'google/gemini-3.1-flash-lite-preview': 'sunset',
  'google/gemini-3.5-flash': 'deprecated',
  'google/gemini-3.7-flash': 'deprecated',
  'google/gemini-4-argon': 'sunset',
  'openai/gpt-3.5-turbo': 'sunset',
  'openai/gpt-3.5-turbo-0613': 'sunset',
  'openai/gpt-3.5-turbo-16k': 'sunset',
  'openai/gpt-3.5-turbo-instruct': 'sunset',
  'openai/gpt-4': 'sunset',
  'openai/gpt-4-turbo': 'sunset',
  'openai/gpt-4.1': 'deprecated',
  'openai/gpt-4.1-mini': 'deprecated',
  'openai/gpt-4.1-nano': 'sunset',
  'openai/gpt-4o': 'deprecated',
  'openai/gpt-4o-2024-05-13': 'sunset',
  'openai/gpt-4o-2024-08-06': 'deprecated',
  'openai/gpt-4o-2024-11-20': 'deprecated',
  'openai/gpt-4o-mini': 'deprecated',
  'openai/gpt-4o-mini-2024-07-18': 'deprecated',
  'openai/gpt-5': 'sunset',
  'openai/gpt-5-mini': 'sunset',
  'openai/gpt-5-nano': 'sunset',
  'openai/gpt-5-pro': 'sunset',
  'openai/gpt-5.1': 'deprecated',
  'openai/gpt-5.1-codex': 'sunset',
  'openai/gpt-5.1-codex-max': 'sunset',
  'openai/gpt-5.1-codex-mini': 'sunset',
  'openai/gpt-5.2-chat': 'sunset',
  'openai/gpt-5.2-codex': 'sunset',
  'openai/gpt-5.3-codex': 'deprecated',
  'openai/gpt-5.4-nano': 'deprecated',
  'openai/o1': 'sunset',
  'openai/o1-mini': 'sunset',
  'openai/o1-pro': 'sunset',
  'openai/o3': 'sunset',
  'openai/o3-deep-research': 'sunset',
  'openai/o3-mini': 'sunset',
  'openai/o3-mini-high': 'sunset',
  'openai/o3-pro': 'sunset',
  'openai/o4-mini': 'sunset',
  'openai/o4-mini-deep-research': 'sunset',
  'openai/o4-mini-high': 'sunset',
  'x-ai/grok-build-0.1': 'sunset',
};

function parseModelIds(raw) {
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

function startOfUtcDay(date = new Date()) {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

function statusFromShutdownAt(shutdownAt, now = new Date()) {
  if (typeof shutdownAt !== 'string' || !shutdownAt) return null;
  const shutdownMs = Date.parse(`${shutdownAt}T00:00:00Z`);
  if (Number.isNaN(shutdownMs)) return null;
  return shutdownMs <= startOfUtcDay(now) ? 'sunset' : 'deprecated';
}

async function fetchOpenRouterModels() {
  const res = await fetch(OPENROUTER_MODELS_URL, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`OpenRouter HTTP ${res.status}`);
  }
  const body = await res.json();
  const list = Array.isArray(body?.data) ? body.data : [];
  const byId = new Map();
  for (const entry of list) {
    if (entry?.id) byId.set(entry.id, entry);
  }
  return byId;
}

async function fetchOctavusModels() {
  const res = await fetch(OCTAVUS_MODELS_URL, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`Octavus HTTP ${res.status}`);
  }
  const body = await res.json();
  const list = Array.isArray(body?.models) ? body.models : [];
  const byId = new Map();
  for (const entry of list) {
    if (entry?.id) byId.set(entry.id, entry);
  }
  return byId;
}

function computeSupportsThinking(modelId, openRouterById) {
  const openRouterId = normalizeModelId(modelId);
  const entry = openRouterById?.get(openRouterId);
  if (entry && openRouterEntrySupportsThinking(entry)) return true;
  if (providerHeuristicSupportsThinking(modelId)) return true;
  return false;
}

function computeLifecycleStatus(modelId, octavusById) {
  const octavus = octavusById?.get(modelId);
  const fromOctavus = statusFromShutdownAt(octavus?.deprecation?.shutdownAt);
  if (fromOctavus) return fromOctavus;
  if (OFFICIAL_STATUS[modelId]) return OFFICIAL_STATUS[modelId];
  if (octavusById && octavusById.size > 0 && !octavusById.has(modelId)) return 'sunset';
  return null;
}

async function main() {
  const raw = await fs.readFile(MODELS_FILE, 'utf8');
  const modelIds = parseModelIds(raw);

  let openRouterById;
  try {
    openRouterById = await fetchOpenRouterModels();
    console.log(`Fetched ${openRouterById.size} OpenRouter models`);
  } catch (err) {
    console.error(
      `[refresh-model-capabilities] OpenRouter fetch failed (${err.message}); leaving ${OUT_FILE} unchanged`,
    );
    process.exit(1);
  }

  let octavusById = null;
  try {
    octavusById = await fetchOctavusModels();
    console.log(`Fetched ${octavusById.size} Octavus models`);
  } catch (err) {
    console.warn(
      `[refresh-model-capabilities] Octavus fetch failed (${err.message}); applying official lifecycle overlay only`,
    );
  }

  const source = 'openrouter+octavus-provider-rules';
  const models = {};
  let thinkingCount = 0;
  let statusCount = 0;
  for (const id of modelIds) {
    const supportsThinking = computeSupportsThinking(id, openRouterById);
    const entry = { supportsThinking };
    const status = computeLifecycleStatus(id, octavusById);
    if (status) {
      entry.status = status;
      statusCount += 1;
    }
    models[id] = entry;
    if (supportsThinking) thinkingCount += 1;
  }

  const payload = {
    generatedAt: new Date().toISOString(),
    source,
    models,
  };

  await fs.writeFile(OUT_FILE, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(
    `Wrote ${OUT_FILE} (${modelIds.length} models, ${thinkingCount} with supportsThinking=true, ${statusCount} with lifecycle status, source=${source})`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
