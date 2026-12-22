#!/usr/bin/env node
/**
 * Refresh model-capabilities.json from OpenRouter, Octavus, and model-lifecycle.json.
 *
 * Usage:
 *   node scripts/refresh-model-capabilities.mjs
 *
 * Membership is live Octavus chat IDs union keys already in the catalog, so
 * course configs that pin an old ID still resolve. Thinking flags come from
 * OpenRouter plus provider heuristics, keeping the previous catalog value when
 * OpenRouter has no listing. Lifecycle comes from model-lifecycle.json overlay
 * dates, then absence from a live Octavus catalog (sunset), then overlay status,
 * then Octavus shutdownAt. Overlay `replacementId` wins over Octavus
 * `deprecation.replacementId`.
 *
 * On OpenRouter failure, exits non-zero and leaves the existing snapshot
 * untouched. On Octavus failure, keeps existing keys and lifecycle, then applies the overlay.
 *
 * OpenRouter under-reports some models (e.g. Amazon Nova Premier has no
 * `reasoning` flag but still emits tagged <thinking> CoT when Octavus THINKING
 * is on). Override those with `thinkingModels` in chat-config.json.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeSupportsThinking } from '../lib/model-capabilities.js';
import { parseLifecycleOverlay, resolveLifecycle } from '../lib/model-lifecycle.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_FILE = path.join(ROOT, 'model-capabilities.json');
const LIFECYCLE_FILE = path.join(ROOT, 'model-lifecycle.json');
const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
const OCTAVUS_MODELS_URL = 'https://octavus.ai/api/models';
const PROVIDER_ORDER = ['anthropic', 'google', 'openai', 'x-ai', 'octavus', 'openrouter'];

function isNonChat(id) {
  if (id === 'openrouter/openrouter/auto') return true;
  if (/computer-use-preview/.test(id)) return true;
  if (/\/gemini-omni-/.test(id)) return true;
  if (/\/imagen-/.test(id)) return true;
  if (/\/gemini-nano-banana/.test(id)) return true;
  if (/gpt-image/.test(id)) return true;
  if (/gpt-audio/.test(id)) return true;
  if (/gpt-realtime/.test(id)) return true;
  return (
    /-(image|tts|audio|video|live|transcribe)(-|$)/.test(id) ||
    /\/(image|audio|tts|transcribe|whisper|embedding|moderation|realtime|video|sora|dall-e|voice|imagine|lyria|veo|speech)(-|\/|$)/.test(
      id,
    ) ||
    /(image|audio|tts|transcribe|whisper|embedding|moderation|realtime|video|sora|dall-e|voice|imagine|lyria|veo|speech)-/.test(
      id.split('/').pop(),
    )
  );
}

function sortModelIds(ids) {
  return [...ids].sort((a, b) => {
    const pa = a.split('/')[0];
    const pb = b.split('/')[0];
    const ia = PROVIDER_ORDER.indexOf(pa);
    const ib = PROVIDER_ORDER.indexOf(pb);
    const ra = ia === -1 ? PROVIDER_ORDER.length : ia;
    const rb = ib === -1 ? PROVIDER_ORDER.length : ib;
    if (ra !== rb) return ra - rb;
    return a.localeCompare(b);
  });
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

async function readJsonOrNull(filePath) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch {
    return null;
  }
}

async function main() {
  const previous = await readJsonOrNull(OUT_FILE);
  const previousModels =
    previous?.models && typeof previous.models === 'object' ? previous.models : {};
  const previousIds = Object.keys(previousModels);
  const overlay = parseLifecycleOverlay(await readJsonOrNull(LIFECYCLE_FILE));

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
      `[refresh-model-capabilities] Octavus fetch failed (${err.message}); keeping existing catalog keys and applying lifecycle overlay only`,
    );
  }

  const liveChatIds = octavusById
    ? [...octavusById.keys()].filter((id) => !isNonChat(id))
    : [];
  const membership = sortModelIds(new Set([...liveChatIds, ...previousIds]));

  const source = 'openrouter+octavus-provider-rules';
  const models = {};
  let thinkingCount = 0;
  let statusCount = 0;
  let replacementCount = 0;
  for (const id of membership) {
    const supportsThinking = computeSupportsThinking(
      id,
      openRouterById,
      previousModels[id]?.supportsThinking,
    );
    const inOctavusCatalog = octavusById ? octavusById.has(id) : undefined;
    const lifecycle = resolveLifecycle(
      overlay[id],
      octavusById?.get(id),
      inOctavusCatalog,
      new Date(),
      previousModels[id],
    );
    const entry = { supportsThinking, ...lifecycle };
    models[id] = entry;
    if (supportsThinking) thinkingCount += 1;
    if (entry.status) statusCount += 1;
    if (entry.replacementId) replacementCount += 1;
  }

  const payload = {
    generatedAt: new Date().toISOString(),
    source,
    models,
  };

  await fs.writeFile(OUT_FILE, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(
    `Wrote ${OUT_FILE} (${membership.length} models, ${thinkingCount} with supportsThinking=true, ${statusCount} with lifecycle status, ${replacementCount} with replacementId, source=${source})`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
