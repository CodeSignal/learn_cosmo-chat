import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';

export function deriveTitle(messages) {
  const first = messages?.find((m) => m.role === 'user');
  if (!first?.content) return 'New conversation';
  return first.content.length > 45 ? first.content.slice(0, 45) + '…' : first.content;
}

export async function readJsonFile(filePath, fallback = {}) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

// Unlike readJsonFile above (fine for a read-only display, where a swallowed
// error just means "nothing to show yet"), this is for a read-modify-write:
// treating any error alike would let an unrelated failure (EACCES, a corrupt
// file) look like an empty store and get written back, destroying whatever
// was actually on disk. Only a genuinely missing file is an empty store;
// everything else must abort the write.
export async function readJsonFileStrict(filePath, fallback) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
}

// Writes via a temp file in the same directory, then renames it over the
// target. A rename is atomic, so a write that fails partway (full disk,
// permissions, a crash) leaves the existing store untouched instead of
// truncating it in place.
export async function writeJsonFile(filePath, data) {
  const dir = path.dirname(filePath);
  const tempPath = path.join(dir, `.${path.basename(filePath)}.${crypto.randomUUID()}.tmp`);
  // Preserve the existing store's permission mode (e.g. an operator-set
  // 0600) instead of the temp file's umask default, which would silently
  // widen it on every save. Only a missing target counts as "no mode to
  // preserve" — any other stat error (EACCES, EIO, ...) must abort instead
  // of being treated the same way, or the restricted mode would quietly
  // loosen.
  const existing = await fs.stat(filePath).catch((err) => {
    if (err.code === 'ENOENT') return null;
    throw err;
  });
  try {
    const mode = existing ? existing.mode & 0o777 : 0o666;
    // Pass `mode` too, not just chmod after: `mode` is still masked by the
    // process umask, so it can't guarantee an exact match on its own, but
    // skipping it would leave the temp file world-readable at the default
    // mode for the moment between this write and the chmod below.
    await fs.writeFile(tempPath, JSON.stringify(data, null, 2), { mode });
    if (existing) await fs.chmod(tempPath, mode);
    await fs.rename(tempPath, filePath);
  } catch (err) {
    await fs.unlink(tempPath).catch(() => {});
    throw err;
  }
}

// Maps each verbosity level to the directive appended to the system prompt.
// A `null` or absent verbosity sends no VERBOSITY_INSTRUCTIONS, so the protocol
// falls back to its own default directive (see protocol.yaml) rather than
// leaving the prompt unchanged.
export const VERBOSITY_LEVELS = {
  concise:
    'Be extremely terse. Answer in the fewest words possible — ideally a single sentence or a couple of short bullets. Give ONLY the direct answer with no preamble, no restating the question, no summary, no pleasantries, and no caveats unless absolutely critical. Never explain unless explicitly asked. Do not add examples, context, or follow-up suggestions. If a one-word answer suffices, give one word.',
  normal:
    'Keep responses short and focused — typically a few sentences or a short paragraph, and no more than one brief example only when it is truly needed. Answer the question directly without expanding into reasoning, edge cases, or follow-up suggestions. This level should be noticeably shorter than a detailed response.',
  detailed:
    'Provide a thorough, multi-paragraph response. Go well beyond a normal answer: explain your reasoning, include several relevant examples, cover important edge cases and caveats, and offer helpful follow-up suggestions. This level should be clearly longer and more comprehensive than a normal response.',
  verbose:
    'Provide an exhaustive, deep-dive response that goes well beyond a detailed answer — treat it like a comprehensive tutorial or reference article. Use clear section headings to organize a long response. Explain every concept from first principles, define terminology as you go, and assume no prior knowledge. Walk through your reasoning step by step, include many worked examples along with counter-examples and common pitfalls, and cover edge cases, caveats, trade-offs, and relevant background or history. Compare alternative approaches where applicable, and finish with a summary, practical next steps, and suggestions for further reading. Be as complete and elaborate as possible; this is the longest and most thorough level and should be substantially longer than a detailed response.',
};

// Resolves the effective verbosity: options override config. When neither
// provides a value the result is `undefined`, so no VERBOSITY_INSTRUCTIONS is
// passed and the agent protocol's own default applies. An explicit `null`
// likewise injects nothing.
export function resolveVerbosity(options = {}, config = {}) {
  if (options.verbosity !== undefined) return options.verbosity;
  return config.verbosity;
}

export function buildSessionInput(options = {}, config = {}, skillsInstructions = '') {
  const input = {};
  const model = options.model || config.model;
  if (model) input.MODEL = model;
  // EXTRA_INSTRUCTIONS is trusted, course-author configuration only. Untrusted
  // user-typed instructions are delivered in the user turn instead (see the
  // user-message prompt) so they can never be elevated to system authority.
  if (config.systemPromptExtra) input.EXTRA_INSTRUCTIONS = config.systemPromptExtra;
  // SKILLS_INSTRUCTIONS is resolved ahead of time in lib/skills.js from the
  // `skills` array in chat-config.json; this just passes it through.
  if (skillsInstructions) input.SKILLS_INSTRUCTIONS = skillsInstructions;
  const verbosity = resolveVerbosity(options, config);
  if (Object.prototype.hasOwnProperty.call(VERBOSITY_LEVELS, verbosity)) {
    input.VERBOSITY_INSTRUCTIONS = VERBOSITY_LEVELS[verbosity];
  }
  // Spoken language for responses. Options take precedence over config, but
  // empty or whitespace-only (or otherwise non-string) values are treated as
  // missing so invalid input falls back to the protocol default "English".
  const language = [options.language, config.language].find(
    (value) => typeof value === 'string' && value.trim() !== '',
  );
  input.LANGUAGE = language ? language.trim() : 'English';
  const thinking = options.thinking ?? config.thinking ?? 'off';
  input.THINKING = thinking;
  if (thinking === 'off') {
    const temperature = options.temperature ?? config.temperature;
    if (temperature !== undefined) input.TEMPERATURE = temperature;
  }
  return input;
}

export function buildSessionRecord(sessionId) {
  return {
    session_id: sessionId,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    messages: [],
    selected_submission: null,
  };
}

// Normalizes a language name for case-insensitive matching against a locale's
// `languageNames` list (e.g. "Spanish" -> "spanish").
export function normalizeLanguageName(name) {
  return String(name ?? '').trim().toLowerCase();
}

// Finds the first locale whose `languageNames` includes `language`
// (case-insensitively). Returns null when no locale matches or the language
// is blank. `locales` is an array of parsed i18n files:
// [{ languageNames: string[], strings: object }].
export function matchLocale(language, locales = []) {
  const target = normalizeLanguageName(language);
  if (!target) return null;
  for (const locale of locales) {
    const names = Array.isArray(locale?.languageNames) ? locale.languageNames : [];
    if (names.some((n) => normalizeLanguageName(n) === target)) return locale;
  }
  return null;
}

// BCP 47 tag for `<html lang>`: first `languageNames` entry (en, es, …).
export function htmlLangFromLocale(locale) {
  const tag = locale?.languageNames?.[0];
  return typeof tag === 'string' && tag.trim() ? tag.trim().toLowerCase() : 'en';
}

export function matchLocaleStrings(language, locales = []) {
  const locale = matchLocale(language, locales);
  return locale?.strings && typeof locale.strings === 'object' ? locale.strings : {};
}

// Merges i18n base strings with per-key config overrides. The config-provided
// overrides win so course authors can tweak individual strings without editing
// the shared i18n catalog.
export function mergeStrings(base = {}, overrides = {}) {
  return { ...base, ...overrides };
}

export function filterModels(modelIds, allowedModels, allowedModelFamilies) {
  let models = Array.isArray(modelIds)
    ? modelIds.map((id) => String(id).trim()).filter(Boolean)
    : [];
  if (Array.isArray(allowedModels) && allowedModels.length > 0) {
    const allowed = new Set(allowedModels);
    models = models.filter((m) => allowed.has(m));
  }
  if (Array.isArray(allowedModelFamilies) && allowedModelFamilies.length > 0) {
    models = models.filter((m) =>
      allowedModelFamilies.some((fam) => m.startsWith(fam + '/') || m === fam),
    );
  }
  return models;
}
