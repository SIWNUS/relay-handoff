// Per-agent model choice. The `model:` line in each agent file is the only source of truth.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { agentFiles } from "./agents.js";

const VALID = /^(inherit|sonnet|opus|haiku|fable|claude-[a-z0-9.-]+(\[1m\])?)$/;
const names = () => agentFiles().map((a) => a.file.replace(/^handoff-|\.md$/g, ""));
const file = (root: string, name: string) => path.join(root, ".claude", "agents", `handoff-${name}.md`);

function read(root: string, name: string): string {
  try {
    return readFileSync(file(root, name), "utf8");
  } catch {
    throw new Error(`handoff-${name}.md not found. Run \`relay-handoff init\` first.`);
  }
}

export const getModel = (root: string, name: string) => /^model:[ \t]*(\S+)/m.exec(read(root, name))?.[1] ?? "inherit";

export const unchosen = (root: string) => names().filter((n) => !existsSync(file(root, n)));

/** Check "agent=model" pairs without touching any file. */
export function parsePairs(pairs: string[]): [string, string][] {
  return pairs.map((p) => {
    const [name, model] = p.split("=");
    if (!names().includes(name)) throw new Error(`unknown agent "${name}". Agents: ${names().join(", ")}`);
    if (!model || !VALID.test(model)) throw new Error(`invalid model "${model ?? ""}". Use inherit, sonnet, opus, haiku, fable or a claude-… id.`);
    return [name, model];
  });
}

/** Apply "agent=model" pairs. All are checked before any file is changed. */
export function setModels(root: string, pairs: string[]): void {
  const changes = parsePairs(pairs);
  for (const [name] of changes) read(root, name);
  for (const [name, model] of changes) {
    const text = read(root, name);
    // Only the model line changes, so the user's other edits survive.
    writeFileSync(file(root, name), /^model:.*$/m.test(text) ? text.replace(/^model:[^\r\n]*/m, `model: ${model}`) : text.replace(/^---/, `---\nmodel: ${model}`));
  }
}

/**
 * Ask for agents' models. With `required` (first install) there is no default: each needs an answer.
 * Otherwise Enter keeps the current one. Returns "agent=model" pairs.
 */
export async function askModels(root: string, ask: (q: string) => Promise<string>, agents = names(), required = false): Promise<string[]> {
  const pairs: string[] = [];
  console.log(`Choose a model for each agent: sonnet, opus, haiku, fable, or inherit (your session's model).${required ? "" : " Enter keeps the current one."}`);
  for (const name of agents) {
    for (;;) {
      const answer = (await ask(`  ${name}${required ? "" : ` [${getModel(root, name)}]`}: `)).trim();
      if (!answer && !required) break;
      if (VALID.test(answer)) { pairs.push(`${name}=${answer}`); break; }
      console.log(answer ? `  "${answer}" is not a model.` : "  a choice is required.");
    }
  }
  return pairs;
}

export function listModels(root: string): string {
  return ["team lead      your session's model (/model)",
    ...names().map((n) => `${n.padEnd(15)}${getModel(root, n)}`),
    "change with: npx relay-handoff models research=opus testing=haiku"].join("\n");
}
