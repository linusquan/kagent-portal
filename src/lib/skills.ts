/**
 * Slash commands are skill names. `/banana-report` is forwarded unchanged
 * when that name is on the agent. Anything else that starts with `/word`
 * is rejected before kagent sees it.
 */

export type Skill = {
  name: string;
  description?: string;
};

const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function isSkillName(value: string): boolean {
  return SKILL_NAME.test(value);
}

/** Skill name when the message starts with `/word`, otherwise null. */
export function slashCommand(text: string): string | null {
  const match = /^\/([A-Za-z0-9][A-Za-z0-9._-]*)(?:\s|$)/.exec(text.trim());
  return match?.[1] ?? null;
}

/**
 * Prefix after `/` while the composer is still the command and nothing else.
 * `/` yields `""`. `/ban` yields `ban`. A space or a second line closes it.
 */
export function slashPrefix(text: string): string | null {
  if (!text.startsWith("/")) return null;
  if (/[\s]/.test(text)) return null;
  const rest = text.slice(1);
  if (rest !== "" && !SKILL_NAME.test(rest)) return null;
  return rest;
}

export function unknownSkillError(text: string, skills: Skill[], agentLabel: string): string | null {
  const command = slashCommand(text);
  if (!command) return null;
  if (skills.some((skill) => skill.name === command)) return null;
  return `/${command} is not a skill on ${agentLabel}.`;
}

function addSkill(skills: Skill[], seen: Set<string>, name: unknown, description?: unknown) {
  if (typeof name !== "string") return;
  const trimmed = name.trim();
  if (!isSkillName(trimmed) || seen.has(trimmed)) return;
  seen.add(trimmed);
  const skill: Skill = { name: trimmed };
  if (typeof description === "string" && description.trim()) skill.description = description.trim();
  skills.push(skill);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Names from an AgentTemplate spec: spec.skills[].name and spec.plugins[].skills[]. */
export function skillsFromTemplate(spec: unknown): Skill[] {
  if (!isRecord(spec)) return [];
  const skills: Skill[] = [];
  const seen = new Set<string>();
  if (Array.isArray(spec.skills)) {
    for (const item of spec.skills) {
      if (typeof item === "string") addSkill(skills, seen, item);
      else if (isRecord(item)) addSkill(skills, seen, item.name, item.description);
    }
  }
  if (Array.isArray(spec.plugins)) {
    for (const plugin of spec.plugins) {
      if (!isRecord(plugin) || !Array.isArray(plugin.skills)) continue;
      for (const item of plugin.skills) {
        if (typeof item === "string") addSkill(skills, seen, item);
        else if (isRecord(item)) addSkill(skills, seen, item.name, item.description);
      }
    }
  }
  return skills;
}

/** `spec.template.ref.name`, or a string ref. Inline templates are handled separately. */
export function templateRefName(agent: unknown): string | null {
  if (!isRecord(agent)) return null;
  const spec = isRecord(agent.spec) ? agent.spec : null;
  const template = spec && isRecord(spec.template) ? spec.template : null;
  if (!template) return null;
  const ref = template.ref;
  if (typeof ref === "string" && ref.trim()) return ref.trim();
  if (isRecord(ref) && typeof ref.name === "string" && ref.name.trim()) return ref.name.trim();
  return null;
}

export function inlineTemplate(agent: unknown): unknown {
  if (!isRecord(agent) || !isRecord(agent.spec) || !isRecord(agent.spec.template)) return null;
  return agent.spec.template.inline ?? null;
}

/**
 * PORTAL_SKILLS=kagent/sonnet-agent=banana-report|other,kagent/banana-artist=banana-report
 * Used when the Kubernetes API cannot be reached.
 */
export function parsePortalSkills(raw: string | undefined): Map<string, Skill[]> {
  const map = new Map<string, Skill[]>();
  if (!raw) return map;
  for (const entry of raw.split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const names = trimmed.slice(eq + 1).split("|");
    const skills: Skill[] = [];
    const seen = new Set<string>();
    for (const name of names) addSkill(skills, seen, name);
    map.set(key, skills);
  }
  return map;
}

export function portalSkillsFor(namespace: string, name: string, raw = process.env.PORTAL_SKILLS): Skill[] {
  return parsePortalSkills(raw).get(`${namespace}/${name}`) ?? [];
}

export type SkillAgent = { namespace: string; name: string };
export type SkillLoader = (agent: SkillAgent) => Promise<Skill[]>;

const TTL_MS = 30_000;
type CacheEntry = { at: number; skills: Skill[] };
const cache = new Map<string, CacheEntry>();

export function clearSkillCache() {
  cache.clear();
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === 404;
}

/** Successful reads, empty 404s, and the PORTAL_SKILLS fallback are cached for 30 seconds. */
export async function cachedSkills(agent: SkillAgent, load: SkillLoader): Promise<Skill[]> {
  const key = `${agent.namespace}/${agent.name}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.skills;
  let skills: Skill[];
  try {
    skills = await load(agent);
  } catch (error) {
    skills = isNotFound(error) ? [] : portalSkillsFor(agent.namespace, agent.name);
  }
  cache.set(key, { at: Date.now(), skills });
  return skills;
}
