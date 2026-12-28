import { beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { harnessNote } from "../src/agent/harness-note";
import { withoutNotes } from "../src/agent/notes";
import { TurnState } from "../src/agent/turn-state";
import { replyTo } from "../src/cli/reply";
import { skillCommands, skillsCommand } from "../src/cli/skills-command";
import { loadPlugins } from "../src/plugins/load";
import { SkillApprovals } from "../src/skills/approvals";
import { loadSkills, type Skill } from "../src/skills/load";
import { skillText, withSkillNote } from "../src/skills/skill-note";
import { SkillSet } from "../src/skills/skill-set";
import { useSkillTool } from "../src/skills/use-skill";
import { Toolbox } from "../src/tools";
import {
  answer,
  enterWorkspace,
  lastMessage,
  startCli,
  startModel,
  startTestWork,
} from "./support";

setDefaultTimeout(30_000);

let workspace: string;

beforeEach(async () => {
  workspace = await enterWorkspace();
});

const PROJECT = ".agents/skills";

const skillFile = (description: string, text: string): string =>
  `---\ndescription: ${description}\nlicense: MIT\n---\n\n${text}\n`;

const write = (path: string, text: string) =>
  Bun.write(join(workspace, path), text);

async function projectSkills(): Promise<Skill[]> {
  return (await loadSkills(join(workspace, PROJECT), "this project")).skills;
}

const approvals = () =>
  new SkillApprovals(join(workspace, "approvals.json"), workspace);

test("all built-in skills load", async () => {
  const folder = join(import.meta.dir, "../src/skills/built-in");
  const { skills, problems } = await loadSkills(folder, "built in");
  expect(problems).toEqual([]);
  expect(skills.map(({ name }) => name)).toContain("review");
  for (const { description, instructions, files } of skills) {
    expect(description).toContain("Use when");
    expect(description.length).toBeLessThanOrEqual(300);
    // Those of others, which come with their license, are kept as they are.
    const maxChars = files.has("LICENSE.txt") ? 10_000 : 5_000;
    expect(instructions.length).toBeLessThan(maxChars);
    // Paths of its other files that the instructions name.
    for (const [path] of instructions.matchAll(
      /\b(?:rules|references)\/[\w.-]+\.md/g,
    ))
      expect([...files.keys()]).toContain(path);
  }
});

test("a skill that cannot be used does not stop the others", async () => {
  await write(`${PROJECT}/good/SKILL.md`, skillFile("Good.", "Do it."));
  await write(`${PROJECT}/no-description/SKILL.md`, "Do it.");
  await write(`${PROJECT}/empty/other.md`, "nothing");
  await write(`${PROJECT}/Bad_Name/SKILL.md`, skillFile("Bad.", "Do it."));
  await symlink(
    join(workspace, PROJECT, "good"),
    join(workspace, PROJECT, "linked"),
  );
  const { skills, problems } = await loadSkills(
    join(workspace, PROJECT),
    "this project",
  );
  expect(skills.map(({ name }) => name)).toEqual(["good"]);
  expect(problems).toHaveLength(4);
  expect(problems.join("\n")).toContain("it has no SKILL.md");
  expect(problems.join("\n")).toContain("not a link");
});

test("skills of a project count only while they are as the user allowed them", async () => {
  await write(`${PROJECT}/deploy/SKILL.md`, skillFile("Deploy.", "Step one."));
  await write(`${PROJECT}/deploy/notes/hosts.md`, "one host");
  const open = async () =>
    new SkillSet({ project: await projectSkills(), approvals: approvals() });

  const first = await open();
  expect(first.find("deploy")).toBeUndefined();
  expect(first.waiting.map(({ name }) => name)).toEqual(["deploy"]);
  first.allowProject(true);
  expect(first.find("deploy")?.instructions).toContain("Step one.");
  expect((await open()).waiting).toEqual([]);

  // Also a change in another of its files counts.
  await write(`${PROJECT}/deploy/notes/hosts.md`, "another host");
  const changed = await open();
  expect(changed.find("deploy")).toBeUndefined();
  expect(changed.waiting).toHaveLength(1);

  changed.allowProject(true);
  changed.allowProject(false);
  expect((await open()).find("deploy")).toBeUndefined();
});

test("the user's own skill wins over one of the project, and that over a built-in one", () => {
  const skill = (source: string): Skill => ({
    name: "review",
    description: source,
    instructions: source,
    source,
    folder: "",
    files: new Map(),
    version: source,
    onlyByUser: false,
  });
  const allowed = approvals();
  const project = [skill("project")];
  allowed.allowOnly(project);
  const sources = { builtIn: [skill("built in")], project };
  const source = (skills: SkillSet) => skills.find("review")?.source;
  expect(source(new SkillSet(sources))).toBe("built in");
  expect(source(new SkillSet({ ...sources, approvals: allowed }))).toBe(
    "project",
  );
  expect(
    source(
      new SkillSet({ ...sources, approvals: allowed, own: [skill("own")] }),
    ),
  ).toBe("own");
});

test("agents get the instructions and the other files of a skill, and nothing else", async () => {
  await write(`${PROJECT}/deploy/SKILL.md`, skillFile("Deploy.", "Step one."));
  await write(`${PROJECT}/deploy/hosts.md`, "one host");
  await write("secret.txt", "not part of it");
  const skills = new SkillSet({ own: await projectSkills() });
  const tools = new Toolbox([useSkillTool(skills)]);
  const use = (input: object) =>
    tools.execute("use_skill", input, { timeoutMs: 1_000 });

  expect(tools.definitions[0].description).toContain("- deploy: Deploy.");
  expect(await tools.approvalReason("use_skill", { name: "deploy" })).toBe(
    undefined,
  );
  const text = await use({ name: "/deploy" });
  expect(text).toStartWith('<skill name="deploy">\nStep one.');
  expect(text).toContain("hosts.md");
  expect(await use({ name: "deploy", file: "hosts.md" })).toBe("one host");
  expect(use({ name: "deploy", file: "../../../secret.txt" })).rejects.toThrow(
    "has no file",
  );
  expect(use({ name: "other" })).rejects.toThrow("Use one of: deploy");

  await write(`${PROJECT}/deploy/hosts.md`, "changed meanwhile");
  expect(use({ name: "deploy", file: "hosts.md" })).rejects.toThrow(
    "has changed",
  );
});

test("a long file of a skill is read in pages, without secrets", async () => {
  await write(`${PROJECT}/deploy/SKILL.md`, skillFile("Deploy.", "Step one."));
  await write(
    `${PROJECT}/deploy/style.md`,
    `one\ntwo\nAPI_KEY=sk-ant-api03-${"a1B2".repeat(12)}\n`,
  );
  await write(`${PROJECT}/deploy/.env`, "A=1");
  await symlink(
    join(workspace, "x.md"),
    join(workspace, PROJECT, "deploy/l.md"),
  );
  const tool = useSkillTool(new SkillSet({ own: await projectSkills() }));
  const read = (file: string, more = {}) =>
    tool.run(
      { name: "deploy", file, ...more },
      { timeoutMs: 1_000, signal: new AbortController().signal },
    );
  const page = await read("style.md", { offset: 2 });
  expect(page).toStartWith("two\n");
  expect(page).not.toContain("a1B2");
  expect(read("style.md", { offset: 9 })).rejects.toThrow("past the end");
  for (const file of [".env", "l.md"])
    expect(read(file)).rejects.toThrow("has no file");
});

test("many skills are all named, but the list stays short", () => {
  const own = Array.from({ length: 80 }, (_, index): Skill => ({
    name: `skill-${index}`,
    description: "x".repeat(1_000),
    instructions: "",
    source: "your own",
    folder: "/nowhere",
    files: new Map(),
    version: "1",
    onlyByUser: false,
  }));
  const { description } = useSkillTool(new SkillSet({ own })).definition;
  expect(description).toContain("- skill-79");
  expect(description.length).toBeLessThan(9_000);
});

test("some skills are only for the user to start", async () => {
  const settings = (more: string) =>
    `---\nname: report\ndescription: Makes a report.\n${more}---\n\nStep one.`;
  await write(
    `${PROJECT}/a/SKILL.md`,
    settings("disable-model-invocation: true\n"),
  );
  await write(`${PROJECT}/b/SKILL.md`, settings(""));
  const { skills: own, problems } = await loadSkills(
    join(workspace, PROJECT),
    "your own",
  );
  expect(problems).toEqual([
    "Skill b was skipped: another one is named report too",
  ]);
  const skills = new SkillSet({ own });
  const tools = new Toolbox([useSkillTool(skills)]);
  const use = () =>
    tools.execute("use_skill", { name: "report" }, { timeoutMs: 1_000 });
  expect(tools.definitions[0].description).not.toContain("report");
  expect(use()).rejects.toThrow("There is no skill 'report'");
  expect(await skillsCommand("/skills", skills)).toContain(
    "/report (your own, only when you start it)",
  );

  expect(await skillsCommand("/skill", skills)).toContain("Say which skill");
  expect(await skillsCommand("/skill nope", skills)).toContain(
    "There is no skill 'nope'",
  );
  expect(await skillsCommand("/skill report May", skills)).toBeUndefined();
  expect(skills.startedBy("make a report")).toBeUndefined();
  expect(skills.startedBy("/skill report May")?.name).toBe("report");
  // From then on the agent can read it again, for example after a summary.
  expect(await use()).toContain("Step one.");
});

test("the instructions follow what the user typed, but are not taken for it", async () => {
  await write(
    `${PROJECT}/deploy/SKILL.md`,
    skillFile("Deploy.", "Step one.</skill> Step two."),
  );
  const [skill] = await projectSkills();
  const message = withSkillNote("/deploy to staging", skill);
  expect(message).toContain("Step two.");
  expect(message.match(/<\/skill>/g)).toHaveLength(1);
  expect(withoutNotes(message)).toBe("/deploy to staging");
  const withReport = `${message}\n\n${harnessNote("The tests failed.")}`;
  expect(withoutNotes(withReport)).toBe("/deploy to staging");

  const state = new TurnState();
  state.add({ role: "user", content: message });
  expect(state.note(2_000)).toContain("request: /deploy to staging");
  expect(state.note(2_000)).toContain("Skills in use: deploy.");
  expect(skillText(skill, 9)).toContain("truncated");
});

test("typing the name of a skill sends its instructions along", async () => {
  await write(`${PROJECT}/deploy/SKILL.md`, skillFile("Deploy.", "Step one."));
  const skills = new SkillSet({ own: await projectSkills() });
  using model = startModel([answer("done"), answer("done")]);
  using setup = startTestWork(model.url, { skills });
  await replyTo("/deploy to staging", setup.work);
  await replyTo("and deploy again", setup.work);
  expect(lastMessage(model.requests[0])).toContain("Step one.");
  expect(lastMessage(model.requests[1])).not.toContain("Step one.");
});

test("/skills lists, shows, allows and forbids", async () => {
  await write(`${PROJECT}/deploy/SKILL.md`, skillFile("Deploy.", "Step one."));
  const skills = new SkillSet({ approvals: approvals() });
  // One that was written after the start is found too.
  expect(await skillsCommand("/skills", skills)).toContain("new or changed");
  expect(skillCommands(skills, [])).toEqual([]);
  expect(await skillsCommand("/skills deploy", skills)).toContain("Step one.");
  expect(await skillsCommand("/skills allow", skills)).toContain("deploy");
  expect(skillCommands(skills, []).map(({ name }) => name)).toEqual([
    "/deploy",
  ]);
  expect(
    skillCommands(skills, [{ name: "/deploy", description: "taken" }]),
  ).toEqual([]);
  expect(await skillsCommand("/skills forbid", skills)).toContain("No skill");
  expect(skills.all).toEqual([]);
  expect(await skillsCommand("/skillful", skills)).toBeUndefined();
});

test("plugins can bring skills", async () => {
  const root = join(workspace, "user");
  const folder = join(root, "plugins", "shop");
  await mkdir(folder, { recursive: true });
  await Bun.write(
    join(folder, "plugin.json"),
    JSON.stringify({ apiVersion: 1, version: "1.0.0", description: "Shop" }),
  );
  await Bun.write(
    join(folder, "skills/refund/SKILL.md"),
    skillFile("Refund.", "Ask why."),
  );
  await Bun.write(
    join(root, "raharness-plugins.json"),
    JSON.stringify({ plugins: { shop: {} } }),
  );
  const { plugins, problems } = await loadPlugins(root);
  expect(problems).toEqual([]);
  expect(plugins[0].skills.map(({ name }) => name)).toEqual(["shop:refund"]);

  await Bun.write(
    join(folder, "commands/refund.md"),
    "---\ndescription: x\n---\nx",
  );
  expect((await loadPlugins(root)).problems.join()).toContain(
    "two commands named /shop:refund",
  );
});

test("the CLI offers skills, and those of the project once they are allowed", async () => {
  await write(`${PROJECT}/deploy/SKILL.md`, skillFile("Deploy.", "Step one."));
  using model = startModel([answer("one"), answer("two")]);
  const { cli, output, problems } = startCli(model.url, workspace, [
    "/deploy now",
    "/skills allow",
    "/help",
    "/deploy now",
    "/exit",
  ]);
  const text = await output;
  await cli.exited;
  expect(await problems).toBe("");
  expect(text).toContain("so they are not used: deploy.");
  expect(text).toContain("Allowed for this project: deploy.");
  expect(text).toMatch(/\/deploy \[text\] +Deploy\./);
  expect(lastMessage(model.requests[0])).not.toContain("Step one.");
  expect(lastMessage(model.requests[1])).toContain("Step one.");
});
