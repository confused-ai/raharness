import { afterEach, beforeEach, expect, test } from "bun:test";
import { exists, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changeSkills } from "../src/cli/skill-changes";
import { bubblewrapArgs } from "../src/sandbox/linux";
import { archivedNames } from "../src/skills/own";
import { MAX_IDLE_DAYS, SkillRecords } from "../src/skills/records";
import { skillText } from "../src/skills/skill-note";
import { SkillSet } from "../src/skills/skill-set";
import { openSkillSource } from "../src/skills/source";
import { tidySkills } from "../src/skills/tidy";
import { useSkillTool } from "../src/skills/use-skill";
import { runCommandTool } from "../src/tools/run-command";
import { enterWorkspace } from "./support";

const onMac = test.if(process.platform === "darwin");

let outside: string;
/** The user's own skills. */
let own: string;
let day: string;
let records: SkillRecords;
let skills: SkillSet;
let shown: string[];
let questions: string[];

beforeEach(async () => {
  await enterWorkspace();
  outside = await realpath(await mkdtemp(join(tmpdir(), "harness-upkeep-")));
  own = join(outside, "user", "skills");
  day = "2030-01-01";
  records = new SkillRecords(join(outside, "user", "records.json"), () => day);
  skills = new SkillSet({ ownFolder: own, records });
  shown = [];
  questions = [];
});
afterEach(() => rm(outside, { recursive: true, force: true }));

const skillFile = (description: string, text = "Do it."): string =>
  `---\ndescription: ${description}\n---\n\n${text}\n`;

const offered = (path: string): string => join(outside, "offered", path);

function type(
  input: string,
  picks: string[] = [],
  download?: Parameters<typeof openSkillSource>[2],
): Promise<string> {
  return changeSkills(input, {
    skills,
    signal: new AbortController().signal,
    openSource: (source, stop) => openSkillSource(source, stop, download),
    view: {
      note: (text) => void shown.push(text),
      choose: async (title, choices) => {
        questions.push(title);
        const pick = picks.shift();
        if (pick === undefined) return undefined;
        const choice = choices.findIndex((text) => text.startsWith(pick));
        return { choice, text: "" };
      },
    },
  });
}

/** Writes one of the user's own skills by hand. */
async function writeOwn(name: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files))
    await Bun.write(join(own, name, path), text);
  await skills.readOwn();
}

const run = (command: string) =>
  runCommandTool(skills).run({ command }, { timeoutMs: 20_000 });

/** What commands print if the user has this home folder. */
async function runAtHome(home: string, commands: string[]): Promise<string[]> {
  const script = join(import.meta.dir, "samples", "run-with-skills.ts");
  const child = Bun.spawn([process.execPath, script, ...commands], {
    env: { ...process.env, HOME: home },
    stdout: "pipe",
    stderr: "inherit",
  });
  return JSON.parse(await new Response(child.stdout).text());
}

onMac(
  "commands can run the scripts of a skill, but see nothing else and change nothing",
  async () => {
    const home = join(outside, "home");
    const pdf = join(home, ".raharness", "skills", "pdf");
    for (const [path, text] of Object.entries({
      "private.txt": "not for commands",
      ".raharness/skills/pdf/SKILL.md": skillFile("PDF files"),
      ".raharness/skills/pdf/scripts/a.sh": 'cat "$(dirname "$0")/data.txt"',
      ".raharness/skills/pdf/scripts/data.txt": "from the skill",
      ".raharness/skills/pdf/scripts/a.js":
        'console.log(require("./b.js"), require("os").homedir())',
      ".raharness/skills/pdf/scripts/b.js": 'module.exports = "from node"',
      ".raharness/skills/pdf/.env": "KEY=fake-secret",
      ".raharness/skills/other/SKILL.md": skillFile("Something else"),
      ".raharness/skills/other/notes.txt": "of another skill",
    }))
      await Bun.write(join(home, path), text);

    const works = [
      `sh ${pdf}/scripts/a.sh`,
      `cd "${pdf}" && sh scripts/a.sh`,
      ...(Bun.which("node") ? [`node ${pdf}/scripts/a.js`] : []),
    ];
    const outputs = await runAtHome(home, works);
    expect(outputs).toHaveLength(works.length);
    for (const output of outputs) {
      expect(output).toStartWith("exit code: 0");
      expect(output).toMatch(/from the skill|from node/);
    }

    const fails = [
      `cat ${pdf}/.env`,
      `cat ${pdf}/../other/notes.txt`,
      `ls ${pdf}/..`,
      `cat ${pdf}/../../../private.txt`,
      `echo x > ${pdf}/scripts/a.sh`,
      `echo x > ${pdf}/new.txt`,
      `rm -f ${pdf}/scripts/a.sh`,
      // It does not name the skill, so it gets none of it.
      `cat ${home}/.raharness/skills/p*/scripts/data.txt`,
    ];
    const refused = await runAtHome(home, fails);
    expect(refused).toHaveLength(fails.length);
    for (const [i, output] of refused.entries()) {
      expect({ command: fails[i], output }).toEqual({
        command: fails[i],
        output: expect.stringMatching(/not permitted|No such file/),
      });
      expect(output).not.toStartWith("exit code: 0");
      expect(output).not.toMatch(/fake-secret|another skill|not for|from the/);
    }
    expect(await exists(join(pdf, "scripts", "a.sh"))).toBe(true);
  },
  30_000,
);

test("the files of a skill are used only as they were when it was loaded", async () => {
  await writeOwn("pdf", {
    "SKILL.md": skillFile("PDF files"),
    "a.sh": "echo old",
  });
  await Bun.write(join(own, "pdf", "a.sh"), "echo new");
  const command = `sh ${join(own, "pdf", "a.sh")}`;
  expect(run(command)).rejects.toThrow("have changed since it was loaded");
  await skills.readOwn();
  expect(await run(command)).toContain("new");
});

test("a command uses a skill if it names its folder", async () => {
  await writeOwn("pdf", { "SKILL.md": skillFile("One"), "a.sh": "" });
  await writeOwn("pdf-tools", { "SKILL.md": skillFile("Two"), "a.sh": "" });
  await writeOwn("words", { "SKILL.md": skillFile("No other files") });
  const used = (command: string) =>
    skills.usedBy(command).map(({ name }) => name);
  expect(used(`sh ${own}/pdf/a.sh`)).toEqual(["pdf"]);
  expect(used(`cd ${own}/pdf && sh a.sh`)).toEqual(["pdf"]);
  expect(used(`sh '${own}/pdf-tools/a.sh'`)).toEqual(["pdf-tools"]);
  expect(used(`cat ${own}/words/SKILL.md; ls ${own}`)).toEqual([]);
  const tool = runCommandTool(skills);
  const reason = (command: string) => tool.approvalReason({ command });
  expect(await reason(`sh ${own}/pdf/a.sh`)).toContain(
    "files of the skill pdf",
  );
  expect(await reason("ls")).not.toContain("skill");
});

test("the agent is told where the scripts are", async () => {
  await writeOwn("pdf", {
    "SKILL.md": skillFile("PDF", "Run ${CLAUDE_SKILL_DIR}/a.sh"),
    "a.sh": "",
  });
  const text = skillText(skills.find("pdf")!);
  expect(text).toContain(`Run ${own}/pdf/a.sh`);
  expect(text).toContain(`full path in ${own}/pdf`);
  await writeOwn("words", { "SKILL.md": skillFile("No other files") });
  expect(skillText(skills.find("words")!)).not.toContain(own);
});

test("the Linux sandbox shows the folder of a skill without its secrets", () => {
  const none = { secrets: [], gitFolders: [], gitControl: [], settings: [] };
  const skill = {
    path: "/home/me/.raharness/skills/pdf",
    realPath: "/data/skills/pdf",
    secrets: ["/data/skills/pdf/.env"],
  };
  const args = bubblewrapArgs("/w", "/home/me", none, ["true"], false, [skill]);
  expect(args.join(" ")).toContain(
    `--tmpfs /home/me --ro-bind ${skill.realPath} ${skill.path} --ro-bind /dev/null ${skill.path}/.env --bind /w /w`,
  );
});

test("an added skill is updated after the user has seen what changes", async () => {
  await Bun.write(offered("pdf/SKILL.md"), skillFile("PDF", "Step one.\nEnd."));
  await Bun.write(offered("pdf/old.txt"), "old");
  await type(`/skills add ${offered("")}`, ["Yes"]);
  expect(await type("/skills update")).toBe("pdf is up to date.");

  await Bun.write(offered("pdf/SKILL.md"), skillFile("PDF", "Step two.\nEnd."));
  await rm(offered("pdf/old.txt"));
  await Bun.write(offered("pdf/new.sh"), "echo");
  shown = [];
  expect(await type("/skills update pdf", ["No"])).toBe("pdf was not updated.");
  expect(shown.join("\n")).toContain("-Step one.\n+Step two.\n End.");
  expect(shown.join("\n")).toContain("New files: new.sh");
  expect(shown.join("\n")).toContain("Files that are gone: old.txt");
  expect(skills.find("pdf")?.instructions).toContain("one");

  expect(await type("/skills update", ["Yes"])).toStartWith("Updated pdf.");
  expect(skills.find("pdf")?.instructions).toContain("two");
  expect(await type("/skills update")).toBe("pdf is up to date.");
  expect(await archivedNames(own)).toEqual(["pdf"]);
});

test("changes of the user are pointed out before an update", async () => {
  await Bun.write(offered("pdf/SKILL.md"), skillFile("PDF", "Theirs."));
  await type(`/skills add ${offered("")}`, ["Yes"]);
  await writeOwn("pdf", { "SKILL.md": skillFile("PDF", "Mine.") });
  expect(await type("/skills update")).toContain("nothing new. It was changed");
  await Bun.write(offered("pdf/SKILL.md"), skillFile("PDF", "Newer."));
  questions = [];
  await type("/skills update");
  expect(questions[0]).toContain("does not have those changes");
  expect(skills.find("pdf")?.instructions).toContain("Mine.");
});

test("skills from the same place are downloaded once, and problems are told", async () => {
  let version = "1";
  let downloads = 0;
  let isGone = false;
  const download = async (_: unknown, folder: string) => {
    downloads++;
    if (isGone) throw new Error("There is no repository.");
    for (const name of ["pdf", "docx"])
      await Bun.write(
        join(folder, "skills", name, "SKILL.md"),
        skillFile(name, `Version ${version}.`),
      );
  };
  await type("/skills add some-one/skills pdf docx", ["Yes", "Yes"], download);
  await writeOwn("mine", { "SKILL.md": skillFile("By hand") });
  version = "2";
  downloads = 0;
  expect(await type("/skills update", ["Yes", "Yes"], download)).toMatch(
    /^Updated \w+\..*\nUpdated \w+\./,
  );
  expect(downloads).toBe(1);
  expect(await type("/skills update mine nothing", [], download)).toMatch(
    /not known where mine came from.*\n.*no skill nothing/,
  );
  isGone = true;
  expect(await type("/skills update", [], download)).toContain(
    "no update. There is no repository.",
  );
  await type("/skills remove pdf", ["Yes"]);
  expect(records.get("pdf")).toBeUndefined();
});

/** The harness is used on that many more days. */
async function daysPass(count: number): Promise<string | undefined> {
  let note: string | undefined;
  for (let i = 0; i < count; i++) {
    day = new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);
    note = (await tidySkills(skills)) ?? note;
  }
  return note;
}

test("a learned skill that nobody uses is put away, and stays once brought back", async () => {
  await writeOwn("learned", { "SKILL.md": skillFile("Learned") });
  await writeOwn("mine", { "SKILL.md": skillFile("Mine") });
  records.learned(skills.find("learned")!);

  expect(await daysPass(MAX_IDLE_DAYS - 1)).toBeUndefined();
  // Several starts on one day count once.
  expect(await tidySkills(skills)).toBeUndefined();
  await useSkillTool(skills).run({ name: "learned" }, { timeoutMs: 1_000 });
  expect(await daysPass(MAX_IDLE_DAYS - 1)).toBeUndefined();
  skills.startedBy("/learned now");
  expect(await daysPass(MAX_IDLE_DAYS - 1)).toBeUndefined();

  expect(await daysPass(1)).toContain("learned. /skills restore");
  expect(skills.all.map(({ name }) => name)).toEqual(["mine"]);
  expect(await archivedNames(own)).toEqual(["learned"]);

  await type("/skills restore learned", ["Yes"]);
  expect(await daysPass(MAX_IDLE_DAYS * 2)).toBeUndefined();
  expect(skills.find("learned")).toBeDefined();
});

test("a learned skill that the user has changed is theirs", async () => {
  await writeOwn("learned", { "SKILL.md": skillFile("Learned") });
  records.learned(skills.find("learned")!);
  await writeOwn("learned", { "SKILL.md": skillFile("Mine now") });
  expect(await daysPass(MAX_IDLE_DAYS * 2)).toBeUndefined();
  expect(skills.find("learned")).toBeDefined();
});

test("time away from the harness does not count, and a broken file does no harm", async () => {
  await writeOwn("learned", { "SKILL.md": skillFile("Learned") });
  records.learned(skills.find("learned")!);
  day = "2031-01-01";
  expect(await tidySkills(skills)).toBeUndefined();
  await Bun.write(join(outside, "user", "records.json"), "{ not json");
  expect(await tidySkills(skills)).toBeUndefined();
  expect(skills.find("learned")).toBeDefined();
});
