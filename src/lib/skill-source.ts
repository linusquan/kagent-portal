import { CustomObjectsApi, KubeConfig } from "@kubernetes/client-node";
import {
  cachedSkills,
  inlineTemplate,
  skillsFromTemplate,
  templateRefName,
  type Skill,
  type SkillAgent,
} from "./skills";

/**
 * Skill names for one Agent.
 *
 * The Agent is api.kagent.dev/v1alpha3. spec.template.inline is a full
 * template. spec.template.ref.name points at an AgentTemplate in the same
 * namespace. Skills come from spec.skills[].name and spec.plugins[].skills[].
 *
 * A successful read is cached for 30 seconds. If the API cannot be reached,
 * PORTAL_SKILLS is the list instead.
 */

const GROUP = () => process.env.KAGENT_API_GROUP?.trim() || "api.kagent.dev";
const VERSION = () => process.env.KAGENT_API_VERSION?.trim() || "v1alpha3";
const AGENT_PLURAL = () => process.env.KAGENT_AGENT_PLURAL?.trim() || "agents";
const TEMPLATE_PLURAL = () => process.env.KAGENT_TEMPLATE_PLURAL?.trim() || "agenttemplates";

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === 404;
}

async function readCustomObject(namespace: string, plural: string, name: string): Promise<unknown> {
  const config = new KubeConfig();
  config.loadFromDefault();
  const context = process.env.KUBE_CONTEXT?.trim();
  if (context) config.setCurrentContext(context);
  const api = config.makeApiClient(CustomObjectsApi);
  return api.getNamespacedCustomObject({
    group: GROUP(),
    version: VERSION(),
    namespace,
    plural,
    name,
  });
}

export async function loadSkillsFromCluster(agent: SkillAgent): Promise<Skill[]> {
  const object = await readCustomObject(agent.namespace, AGENT_PLURAL(), agent.name);
  const inline = inlineTemplate(object);
  if (inline) return skillsFromTemplate(inline);
  const ref = templateRefName(object);
  if (!ref) return [];
  try {
    const template = await readCustomObject(agent.namespace, TEMPLATE_PLURAL(), ref);
    const spec = typeof template === "object" && template !== null && "spec" in template ? template.spec : template;
    return skillsFromTemplate(spec);
  } catch (error) {
    if (isNotFound(error)) return [];
    throw error;
  }
}

export function skillsForAgent(agent: SkillAgent): Promise<Skill[]> {
  return cachedSkills(agent, loadSkillsFromCluster);
}
