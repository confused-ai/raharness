import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readdir, realpath, rm, stat } from "node:fs/promises";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approvalScope } from "../src/cli/approval";
import { alwaysAsks } from "../src/cli/judge";
import { addSiteKey, describeKeys } from "../src/cli/keys-command";
import { certificateFor } from "../src/gate/certificate";
import { CommandGate, type Upstream } from "../src/gate/command-gate";
import { hideKeys } from "../src/gate/hide-keys";
import {
  keysForSites,
  readSiteKeys,
  removeSiteKey,
  saveSiteKey,
} from "../src/gate/site-keys";
import { OutsideText } from "../src/permissions/outside";
import { parseRules, Rules } from "../src/permissions/rules";
import { spawnSandboxedCommand } from "../src/sandbox";
import { runCommand } from "../src/tools/run-command";
import type { ToolUseBlock } from "../src/types";

const onMac = test.skipIf(process.platform !== "darwin");
const inSandbox = test.skipIf(
  process.platform !== "darwin" && !Bun.which("bwrap"),
);

const KEYED = "api.example.com";
const PLAIN = "files.example.com";
const VALUE = "real-value-0123456789+/abc";
const KEY = { name: "EXAMPLE_TOKEN", value: VALUE, sites: [KEYED] };

const closing: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

async function temporaryFolder(): Promise<string> {
  const folder = await realpath(await mkdtemp(join(tmpdir(), "gate-test-")));
  closing.push(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

type Seen = { host?: string; url?: string; auth?: string; body: string };

/** Stands for the internet: it repeats what it is sent, also the headers. */
async function startSites(): Promise<{ seen: Seen[]; upstream: Upstream }> {
  const { cert, key, issuer } = certificateFor([KEYED, PLAIN]);
  const seen: Seen[] = [];
  const server: Server = createServer(
    { cert, key },
    async (incoming, answer) => {
      let body = "";
      for await (const chunk of incoming) body += chunk;
      const { host, authorization: auth } = incoming.headers;
      seen.push({ host, url: incoming.url, auth, body });
      answer.setHeader("x-repeated", auth ?? "");
      answer.end(`you sent ${auth} to ${incoming.url}`);
    },
  );
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  closing.push(() => {
    server.close();
    server.closeAllConnections();
  });
  return {
    seen,
    upstream: {
      addressesOf: async () => [{ address: "127.0.0.1", family: 4 }],
      port: (server.address() as AddressInfo).port,
      ca: issuer,
    },
  };
}

async function openGate(sites: string[], upstream?: Upstream) {
  const folder = await temporaryFolder();
  const keys = keysForSites(sites, [KEY]);
  const gate = await CommandGate.open({ sites, keys, folder, upstream });
  closing.push(() => gate.close());
  return { gate, folder };
}

/** Runs it in the real sandbox, with the way out of this gate. */
async function runThrough(
  { gate, folder }: Awaited<ReturnType<typeof openGate>>,
  command: string,
  localhost = false,
): Promise<string> {
  const { child, cleanUp } = await spawnSandboxedCommand(
    command,
    folder,
    { PATH: "/usr/bin:/bin", HOME: folder, ...gate.env },
    localhost,
    { gate },
  );
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  await child.exited;
  await cleanUp();
  return stdout + stderr;
}

const command = (input: Record<string, unknown>): ToolUseBlock => ({
  type: "tool_use",
  id: "1",
  name: "run_command",
  input,
});

inSandbox("a command reaches its sites and nothing else", async () => {
  const { seen, upstream } = await startSites();
  const open = await openGate([PLAIN], upstream);
  const other = await openGate([PLAIN], upstream);

  // The test's own certificate is not one that programs know, hence -k.
  expect(await runThrough(open, `curl -sSk https://${PLAIN}/a`)).toContain(
    "to /a",
  );
  expect(seen).toHaveLength(1);
  expect(open.gate.notes()).toEqual([]);

  const blocked = [
    `curl -sSk https://${KEYED}/`,
    `curl -sSk https://${PLAIN}:8443/`,
    // Around the gate, to the same server and through the gate of another command.
    `curl -sSk --noproxy '*' https://127.0.0.1:${upstream.port}/`,
    `curl -sSk -x http://127.0.0.1:${other.gate.port} https://${PLAIN}/`,
  ];
  for (const each of blocked)
    expect(await runThrough(open, each)).toMatch(/curl: \(\d+\)/);
  expect(seen).toHaveLength(1);
  expect(open.gate.notes()).toEqual([
    expect.stringContaining(`${KEYED}, ${PLAIN} on another port.`),
  ]);
  expect(other.gate.notes()).toEqual([]);
});

inSandbox("a command with sites runs like any other", async () => {
  const open = await openGate([PLAIN]);
  // Bun would run this at the start, and on Linux a Bun starts the command.
  await Bun.write(join(open.folder, "bunfig.toml"), 'preload = ["./own.ts"]');
  await Bun.write(join(open.folder, "own.ts"), 'console.log("ran it")');
  const { child, cleanUp } = await spawnSandboxedCommand(
    "pwd; exit 7",
    open.folder,
    { PATH: "/usr/bin:/bin", HOME: open.folder, ...open.gate.env },
    false,
    { gate: open.gate },
  );
  expect(await new Response(child.stdout).text()).toBe(`${open.folder}\n`);
  expect(await new Response(child.stderr).text()).toBe("");
  expect(await child.exited).toBe(7);
  await cleanUp();
});

onMac("access to this computer does not open the gate of others", async () => {
  const { seen, upstream } = await startSites();
  const { gate, folder } = await openGate([PLAIN], upstream);
  const { child, cleanUp } = await spawnSandboxedCommand(
    `curl -sSk -x http://127.0.0.1:${gate.port} https://${PLAIN}/`,
    folder,
    { PATH: "/usr/bin:/bin", HOME: folder },
    true,
  );
  // It can reach the port, but does not know the password.
  expect(await new Response(child.stderr).text()).toContain("407");
  expect(await child.exited).not.toBe(0);
  await cleanUp();
  expect(seen).toEqual([]);
});

inSandbox("a key reaches its site, and the command never sees it", async () => {
  const { seen, upstream } = await startSites();
  const open = await openGate([KEYED, PLAIN], upstream);
  const standIn = open.gate.env.EXAMPLE_TOKEN;
  expect(standIn).toHaveLength(VALUE.length);
  expect(JSON.stringify(open.gate.env)).not.toContain(VALUE);

  const output = await runThrough(
    open,
    [
      "env",
      // Without -k: the command has to trust the gate by itself.
      `curl -sSi -H "Authorization: Bearer $EXAMPLE_TOKEN" -d "$EXAMPLE_TOKEN" https://${KEYED}/one`,
      `curl -sS -u "me:$EXAMPLE_TOKEN" "https://${KEYED}/two?key=$EXAMPLE_TOKEN"`,
      `curl -sSk -H "Authorization: Bearer $EXAMPLE_TOKEN" https://${PLAIN}/three`,
    ].join("; "),
  );
  expect(seen.map(({ host, auth }) => [host, auth])).toEqual([
    [KEYED, `Bearer ${VALUE}`],
    [KEYED, `Basic ${Buffer.from(`me:${VALUE}`).toString("base64")}`],
    [PLAIN, `Bearer ${standIn}`],
  ]);
  expect(seen[1].url).toBe(`/two?key=${VALUE}`);
  // Only where keys belong: a body could be stored and read by others.
  expect(seen[0].body).toBe(standIn);
  // The site repeats the key, in a header and in its text.
  expect(output).toContain(`you sent Bearer ${standIn} to /one`);
  expect(output).not.toContain(VALUE);
});

inSandbox("a site cannot be named to get the key of another", async () => {
  const { seen, upstream } = await startSites();
  const open = await openGate([KEYED, PLAIN], upstream);
  const output = await runThrough(
    open,
    `curl -sSi -H "Host: ${PLAIN}" -H "Authorization: $EXAMPLE_TOKEN" https://${KEYED}/`,
  );
  expect(output).toContain("421");
  expect(seen).toEqual([]);
});

test("nothing is left of a gate", async () => {
  const { upstream } = await startSites();
  const { gate, folder } = await openGate([KEYED], upstream);
  expect(await readdir(folder)).toHaveLength(1);
  await gate.close();
  expect(await readdir(folder)).toEqual([]);
  expect(
    fetch(`http://127.0.0.1:${gate.port}/`).then(() => "open"),
  ).rejects.toThrow();
});

test("a key is found where an answer was cut, and other text is not held back", async () => {
  const swap = { value: VALUE, standIn: "x".repeat(VALUE.length) };
  const hider = hideKeys([swap]);
  const parts: string[] = [];
  hider.on("data", (chunk: Buffer) => parts.push(chunk.toString()));
  const ended = new Promise((resolve) => hider.on("end", resolve));
  hider.write("first é");
  await Bun.sleep(1);
  expect(parts.join("")).toBe("first é");
  hider.write(`a ${VALUE.slice(0, 9)}`);
  hider.write(`${VALUE.slice(9)} b real-va`);
  hider.end();
  await ended;
  expect(parts.join("")).toBe(`first éa ${swap.standIn} b real-va`);
});

test("keys are kept for the user only, and wrong ones are refused", async () => {
  const file = join(await temporaryFolder(), "keys.json");
  const said: string[] = [];
  const questions = {
    say: (text: string) => void said.push(text),
    ask: async (_question: string, options?: { hidden?: boolean }) => {
      expect(options?.hidden).toBe(true);
      return ` ${VALUE}\n`;
    },
  };
  await addSiteKey([KEY.name, "API.example.com"], questions, file);
  expect(readSiteKeys(file)).toEqual([KEY]);
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  const shown = describeKeys({}, {}, file, readSiteKeys(file));
  expect(shown).toContain(`only for ${KEYED}`);
  expect(shown + said).not.toContain(VALUE);

  for (const args of [
    ["PATH", KEYED],
    ["EXAMPLE_TOKEN"],
    ["EXAMPLE_TOKEN", "https://example.com"],
    ["EXAMPLE_TOKEN", "*.example.com"],
    ["EXAMPLE_TOKEN", "127.0.0.1"],
  ])
    expect(addSiteKey(args, questions, file)).rejects.toThrow();
  expect(() => saveSiteKey({ ...KEY, value: "short" }, file)).toThrow(
    "16 characters",
  );
  expect(removeSiteKey(KEY.name, file)).toBe(true);
  expect(removeSiteKey(KEY.name, file)).toBe(false);
  expect(readSiteKeys(file)).toEqual([]);
});

test("the user decides about sites, whatever else is allowed", async () => {
  const offline = command({ command: "npm test" });
  const online = command({ command: "npm test", sites: ["a.example.com"] });
  expect([alwaysAsks(offline), alwaysAsks(online)]).toEqual([false, true]);
  // A yes to one is not a yes to the other.
  expect(approvalScope(offline)?.key).toBe('run_command ["npm test",false]');
  expect(approvalScope(online)?.key).not.toBe(approvalScope(offline)?.key);

  const outside = new OutsideText();
  outside.add(offline);
  expect(outside.isThere).toBe(false);
  outside.add(online);
  expect(outside.isThere).toBe(true);
  expect(outside.couldSteer(offline)).toBe(false);
  expect(outside.couldSteer(online)).toBe(true);
});

test("a rule has to name the sites that it allows", async () => {
  const npm = (sites?: string[]) => command({ command: "npm ci", sites });
  const isAllowed = async (rule: object, call: ToolUseBlock) => {
    const set = parseRules("test", JSON.stringify({ allow: [rule] }));
    return Boolean(await new Rules([set]).find("allow", call));
  };
  const starts = { tool: "run_command", starts: ["npm", "ci"] };
  const site = "registry.npmjs.org";
  expect(await isAllowed(starts, npm())).toBe(true);
  expect(await isAllowed(starts, npm([site]))).toBe(false);
  expect(await isAllowed({ ...starts, site }, npm([site]))).toBe(true);
  expect(await isAllowed({ ...starts, site }, npm())).toBe(false);
  expect(await isAllowed({ ...starts, site }, npm([site, KEYED]))).toBe(false);
  // Meant for reading pages.
  expect(await isAllowed({ tool: "*", site }, npm([site]))).toBe(false);

  const deny = parseRules(
    "test",
    JSON.stringify({ deny: [{ tool: "*", site: "example.com" }] }),
  );
  const denied = (call: ToolUseBlock) => new Rules([deny]).find("deny", call);
  expect(await denied(npm([site, KEYED]))).toBeDefined();
  expect(await denied(npm([site]))).toBeUndefined();
  expect(await denied(npm())).toBeUndefined();
});

inSandbox(
  "the tool says what was blocked, and asks with the sites",
  async () => {
    const input = {
      command: `curl -sS https://${KEYED}/`,
      sites: ["registry.example.com"],
    };
    expect(await runCommand.approvalReason(input)).toStartWith(
      "Can reach these sites and send them any file that it can read: registry.example.com.",
    );
    const output = await runCommand.run(input, { timeoutMs: 20_000 });
    expect(output).toContain(`not in sites: ${KEYED}.`);
    for (const sites of [["localhost"], ["10.0.0.1"], ["*.example.com"]])
      expect(runCommand.approvalReason({ ...input, sites })).rejects.toThrow(
        "full name of a site",
      );
  },
);
