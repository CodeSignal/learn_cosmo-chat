import 'dotenv/config';
import express from 'express';
import path from 'path';
import fs from 'fs/promises';
import { fileURLToPath } from 'url';
import { OctavusClient, toSSEStream } from '@octavus/server-sdk';
import {
  deriveTitle,
  readJsonFile,
  readJsonFileStrict,
  writeJsonFile,
  buildSessionInput,
  buildSessionRecord,
  filterModels,
  matchLocale,
  htmlLangFromLocale,
  mergeStrings,
} from './lib/helpers.js';
import {
  buildCapabilitiesPayload,
  loadCapabilities,
} from './lib/model-capabilities.js';
import {
  isUnavailableModelError,
  mapPickerModels,
  resolveAfterFailure,
  resolveDefaultModel,
  resolveLiveModel,
} from './lib/model-lifecycle.js';
import { createAgentSession } from './lib/octavus-create.js';
import { enqueueSessionsWrite } from './lib/sessions-file.js';
import {
  loadSkillCatalog,
  resolveActiveSkills,
  resolveSkillsInstructions,
  applyForcedSkill,
} from './lib/skills.js';
import {
  MAX_LEARNER_SKILL_BODY_LENGTH,
  validateLearnerSkillSubmission,
  checkLearnerSkillAvailable,
  LearnerSkillConflictError,
  applyLearnerSkillFallback,
} from './lib/learner-skills.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SESSIONS_FILE = path.join(__dirname, 'chat-sessions.json');
const CONFIG_FILE   = path.join(__dirname, 'chat-config.json');
const CAPABILITIES_FILE = path.join(__dirname, 'model-capabilities.json');
const I18N_DIR      = path.join(__dirname, 'i18n');
const SKILLS_DIR    = path.join(__dirname, 'skills');
const app = express();
const PORT = Number.parseInt(process.env.PORT ?? '3000', 10) || 3000;

// ── Octavus client ────────────────────────────────────────────
const octavus = new OctavusClient({
  baseUrl: process.env.OCTAVUS_API_URL || 'https://octavus.ai',
  apiKey: process.env.OCTAVUS_API_KEY || '',
});

// Which deployed agent the server talks to. Defaults to "prod" so existing
// deployments that only set the legacy OCTAVUS_AGENT_ID keep hitting their
// production agent with no .env changes. Local development opts into the dev
// agent via `npm run dev` (which sets AGENT_TARGET=dev). When a target-specific
// ID is missing we fall back to the legacy OCTAVUS_AGENT_ID.
const AGENT_TARGET = (process.env.AGENT_TARGET ?? 'prod').toLowerCase();
if (AGENT_TARGET !== 'prod' && AGENT_TARGET !== 'dev') {
  throw new Error(
    `Invalid AGENT_TARGET "${process.env.AGENT_TARGET}". Expected "prod" or "dev".`,
  );
}
const AGENT_ID =
  (AGENT_TARGET === 'prod'
    ? process.env.OCTAVUS_AGENT_ID_PROD
    : process.env.OCTAVUS_AGENT_ID_DEV) ?? process.env.OCTAVUS_AGENT_ID;

// ── Middleware ────────────────────────────────────────────────
app.use(express.json());
app.use('/design-system', express.static(path.join(__dirname, 'design-system')));
app.use(express.static(path.join(__dirname, 'public')));

// ── Health ────────────────────────────────────────────────────
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'chat-cpt' });
});

// ── Config ────────────────────────────────────────────────────
const readConfig = () => readJsonFile(CONFIG_FILE);

// Loads every i18n/*.json locale catalog. Each file is
// { languageNames: string[], strings: { [english]: translation } }.
// Malformed files are skipped so one bad catalog can't break config loading.
async function readLocales() {
  let files;
  try {
    files = await fs.readdir(I18N_DIR);
  } catch {
    return [];
  }
  const locales = [];
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    const parsed = await readJsonFile(path.join(I18N_DIR, file), null);
    if (parsed) locales.push(parsed);
  }
  return locales;
}

// Resolves the effective UI strings for the config's `language`: the matching
// i18n catalog is the base, and any `strings` in chat-config.json override it
// per-key. This way translations live in i18n/*.json ahead of time, and the
// config map is reserved for one-off overrides.
async function resolveConfigI18n(config) {
  const locales = await readLocales();
  const locale = matchLocale(config.language, locales);
  const base = locale?.strings && typeof locale.strings === 'object' ? locale.strings : {};
  const strings = mergeStrings(base, config.strings);
  return {
    strings,
    htmlLang: locale ? htmlLangFromLocale(locale) : null,
  };
}

app.get('/api/config', async (_req, res) => {
  const config = await readConfig();
  // i18n resolution and skill catalog loading are independent of each other,
  // both depending only on `config` (or nothing), so run them concurrently.
  const [{ strings, htmlLang }, skillCatalog] = await Promise.all([
    resolveConfigI18n(config),
    loadSkillCatalog(SKILLS_DIR, fs),
  ]);
  // Only attach i18n fields when a catalog matched so the response stays a
  // clean passthrough when language is unset.
  const body = { ...config };
  // Inline skills embed their instruction body directly in config.skills, so
  // it must be stripped here too (not only in the availableSkills summary
  // below), or the client could read it straight off this response.
  if (Array.isArray(config.skills)) {
    body.skills = config.skills.map((entry) =>
      entry && typeof entry === 'object'
        ? { slug: entry.slug, name: entry.name, description: entry.description }
        : entry,
    );
  }
  if (Object.keys(strings).length > 0) body.strings = strings;
  if (htmlLang) body.htmlLang = htmlLang;

  // Metadata only (no instruction bodies) for the composer's "/" slash-command
  // menu: the client never resolves skill content itself, only picks a slug.
  const activeSkills = resolveActiveSkills(config, skillCatalog).map(
    ({ slug, name, description }) => ({ slug, name, description }),
  );
  if (activeSkills.length > 0) body.availableSkills = activeSkills;

  // Reads the sessions file only when the feature is on, matching the
  // course-author list's lazy read above.
  if (config.allowLearnerSkills) {
    const { skills: learnerSkills } = await readSessionsFile();
    if (learnerSkills.length > 0) {
      body.availableLearnerSkills = learnerSkills.map(({ slug, name, description }) => ({
        slug,
        name,
        description,
      }));
    }
  }

  res.json(body);
});

// Persists the user-editable custom instructions back to chat-config.json so
// they survive a page reload. Only this field is writable from the client.
app.post('/api/config/custom-instructions', async (req, res) => {
  const { customInstructions } = req.body;
  if (typeof customInstructions !== 'string') {
    return res.status(400).json({ error: 'customInstructions (string) is required' });
  }

  try {
    const config = await readConfig();
    config.customInstructions = customInstructions;
    await writeJsonFile(CONFIG_FILE, config);
    res.json({ ok: true });
  } catch (err) {
    console.error('[config/custom-instructions] Error:', err);
    res.status(500).json({ error: 'Failed to save custom instructions' });
  }
});

function pickerModelIds(config, modelsMap, now = new Date()) {
  const filtered = filterModels(
    Object.keys(modelsMap || {}),
    config.allowedModels,
    config.allowedModelFamilies,
  );
  const keepIds = [
    config.model,
    ...(Array.isArray(config.allowedModels) ? config.allowedModels : []),
  ];
  return mapPickerModels(filtered, modelsMap, now, keepIds);
}

// ── Models ─────────────────────────────────────────────────────
app.get('/api/models', async (_req, res) => {
  try {
    const [config, capsFile] = await Promise.all([
      readConfig(),
      loadCapabilities(CAPABILITIES_FILE, fs),
    ]);
    const models = pickerModelIds(config, capsFile.models);
    const capabilities = buildCapabilitiesPayload(models, config, capsFile.models);
    const resolvedModel = resolveDefaultModel(config.model, models, capsFile.models);
    res.json({ models, capabilities, resolvedModel });
  } catch {
    res.json({ models: [], capabilities: {}, resolvedModel: '' });
  }
});

// ── Session file helpers ──────────────────────────────────────
// chat-sessions.json holds both `sessions` and the learner's `skills`
// (lib/learner-skills.js), so one file, one queue: a session save and a
// skill save can never race each other into a lost update. A fresh object
// per call, never a shared constant: a mutator may mutate it in place, and
// reusing one instance across calls would leak those mutations forward.
const emptySessionsFile = () => ({ sessions: [], skills: [] });
// A file written before `skills` existed has no such key; treat that the same
// as an empty array rather than making every reader null-check it.
function normalizeSessionsData(data) {
  if (!Array.isArray(data.skills)) data.skills = [];
  return data;
}
const readSessionsFile = async () => normalizeSessionsData(await readJsonFile(SESSIONS_FILE, emptySessionsFile()));
const writeSessionsFile = (data) => writeJsonFile(SESSIONS_FILE, data);

/**
 * Run a read-modify-write against chat-sessions.json without overlapping writers.
 * The mutator receives the current data object. Return contract:
 *   • a new object → write that object
 *   • undefined → write the (possibly mutated) existing data
 *   • false → skip persistence
 *
 * Unlike readSessionsFile above (a display read, where a swallowed error just
 * means "nothing to show yet"), the read here is strict: an unreadable store
 * (corrupt JSON, EACCES, ...) must never look like an empty one, or writing
 * back would wipe out every session and skill already on disk instead of
 * just failing this one request.
 */
function updateSessionsFile(mutator) {
  return enqueueSessionsWrite(async () => {
    const data = normalizeSessionsData(await readJsonFileStrict(SESSIONS_FILE, emptySessionsFile()));
    const next = await mutator(data);
    if (next !== false) await writeSessionsFile(next ?? data);
    return next ?? data;
  });
}

async function createNewSession(options = {}) {
  const [config, skillCatalog, capsFile] = await Promise.all([
    readConfig(),
    loadSkillCatalog(SKILLS_DIR, fs),
    loadCapabilities(CAPABILITIES_FILE, fs),
  ]);
  const skillsInstructions = resolveSkillsInstructions(config, skillCatalog);
  const warnLifecycle = (message) => {
    console.warn(`[session] ${message}`);
  };
  const now = new Date();
  const requested = options.model || config.model;
  let model = requested
    ? resolveLiveModel(requested, capsFile.models, now, warnLifecycle) || requested
    : resolveDefaultModel(
        config.model,
        pickerModelIds(config, capsFile.models, now),
        capsFile.models,
        now,
      );
  const createWithModel = (nextModel) => {
    const input = buildSessionInput({ ...options, model: nextModel }, config, skillsInstructions);
    console.log('[session] Creating with input:', JSON.stringify(input));
    return createAgentSession({
      baseUrl: process.env.OCTAVUS_API_URL,
      apiKey: process.env.OCTAVUS_API_KEY,
      agentId: AGENT_ID,
      input,
    });
  };
  // Dedicated HTTP pool — must not share the streaming trigger dispatcher.
  let sessionId;
  try {
    sessionId = await createWithModel(model);
  } catch (err) {
    if (!isUnavailableModelError(err)) throw err;
    const upgraded = resolveAfterFailure(model, capsFile.models, new Date(), warnLifecycle);
    if (!upgraded) throw err;
    console.warn(`[session] ${model} unavailable; retrying with ${upgraded}`);
    model = upgraded;
    sessionId = await createWithModel(model);
  }
  const record = buildSessionRecord(sessionId);
  await updateSessionsFile((data) => {
    // With history hidden there is only ever one conversation; drop the rest.
    data.sessions = config.hideHistory ? [record] : [...data.sessions, record];
    return data;
  });
  return record;
}

// ── GET /api/sessions ─────────────────────────────────────────
// Lists all sessions (id, title, timestamps) sorted newest first.
app.get('/api/sessions', async (req, res) => {
  const data = await readSessionsFile();
  const list = data.sessions
    .map((s) => ({
      session_id: s.session_id,
      title: deriveTitle(s.messages),
      created_at: s.created_at,
      updated_at: s.updated_at,
    }))
    .sort((a, b) => new Date(b.updated_at || b.created_at) - new Date(a.updated_at || a.created_at));
  res.json({ sessions: list });
});

// ── GET /api/session ──────────────────────────────────────────
// Returns a specific session by ?id=, the most recently updated, or creates one.
app.get('/api/session', async (req, res) => {
  if (!AGENT_ID) {
    return res.status(503).json({ error: 'OCTAVUS_AGENT_ID is not configured' });
  }

  const data = await readSessionsFile();
  const config = await readConfig();

  // Load a specific session when ?id= is provided
  if (req.query.id) {
    const session = data.sessions.find((s) => s.session_id === req.query.id);
    if (!session) return res.status(404).json({ error: 'Session not found' });
    return res.json({ sessionId: session.session_id, messages: session.messages });
  }

  // Resume the most recently updated session
  if (data.sessions.length > 0) {
    const latest = data.sessions.reduce((a, b) =>
      (a.updated_at || a.created_at) > (b.updated_at || b.created_at) ? a : b,
    );
    // With history hidden, keep only the resumed session; discard any others.
    if (config.hideHistory && data.sessions.length > 1) {
      try {
        await updateSessionsFile((current) => {
          current.sessions = [latest];
          return current;
        });
      } catch (err) {
        console.error('[session] Error trimming hidden history:', err);
        return res.status(500).json({ error: 'Failed to resume session' });
      }
    }
    return res.json({ sessionId: latest.session_id, messages: latest.messages });
  }

  // No stored session — create one
  try {
    const record = await createNewSession();
    res.json({ sessionId: record.session_id, messages: [] });
  } catch (err) {
    console.error('[session] Error creating session:', err);
    res.status(500).json({ error: 'Failed to create session' });
  }
});

// ── POST /api/sessions ────────────────────────────────────────
// Creates a brand-new Octavus session and adds it to the file.
app.post('/api/sessions', async (req, res) => {
  if (!AGENT_ID) {
    return res.status(503).json({ error: 'OCTAVUS_AGENT_ID is not configured' });
  }
  try {
    const record = await createNewSession({
      model: req.body.model,
      temperature: req.body.temperature,
      thinking: req.body.thinking,
    });
    res.json({ sessionId: record.session_id, messages: [] });
  } catch (err) {
    console.error('[sessions] Error creating session:', err);
    res.status(500).json({ error: 'Failed to create session' });
  }
});

// ── DELETE /api/sessions/:sessionId ──────────────────────────
app.delete('/api/sessions/:sessionId', async (req, res) => {
  const { sessionId } = req.params;
  try {
    await updateSessionsFile((data) => {
      data.sessions = data.sessions.filter((s) => s.session_id !== sessionId);
      return data;
    });
  } catch (err) {
    console.error('[sessions] Error deleting session:', err);
    return res.status(500).json({ error: 'Failed to delete session' });
  }
  res.json({ ok: true });
});

// ── POST /api/session/fork ────────────────────────────────────
// Creates a new Octavus session, seeds it with the supplied messages, and
// removes the old session record.  Used by regenerate / edit-and-resend.
app.post('/api/session/fork', async (req, res) => {
  const { oldSessionId, messages, model, temperature, thinking } = req.body;
  if (!oldSessionId || !Array.isArray(messages)) {
    return res.status(400).json({ error: 'oldSessionId and messages[] are required' });
  }

  try {
    const record = await createNewSession({ model, temperature, thinking });
    await updateSessionsFile((data) => {
      const idx = data.sessions.findIndex((s) => s.session_id === record.session_id);
      if (idx >= 0) {
        data.sessions[idx].messages = messages;
        data.sessions[idx].updated_at = new Date().toISOString();
      }
      data.sessions = data.sessions.filter((s) => s.session_id !== oldSessionId);
      return data;
    });
    res.json({ sessionId: record.session_id });
  } catch (err) {
    console.error('[session/fork] Error:', err);
    res.status(500).json({ error: 'Failed to fork session' });
  }
});

// ── POST /api/session/save ────────────────────────────────────
// Receives the full serialised message list and writes it into chat-sessions.json.
app.post('/api/session/save', async (req, res) => {
  const { sessionId, messages } = req.body;
  if (!sessionId || !Array.isArray(messages)) {
    return res.status(400).json({ error: 'sessionId and messages[] are required' });
  }

  try {
    const config = await readConfig();
    await updateSessionsFile((data) => {
      const idx = data.sessions.findIndex((s) => s.session_id === sessionId);
      const now = new Date().toISOString();

      if (idx >= 0) {
        data.sessions[idx].messages = messages;
        data.sessions[idx].updated_at = now;
      } else {
        data.sessions.push({
          session_id: sessionId,
          created_at: now,
          updated_at: now,
          messages,
          selected_submission: null,
        });
      }

      // With history hidden, only the current conversation is ever persisted.
      if (config.hideHistory) {
        data.sessions = data.sessions.filter((s) => s.session_id === sessionId);
      }
      return data;
    });
    res.json({ ok: true });
  } catch (err) {
    console.error('[session/save] Error:', err);
    res.status(500).json({ error: 'Failed to save session' });
  }
});

// ── POST /api/upload-urls ─────────────────────────────────────
// Proxies presigned S3 upload URL requests to Octavus.
app.post('/api/upload-urls', async (req, res) => {
  const { sessionId, files } = req.body;
  if (!sessionId || !Array.isArray(files)) {
    return res.status(400).json({ error: 'sessionId and files[] are required' });
  }
  try {
    const result = await octavus.files.create(files, { sessionId });
    res.json(result);
  } catch (err) {
    console.error('[upload-urls] Error:', err);
    res.status(500).json({ error: 'Failed to get upload URLs' });
  }
});

// ── Learner-authored skills ────────────────────────────────────
// 403 when the flag is off, enforced here and not only hidden client-side:
// unlike allowCustomInstructions' ephemeral per-message text, this is
// persistent storage a course author may not want an exercise accumulating.
function requireLearnerSkillsEnabled(config, res) {
  if (!config.allowLearnerSkills) {
    res.status(403).json({ error: 'Learner-authored skills are not enabled for this exercise.' });
    return false;
  }
  return true;
}

app.get('/api/learner-skills', async (_req, res) => {
  const config = await readConfig();
  if (!requireLearnerSkillsEnabled(config, res)) return;
  const { skills } = await readSessionsFile();
  res.json({ skills });
});

app.post('/api/learner-skills', async (req, res) => {
  const config = await readConfig();
  if (!requireLearnerSkillsEnabled(config, res)) return;

  const [skillCatalog, { skills: existingSkills }] = await Promise.all([
    loadSkillCatalog(SKILLS_DIR, fs),
    readSessionsFile(),
  ]);
  const activeSkills = resolveActiveSkills(config, skillCatalog);

  const result = validateLearnerSkillSubmission(req.body, { existingSkills, activeSkills });
  if (!result.ok) {
    return res.status(result.status).json({ error: result.error });
  }

  const record = { ...result.skill, createdAt: new Date().toISOString() };
  try {
    await updateSessionsFile((data) => {
      // Re-check atomically against the store as the queue is about to write
      // it: the Promise.all snapshot above can go stale under a concurrent
      // submission (two requests racing past the pre-check with the same
      // slug, or both landing right at the count cap).
      const availability = checkLearnerSkillAvailable(result.skill, data.skills);
      if (!availability.ok) throw new LearnerSkillConflictError(availability.status, availability.error);
      data.skills.push(record);
      return data;
    });
  } catch (err) {
    if (err instanceof LearnerSkillConflictError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('[learner-skills] Error:', err);
    return res.status(500).json({ error: 'Failed to save this skill' });
  }
  res.json(record);
});

app.delete('/api/learner-skills/:slug', async (req, res) => {
  const config = await readConfig();
  if (!requireLearnerSkillsEnabled(config, res)) return;

  const { slug } = req.params;
  try {
    await updateSessionsFile((data) => {
      data.skills = data.skills.filter((s) => s.slug !== slug);
      return data;
    });
  } catch (err) {
    console.error('[learner-skills] Error:', err);
    return res.status(500).json({ error: 'Failed to delete this skill' });
  }
  res.json({ ok: true });
});

// Strips a ```json fenced block, if the model wrapped its answer in one,
// before parsing. draft-learner-skill.md asks for bare JSON, but that's a
// prompt-level ask, not a guarantee.
function parseDraftJSON(text) {
  const stripped = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/, '');
  try {
    return JSON.parse(stripped);
  } catch {
    return null;
  }
}

// draft-learner-skill.md asks the model for {name, slug, description, body},
// all strings, but that's a prompt-level ask, not a guarantee: the client
// feeds slug straight into slugify() and renders the rest as text, so a
// malformed or wrong-typed response needs to be caught here, not there.
function isValidDraftShape(draft) {
  return (
    typeof draft.name === 'string' &&
    typeof draft.slug === 'string' &&
    typeof draft.description === 'string' &&
    typeof draft.body === 'string'
  );
}

// Never writes to learner-skills.json itself: the learner's own POST
// /api/learner-skills save is what persists anything, through the same
// validation either way, so a Cosmo-drafted skill carries no more trust than
// one the learner typed from scratch.
app.post('/api/learner-skills/draft', async (req, res) => {
  const config = await readConfig();
  if (!requireLearnerSkillsEnabled(config, res)) return;

  const { sessionId } = req.body;
  if (!sessionId) {
    return res.status(400).json({ error: 'sessionId is required' });
  }

  try {
    const session = octavus.sessions.attach(sessionId);
    const events = session.execute({
      type: 'trigger',
      triggerName: 'draft-learner-skill',
      input: { MAX_LEARNER_SKILL_BODY_LENGTH: String(MAX_LEARNER_SKILL_BODY_LENGTH) },
    });
    let text = '';
    for await (const event of events) {
      if (event.type === 'text-delta') text += event.delta;
    }

    const draft = parseDraftJSON(text);
    if (!draft || draft.error) {
      return res.status(422).json({ error: draft?.error || "Couldn't draft a skill from this conversation yet." });
    }
    if (!isValidDraftShape(draft)) {
      return res.status(422).json({ error: "Couldn't draft a skill from this conversation yet." });
    }
    res.json(draft);
  } catch (err) {
    console.error('[learner-skills/draft] Error:', err);
    res.status(500).json({ error: 'Failed to draft a skill' });
  }
});

// ── POST /api/trigger ─────────────────────────────────────────
// Attaches to an existing session and streams the agent response as SSE.
app.post('/api/trigger', async (req, res) => {
  const { sessionId, ...payload } = req.body;

  if (!sessionId) {
    return res.status(400).json({ error: 'sessionId is required' });
  }

  // applyForcedSkill always strips a client-supplied FORCED_SKILL_INSTRUCTIONS
  // and only ever sets it from a slug resolved against this exercise's
  // config.skills allowlist — see its own doc comment for why. Only load the
  // config/catalog (disk reads) when a slug is actually present.
  if (payload?.input) {
    const slug = payload.input.FORCED_SKILL;
    const [config, skillCatalog] = slug
      ? await Promise.all([readConfig(), loadSkillCatalog(SKILLS_DIR, fs)])
      : [null, null];
    applyForcedSkill(payload.input, config, skillCatalog);

    // Only a fallback for a slug the course-author catalog didn't resolve:
    // applyForcedSkill already set FORCED_SKILL_INSTRUCTIONS in that case,
    // and applyLearnerSkillFallback won't override it. Reads the sessions
    // file only when a slug was sent and this exercise has the feature on.
    const learnerSkills = config?.allowLearnerSkills && slug
      ? (await readSessionsFile()).skills
      : [];
    applyLearnerSkillFallback(payload.input, slug, config, learnerSkills);
  }

  const session = octavus.sessions.attach(sessionId);
  const events = session.execute(payload);
  const stream = toSSEStream(events);

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');

  const reader = stream.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(value);
    }
  } catch (err) {
    console.error('[trigger] Stream error:', err);
  } finally {
    reader.releaseLock();
    res.end();
  }
});

if (process.env.NODE_ENV !== 'test') {
  const server = app.listen(PORT, () => {
    console.log(`ChatCPT running at http://localhost:${PORT}`);
    console.log(`[agent] target=${AGENT_TARGET}${AGENT_ID ? ` (agent ${AGENT_ID})` : ''}`);
    if (!AGENT_ID) {
      const expected = `OCTAVUS_AGENT_ID_${AGENT_TARGET.toUpperCase()}`;
      console.warn(`[WARN] ${expected} is not set — chat will not work until it is configured.`);
    }
  });
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(
        `Port ${PORT} is already in use. Stop the other dev server (or any app on that port), or run with a different port, e.g. PORT=3001 npm run dev`,
      );
    } else {
      console.error(err);
    }
    process.exit(1);
  });
}

export { app };
