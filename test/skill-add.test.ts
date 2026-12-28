import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import {
  exists,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  symlink,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { changeSkills, isSkillChange } from "../src/cli/skill-changes";
import { skillsCommand } from "../src/cli/skills-command";
import { parseAddRequest } from "../src/skills/add-request";
import { searchDirectory } from "../src/skills/directory";
import { loadSkills } from "../src/skills/load";
import { SkillSet } from "../src/skills/skill-set";
import { openSkillSource, parseSkillSource } from "../src/skills/source";
import {
  answer,
  cliEnv,
  enterWorkspace,
  lastMessage,
  mainFile,
  startModel,
} from "./support";

let workspace: string;
let outside: string;
/** The user's own skills. */
let own: string;
let skills: SkillSet;
let shown: string[];
let questions: { title: string; choices: string[] }[];

beforeEach(async () => {
  workspace = await enterWorkspace();
  outside = await realpath(await mkdtemp(join(tmpdir(), "harness-skill-add-")));
  own = join(outside, "user", "skills");
  skills = new SkillSet({ ownFolder: own });
  shown = [];
  questions = [];
});
afterEach(async () => {
  setSystemTime();
  await rm(outside, { recursive: true, force: true });
});

const skillFile = (description: string, text = "Do it.", more = ""): string =>
  `---\ndescription: ${description}\n${more}---\n\n${text}\n`;

/** Files that somebody offers, by path. Returns their folder. */
async function offer(files: Record<string, string>): Promise<string> {
  const folder = join(outside, "offered");
  for (const [path, text] of Object.entries(files))
    await Bun.write(join(folder, path), text);
  return folder;
}

/** Types a command. `picks` are the starts of the answers to its questions. */
function type(
  input: string,
  picks: string[] = [],
  download?: Parameters<typeof openSkillSource>[2],
): Promise<string> {
  const { signal } = new AbortController();
  return changeSkills(input, {
    skills,
    signal,
    openSource: (source, stop) => openSkillSource(source, stop, download),
    view: {
      note: (text) => void shown.push(text),
      choose: async (title, choices) => {
        questions.push({ title, choices });
        const pick = picks.shift();
        if (pick === undefined) return undefined;
        const choice = choices.findIndex((text) => text.startsWith(pick));
        if (choice < 0) throw new Error(`No choice starts with ${pick}`);
        return { choice, text: "" };
      },
    },
  });
}

const ownNames = async () =>
  (await loadSkills(own, "own")).skills.map((s) => s.name);

test("the usual ways to name a source are understood", () => {
  const git = { kind: "git", name: "skills" } as const;
  const url = "https://github.com/some-one/skills.git";
  for (const text of [
    "some-one/skills",
    "github.com/some-one/skills",
    "https://github.com/some-one/skills",
    "https://github.com/some-one/skills.git",
  ])
    expect(parseSkillSource(text)).toEqual({ ...git, url });
  expect(parseSkillSource("some-one/skills/a/pdf")).toEqual({
    ...git,
    url,
    path: "a/pdf",
  });
  for (const page of ["tree/main/a/pdf", "blob/main/a/pdf/SKILL.md"])
    expect(
      parseSkillSource(`https://github.com/some-one/skills/${page}`),
    ).toEqual({ ...git, url, branch: "main", path: "a/pdf" });
  expect(parseSkillSource("https://example.com/team/skills.git")).toEqual({
    ...git,
    url: "https://example.com/team/skills.git",
  });
  expect(parseSkillSource("~/.claude/skills")).toEqual({
    kind: "folder",
    folder: join(homedir(), ".claude/skills"),
  });
  expect(parseSkillSource("./mine/SKILL.md")).toEqual({
    kind: "folder",
    folder: join(process.cwd(), "mine"),
  });
});

test("anything else is not a source", async () => {
  for (const text of [
    "pdf",
    "--upload-pack=x/y",
    "http://example.com/skills.git",
    "file:///tmp/skills",
    "ext::sh -c whoami",
    "git@github.com:some-one/skills.git",
    "https://user:secret@example.com/skills.git",
  ])
    expect(parseSkillSource(text)).toBeUndefined();
  expect(await type("/skills add")).toContain("/skills add owner/repository");
  expect(isSkillChange("/skills add some-one/skills")).toBe(true);
  expect(isSkillChange("/skills address")).toBe(false);
  expect(isSkillChange("/skills")).toBe(false);
});

test("commands and addresses of skills.sh can be pasted", () => {
  const source = {
    kind: "git",
    name: "skills",
    url: "https://github.com/some-one/skills.git",
  };
  for (const [text, names, more] of [
    ["some-one/skills", []],
    ["some-one/skills pdf docx", ["pdf", "docx"]],
    ["some-one/skills@pdf", ["pdf"]],
    ["https://github.com/some-one/skills@pdf", ["pdf"]],
    ["https://skills.sh/some-one/skills", []],
    ["https://www.skills.sh/some-one/skills/pdf?a=b", ["pdf"]],
    ["npx skills add some-one/skills", []],
    ["$ npx -y skills@latest add some-one/skills@pdf -g -y", ["pdf"]],
    ["bunx skills i some-one/skills -s pdf 'docx' --copy", ["pdf", "docx"]],
    ['some-one/skills --skill=pdf --skill "docx"', ["pdf", "docx"]],
    ["some-one/skills --skill pdf -a claude-code codex", ["pdf"]],
    ["some-one/skills@v1.2.3 --skill pdf", ["pdf"], { branch: "v1.2.3" }],
    ["some-one/skills#next/one@pdf", ["pdf"], { branch: "next/one" }],
    ["some-one/skills/a/b@pdf", ["pdf"], { path: "a/b" }],
  ] as const) {
    const request = parseAddRequest(text);
    expect({ text, ...request }).toMatchObject({ text, names: [...names] });
    expect(request?.source).toEqual({ ...source, ...more } as never);
  }
  // Only a source has these signs, and folders can have them in their names.
  expect(parseAddRequest('"./my skills/a@b#c" pdf')).toMatchObject({
    source: { kind: "folder", folder: join(process.cwd(), "my skills/a@b#c") },
    names: ["pdf"],
  });
  for (const text of [
    "",
    "npx skills add",
    "pdf",
    "--skill pdf",
    "https://user:secret@example.com/skills.git",
    "https://user@example.com",
    "some-one/skills#--upload-pack=x",
  ])
    expect(parseAddRequest(text)).toBeUndefined();
  expect(() => parseAddRequest("--upload-pack=x a/b")).toThrow("--upload-pack");
});

test("several skills are asked about one by one, also with -y", async () => {
  const folder = await offer({
    "pdf/SKILL.md": skillFile("Forms."),
    "docx/SKILL.md": skillFile("Letters.", "Write.", "name: word-files\n"),
    "xlsx/SKILL.md": skillFile("Tables."),
  });
  const result = await type(
    `/skills add npx skills add ${folder} --skill pdf docx nope xlsx -y`,
    ["Yes", "Yes", "No"],
  );
  expect(result.split("\n")).toEqual([
    expect.stringContaining("Added pdf"),
    // The name of its folder works as well.
    expect.stringContaining("Added word-files"),
    expect.stringContaining("There is no skill 'nope'"),
    "xlsx was not added.",
  ]);
  expect(questions).toHaveLength(3);
  expect((await ownNames()).sort()).toEqual(["pdf", "word-files"]);
});

test("a skill is shown in full, added once approved, and usable at once", async () => {
  const folder = await offer({
    "pdf/SKILL.md": skillFile("Fill forms.", "Use\u200b the script."),
    "pdf/scripts/fill.py": "print(1)",
    "pdf/.git/config": "[core]",
  });
  expect(await type(`/skills add ${folder}`, ["Yes"])).toContain("Added pdf");
  const text = shown.join("\n");
  expect(text).toContain("description: Fill forms.");
  expect(text).toContain("scripts/fill.py");
  // An invisible character is made visible.
  expect(text).not.toContain("\u200b");
  expect(questions[0].title).toContain("other files are not shown");
  expect(skills.find("pdf")?.instructions).toContain("the script.");
  expect((await readdir(join(own, "pdf"))).sort()).toEqual([
    "SKILL.md",
    "scripts",
  ]);
  // Nothing half done is left beside the skills.
  expect(await readdir(join(outside, "user"))).toEqual(["skills"]);
});

test("without a yes, nothing is added", async () => {
  const folder = await offer({ "pdf/SKILL.md": skillFile("Forms.") });
  for (const picks of [["No"], []])
    expect(await type(`/skills add ${folder}`, picks)).toBe(
      "pdf was not added.",
    );
  expect(await ownNames()).toEqual([]);
  expect(skills.find("pdf")).toBeUndefined();
});

test("the user is told when a skill takes the place of another", async () => {
  const folder = await offer({ "pdf/SKILL.md": skillFile("Forms.") });
  const { skills: builtIn } = await loadSkills(folder, "built in");
  skills = new SkillSet({ builtIn, ownFolder: own });
  await type(`/skills add ${folder}`, ["Yes"]);
  expect(questions[0].title).toContain("instead of pdf (built in)");
  expect(skills.find("pdf")?.source).toBe("your own");
});

test("a skill that was copied by hand needs no restart", async () => {
  await Bun.write(join(own, "pdf/SKILL.md"), skillFile("Forms."));
  expect(await skillsCommand("/skills", skills)).toContain("/pdf");
  expect(skills.find("pdf")).toBeDefined();
});

test("one of several skills is picked from a list or named", async () => {
  const folder = await offer({
    "skills/office/pdf/SKILL.md": skillFile("Forms."),
    ".claude/skills/pdf/SKILL.md": skillFile("Forms."),
    "skills/office/word/SKILL.md": skillFile("Letters."),
    "skills/broken/SKILL.md": "no description",
  });
  await type(`/skills add ${folder}`, ["word", "Yes"]);
  expect(questions[0].choices).toHaveLength(3);
  expect(await ownNames()).toEqual(["word"]);
  await type(`/skills add "${folder}" pdf`, ["Yes"]);
  expect(await ownNames()).toEqual(["pdf", "word"]);
  const unknown = await type(`/skills add ${folder} broken`);
  expect(unknown).toContain("There is no skill 'broken'");
  expect(unknown).toContain("skills/broken cannot be used");
});

test("many skills are listed instead", async () => {
  const names = Array.from({ length: 12 }, (_, index) => `skill-${index}`);
  const folder = await offer(
    Object.fromEntries(names.map((n) => [`${n}/SKILL.md`, skillFile(n)])),
  );
  const said = await type(`/skills add ${folder}`);
  expect(said).toContain("There are 12 skills");
  expect(said).toContain("skill-11");
  expect(questions).toEqual([]);
});

test("a newer version replaces the old one only when the user agrees", async () => {
  await type(
    `/skills add ${await offer({
      "pdf/SKILL.md": skillFile("Forms.", "Old."),
      "pdf/old.md": "old",
    })}`,
    ["Yes"],
  );
  const folder = join(outside, "offered");
  expect(await type(`/skills add ${folder}`)).toContain("it is the same");
  await rm(join(folder, "pdf/old.md"));
  await offer({ "pdf/SKILL.md": skillFile("Forms.", "New.") });
  await type(`/skills add ${folder}`, ["No"]);
  expect(skills.find("pdf")?.instructions).toContain("Old.");
  await type(`/skills add ${folder}`, ["Yes, replace"]);
  expect(skills.find("pdf")?.instructions).toContain("New.");
  expect(await readdir(join(own, "pdf"))).toEqual(["SKILL.md"]);
});

test("links in a source are not followed", async () => {
  await Bun.write(join(outside, "private/SKILL.md"), skillFile("Private."));
  const folder = await offer({ "pdf/SKILL.md": skillFile("Forms.") });
  await symlink(join(outside, "private"), join(folder, "linked"));
  await symlink(
    join(outside, "private/SKILL.md"),
    join(folder, "pdf/linked.md"),
  );
  await type(`/skills add ${folder}`, ["Yes"]);
  expect(await ownNames()).toEqual(["pdf"]);
  expect(await readdir(join(own, "pdf"))).toEqual(["SKILL.md"]);
});

test("a repository is downloaded, and the download is removed", async () => {
  let downloaded = "";
  const download: Parameters<typeof openSkillSource>[2] = async (
    source,
    folder,
  ) => {
    downloaded = folder;
    expect(source.url).toBe("https://github.com/some-one/Pdf-Skill.git");
    await Bun.write(join(folder, "SKILL.md"), skillFile("Forms."));
    await Bun.write(join(folder, ".git/HEAD"), "ref");
    await mkdir(join(folder, "docs"));
    await symlink(outside, join(folder, "out"));
  };
  const add = (path = "", picks = ["Yes"]) =>
    type(`/skills add some-one/Pdf-Skill${path}`, picks, download);
  expect(await add()).toContain("Added pdf-skill");
  expect(await exists(downloaded)).toBe(false);
  expect(await add("/docs")).toContain("no folder with a SKILL.md");
  for (const path of ["/missing", "/out", "/../.."])
    expect(await add(path)).toContain("has no folder");
  expect(await exists(downloaded)).toBe(false);
});

test("a failed download is explained", async () => {
  const said = await type("/skills add some-one/skills", [], async () => {
    throw new Error("No network.");
  });
  expect(said).toBe("Nothing was changed. No network.");
});

test("only the user's own skills can be removed, after a yes", async () => {
  const folder = await offer({ "pdf/SKILL.md": skillFile("Forms.") });
  expect(await type("/skills remove pdf")).toContain("no skills");
  await type(`/skills add ${folder}`, ["Yes"]);
  for (const name of ["../user", "."])
    expect(await type(`/skills remove ${name}`)).toContain("Say which");
  await type("/skills remove pdf", ["No"]);
  expect(await ownNames()).toEqual(["pdf"]);
  expect(await type("/skills remove pdf", ["Yes"])).toContain("Removed pdf.");
  expect(await ownNames()).toEqual([]);
  expect(skills.find("pdf")).toBeUndefined();
  expect(await exists(join(folder, "pdf"))).toBe(true);
});

test("a skill that was removed or replaced can be brought back", async () => {
  // Also if the clock does not move on between two versions.
  setSystemTime(new Date("2026-05-06T07:08:09.999Z"));
  expect(await type("/skills restore pdf")).toContain("nothing to bring back");
  const add = async (text: string) => {
    const folder = await offer({
      "pdf/SKILL.md": skillFile("Forms.", text),
      "pdf/more.md": text,
    });
    await type(`/skills add ${folder}`, ["Yes"]);
  };
  const current = () => skills.find("pdf")?.instructions;
  const archive = join(outside, "user", "skills-archive");
  await add("First.");
  await add("Second.");
  expect(current()).toBe("Second.");
  expect(await type("/skills restore")).toContain("bring back: pdf.");

  await type("/skills restore pdf", ["No"]);
  expect(current()).toBe("Second.");
  await type("/skills restore pdf", ["Yes"]);
  expect(current()).toBe("First.");
  expect(skills.find("pdf")?.files.size).toBe(1);
  await type("/skills restore /PDF", ["Yes"]);
  expect(current()).toBe("Second.");

  await type("/skills remove pdf", ["Yes"]);
  await type("/skills restore pdf", ["Yes"]);
  expect(current()).toBe("Second.");
  // Each version is there once, however often it came and went.
  expect(await readdir(archive)).toHaveLength(2);
});

test("/skills tells how to add one", async () => {
  expect(await skillsCommand("/skills", skills)).toContain("/skills add");
});

test("the CLI adds a skill and starts it in the same run", async () => {
  using model = startModel([answer("Filled in.")]);
  await Bun.write(
    join(workspace, "offered/pdf/SKILL.md"),
    skillFile("Forms.", "Use the blue pen."),
  );
  const cli = Bun.spawn([process.execPath, mainFile], {
    cwd: workspace,
    stdin: "pipe",
    stdout: "pipe",
    env: cliEnv(model.url, workspace),
  });
  cli.stdin.write("/skills add ./offered\n/pdf fill in this form\n/exit\n");
  cli.stdin.flush();
  let output = "";
  let asked = false;
  for await (const chunk of cli.stdout.pipeThrough(new TextDecoderStream())) {
    output += chunk;
    if (asked || !output.includes("Number: ")) continue;
    asked = true;
    cli.stdin.write("1\n");
    cli.stdin.flush();
  }
  expect(output).toContain("Use the blue pen.");
  expect(output).toContain("Added pdf.");
  expect(output).toContain("Filled in.");
  const sent = JSON.stringify(lastMessage(model.requests[0]));
  expect(sent).toContain("Use the blue pen.");
  expect(sent).toContain("fill in this form");
}, 30_000);

test("/skills find searches the directory and adds the chosen skill", async () => {
  const asked: string[] = [];
  const server = Bun.serve({
    port: 0,
    fetch: ({ url }) => {
      const { pathname, search } = new URL(url);
      asked.push(pathname + search);
      // As the real one does now and then.
      if (asked.length === 1) return new Response("", { status: 500 });
      return Response.json({
        skills: [
          { source: "open.feishu.cn", skillId: "docs", installs: 9 },
          { source: "some-one/skills", skillId: "bad name", installs: 9 },
          { source: "some-one/skills", skillId: "pdf", installs: 12_345 },
          { source: "other/skills", skillId: "word", installs: 7 },
        ],
      });
    },
  });
  const folder = await offer({
    "skills/pdf/SKILL.md": skillFile("Fill in forms."),
    "skills/word/SKILL.md": skillFile("Write letters."),
  });
  const find = (input: string, picks: string[]) => {
    const { signal } = new AbortController();
    return changeSkills(input, {
      ...{ skills, signal },
      search: (words, stop) => searchDirectory(words, stop, server.url.origin),
      openSource: async (source) => {
        shown.push(JSON.stringify(source));
        return { root: folder, name: "skills", close: async () => undefined };
      },
      view: {
        note: (text) => void shown.push(text),
        choose: async (title, choices) => {
          questions.push({ title, choices });
          const pick = picks.shift() ?? "None";
          return {
            choice: choices.findIndex((text) => text.startsWith(pick)),
            text: "",
          };
        },
      },
    });
  };
  try {
    expect(await find("/skills find pdf forms", ["pdf", "Yes"])).toStartWith(
      "Added pdf.",
    );
    expect(asked).toEqual(Array(2).fill("/api/search?q=pdf%20forms&limit=30"));
    expect(questions[0].choices).toEqual([
      "pdf (some-one/skills, 12K installs)",
      "word (other/skills, 7 installs)",
      "None",
    ]);
    expect(shown.join("\n")).toContain("github.com/some-one/skills.git");
    expect(shown.join("\n")).toContain("Fill in forms.");
    expect(await ownNames()).toEqual(["pdf"]);
    expect(await find("/skills find", ["None"])).toBe("No skill was added.");
    expect(asked.at(-1)).toBe("/api/skills/all-time/0");
  } finally {
    await server.stop(true);
  }
});

test("/skills find says when the directory cannot help", async () => {
  const find = (search: typeof searchDirectory) =>
    changeSkills("/skills find xyz", {
      ...{ skills, search, signal: new AbortController().signal },
      view: { note: () => undefined, choose: async () => undefined },
    });
  expect(await find(async () => [])).toContain("nothing for 'xyz'");
  const server = Bun.serve({
    port: 0,
    fetch: () => new Response("", { status: 503 }),
  });
  try {
    expect(
      await find((words, stop) =>
        searchDirectory(words, stop, server.url.origin),
      ),
    ).toContain("skills.sh does not answer (HTTP 503)");
  } finally {
    await server.stop(true);
  }
});
