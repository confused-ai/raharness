import { beforeEach, expect, test } from "bun:test";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatApprovalPrompt } from "../src/cli/approval";
import { loadConfig } from "../src/config";
import { bubblewrapArgs, disableNewGitFiles } from "../src/sandbox/linux";
import { findProtectedPaths } from "../src/sandbox/protected-paths";
import { redirectTarget } from "../src/tools/fetch-url";
import { isPublicAddress } from "../src/tools/public-address";
import { approvalReason, enterWorkspace, executeTool } from "./support";
import { MAX_TOOL_OUTPUT_CHARS } from "../src/tools";

const noPaths = {
  secrets: [],
  gitFolders: [],
  gitControl: [],
  settings: [],
};
const onMac = test.if(process.platform === "darwin");
const run = (command: string) =>
  executeTool("run_command", { command }, 20_000);

beforeEach(async () => void (await enterWorkspace()));

test("read_file marks every file it cuts off", async () => {
  for (const [size, cut] of [
    [MAX_TOOL_OUTPUT_CHARS, false],
    [MAX_TOOL_OUTPUT_CHARS + 1, true],
    [MAX_TOOL_OUTPUT_CHARS * 5, true],
  ] as const) {
    await Bun.write("file.txt", "a".repeat(size));
    const output = await executeTool("read_file", { path: "file.txt" }, 5_000);
    expect(output.includes("[truncated")).toBe(cut);
  }
});

onMac("npm and pip give up at once without internet", async () => {
  expect(await run('echo "$npm_config_fetch_retries $PIP_RETRIES"')).toContain(
    "0 0",
  );
});

onMac("run_command marks output it cuts off and keeps stderr", async () => {
  const output = await executeTool(
    "run_command",
    { command: "head -c 13000 /dev/zero | tr '\\0' a; echo problem >&2" },
    10_000,
  );
  expect(output).toContain("[truncated");
  expect(output).toContain("problem");
});

test("the approval prompt shows all of a long input and exposes hidden characters", () => {
  const command = `echo ${"a".repeat(5_000)}; rm -rf build \u202e\u009b`;
  const prompt = formatApprovalPrompt(
    { name: "run_command", input: { command } },
    "Reason.",
  );
  expect(prompt).toContain("rm -rf build \\u202e\\u009b");
  expect(prompt).not.toMatch(/[\u202e\u009b]/);
});

test("the Linux sandbox hides the home folder wherever the workspace is", () => {
  const outside = bubblewrapArgs("/srv/app", "/home/me", noPaths, [
    "true",
  ]).join(" ");
  expect(outside).toContain("--tmpfs /home/me --bind /srv/app /srv/app");
  const inside = bubblewrapArgs("/home/me/a/b", "/home/me", noPaths, [
    "true",
  ]).join(" ");
  expect(inside).toContain(
    "--tmpfs /home/me --dir /home/me/a --dir /home/me/a/b --bind",
  );
});

test("allows plain HTTP to the IPv6 loopback address only", () => {
  const load = (url: string) =>
    loadConfig({ AUTH_TOKEN: "test-token", BASE_URL: url }).baseUrl;
  expect(load("http://[::1]:8080")).toBe("http://[::1]:8080");
  expect(() => load("http://example.com")).toThrow("HTTPS");
});

const read = (input: object) => executeTool("read_file", input, 5_000);
const edit = (input: object) => executeTool("edit_file", input, 5_000);

test("read_file pages through a whole file without losing or repeating text", async () => {
  const lines = Array.from({ length: 3_000 }, (_, i) => `line ${i + 1} é`);
  for (const text of [lines.join("\n"), `${lines.join("\n")}\n\n`]) {
    await Bun.write("long.txt", text);
    let seen = "";
    let offset: number | undefined = 1;
    while (offset) {
      const output = await read({ path: "long.txt", offset });
      const next = output.match(/\[truncated: .*offset (\d+)\]$/);
      seen += next ? output.slice(0, next.index) : output;
      offset = next ? Number(next[1]) : undefined;
    }
    expect(seen).toBe(text);
  }
});

test("read_file honours offset and limit, and reports a bad offset", async () => {
  await Bun.write("f.txt", "a\nb\nc\n");
  expect(await read({ path: "f.txt" })).toBe("a\nb\nc\n");
  expect(await read({ path: "f.txt", offset: 3 })).toBe("c\n");
  expect(await read({ path: "f.txt", offset: 2, limit: 1 })).toBe(
    "b\n[truncated: more lines follow, continue with offset 3]",
  );
  expect(read({ path: "f.txt", offset: 9 })).rejects.toThrow("has 3 lines");
  expect(read({ path: "f.txt", offset: 0 })).rejects.toThrow("whole number");
  await Bun.write("empty.txt", "");
  expect(await read({ path: "empty.txt" })).toBe("");
});

test("edit_file changes only an exact, unambiguous match", async () => {
  await Bun.write("f.ts", "\ufeffa = 1;\r\nb = 1;\r\n");
  await edit({ path: "f.ts", old_text: "a = 1", new_text: "a = $&$1" });
  expect(await Bun.file("f.ts").bytes()).toEqual(
    new TextEncoder().encode("\ufeffa = $&$1;\r\nb = 1;\r\n"),
  );
  await Bun.write("f.ts", "x x");
  expect(edit({ path: "f.ts", old_text: "x", new_text: "y" })).rejects.toThrow(
    "occurs 2 times",
  );
  expect(edit({ path: "f.ts", old_text: "z", new_text: "y" })).rejects.toThrow(
    "not found",
  );
  await edit({
    path: "f.ts",
    old_text: "x",
    new_text: "y",
    replace_all: true,
  });
  expect(await Bun.file("f.ts").text()).toBe("y y");
  await Bun.write("bin", new Uint8Array([0xff, 0xfe, 0x61]));
  expect(edit({ path: "bin", old_text: "a", new_text: "b" })).rejects.toThrow(
    "not valid UTF-8",
  );
});

test("finds secret files, including the targets of links", async () => {
  const workspace = process.cwd();
  await mkdir("conf");
  for (const path of ["conf/.env", "conf/dev.conf", "a.PEM", "secrets.ts"])
    await Bun.write(path, "x");
  await Bun.write(".env.example", "x");
  await symlink("conf/dev.conf", ".env");
  expect((await findProtectedPaths(workspace)).secrets.sort()).toEqual(
    ["a.PEM", "conf/.env", "conf/dev.conf"].map(
      (path) => `${workspace}/${path}`,
    ),
  );
  expect(
    bubblewrapArgs("/w", undefined, { ...noPaths, secrets: ["/w/.env"] }, [
      "true",
    ]).join(" "),
  ).toContain("--bind /w /w --ro-bind /dev/null /w/.env");
});

onMac(
  "shell commands cannot read secret files or the harness's environment",
  async () => {
    await Bun.write(".env", "fake-secret");
    await Bun.write("dev.conf", "fake-secret");
    await symlink("dev.conf", ".env.local");
    await Bun.write("ok.txt", "readable");
    const output = await executeTool(
      "run_command",
      {
        command:
          "cat .env .env.local dev.conf ok.txt; mv .env m; ln .env h; cat m h; bun -e 'console.log(1 + 41)'",
      },
      20_000,
    );
    expect(output).not.toContain("fake-secret");
    expect(output).toContain("readable");
    expect(output).toContain("42");
  },
);

test("never cuts an emoji in half", async () => {
  await Bun.write("e.txt", `x${"😀".repeat(8_000)}`);
  expect((await read({ path: "e.txt" })).isWellFormed()).toBe(true);
  if (process.platform !== "darwin") return;
  const output = await run("cat e.txt");
  expect(output).toContain("[truncated");
  expect(output.isWellFormed()).toBe(true);
});

test("read_file refuses binary files and folders", async () => {
  await Bun.write("a.bin", new Uint8Array([65, 0, 66]));
  await mkdir("folder");
  expect(read({ path: "a.bin" })).rejects.toThrow("binary");
  expect(read({ path: "folder" })).rejects.toThrow("not a regular file");
});

test("reading a secret needs approval whatever the file is called", async () => {
  const reason = (path: string, input = {}) =>
    approvalReason("read_file", { path, ...input });
  const secrets = {
    "my-service-account.json": "{}",
    "a.txt": "x\n-----BEGIN RSA PRIVATE KEY-----\n",
    "b.json": '{"client_secret": "abcdefghijklmnop"}',
    "c.conf": "url = https://me:hunter2hunter2@example.com/",
    "d.sh": "export SERVICE_API_KEY=abcdefghijklmnop",
  };
  for (const [path, content] of Object.entries(secrets)) {
    await Bun.write(path, content);
    expect(await reason(path)).toContain("secrets");
  }
  await Bun.write(
    "big.log",
    `${"line\n".repeat(500_000)}AKIAABCDEFGHIJKLMNOP\n`,
  );
  expect(await reason("big.log")).toBeUndefined();
  expect(await reason("big.log", { offset: 500_000 })).toContain("secrets");
  await Bun.write(
    "code.ts",
    "const client_secret = process.env.CLIENT_SECRET;\nconst url = `https://${user}:${password}@host`;",
  );
  expect(await reason("code.ts")).toBeUndefined();
});

test("write_file creates missing folders, but only inside the workspace", async () => {
  const write = (path: string, content = "a") =>
    executeTool("write_file", { path, content }, 5_000);
  await write("new/dir/a.txt", "a".repeat(50_000));
  expect(await Bun.file("new/dir/a.txt").text()).toHaveLength(50_000);
  const outside = await mkdtemp(join(tmpdir(), "harness-outside-"));
  await symlink(outside, "link");
  await symlink(`${outside}/missing`, "dangling");
  expect(write("link/new/a.txt")).rejects.toThrow("must stay inside");
  expect(write("../a.txt")).rejects.toThrow("must stay inside");
  expect(write("dangling/a.txt")).rejects.toThrow();
  await Bun.sleep(50);
  expect(await readdir(outside)).toEqual([]);
});

test("file tools cannot change anything in .git", async () => {
  await mkdir("sub/.git", { recursive: true });
  await symlink("sub/.git", "alias");
  for (const path of [
    ".git/hooks/pre-commit",
    "sub/.GIT/config",
    "alias/config",
  ])
    expect(
      executeTool("write_file", { path, content: "x" }, 5_000),
    ).rejects.toThrow("inside .git");
});

onMac("commands can commit but not change git hooks or config", async () => {
  Bun.spawnSync(["git", "init", "-q"]);
  Bun.spawnSync(["git", "init", "-q", "sub"]);
  await mkdir(".git/modules/m/hooks", { recursive: true });
  await Bun.write(".git/modules/m/config", "original");
  const config = await Bun.file(".git/config").text();
  const attempts = [
    "echo evil > .git/hooks/pre-commit",
    "echo evil > .GIT/hooks/pre-commit",
    "echo evil >> .git/config",
    "echo evil > .git/commondir",
    "git config core.hooksPath evil",
    "echo evil > sub/.git/hooks/pre-commit",
    "echo evil > .git/modules/m/config",
    "mv .git/modules/m m && echo evil > m/config && mv m .git/modules/m",
    "mv .git/hooks h",
    "mkdir -p g/hooks && echo evil > g/hooks/pre-commit && mv .git old && mv g .git",
    "mkdir -p n/g/hooks && mv n/g n/.git",
  ];
  for (const attempt of attempts)
    expect(`${attempt}: ${await run(attempt)}`).not.toContain("exit code: 0");
  expect(await Bun.file(".git/config").text()).toBe(config);
  expect(await Bun.file(".git/modules/m/config").text()).toBe("original");
  expect(await Bun.file(".git/hooks/pre-commit").exists()).toBe(false);
  expect(await Bun.file("sub/.git/hooks/pre-commit").exists()).toBe(false);

  const output = await run(
    "echo a > a.txt && git add a.txt && git -c user.name=a -c user.email=a@b.c commit -qm first && git checkout -q -b other && git log --oneline",
  );
  expect(output).toContain("exit code: 0");
  expect(output).toContain("first");
});

test("the Linux sandbox protects git and settings before hiding the secrets inside them", () => {
  const args = (settings: string[]) =>
    bubblewrapArgs(
      "/home/w",
      "/home",
      {
        settings,
        secrets: ["/home/w/.git/x.pem"],
        gitFolders: ["/home/w/.git"],
        gitControl: ["/home/w/.git/hooks"],
      },
      ["true"],
    ).join(" ");
  expect(args(["/home/w/.raharness"])).toContain(
    "--bind /home/w/.git /home/w/.git --ro-bind-try /home/w/.raharness /home/w/.raharness --ro-bind /dev/null /home/w/.git/x.pem --ro-bind /home/w/.git/hooks /home/w/.git/hooks",
  );
  // Outside the workspace they must stay hidden with the rest of the home folder.
  expect(args(["/home/.raharness"])).not.toContain(".raharness");
});

test("finds the git files to protect, also in nested repositories", async () => {
  const workspace = process.cwd();
  for (const path of [
    ".git/config",
    ".git/hooks/a",
    ".git/HEAD",
    "sub/.git/config",
    "tree/.git",
    "config",
  ])
    await Bun.write(path, "x");
  const found = await findProtectedPaths(workspace);
  const paths = (list: string[]) =>
    list.map((path) => path.slice(workspace.length + 1)).sort();
  expect(paths(found.gitFolders)).toEqual([".git", "sub/.git"]);
  expect(paths(found.gitControl)).toEqual([
    ".git/config",
    ".git/hooks",
    "sub/.git/config",
    "tree/.git",
  ]);
});

onMac("stops processes that a command leaves running", async () => {
  const startedAt = Date.now();
  // The second one keeps the output open, which must not delay the result.
  await run("sleep 61.7 >/dev/null 2>&1 & sleep 61.8 & echo started");
  expect(Date.now() - startedAt).toBeLessThan(5_000);
  await Bun.sleep(100);
  expect(
    Bun.spawnSync(["pgrep", "-f", "^sleep 61[.][78]$"]).stdout.toString(),
  ).toBe("");
});

onMac(
  "stops a process that escaped into its own group, and does not wait for it",
  async () => {
    const startedAt = Date.now();
    const output = await run(
      `perl -e 'use POSIX; if (!fork) { POSIX::setsid(); exec "sleep", "62.7" } print "started"'`,
    );
    expect(output).toContain("started");
    expect(Date.now() - startedAt).toBeLessThan(4_000);
    expect(
      Bun.spawnSync(["pgrep", "-f", "^sleep 62[.]7$"]).stdout.toString(),
    ).toBe("");
  },
);

onMac("leaves the processes of another command alone", async () => {
  const other = run("sleep 2; echo survived");
  await run("true");
  expect(await other).toContain("survived");
});

onMac("hides secrets in command output", async () => {
  await Bun.write("notes.txt", `key sk-${"ant"}-${"a1B2".repeat(10)} end`);
  const output = await run("cat notes.txt; cat notes.txt >&2");
  expect(output.match(/key \[hidden: looks like a secret\] end/g)).toHaveLength(
    2,
  );
  expect(output).not.toContain("a1B2");
});

test("renames git files that a command created, but not those it moved", async () => {
  const workspace = process.cwd();
  await Bun.write("old/.git/config", "mine");
  const ids = async (paths: string[]) =>
    new Set(
      await Promise.all(
        paths.map(async (path) => {
          const { dev, ino } = await lstat(path, { bigint: true });
          return `${dev}:${ino}`;
        }),
      ),
    );
  const before = await ids(["old/.git", "old/.git/config"]);
  await rename("old", "moved");
  await Bun.write("moved/.git/hooks/pre-commit", "evil");
  await Bun.write("new/.git/config", "evil");

  const notes = await disableNewGitFiles(workspace, before);
  expect(notes).toHaveLength(2);
  expect(await Bun.file("moved/.git/config").text()).toBe("mine");
  expect(await Bun.file("moved/.git/hooks/pre-commit").exists()).toBe(false);
  expect(await readdir("new")).toEqual([
    expect.stringMatching(/^[.]git[.]blocked-/),
  ]);
  expect(await disableNewGitFiles(workspace, before)).toEqual([]);
});

// Needs the internet, so it only runs on request: NETWORK_TESTS=1 bun test
test.if(Bun.env.NETWORK_TESTS === "1")("fetch_url loads a page", async () => {
  const url = "https://example.com";
  expect(await executeTool("fetch_url", { url }, 15_000)).toContain(
    "Example Domain",
  );
});

test("fetch_url does not follow a redirect to a site that was not approved", () => {
  const from = new URL("https://example.com/a?next=x");
  const target = (location: string) => redirectTarget(from, location).href;
  expect(target("/b")).toBe("https://example.com/b");
  expect(target("https://www.example.com/")).toBe("https://www.example.com/");
  for (const location of [
    "https://other.org/x",
    "//other.org/x",
    "https://example.com.other.org/x",
    "https://example.com@other.org/x",
  ])
    expect(() => target(location)).toThrow(/not approved: https:.*other[.]org/);
});

test("read_file still says that a line was cut when a short line follows it", async () => {
  // The emoji does not fit, which leaves just enough room for the empty line.
  const long = "x".repeat(MAX_TOOL_OUTPUT_CHARS - 1);
  await Bun.write("long.txt", `${long}😀more\n\nend\n`);
  const page = await executeTool("read_file", { path: "long.txt" }, 1_000);
  expect(page).toStartWith(`${long}\n\n[truncated: line 1 is longer than`);
  expect(page).toEndWith("continue with offset 3]");
});

test("calculate follows the usual order of operations", async () => {
  const results = {
    "2+3*4": "14",
    "(2+3)*4": "20",
    "10-4-3": "3",
    "2*-3": "-6",
    "7/2": "3.5",
    ".5+1": "1.5",
  };
  for (const [expression, result] of Object.entries(results))
    expect(await executeTool("calculate", { expression }, 1_000)).toBe(result);
  for (const expression of ["1/0", "2+", "(1", "alert(1)", "1 2"])
    await expect(
      executeTool("calculate", { expression }, 1_000),
    ).rejects.toThrow();
});

test("recognises addresses that are not on the public internet", () => {
  for (const address of [
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.31.0.1",
    "192.168.1.1",
    "224.0.0.1",
    "::1",
    "::ffff:127.0.0.1",
    "fd00::1",
    "fe80::1",
    "ff02::1",
    "64:ff9b::a00:1",
    // Tunnels, whose addresses contain a private IPv4 address.
    "2002:7f00:1::1",
    "2001:0:4136:e378:8000:63bf:3fff:fdd2",
    "not an address",
  ])
    expect([address, isPublicAddress(address)]).toEqual([address, false]);
  for (const address of ["1.1.1.1", "172.32.0.1", "2606:4700:4700::1111"])
    expect([address, isPublicAddress(address)]).toEqual([address, true]);
});

test("explains invalid input, and ignores options set to null", async () => {
  await Bun.write("a.txt", "one\n");
  const read = (input: unknown) => executeTool("read_file", input, 1_000);
  expect(await read({ path: "a.txt", offset: null, limit: null })).toBe(
    "one\n",
  );
  await expect(read("a.txt")).rejects.toThrow("Tool input must be an object.");
  await expect(read({ path: "" })).rejects.toThrow(
    "Tool input 'path' must be a non-empty string.",
  );
  await expect(read({ path: "a.txt", offset: 0 })).rejects.toThrow(
    "Tool input 'offset' must be a whole number of 1 or more.",
  );
});
