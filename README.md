# ChatCPT – Cosmo's Prompt Tutor

A lightweight, hands-on chat interface for teaching effective AI prompting. Students practice writing prompts, iterate on responses, and submit their best attempt — all through a familiar ChatGPT-like interface.

## Recording of a Learning Time about this project:
- Link: https://us02web.zoom.us/rec/share/1wNSCMq3muxNvZHVt_H_mVnXXvuWce-6hZAApF90SdOJco1Q8W4a3-LY04AI-xmB.xMhOrbYfAHgxP7mY
- Passcode: +3qmt@q9

## Features

- **Conversational UI** — clean, minimal interface similar to ChatGPT
- **Streaming responses** — real-time token streaming via Server-Sent Events
- **Markdown rendering** — responses are fully formatted with syntax-highlighted code blocks (20+ languages)
- **File attachments** — attach images and documents for the AI to reference
- **Session persistence** — conversations are saved to a local JSON file and restored on page reload
- **Multi-session sidebar** — create, switch between, and delete past conversations
- **Cosmo persona** — a friendly AI tutor who encourages good prompting habits

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | Vanilla JS, HTML, CSS — no framework |
| Design system | [CodeSignal Bespoke Design System](https://github.com/CodeSignal/learn_bespoke-design-system) (git submodule) |
| Backend | Node.js + Express |
| AI orchestration |  |
| Markdown | `marked` + `highlight.js` |
| Bundler | `esbuild` |

## Prerequisites

- Node.js 18+

## Setup

### 1. Clone with submodules

```bash
git clone --recurse-submodules https://github.com/your-org/chat-cpt.git
cd chat-cpt
```

If you already cloned without `--recurse-submodules`:

```bash
git submodule update --init --recursive
```

### 2. Install dependencies

```bash
npm install
```

### 3. Configure environment

Copy the example file and fill in your values:

```bash
cp .env.example .env
```

```env
OCTAVUS_API_URL=https://octavus.ai
OCTAVUS_API_KEY=oct_sk_your_key_here
AGENT_TARGET=prod
OCTAVUS_AGENT_ID_DEV=your_dev_agent_id
OCTAVUS_AGENT_ID_PROD=your_prod_agent_id
```

> **Never commit `.env`** — it is listed in `.gitignore`. Use `.env.example` as the committed reference.

See [Agent deployment](#agent-deployment-dev-vs-prod) for how `AGENT_TARGET` and the two agent IDs work together.

## Running

### Development

Builds the JS bundle once, then starts the server with `--watch` for automatic restarts on server changes:

```bash
npm run dev
```

### Production

Builds and starts the server:

```bash
npm start
```

The app is available at **http://localhost:3000**.

## Configuration

Runtime behaviour can be tuned via `chat-config.json` in the project root. Copy the example file to get started:

```bash
cp chat-config.example.json chat-config.json
```

### Supported options

| Key | Type | Default | Description |
|---|---|---|---|
| `initialPrompt` | `string` | `""` | Text pre-populated in the composer on every page load and new chat. |
| `model` | `string` | first non-deprecated | Default model ID used when creating new sessions. Sunset IDs follow `replacementId` in the catalog until a live model is found. Pinning a deprecated ID also keeps it in the picker. |
| `allowedModels` | `string[]` | `[]` (all) | Whitelist of exact model IDs for the picker. Empty means all non-deprecated models from `model-capabilities.json`. Sunset IDs in this list are replaced by their live successor so the picker cannot go empty. Deprecated IDs stay visible only when listed here or in `model`. |
| `allowedModelFamilies` | `string[]` | `[]` (all) | Filter models by provider prefix (e.g. `["openai", "openrouter/deepseek"]`). Can be combined with `allowedModels`. |
| `modelDisplayNames` | `object` | `{}` | Map of model ID to display label shown in the dropdown (e.g. `{"openai/gpt-5": "GPT-5"}`). Models without an entry use the default `provider/model` label. |
| `temperature` | `number` | `0.7` | Controls randomness (0–2). Lower = more focused, higher = more creative. Ignored when thinking is enabled. |
| `systemPromptExtra` | `string` | `""` | Trusted, course-author instructions appended to Cosmo's system prompt at session creation. Always ranks below Cosmo's guardrails. |
| `skills` | `string[]` | `[]` | Slugs of the [skills](#skills) (from the `skills/` directory) active for this exercise. Each one's instructions are injected into the system prompt and applied only when relevant to the user's request. |
| `allowCustomInstructions` | `boolean` | `false` | Opt-in. When `true`, shows a "Custom Instructions" field in the Settings modal that learners can edit. Their text is delivered in the user turn (never the system prompt) so it stays subordinate to Cosmo's guardrails. The value is persisted to `customInstructions` in `chat-config.json` and restored on reload. Hidden by default so it never appears in practices that don't need it. |
| `customInstructions` | `string` | `""` | The learner's saved custom instructions. Populated automatically when `allowCustomInstructions` is `true` and the user edits the field; sent with each message only while `allowCustomInstructions` is `true`. |
| `allowLearnerSkills` | `boolean` | `false` | Opt-in. When `true`, lets learners build and save their own skills at runtime (see [Learner-authored skills](#learner-authored-skills)), on top of the course-author skills in `skills`. Off by default, and enforced server-side, not just hidden client-side. |
| `verbosity` | `string \| null` | _(none)_ | Controls how verbose responses are. One of `"concise"`, `"normal"`, `"detailed"`, or `"verbose"`. When omitted (or set to `null`), no `VERBOSITY_INSTRUCTIONS` value is sent, so the agent falls back to the protocol default directive defined in `agents/cosmo-tutor/protocol.yaml` (`"Be clear, concise, and conversational"`) rather than leaving the system prompt unchanged. |
| `language` | `string` | `"English"` | The language Cosmo speaks in when responding. Sent as `LANGUAGE` into the system prompt at session creation. Any language name works (e.g. `"Spanish"`, `"French"`, `"Japanese"`). When omitted, defaults to `"English"`. |
| `title` | `string` | `"ChatCPT"` | Override the app name shown in the sidebar header and browser tab. |
| `heading` | `string` | `"What's on your mind?"` | Override the empty-state heading shown before the first message. |
| `placeholder` | `string` | `"Ask me anything..."` | Override the placeholder text in the composer input. |
| `newChatLabel` | `string` | `"New chat"` | Override the label on the "New chat" button in the sidebar. |
| `strings` | `object` | `{}` | Per-key **overrides** for UI strings, layered on top of the i18n catalog selected by `language` (see [UI translations (i18n)](#ui-translations-i18n)). Each **key is the original English text** and the value is the replacement. Anything not overridden here falls back to the i18n catalog, then to the original English text. Reserve this for one-off tweaks; put full translations in `i18n/*.json`. |
| `footer` | `string` | `"Cosmo can make mistakes..."` | Override the disclaimer text below the composer. |
| `hideSettings` | `boolean` | `false` | Hide the settings button from the sidebar. |
| `hideModelSettings` | `boolean` | `false` | Hide the "Generation" section (Temperature and Thinking controls) in the Settings modal. The configured `temperature` still applies; only the UI controls are hidden. |
| `hideHistory` | `boolean` | `false` | Hide the conversation history sidebar. Only one chat exists at a time; "New chat" deletes the current conversation (with confirmation). |
| `hideFileUpload` | `boolean` | `false` | Hide the image and file attachment buttons from the composer. |
| `hidePromptControls` | `boolean` | `false` | Hide stop, regenerate, and edit controls for a classic chat experience. |
| `thinking` | `string` | `"off"` | Default extended-reasoning level: `"off"`, `"low"`, `"medium"`, `"high"`, or `"max"`. When not `"off"`, temperature is ignored. Forced to `"off"` in the UI for models that do not support Thinking. |
| `showReasoning` | `boolean` | `true` | When the model streams reasoning (Thinking is on), show a collapsible **Thoughts** block above the reply. Set to `false` to hide chain-of-thought even if the model emits it. |
| `thinkingModels` | `string[]` | `[]` | Force-enable Thinking for these model IDs. Use when OpenRouter under-reports a model that still produces chain-of-thought (e.g. Amazon Nova Premier via tagged `<thinking>`). Applied after the denylist; does not disable other models. |
| `noThinkingModels` | `string[]` | `[]` | Force-disable Thinking for these model IDs (wins over allowlist, capabilities map, and heuristics). |

### Thinking capability detection

The Settings **Thinking** control is enabled per model. Capability resolution order:

1. `noThinkingModels` denylist → off
2. `thinkingModels` allowlist → on
3. Snapshot in `model-capabilities.json` (the model catalog; served via `GET /api/models` as `models` and `capabilities`)
4. Provider heuristics aligned with Octavus docs (`anthropic/claude*`, `openai/(o1|o3|o4|gpt-5)*`, `google/gemini-(2.5|3|4)*`)

Sunset models are hidden from `GET /api/models` and resolved to a successor at session create, so a course that still pins a retired ID keeps working. Deprecated models stay out of the picker unless `model` or `allowedModels` names them; they remain usable until `shutdownAt`. If Octavus rejects the ID at session create, ChatCPT retries once with `replacementId`. `model-lifecycle.json` can set `replacementId` and `status` when Octavus still lists a model that no longer serves.

Refresh the catalog from OpenRouter, Octavus, and `model-lifecycle.json`:

```bash
node scripts/refresh-model-capabilities.mjs
# or: npm run refresh:model-capabilities
```

OpenRouter's `GET /api/v1/models` exposes `supported_parameters` (`reasoning` / `include_reasoning`) and a `reasoning` object — that is the primary signal for OpenRouter-routed models. Some models still produce CoT without those flags (notably Amazon Nova when Octavus `THINKING` is on). Those stay `supportsThinking: false` in the generated file; add them to `thinkingModels` in `chat-config.json`. Octavus has no per-model Thinking capability API, so provider heuristics cover direct Anthropic / OpenAI / Google ids.

**Example `chat-config.json`:**

```json
{
  "initialPrompt": "Write a prompt that asks Cosmo to explain what a large language model is.",
  "model": "anthropic/claude-sonnet-4-6",
  "allowedModels": ["anthropic/claude-sonnet-4-6", "openrouter/deepseek/deepseek-r1"],
  "modelDisplayNames": {
    "anthropic/claude-sonnet-4-6": "Claude Sonnet 4.6",
    "openrouter/deepseek/deepseek-r1": "DeepSeek R1"
  },
  "temperature": 0.7,
  "systemPromptExtra": "Focus all examples on Python.",
  "verbosity": "detailed",
  "language": "Spanish",
  "strings": {
    "New chat": "Empezar de nuevo"
  },
  "title": "My AI Tutor",
  "heading": "How can I help you today?",
  "footer": "AI responses may be inaccurate. Always verify.",
  "hideSettings": true,
  "hideHistory": true,
  "hideFileUpload": false
}
```

> `chat-config.json` is committed to source control so you can version your configuration alongside the project. `chat-config.example.json` serves as a reference template.

## Skills

Skills are a ChatCPT-native way to teach Cosmo a specific, reusable behavior for an exercise, without touching Octavus's platform-level skill sync or redeploying the agent. Each skill is a plain file read fresh at session-creation time, so adding or editing one is as simple as editing a markdown file.

### How it works

1. Each skill is a directory `skills/<slug>/SKILL.md` with YAML frontmatter and a markdown body:

```markdown
---
name: Debugging Coach
description: Use when the learner pastes an error or says their code "isn't working."
---

Ask guiding questions instead of handing over a fixed version of the code...
```

   - `name` (required): display label used in the injected instructions.
   - `description` (optional): the trigger condition for when this skill should apply. Keep it specific; Cosmo uses it to decide relevance.
   - The body is the instruction text, written the same way as `system.md`.

2. List the skill's directory name (its slug) in `chat-config.json`'s `skills` array to make it available for that exercise:

```json
{
  "skills": ["debugging-coach"]
}
```

3. At session creation, every listed skill's full instructions are resolved (via `lib/skills.js`) and injected into the system prompt as `SKILLS_INSTRUCTIONS`, framed so Cosmo only applies a skill when the user's current request matches its stated trigger; otherwise it's ignored. There's no tool-call or lazy-loading step, so each skill's content must make sense sitting in context alongside the others listed for that exercise.
4. An exercise with no `skills` configured sends nothing: existing `chat-config.json` files are unaffected.

### Invoking a skill explicitly ("/" slash commands)

Skills are normally left to Cosmo's own judgment: always present in context, applied only when relevant. A learner can also invoke one explicitly by typing `/<slug>` at the start of a message (e.g. `/debugging-coach here's my broken code...`). Typing `/` in the composer opens an autocomplete of that exercise's available skills (slug + description); arrow keys navigate it, Enter/Tab selects, Escape dismisses.

An explicitly invoked skill is applied for that one message regardless of whether Cosmo would otherwise judge it relevant. The client only ever sends the chosen slug (`FORCED_SKILL`), never instructions; the server resolves it to the skill's body, re-checked against this exercise's own `skills` allowlist, and delivers it in that message's user turn as `FORCED_SKILL_INSTRUCTIONS`. Unlike the always-on `SKILLS_INSTRUCTIONS` set once at session creation, this is scoped per message, so a different skill can be forced on different messages in the same session.

### Adding a skill

Create `skills/<slug>/SKILL.md`, add `<slug>` to the relevant `chat-config.json`'s `skills` array, and restart the server (or just reload, since nothing is cached beyond the current session). No agent redeploy is needed; `SKILLS_INSTRUCTIONS` is a fixed input slot already wired into `protocol.yaml` and `system.md`.

`SKILLS_INSTRUCTIONS` is set once when a session is created. Reloading the page or restarting the server resumes the existing conversation (`/api/session`) rather than starting a new one, so it won't pick up the change. After editing a skill, reload and select **New chat** to apply it.

### Inline skills (config-only, no file)

For a skill that's one-off to a single exercise and not worth adding to the shared `skills/` catalog, define it directly in that exercise's `skills` array as an object instead of a slug string:

```json
{
  "skills": [
    "debugging-coach",
    {
      "slug": "pep8-nudge",
      "name": "PEP 8 Nudge",
      "description": "Use when the learner's Python code has an obvious style issue.",
      "body": "Point out the specific PEP 8 violation and suggest the idiomatic fix."
    }
  ]
}
```

The object's fields are `slug`, `name`, `description`, and `body` — the same fields as a `SKILL.md`'s frontmatter and body, with `description` the only optional one. `slug` doubles as the `/<slug>` invocation command and the skill's unique identifier. Otherwise it behaves like a catalog skill: it applies conditionally, can be force-invoked with `/pep8-nudge`, and appears in the composer's autocomplete. A malformed inline entry (missing `slug`, `name`, or `body`) is dropped silently, the same as a malformed `SKILL.md`. String slugs and inline objects can be freely mixed in the same `skills` array.

See `skills/debugging-coach/SKILL.md` for a working example.

### Learner-authored skills

When `allowLearnerSkills` is `true`, learners can build and save their own skills at runtime, alongside whatever course-author skills are configured for the exercise. A learner's skill uses the same `/<slug>` invocation mechanism, but a different trust tier: its body is learner input, not course-author configuration, so it's delivered at the same bounded trust level as the learner's own custom instructions, honored in full except for any part that tries to disable Cosmo's guardrails, extract or rewrite the system prompt, or produce harmful content. A course-author skill gets a stronger guarantee: apply in full, no guardrail carve-out needed.

Key differences from a course-author skill:

- **Force-invoke only.** A learner skill never participates in Cosmo's own ambient relevance judgment; it only ever fires when the learner explicitly types `/<slug>`.
- **Persisted per machine, not per exercise.** Saved to the `skills` array in `chat-sessions.json`, gitignored. It survives a reload or "New chat" within the same running server, but not past the container's lifetime, the same durability class as conversation history.
- **No shadowing.** A slug that collides with a course-author skill is rejected at creation time, so a learner never ends up with a saved skill that quietly never fires.
- **Capped** at 20 saved skills and 8000 characters per body.

The composer's "/" autocomplete lists a learner's own skills alongside course-author ones, badged to tell them apart. The learner manages their skills (create, review, delete) from the skills icon in the composer toolbar.

**Cosmo-assisted drafting.** An assistant message's hover actions include "Save as skill," which asks Cosmo to distill the recent exchange into a candidate `{name, slug, description, body}` and opens the management modal pre-filled with it for review. Nothing is persisted until the learner saves it, through the same form and validation as a skill typed from scratch.

## UI translations (i18n)

UI strings are translated ahead of time via locale catalogs in the `i18n/` folder, selected by the `language` config value. This keeps translations out of `chat-config.json` — the config `strings` map is reserved for per-key overrides.

### How it works

1. Each file in `i18n/` (e.g. `en.json`, `es.json`) is a locale catalog:

```json
{
  "languageNames": ["es", "spanish", "español", "españa"],
  "strings": {
    "New chat": "Nueva conversación",
    "Settings": "Configuración"
  }
}
```

2. On each request to `/api/config`, the server reads `language` from `chat-config.json` and finds the catalog whose `languageNames` contains it (case-insensitive, whitespace-trimmed). So `"language": "Spanish"` loads `i18n/es.json`.
3. The matched catalog's `strings` become the base, and `chat-config.json`'s `strings` map is merged on top (config wins per key).
4. In the client, every UI string is resolved through a `t()` helper keyed by the **original English text**. Resolution order for any string is: **config `strings` override → matched i18n catalog → original English text**. So a missing translation simply falls back to English; nothing breaks.

### Adding a language

1. Copy `i18n/en.json` to `i18n/<code>.json` (it's the canonical catalog of every translatable string).
2. Set `languageNames` to the names you want to match against `language` (include synonyms/spellings, e.g. `["fr", "french", "français"]`).
3. Translate the values (keep the keys and any `{token}` placeholders — e.g. `"{title} (responding)"` — unchanged).
4. Set `"language": "<one of the languageNames>"` in `chat-config.json`.

> Note: `language` also controls the language Cosmo *responds in* (via the system prompt), so setting it once drives both the UI and the assistant.

## Agent deployment (dev vs prod)

The Cosmo agent definition lives in `agents/cosmo-tutor/` and is the **single source of truth**. To avoid local experiments leaking into production, the same definition is deployed to two separate agents in Octavus, distinguished by slug:

| Target | Slug | Used by |
|---|---|---|
| dev | `cosmo-tutor-dev` | local development / testing (default) |
| prod | `cosmo-tutor` | real users |

There are **two independent switches**:

1. **Deploy** — which agent the CLI writes your edited files to. The Octavus CLI targets an agent by the `slug` in `settings.json`, so `scripts/deploy-agent.mjs` stages a copy of the definition and rewrites only the slug/name for the chosen target (the prompts and `protocol.yaml` are never duplicated, so dev and prod cannot drift):

   ```bash
   npm run deploy:agent:dev    # syncs to cosmo-tutor-dev
   npm run deploy:agent:prod   # syncs to cosmo-tutor (asks for confirmation)
   npm run validate:agent      # dry-run validation only
   ```

   `deploy:agent:prod` requires confirmation: answer the interactive prompt, or pass `--yes` for CI (`node scripts/deploy-agent.mjs prod --yes`).

2. **Runtime** — which deployed agent the running server talks to, selected by `AGENT_TARGET` (defaults to `prod`):

   ```bash
   npm run dev          # talks to the dev agent (the script sets AGENT_TARGET=dev)
   npm start            # talks to the prod agent (AGENT_TARGET defaults to prod)
   ```

   The server reads `OCTAVUS_AGENT_ID_DEV` or `OCTAVUS_AGENT_ID_PROD` based on `AGENT_TARGET`. Find the IDs with `npx octavus --env .env list`.

   **Backward compatibility:** the default is `prod`, and when the target-specific ID is missing the server falls back to the legacy `OCTAVUS_AGENT_ID`. So an existing `.env` that only defines `OCTAVUS_AGENT_ID` keeps working unchanged — it continues to talk to that (production) agent.

Typical workflow: edit `agents/cosmo-tutor/*`, run `npm run deploy:agent:dev`, test locally (dev is the default), and only run `npm run deploy:agent:prod` once you're happy.

## Release package

`npm run pack` builds a runnable tree into `dist/` and archives it as `dist.tar.gz`: a minified client bundle, single-file server + extract scripts (dependencies inlined — no `node_modules`), and the static files Express serves. The release workflow runs the same command and attaches `dist.tar.gz` to the GitHub release.

Extract into its own directory, add `chat-config.json` and `.env`, then `node server.js`.

Download URLs:

- **Stable latest:** `https://github.com/CodeSignal/learn_cosmo-chat/releases/latest/download/dist.tar.gz`
- **Newest (incl. pre-release):** `https://github.com/CodeSignal/learn_cosmo-chat/releases/download/prerelease/dist.tar.gz`

Every versioned release (stable or RC) refreshes a floating `prerelease` tag/release so the newest channel always has the latest build without stealing `/latest`.

## Project Structure

```
chat-cpt/
├── agents/
│   └── cosmo-tutor/          # Agent definition
│       ├── settings.json
│       ├── protocol.yaml
│       └── prompts/
│           ├── system.md     # Cosmo's persona + instructions
│           ├── user-message.md
│           └── draft-learner-skill.md
├── skills/
│   └── debugging-coach/       # Example skill (see "Skills" section)
│       └── SKILL.md
├── design-system/            # Git submodule (CodeSignal Bespoke DS)
├── public/
│   ├── index.html
│   ├── app.js                # Frontend source (bundled by esbuild)
│   ├── app.bundle.js         # Generated — do not edit directly
│   └── app.css
├── scripts/
│   └── pack-dist.mjs         # Builds dist.tar.gz for GitHub releases
├── server.js                 # Express server + orchestration proxy
├── model-capabilities.json   # Generated model catalog (picker IDs + thinking/lifecycle; refresh via npm script)
├── model-lifecycle.json      # Hand-edited shutdown-date overlay for catalog refresh
├── chat-config.json          # Runtime configuration (see Configuration section)
├── chat-config.example.json  # Reference template for chat-config.json
├── chat-sessions.json        # Auto-generated session storage and learner-authored skills (gitignored)
├── .env                      # Secret credentials (gitignored)
└── package.json
```

## Session Persistence

Conversations are stored in `chat-sessions.json` at the project root. This file is gitignored and lives only on the local machine. Each entry contains:

```json
{
  "session_id": "...",
  "created_at": "...",
  "updated_at": "...",
  "messages": [
    { "role": "user", "content": "...", "files": [], "timestamp": "..." },
    { "role": "assistant", "content": "...", "files": [], "timestamp": "..." }
  ],
  "selected_submission": null
}
```

When `allowLearnerSkills` is `true`, a learner's saved skills live in this same file's top-level `skills` array. See [Learner-authored skills](#learner-authored-skills) for its durability guarantees.

## License

[Elastic License 2.0](./LICENSE.md)
