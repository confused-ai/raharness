/**
 * Tests a build as users get it: `bun run test:installed`. It installs the archive
 * in RAHARNESS_ARCHIVE with the real installer, then uses the installed program.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { version } from "../package.json";
import { SCHEDULED } from "../src/installed";
import { findProgram } from "../src/outside-programs";
import { Schedules } from "../src/schedule/schedules";
import { answer, call, lastMessage, startModel } from "./support";

setDefaultTimeout(60_000);

const archive = Bun.env.RAHARNESS_ARCHIVE && resolve(Bun.env.RAHARNESS_ARCHIVE);
const installedTest = test.skipIf(!archive);
const isWindows = process.platform === "win32";
const scripts = join(import.meta.dir, "..", "scripts");

let base: string;
let program: string;

/** What programs need from the system, without the settings of the user. */
const systemEnv = (home: string): Record<string, string> => ({
  ...Object.fromEntries(
    [
      ...[
        "PATH",
        "Path",
        "PATHEXT",
        "TEMP",
        "TMP",
        "SystemRoot",
        "SystemDrive",
      ],
      ...["windir", "ComSpec", "ProgramFiles", "ProgramData", "LOCALAPPDATA"],
      // For release-mac.sh, which tests the program for Intel on an Apple chip.
      "ROSETTA_ADVERTISE_AVX",
    ]
      .filter((name) => Bun.env[name])
      .map((name) => [name, Bun.env[name]!]),
  ),
  HOME: home,
  USERPROFILE: home,
});

/** Approves whatever the program asks, once the question is there. */
async function run(
  command: string[],
  env: Record<string, string>,
  { cwd = base, input = "", isAll = false } = {},
) {
  const child = Bun.spawn(command, {
    cwd,
    env,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const send = (text: string) => {
    child.stdin.write(text);
    child.stdin.flush();
  };
  send(input);
  if (isAll) child.stdin.end();
  const read = async () => {
    let text = "";
    let answered = 0;
    for await (const chunk of child.stdout.pipeThrough(
      new TextDecoderStream(),
    )) {
      text += chunk;
      for (; text.split("[y/N]").length - 1 > answered; answered++) send("y\n");
    }
    return text;
  };
  const [output, problems, exitCode] = await Promise.all([
    read(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { output, problems, exitCode };
}

/** Runs the installer against a local server in place of the releases. */
async function install(sum?: string) {
  const bytes = await Bun.file(archive!).bytes();
  const name = basename(archive!);
  const hash = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  using server = Bun.serve({
    port: 0,
    fetch: ({ url }) => {
      const { pathname } = new URL(url);
      if (pathname === `/${name}`) return new Response(bytes);
      if (pathname === "/SHA256SUMS")
        return new Response(`${sum ?? hash}  ${name}\n`);
      return new Response("not found", { status: 404 });
    },
  });
  return await run(
    isWindows
      ? [
          "powershell",
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          join(scripts, "install.ps1"),
        ]
      : ["sh", join(scripts, "install.sh")],
    {
      ...systemEnv(base),
      RAHARNESS_DOWNLOADS: `http://localhost:${server.port}`,
      RAHARNESS_HOME: join(base, "app"),
      RAHARNESS_BIN: join(base, "bin"),
      RAHARNESS_NO_PATH: "1",
      // Bun itself may run as an x64 program on Windows for ARM.
      PROCESSOR_ARCHITECTURE: name.includes("arm64") ? "ARM64" : "AMD64",
    },
  );
}

beforeAll(async () => {
  if (!archive) return;
  base = await realpath(await mkdtemp(join(tmpdir(), "harness-installed-")));
  program = isWindows
    ? join(base, "app", "raharness.exe")
    : join(base, "bin", "raharness");
  const { problems, exitCode } = await install();
  if (exitCode !== 0) throw new Error(problems);
});

afterAll(async () => {
  if (archive) await rm(base, { recursive: true, force: true });
});

installedTest(
  "installs again over the old version, and leaves nothing else",
  async () => {
    const { output, exitCode } = await install();
    expect(exitCode).toBe(0);
    expect(output).toContain(`Installed raharness ${version}`);
    expect(
      (await readdir(base)).filter((name) => name.includes(".new.")),
    ).toEqual([]);
  },
);

test.skipIf(!archive || process.platform !== "darwin")(
  "adds an app with the icon, and leaves an app of somebody else alone",
  async () => {
    const app = join(base, "Applications", "Raharness.app");
    const resources = join(app, "Contents", "Resources");
    expect((await Bun.file(join(resources, "program")).text()).trim()).toBe(
      program,
    );
    expect(
      (await stat(join(resources, "raharness.icns"))).size,
    ).toBeGreaterThan(0);
    const { exitCode } = await run(
      ["codesign", "--verify", "--strict", app],
      systemEnv(base),
    );
    expect(exitCode).toBe(0);

    await rm(app, { recursive: true });
    await Bun.write(join(app, "mine.txt"), "mine");
    expect((await install()).output).toContain("was left as it is");
    expect(await readdir(app)).toEqual(["mine.txt"]);
  },
);

installedTest("does not install a download with a wrong checksum", async () => {
  const { problems, output, exitCode } = await install("0".repeat(64));
  expect(exitCode).not.toBe(0);
  expect(problems + output).toContain("checksum");
  expect((await run([program, "--version"], systemEnv(base))).exitCode).toBe(0);
});

installedTest("shows its version and help without any settings", async () => {
  const env = systemEnv(base);
  expect((await run([program, "--version"], env)).output.trim()).toBe(version);
  expect((await run([program, "--help"], env)).output).toContain("--resume");
});

installedTest(
  "searches, makes and reads documents, and finds its skills",
  async () => {
    const workspace = join(base, "work");
    await mkdir(workspace);
    await Bun.write(join(workspace, "notes.txt"), "a walrus\n");
    using model = startModel([
      call("search_files", { pattern: "walrus" }),
      call("create_document", {
        path: "a.pdf",
        content: "# Title\n\nHello pdf",
      }),
      call("read_file", { path: "a.pdf" }),
      call("create_document", {
        path: "a.docx",
        content: "# Title\n\nHello docx",
      }),
      call("read_file", { path: "a.docx" }),
      answer("All done"),
    ]);
    const { output, problems, exitCode } = await run(
      [program, "--plain"],
      {
        ...systemEnv(base),
        AUTH_TOKEN: "test-token",
        BASE_URL: model.url,
      },
      { cwd: workspace, input: "/skills\ngo\n/exit\n" },
    );
    expect(problems).toBe("");
    expect(exitCode).toBe(0);
    expect(output).toContain("security-review");
    expect(output).toContain("All done");
    const results = model.requests
      .slice(1, 6)
      .map((request) => JSON.stringify(lastMessage(request)));
    expect(results[0]).toContain("notes.txt:1: a walrus");
    expect(results[1]).not.toContain('is_error\\":true');
    expect(results[2]).toContain("Hello pdf");
    expect(results[4]).toContain("Hello docx");
  },
);

installedTest(
  "takes settings from the user's folder, never from the project",
  async () => {
    const home = join(base, "home");
    const project = join(base, "project");
    using own = startModel(() => answer("From my own model"));
    using other = startModel(() => answer("From the project"));
    await Bun.write(
      join(home, ".raharness", ".env"),
      `AUTH_TOKEN=mine\nBASE_URL=${own.url}\n`,
    );
    await Bun.write(join(project, ".env"), `BASE_URL=${other.url}\n`);
    const { output } = await run([program, "--plain"], systemEnv(home), {
      cwd: project,
      input: "hi\n/exit\n",
    });
    expect(output).toContain("From my own model");
    expect(other.requests).toEqual([]);
  },
);

// On Linux the program itself opens the way to the gate, inside the sandbox.
test.skipIf(!archive || isWindows)(
  "a command reaches the gate for its sites, and nothing else",
  async () => {
    const workspace = join(base, "sites");
    await mkdir(workspace);
    using model = startModel([
      call("run_command", {
        command: "pwd; curl -sS https://other.example.com/",
        sites: ["site.example.com"],
      }),
      answer("Tried it"),
    ]);
    await run(
      [program, "--plain"],
      { ...systemEnv(base), AUTH_TOKEN: "test-token", BASE_URL: model.url },
      { cwd: workspace, input: "go\n/exit\n" },
    );
    const result = JSON.stringify(lastMessage(model.requests[1]));
    expect(result).toContain(workspace);
    expect(result).toContain("not in sites: other.example.com.");
  },
);

installedTest("does one task and prints only the answer", async () => {
  const workspace = join(base, "one-shot");
  await mkdir(workspace);
  await Bun.write(join(workspace, "a.ts"), "export class Walrus {}\n");
  using model = startModel([call("code_map", {}), answer("Just this")]);
  const { output, exitCode } = await run(
    [program, "run", "what is here?"],
    { ...systemEnv(base), AUTH_TOKEN: "test-token", BASE_URL: model.url },
    { cwd: workspace, input: "piped words", isAll: true },
  );
  expect(lastMessage(model.requests[0])).toContain("piped words");
  expect(JSON.stringify(lastMessage(model.requests[1]))).toContain(
    "1: export class Walrus",
  );
  expect(output).toBe("Just this\n");
  expect(exitCode).toBe(0);
});

installedTest("loads plugins that are written in TypeScript", async () => {
  const home = join(base, "plugin-home");
  const folder = join(home, ".raharness");
  using model = startModel(() => answer("Hello"));
  await Bun.write(
    join(folder, "plugins/mine/plugin.json"),
    JSON.stringify({
      apiVersion: 1,
      version: "1",
      description: "d",
      main: "main.ts",
    }),
  );
  await Bun.write(
    join(folder, "plugins/mine/main.ts"),
    `const text: string = "loaded";
     export default ({ on }: any) => on("turnStart", () => Bun.write("plugin.txt", text));`,
  );
  await Bun.write(
    join(folder, "raharness-plugins.json"),
    JSON.stringify({ plugins: { mine: { required: true } } }),
  );
  await run(
    [program, "--plain"],
    { ...systemEnv(home), AUTH_TOKEN: "test-token", BASE_URL: model.url },
    { cwd: home, input: "hi\n/exit\n" },
  );
  expect(await Bun.file(join(home, "plugin.txt")).text()).toBe("loaded");
});

installedTest.skipIf(isWindows)(
  "adds the user's own key, and keeps it from others",
  async () => {
    const home = await mkdtemp(join(base, "new-user-"));
    using model = startModel([answer("OK")]);
    let output = "";
    const child = Bun.spawn([program, "setup", "anthropic"], {
      cwd: home,
      env: { ...systemEnv(home), ANTHROPIC_BASE_URL: model.url },
      terminal: {
        cols: 120,
        rows: 40,
        data: (_terminal, data) => void (output += Buffer.from(data)),
      },
    });
    const reply = async (question: string, text: string) => {
      const end = Date.now() + 20_000;
      while (!output.includes(question)) {
        if (Date.now() > end) throw new Error(`No "${question}" in ${output}`);
        await Bun.sleep(20);
      }
      child.terminal!.write(`${text}\r`);
    };
    await reply("Key (not shown): ", "sk-test-0123456789abcdef");
    await reply("Name of the model: ", "claude-test");
    expect(await child.exited).toBe(0);
    expect(output).not.toContain("sk-test");
    const file = join(home, ".raharness", ".env");
    expect((await stat(file)).mode & 0o777).toBe(0o600);

    const keys = await run([program, "keys"], systemEnv(home));
    expect(keys.output).toContain("••••cdef");
    expect(keys.output).toContain("(in use)");
  },
);

test.skipIf(!archive || isWindows)(
  "does a scheduled task when the system starts it",
  async () => {
    const home = join(base, "scheduled");
    // Not in the folder of the task: programs in there are never used.
    const programs = join(base, "programs");
    // Stand-ins, so that no real notification is shown.
    for (const name of ["osascript", "notify-send", "launchctl", "systemctl"]) {
      await Bun.write(join(programs, name), "#!/bin/sh\n");
      await chmod(join(programs, name), 0o755);
    }
    const PATH = `${programs}:${Bun.env.PATH}`;
    expect(findProgram("osascript", home, PATH)).toBe(
      join(programs, "osascript"),
    );
    using model = startModel([answer("Three things happened.")]);
    await Bun.write(
      join(home, ".raharness", ".env"),
      `AUTH_TOKEN=mine\nBASE_URL=${model.url}\n`,
    );
    const schedules = new Schedules(join(home, ".raharness", "schedules"));
    schedules.save({
      name: "news",
      when: { kind: "hours", every: 1 },
      task: "sum up the news",
      folder: home,
      created: Date.now() - 24 * 60 * 60_000,
      allowed: [],
    });
    // Also a stand-in: the app shows the notifications if it is there.
    const applet = join(
      home,
      "Applications/Raharness.app/Contents/MacOS/applet",
    );
    const shown = join(home, "shown.txt");
    await Bun.write(
      applet,
      `#!/bin/sh\necho "$RAHARNESS_TITLE|$RAHARNESS_NOTE" > '${shown}'\n`,
    );
    await chmod(applet, 0o755);
    await run([program, SCHEDULED, "news"], { HOME: home, PATH });
    if (process.platform === "darwin")
      expect(await Bun.file(shown).text()).toBe(
        "Raharness: news|Three things happened.\n",
      );
    expect(schedules.lastRun("news")).toMatchObject({
      ok: true,
      said: "Three things happened.",
    });
  },
);
