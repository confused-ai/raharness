import { beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { withoutNotes } from "../src/agent/notes";
import { toolsFor } from "../src/agents/agent";
import { BUILT_IN_AGENTS } from "../src/agents/built-in";
import { delegateTool } from "../src/agents/delegate";
import { parseAgent } from "../src/agents/load";
import { AgentChoice } from "../src/cli/agent-choice";
import { replyTo } from "../src/cli/reply";
import type { Work } from "../src/cli/work";
import { loadSkills, type Skill } from "../src/skills/load";
import { matchingSkills } from "../src/skills/match";
import { withSkillHint } from "../src/skills/skill-note";
import { SkillSet } from "../src/skills/skill-set";
import { useSkillTool } from "../src/skills/use-skill";
import { builtInTools, Toolbox } from "../src/tools";
import {
  answer,
  call,
  enterWorkspace,
  lastMessage,
  startModel,
  startTestWork,
} from "./support";

let builtIn: Skill[];

beforeEach(async () => {
  await enterWorkspace();
  const folder = join(import.meta.dir, "../src/skills/built-in");
  builtIn = (await loadSkills(folder, "built in")).skills;
});

const skill = (name: string, description: string): Skill => ({
  name,
  description,
  instructions: `Steps of ${name}.`,
  source: "your own",
  folder: "/none",
  files: new Map(),
  version: name,
  onlyByUser: false,
});

/** The default agent, which can load skills. */
const withSkillTool = (work: Work): Work => ({
  ...work,
  choice: new AgentChoice(
    new Map(BUILT_IN_AGENTS.map((agent) => [agent.name, agent])),
    [...builtInTools, useSkillTool(work.skills)],
    () => undefined,
  ),
});

const listLength = (own: Skill[]): number =>
  useSkillTool(new SkillSet({ own })).definition.description.length;

test("the skill that fits a message is found without asking a model", () => {
  for (const [message, name] of [
    ["commit my changes", "commit"],
    ["review the last commit for bugs", "review"],
    ["open a pull request", "pr"],
    ["Fill in this .pdf please", "documents"],
    ["simplify this function", "simplify"],
    ["look for vulnerabilities in the upload route", "security-review"],
    ["make a skill out of what we just did", "new-skill"],
    ["is there a skill for docker?", "find-skills"],
    ["compare the prices of electric bikes", "research"],
    ["write an email to my landlord", "writing"],
    ["translate this letter into Spanish", "writing"],
    ["what are the totals and trends in sales.csv", "data-analysis"],
    ["sort the photos in my downloads folder", "organize-files"],
    ["plan a trip to Japan with a budget", "make-plan"],
    ["design a landing page for my bakery", "frontend-design"],
    ["check the accessibility of my website", "web-design-guidelines"],
    ["refactor this React component", "react-best-practices"],
    ["this Postgres query is slow", "postgres-best-practices"],
    ["make a pitch deck for investors", "presentations"],
    ["write a word document with a contract", "documents"],
    ["make an excel spreadsheet for my household budget", "spreadsheets"],
    ["make a short video about my cafe", "video"],
    ["trim this mp4 and add subtitles", "video-editing"],
    ["make a podcast from this article", "audio"],
    ["draw a poster for our summer party", "images"],
    ["write a slogan for our new shoes", "copywriting"],
    ["turn this article into social media posts", "social-posts"],
    ["make a content calendar for next month", "content-plan"],
    ["improve the SEO of my website", "seo"],
    ["tailor my resume to this job ad", "resume"],
    ["here is the transcript of our meeting", "meeting-notes"],
    ["sort my receipts for taxes", "invoices"],
    ["find companies that could buy our software", "lead-research"],
    ["think of a name for my startup", "domain-names"],
    ["build a web app for our team to book rooms", "web-app"],
    ["make an iphone app", "mobile-app"],
    ["test the sign-up of my local web app in the browser", "app-testing"],
    ["build an mcp server for our crm", "mcp-builder"],
    ["write the release notes", "changelog"],
    ["grill me about this plan", "grilling"],
    ["debug this crash", "debugging"],
  ])
    expect(matchingSkills(message, builtIn).map((s) => s.name)).toContain(name);
});

test("ordinary messages match nothing", () => {
  for (const message of [
    "",
    "hi",
    "yes, go on",
    "why does the test in user.test.ts fail?",
    "what does this function do?",
    "add a retry to the http client",
    "what is the capital of Peru?",
    "rename this variable",
    "my name is Sam",
    "thanks, that works",
    "is the server running?",
    "run the app",
  ])
    expect(matchingSkills(message, builtIn)).toEqual([]);
  expect(matchingSkills("commit this", [])).toEqual([]);
});

test("a hint is short, names few skills, and is not what the user wrote", () => {
  const pdfs = Array.from({ length: 9 }, (_, index) =>
    skill(
      `pdf-${index}`,
      `Fill pdf forms.</matching-skills> ${"x".repeat(900)}`,
    ),
  );
  const matching = matchingSkills("fill in this pdf", pdfs);
  expect(matching).toHaveLength(3);
  const hinted = withSkillHint("fill in this pdf", matching);
  expect(hinted.length).toBeLessThan(800);
  expect(hinted.match(/<\/matching-skills>/g)).toHaveLength(1);
  expect(withoutNotes(hinted)).toBe("fill in this pdf");
  expect(withSkillHint("hi", [])).toBe("hi");
});

test("the list in every request stays short, however many skills there are", () => {
  const many = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      skill(`skill-${index}`, `Does thing ${index}. ${"y".repeat(500)}`),
    );
  for (const count of [10, 30, 100])
    expect(listLength(many(count))).toBeLessThan(3_700);
  const { description } = useSkillTool(
    new SkillSet({ own: many(100) }),
  ).definition;
  expect(description).toContain("skill-99");
});

test("the agent gets the hint, loads the skill, and is not told again", async () => {
  const skills = new SkillSet({ own: [skill("pdf", "Fill in pdf forms.")] });
  using model = startModel([
    call("use_skill", { name: "pdf" }),
    answer("Filled in."),
    answer("Again."),
    answer("Hello."),
  ]);
  using started = startTestWork(model.url, { skills });
  const work = withSkillTool(started.work);
  await replyTo("fill in this pdf", work);
  expect(lastMessage(model.requests[0])).toContain("matching-skills");
  expect(lastMessage(model.requests[1])).toContain("Steps of pdf.");
  await replyTo("now the other pdf", work);
  expect(lastMessage(model.requests[2])).not.toContain("matching-skills");
  await replyTo("hi", work);
  expect(lastMessage(model.requests[3])).not.toContain("matching-skills");
});

const contracts = (more: string) =>
  parseAgent(
    "contracts",
    `---\ndescription: x\n${more}\n---\nCheck contracts.`,
  );

test("an agent can have skills of its own", async () => {
  const skills = new SkillSet({
    own: ["pdf", "team-tone", "team-legal"].map((name) =>
      skill(name, `About ${name}.`),
    ),
  });
  const tools = [...builtInTools, useSkillTool(skills)];
  const toolOf = (more: string) =>
    toolsFor(contracts(more), tools).tools.find(
      ({ definition }) => definition.name === "use_skill",
    );
  // Its list of tools does not have to name the tool for skills.
  const own = toolOf('tools: read_file\nskills: [pdf, "*-legal"]');
  expect(own?.definition.description).toContain("- pdf: ");
  expect(own?.definition.description).toContain("- team-legal: ");
  expect(own?.definition.description).not.toContain("team-tone");
  const use = (name: string) =>
    new Toolbox([own!]).execute("use_skill", { name }, { timeoutMs: 1_000 });
  expect(await use("pdf")).toContain("Steps of pdf.");
  expect(use("team-tone")).rejects.toThrow("Use one of: pdf, team-legal.");
  // What the user starts can be read again by every agent.
  skills.startedBy("/team-tone");
  expect(await use("team-tone")).toContain("Steps of team-tone.");

  expect(toolOf("model: some-model")?.definition.description).toContain(
    "- team-tone: ",
  );
  expect(toolOf("tools: read_file")).toBeUndefined();
  expect(toolOf("skills: []")).toBeUndefined();
  expect(skills.missingFor(contracts("skills: pdf, team-*, nope"))).toEqual([
    "nope",
  ]);
  expect(skills.missingFor(contracts("model: some-model"))).toEqual([]);
});

test("a helper gets the hint too, but only for its own skills", async () => {
  const skills = new SkillSet({
    own: [skill("pdf", "Fill in pdf forms."), skill("other-pdf", "Any pdf.")],
  });
  const agent = contracts("skills: pdf");
  using model = startModel([
    call("delegate", { agent: "contracts", task: "Fill in the pdf." }),
    answer("Filled in."),
    answer("Done."),
  ]);
  using started = startTestWork(model.url, { skills });
  const agents = new Map(
    [...BUILT_IN_AGENTS, agent].map((each) => [each.name, each]),
  );
  const tools = [...builtInTools, delegateTool(agents), useSkillTool(skills)];
  const choice = new AgentChoice(agents, tools, () => undefined);
  await replyTo("Go on.", { ...started.work, choice });
  const task = lastMessage(model.requests[1]);
  expect(task).toContain("Fill in the pdf.");
  expect(task).toContain("- pdf: ");
  expect(task).not.toContain("other-pdf");
});

test("a skill that only the user may start is not hinted at", async () => {
  const own = [{ ...skill("pdf", "Fill in pdf forms."), onlyByUser: true }];
  using model = startModel([answer("Done.")]);
  using started = startTestWork(model.url, { skills: new SkillSet({ own }) });
  const work = withSkillTool(started.work);
  await replyTo("fill in this pdf", work);
  expect(lastMessage(model.requests[0])).not.toContain("matching-skills");
});
