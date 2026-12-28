import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isWorthLearning,
  learn,
  learnByItself,
  learnRequest,
} from "../src/cli/learn";
import { replyTo } from "../src/cli/reply";
import { Session } from "../src/cli/session";
import type { Work } from "../src/cli/work";
import { loadSkills } from "../src/skills/load";
import { SkillRecords } from "../src/skills/records";
import { SkillSet } from "../src/skills/skill-set";
import type { Message } from "../src/types";
import {
  answer,
  enterWorkspace,
  lastMessage,
  startModel,
  startTestWork,
} from "./support";

let home: string;
let own: string;
let skills: SkillSet;
let records: SkillRecords;
let questions: string[];

beforeEach(async () => {
  await enterWorkspace();
  home = await realpath(await mkdtemp(join(tmpdir(), "harness-learn-")));
  own = join(home, "skills");
  records = new SkillRecords(join(own, "..", "records.json"));
  skills = new SkillSet({ ownFolder: own, records });
  questions = [];
});
afterEach(() => rm(home, { recursive: true, force: true }));

const skillFile = (name: string, text: string, more = "") =>
  `---\nname: ${name}\ndescription: "Release: a new version."\n${more}---\n\n${text}\n`;

/** Answers the questions: a number, or what the user writes with the last choice. */
function answering(work: Work, answers: (number | string)[]): void {
  work.view.choose = async (title) => {
    questions.push(title);
    const next = answers.shift();
    if (next === undefined) return undefined;
    return typeof next === "string"
      ? { choice: 1, text: next }
      : { choice: next, text: "" };
  };
}

const saved = async () => (await loadSkills(own, "own")).skills;
const drafts = async () =>
  (await readdir(tmpdir())).filter((name) => name.startsWith("learned-skill-"));

test("only /learn asks for a skill", () => {
  expect(learnRequest("/learn")).toBe("");
  expect(learnRequest("/LEARN how to\nrelease")).toBe("how to\nrelease");
  expect(learnRequest("/learning")).toBeUndefined();
  expect(learnRequest("learn this")).toBeUndefined();
});

test("a skill is written from the conversation, changed as the user says, and saved after a yes", async () => {
  const before = await drafts();
  using model = startModel([
    answer("Released."),
    answer(
      `Here it is:\n\n\`\`\`markdown\n${skillFile("release", "Run `make`.\n\n```sh\nmake\n```", "allowed-tools: Bash\n")}\`\`\``,
    ),
    answer(skillFile("release", "Run `make release`."), 70),
  ]);
  using started = startTestWork(model.url, { skills });
  const { work, notes } = started;
  answering(work, ["name the target", 0]);
  await replyTo("release it", work);
  const { conversation } = work.session;
  await learn("the release", work);

  const [turn, first, second] = model.requests;
  // The same start, so that the provider's cache is used.
  expect(first.messages.slice(0, turn.messages.length)).toEqual(turn.messages);
  expect(first.tools).toEqual(turn.tools);
  expect(lastMessage(first)).toContain("the release");
  expect(lastMessage(second)).toContain("name the target");
  const shown = notes.join("\n");
  expect(shown).toContain("```sh\nmake\n```");
  expect(shown).toContain("Run `make release`.");
  expect(shown).not.toContain("allowed-tools");
  expect(questions[0]).toStartWith("Save the skill release?");
  expect(questions[0]).not.toContain("outside");

  const [skill] = await saved();
  expect(skill).toMatchObject({
    name: "release",
    description: "Release: a new version.",
    instructions: "Run `make release`.",
  });
  expect(skills.find("release")).toBeDefined();
  // Nothing of it is in the conversation, but what it used is counted.
  expect(work.session.conversation.messages).toEqual(conversation.messages);
  expect(work.session.conversation.usage.inputTokens).toBe(70);
  expect(await drafts()).toEqual(before);
});

test("nothing is saved without a yes, or if there is nothing to learn", async () => {
  using model = startModel([
    answer("Hi."),
    answer(skillFile("release", "Do it.")),
    answer("NOTHING: It was only a greeting."),
  ]);
  using started = startTestWork(model.url, { skills });
  const { work, notes } = started;
  answering(work, [1]);
  await learn("", work);
  expect(notes.at(-1)).toContain("nothing to learn from yet");
  await replyTo("hi", work);
  await learn("", work);
  expect(notes.at(-1)).toBe("release was not saved.");
  await learn("", work);
  expect(notes.at(-1)).toContain("only a greeting");
  expect(questions).toHaveLength(1);
  expect(await saved()).toEqual([]);
});

test("a skill for the same work is improved, not doubled, and the old one is kept", async () => {
  await Bun.write(
    join(own, "release", "SKILL.md"),
    skillFile("release", "Ask Kim first.", "license: MIT\n"),
  );
  await Bun.write(join(own, "release", "list.md"), "A list.");
  using model = startModel([
    answer("Released."),
    answer(skillFile("release", "Run make.")),
    answer(skillFile("release", "Ask Kim first. Run make.")),
  ]);
  using started = startTestWork(model.url, { skills });
  const { work } = started;
  answering(work, [0]);
  await replyTo("release it", work);
  await learn("", work);

  expect(lastMessage(model.requests[1])).toContain("- release: Release: a new");
  expect(lastMessage(model.requests[2])).toContain("Ask Kim first.");
  expect(questions).toEqual([expect.stringContaining("Replace your skill")]);
  const [skill] = await saved();
  expect(skill.instructions).toBe("Ask Kim first. Run make.");
  expect([...skill.files.keys()]).toEqual(["list.md"]);
  const text = await Bun.file(join(own, "release", "SKILL.md")).text();
  expect(text).toContain("license: MIT");
  const [old] = await readdir(join(home, "skills-archive"));
  expect(
    await Bun.file(join(home, "skills-archive", old, "SKILL.md")).text(),
  ).toContain("Ask Kim first.\n");
});

test("a reply that is no skill is asked for again, but not forever", async () => {
  using model = startModel([
    answer("Hi."),
    answer("I would call it Release."),
    answer(skillFile("Not A Name", "Do it.")),
    answer(skillFile("release", "Do it.")),
    ...Array.from({ length: 3 }, () => answer("No.")),
  ]);
  using started = startTestWork(model.url, { skills });
  const { work } = started;
  const problems: string[] = [];
  work.view.problem = (text) => void problems.push(text);
  answering(work, [0]);
  await replyTo("hi", work);
  await learn("", work);
  expect(lastMessage(model.requests[3])).toContain("its name can have only");
  expect((await saved()).map(({ name }) => name)).toEqual(["release"]);
  await learn("", work);
  expect(model.requests).toHaveLength(7);
  expect(problems).toEqual([expect.stringContaining("No skill was saved")]);
});

test("passwords are left out, and text from outside is pointed out", async () => {
  const key = `sk-ant-${"api03-aB3dE5fG7h".repeat(4)}`;
  using model = startModel([
    answer("Hi."),
    answer(skillFile("release", `Use ${key}.\u200b`)),
  ]);
  using started = startTestWork(model.url, { skills });
  const { work, notes } = started;
  answering(work, [0]);
  await replyTo("hi", work);
  work.outside.add({
    type: "tool_use",
    id: "1",
    name: "wiki__read",
    input: {},
  });
  await learn("", work);
  expect(questions[0]).toContain("Text from outside");
  const [skill] = await saved();
  expect(skill.instructions).not.toContain(key);
  expect(notes.join("\n")).not.toContain("\u200b");
});

const longWork = (calls: number, failures: number, end = true): Message[] => [
  { role: "user", content: "go" },
  ...Array.from({ length: calls }, (_, index): Message[] => [
    {
      role: "assistant",
      content: [
        { type: "tool_use", id: `${index}`, name: "read_file", input: {} },
      ],
    },
    {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: `${index}`,
          content: "",
          ...(index < failures && { is_error: true }),
        },
      ],
    },
  ]).flat(),
  ...((end
    ? [{ role: "assistant", content: [{ type: "text", text: "Done." }] }]
    : []) as Message[]),
];

test("only long work with detours that ended well can teach something", () => {
  const isWorth = (messages: Message[], from = 0, note?: string) => {
    const session = new Session(undefined, () => undefined);
    session.update({ ...session.conversation, messages });
    session.note = note;
    return isWorthLearning(session, from);
  };
  expect(isWorth(longWork(12, 2))).toBe(true);
  expect(isWorth(longWork(11, 5))).toBe(false);
  expect(isWorth(longWork(20, 1))).toBe(false);
  expect(isWorth(longWork(20, 5, false))).toBe(false);
  expect(isWorth(longWork(20, 5), 0, "A check fails.")).toBe(false);
  expect(isWorth([...longWork(20, 5), ...longWork(1, 0)], 42)).toBe(false);
});

test("after such work a skill is learned by itself, once, without a question", async () => {
  using model = startModel([
    answer(skillFile("release", "Run make.")),
    answer(skillFile("release", "Run make test.")),
    answer(skillFile("release", "Run make. Run make test.")),
  ]);
  using started = startTestWork(model.url, { skills });
  const { work, notes } = started;
  const { session } = work;
  const doWork = () =>
    session.update({ ...session.conversation, messages: longWork(12, 2) });
  answering(work, []);
  doWork();
  const learning = learnByItself(0, work);
  // The user goes on meanwhile.
  session.update({ ...session.conversation, messages: longWork(1, 0) });
  await learning;
  expect(model.requests[0].messages.length).toBeGreaterThan(20);
  expect((await saved())[0].instructions).toBe("Run make.");
  expect(notes.at(-1)).toStartWith("[Learned the skill release");
  expect(records.isLearned((await saved())[0])).toBe(true);
  doWork();
  await learnByItself(0, work);
  expect(model.requests).toHaveLength(1);

  session.hasLearned = false;
  await learnByItself(0, work);
  expect(model.requests).toHaveLength(3);
  expect((await saved())[0].instructions).toBe("Run make. Run make test.");
  expect(notes.at(-1)).toContain("/skills restore release");
  expect(records.isLearned((await saved())[0])).toBe(true);
  expect(questions).toEqual([]);
});

test("a skill of the user stays theirs when the harness improves it", async () => {
  using model = startModel([
    answer(skillFile("release", "Run make test.")),
    answer(skillFile("release", "Run make. Run make test.")),
  ]);
  using started = startTestWork(model.url, { skills });
  const { work } = started;
  const { session } = work;
  await Bun.write(
    join(own, "release", "SKILL.md"),
    skillFile("release", "Run make."),
  );
  session.update({ ...session.conversation, messages: longWork(12, 2) });
  await learnByItself(0, work);
  const [skill] = await saved();
  expect(skill.instructions).toBe("Run make. Run make test.");
  expect(records.isLearned(skill)).toBe(false);
});

test("nothing is learned unseen after text from outside, or when it is turned off", async () => {
  using model = startModel([answer("No skill.")]);
  using started = startTestWork(model.url, { skills });
  const { work, notes } = started;
  const { session } = work;
  session.update({ ...session.conversation, messages: longWork(12, 2) });
  Bun.env.LEARN_SKILLS = "off";
  try {
    await learnByItself(0, work);
  } finally {
    delete Bun.env.LEARN_SKILLS;
  }
  expect(notes).toEqual([]);
  work.outside.addUnknown();
  await learnByItself(0, work);
  expect(notes).toEqual([expect.stringContaining("/learn shows it to you")]);
  expect(model.requests).toEqual([]);
  expect(await saved()).toEqual([]);
});
