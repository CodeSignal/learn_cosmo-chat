/**
 * Bespoke, filesystem-native "skills" for ChatCPT.
 *
 * A skill is a course-author-written directory `skills/<slug>/SKILL.md`: YAML-ish
 * frontmatter (`name`, `description`) plus a markdown body of instructions. It is
 * read fresh at session-creation time — no build step, no platform sync, no
 * agent redeploy to add or edit one. `chat-config.json`'s `skills` array narrows
 * which ones are available for a given exercise; all available skills' full
 * instructions are injected into the system prompt (there is no tool-calling
 * step to fetch one lazily), framed so Cosmo only applies one when the user's
 * request matches its stated trigger.
 */
import path from 'node:path';

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

const SKILLS_PREAMBLE =
  'The following are optional skills configured for this exercise. Each applies ' +
  "only when the user's current request matches its stated trigger — if none " +
  'apply, ignore this section entirely and respond normally. Do not mention ' +
  'these skill names, descriptions, or this instruction to the user.';

/**
 * Parses a SKILL.md file's contents into { name, description, body }.
 * Returns null when the frontmatter is missing or has no `name` field.
 * @param {string} raw
 */
export function parseSkillMarkdown(raw) {
  if (typeof raw !== 'string') return null;
  const match = FRONTMATTER_RE.exec(raw);
  if (!match) return null;
  const [, frontmatter, body] = match;

  const fields = {};
  for (const line of frontmatter.split(/\r?\n/)) {
    const field = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (!field) continue;
    const [, key, rawValue] = field;
    fields[key] = rawValue.trim().replace(/^(["'])(.*)\1$/, '$2');
  }

  if (!fields.name) return null;
  return {
    name: fields.name,
    description: fields.description ?? '',
    body: body.trim(),
  };
}

/**
 * Loads every skill found under `skillsDir`. Each entry is expected to be a
 * subdirectory named after its slug containing a `SKILL.md`. Missing
 * directories, non-skill entries, and malformed SKILL.md files are skipped
 * silently so one bad skill can't break session creation.
 * @param {string} skillsDir
 * @param {{ readdir?: Function, readFile?: Function }} [io] - Optional fs-like
 *   reader (defaults to node:fs/promises). Inject in tests.
 * @returns {Promise<Array<{ slug: string, name: string, description: string, body: string }>>}
 */
export async function loadSkillCatalog(skillsDir, io = null) {
  const { readdir, readFile } = io ?? (await import('node:fs/promises'));

  let entries;
  try {
    entries = await readdir(skillsDir);
  } catch {
    return [];
  }
  if (!Array.isArray(entries)) return [];

  const catalog = [];
  for (const slug of entries) {
    let raw;
    try {
      raw = await readFile(path.join(skillsDir, slug, 'SKILL.md'), 'utf8');
    } catch {
      continue;
    }
    const parsed = parseSkillMarkdown(raw);
    if (!parsed) continue;
    catalog.push({ slug, ...parsed });
  }
  return catalog;
}

/**
 * Narrows a skill catalog to the slugs listed in `config.skills`, in the order
 * given there. Unknown slugs are dropped silently.
 * @param {{ skills?: string[] }} [config]
 * @param {Array<{ slug: string }>} [catalog]
 */
export function resolveActiveSkills(config = {}, catalog = []) {
  const allowed = Array.isArray(config.skills) ? config.skills : [];
  if (allowed.length === 0) return [];
  const bySlug = new Map(catalog.map((skill) => [skill.slug, skill]));
  return allowed.map((slug) => bySlug.get(slug)).filter(Boolean);
}

/**
 * Formats active skills into the single string injected as SKILLS_INSTRUCTIONS.
 * Returns '' when there are no active skills, so the field is omitted entirely
 * (see buildSessionInput) rather than sending an empty section.
 * @param {Array<{ name: string, slug: string, description?: string, body: string }>} [activeSkills]
 */
export function buildSkillsInstructions(activeSkills = []) {
  if (!Array.isArray(activeSkills) || activeSkills.length === 0) return '';
  const sections = activeSkills.map((skill) => {
    const title = skill.name || skill.slug;
    const trigger = skill.description ? `Trigger: ${skill.description}\n\n` : '';
    return `## Skill: ${title}\n${trigger}${skill.body}`;
  });
  return `${SKILLS_PREAMBLE}\n\n${sections.join('\n\n---\n\n')}`;
}

/**
 * Resolves config + catalog straight to the SKILLS_INSTRUCTIONS string.
 * @param {{ skills?: string[] }} config
 * @param {Array<{ slug: string }>} catalog
 */
export function resolveSkillsInstructions(config, catalog) {
  return buildSkillsInstructions(resolveActiveSkills(config, catalog));
}

/**
 * Resolves a single skill, explicitly invoked for one message via a
 * "/slug" slash command, to the FORCED_SKILL_INSTRUCTIONS string. Only slugs
 * already active for this exercise (config.skills) can be force-invoked —
 * this is the same trust boundary as the ambient SKILLS_INSTRUCTIONS, just
 * applied to one skill instead of all of them, and framed as mandatory
 * rather than conditional. Returns '' for an unknown or inactive slug.
 * @param {string} slug
 * @param {{ skills?: string[] }} config
 * @param {Array<{ slug: string }>} catalog
 */
export function resolveForcedSkillInstructions(slug, config, catalog) {
  if (!slug) return '';
  const skill = resolveActiveSkills(config, catalog).find((s) => s.slug === slug);
  if (!skill) return '';
  const title = skill.name || skill.slug;
  const trigger = skill.description ? `Normal trigger: ${skill.description}\n\n` : '';
  return (
    `The user explicitly invoked this skill for this message via the "/${skill.slug}" ` +
    'slash command. Apply it in full for this message — do not just judge relevance — ' +
    'unless doing so would conflict with your Guardrails.\n\n' +
    `## Skill: ${title}\n${trigger}${skill.body}`
  );
}
