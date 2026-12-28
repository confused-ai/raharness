import { expect, test } from "bun:test";
import { join } from "node:path";
import { toolsFor } from "../src/agents/agent";
import { BUILT_IN_AGENTS, GENERAL_AGENT } from "../src/agents/built-in";
import { loadAgents, parseAgent } from "../src/agents/load";
import { AgentChoice } from "../src/cli/agent-choice";
import { builtInTools } from "../src/tools";
import { matchesPattern } from "../src/tools/toolbox";
import { enterWorkspace } from "./support";

test("reads the user's agents, and explains the files it skips", async () => {
  const folder = await enterWorkspace();
  const write = (name: string, text: string) =>
    Bun.write(join(folder, name), text);
  await write(
    "legal.md",
    "---\ndescription: Reviews contracts\ntools: read_file, search_*\nmodel: openai:x\n---\n\nReview it.\n---\nMore.\n",
  );
  await write("coding.md", "---\r\ndescription: Mine\r\n---\r\nMy rules.");
  await write("Bad Name.md", "---\ndescription: a\n---\nb");
  await write("typo.md", "---\ndescription: a\ntool: x\n---\nb");
  await write("plain.md", "no settings");
  await write("notes.txt", "ignored");

  const { agents, problems } = await loadAgents(folder);
  expect([...agents.keys()]).toEqual([
    "general",
    "coding",
    "research",
    "writing",
    "reviewer",
    "legal",
  ]);
  expect(agents.get("legal")).toEqual({
    name: "legal",
    description: "Reviews contracts",
    tools: ["read_file", "search_*"],
    model: "openai:x",
    instructions: "Review it.\n---\nMore.",
  });
  expect(agents.get("coding")!.instructions).toBe("My rules.");
  expect(problems).toHaveLength(3);
  expect(problems.join("\n")).toContain("tool");
});

test("without a folder there are only the built-in agents", async () => {
  const { agents, problems } = await loadAgents("/nonexistent/agents");
  expect([...agents.values()]).toEqual(BUILT_IN_AGENTS);
  expect(problems).toEqual([]);
});

test("an agent needs instructions", () => {
  expect(() => parseAgent("a", "---\ndescription: a\n---\n")).toThrow(
    "no instructions",
  );
});

test("in patterns only * is special", () => {
  expect(matchesPattern("read_file", "read_*")).toBe(true);
  expect(matchesPattern("a/b", "*")).toBe(true);
  expect(matchesPattern("write_file", "!read_file")).toBe(false);
  expect(matchesPattern("read_file", "read_fil?")).toBe(false);
  expect(matchesPattern("my_read_file", "read_file")).toBe(false);
});

test("an agent gets only its tools", () => {
  const limited = { ...GENERAL_AGENT, tools: ["read_file", "nothing_*"] };
  const { tools, unmatched } = toolsFor(limited, builtInTools);
  expect(tools.map(({ definition }) => definition.name)).toEqual(["read_file"]);
  expect(unmatched).toEqual(["nothing_*"]);
  expect(toolsFor({ ...limited, tools: [] }, builtInTools).tools).toEqual([]);
  expect(toolsFor(GENERAL_AGENT, builtInTools).tools).toBe(builtInTools);
});

test("switches agents, and keeps the current one if that fails", () => {
  const names = ["AI_MODEL", "BASE_URL", "AUTH_TOKEN", "OPENAI_API_KEY"];
  const before = names.map((name) => Bun.env[name]);
  Bun.env.AI_MODEL = "some-model";
  Bun.env.BASE_URL = "http://localhost:1";
  Bun.env.AUTH_TOKEN = "test-token";
  delete Bun.env.OPENAI_API_KEY;
  try {
    const agents = new Map(BUILT_IN_AGENTS.map((agent) => [agent.name, agent]));
    agents.set("other", {
      ...GENERAL_AGENT,
      name: "other",
      model: "openai:gpt-x",
    });
    let switches = 0;
    const choice = new AgentChoice(agents, builtInTools, () => void switches++);
    expect(choice.active.agent.name).toBe("general");
    expect(choice.command("/agent Coding")).toContain("Agent: coding");
    expect(switches).toBe(1);
    expect(choice.command("/agents")).toContain("coding (current)");

    expect(choice.command("/agent nobody")).toContain("Use one of: general");
    expect(choice.command("/agent other")).toContain("OPENAI_API_KEY");
    expect(choice.active.agent.name).toBe("coding");
    expect(switches).toBe(1);

    Bun.env.OPENAI_API_KEY = "test-key";
    expect(choice.command("/agent other")).toContain("gpt-x");
    expect(choice.command("/help")).toBeUndefined();
    expect(choice.command("/agent please help me")).toBeUndefined();
  } finally {
    names.forEach((name, index) => {
      const value = before[index];
      if (value === undefined) delete Bun.env[name];
      else Bun.env[name] = value;
    });
  }
});
