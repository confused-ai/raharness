import { beforeEach, expect, test } from "bun:test";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { changeMcp, isMcpChange, mcpCommand } from "../src/cli/mcp-command";
import { McpServers } from "../src/mcp/servers";
import { parseMcpSettings } from "../src/mcp/settings";
import { signIn } from "../src/mcp/sign-in";
import { SignIns } from "../src/mcp/sign-ins";
import { ToolLists } from "../src/mcp/tool-lists";
import { isSecretFileName } from "../src/secrets";
import { Toolbox } from "../src/tools";
import { startSignInServer } from "./sign-in-server";
import { enterWorkspace } from "./support";

let workspace: string;
const file = (name: string): string => join(workspace, name);

beforeEach(async () => {
  workspace = await enterWorkspace();
});

async function openServers(servers?: object): Promise<McpServers> {
  if (servers)
    await Bun.write(
      file("raharness-mcp.json"),
      JSON.stringify({ mcpServers: servers }),
    );
  const opened = new McpServers({
    file: file("raharness-mcp.json"),
    folder: workspace,
    lists: new ToolLists(file("tools.json")),
    signIns: new SignIns(file("raharness-sign-ins.json")),
  });
  await opened.open([], () => undefined);
  return opened;
}

/** Follows the address like a browser in which the user agrees. */
const agree = (address: string): void => void fetch(address);

function run(
  servers: McpServers,
  input: string,
  { browser = agree, choice = 0, signal = new AbortController().signal } = {},
) {
  const notes: string[] = [];
  const view = {
    note: (text: string) => void notes.push(text),
    choose: async () => ({ choice, text: "" }),
  };
  const said = changeMcp(input, {
    servers,
    view,
    signal,
    openBrowser: browser,
  });
  return { said, notes };
}

const echo = (servers: McpServers): Promise<string> =>
  new Toolbox(servers.tools).execute(
    "web__echo",
    { text: "hi" },
    { timeoutMs: 5_000 },
  );

test("a server that needs a sign-in says so, without registering or opening anything", async () => {
  using service = startSignInServer();
  const servers = await openServers({ web: { url: service.url } });
  expect(servers.needSignIn).toEqual(["web"]);
  expect(servers.problems).toEqual([
    "MCP server 'web' is not available: sign in first, with /mcp login web",
  ]);
  expect(service.log).toEqual([]);
  expect(mcpCommand("/mcp", servers)).toContain("/mcp login web");
});

test("after signing in, the tools work at once and at the next start", async () => {
  using service = startSignInServer();
  const servers = await openServers({ web: { url: service.url } });
  const { said, notes } = run(servers, "/mcp login");
  expect(await said).toBe("Signed in. web is connected, with 4 tools.");
  expect(notes[0]).toContain(`${service.origin}/authorize?`);
  expect(await echo(servers)).toBe("echo: hi");
  expect(servers.needSignIn).toEqual([]);
  await servers.close();

  const { mode } = await stat(file("raharness-sign-ins.json"));
  expect(mode & 0o777).toBe(0o600);
  expect(isSecretFileName("raharness-sign-ins.json")).toBe(true);

  const next = await openServers();
  expect(await echo(next)).toBe("echo: hi");
  expect(service.log).toEqual([
    "register",
    "authorize registered",
    "authorization_code",
  ]);
  await next.close();
});

test("an old sign-in is renewed by itself, also when two sessions do it", async () => {
  using service = startSignInServer();
  const first = await openServers({ web: { url: service.url } });
  await run(first, "/mcp login web").said;
  const second = await openServers();
  expect(await echo(second)).toBe("echo: hi");
  service.expire();
  expect(await Promise.all([echo(first), echo(first)])).toEqual([
    "echo: hi",
    "echo: hi",
  ]);
  expect(await echo(second)).toBe("echo: hi");
  expect(service.log.filter((each) => each === "refresh_token")).toHaveLength(
    1,
  );

  service.revoke();
  await expect(echo(first)).rejects.toThrow("/mcp login web");
  // Nothing was started without the user.
  expect(service.log.filter((each) => each === "register")).toHaveLength(1);
  await first.close();
  await second.close();
});

test("signing out takes the tools away", async () => {
  using service = startSignInServer();
  const servers = await openServers({ web: { url: service.url } });
  await run(servers, "/mcp login web").said;
  expect(await run(servers, "/mcp logout web").said).toContain("Signed out");
  expect(servers.tools).toEqual([]);
  expect(await Bun.file(file("raharness-sign-ins.json")).json()).toEqual({});
  expect(await run(servers, "/mcp logout web").said).toContain("not signed in");
});

test("a forged answer is ignored, and a refusal ends the sign-in", async () => {
  using service = startSignInServer();
  const [server] = Object.values(
    parseMcpSettings(
      JSON.stringify({ mcpServers: { a: { url: service.url } } }),
    ),
  );
  if (!("url" in server)) throw new Error("not remote");
  const callbackOf = (address: string): URL =>
    new URL(new URL(address).searchParams.get("redirect_uri")!);
  const { signal } = new AbortController();

  let status = 0;
  const signedIn = await signIn(
    server,
    async (address) => {
      const forged = callbackOf(address);
      forged.search = "?code=stolen&state=guessed";
      ({ status } = await fetch(forged));
      agree(address);
    },
    signal,
  );
  expect(status).toBe(400);
  expect(signedIn.tokens?.access_token).toBe("access-1");

  const refused = signIn(
    server,
    (address) => {
      const back = callbackOf(address);
      const state = new URL(address).searchParams.get("state")!;
      back.search = `?error=access_denied&state=${state}`;
      void fetch(back);
    },
    signal,
  );
  await expect(refused).rejects.toThrow("access_denied");
  await expect(signIn(server, () => undefined, signal, 50)).rejects.toThrow(
    "Signing in did not finish",
  );
});

test("a sign-in can be stopped, and the earlier one stays", async () => {
  using service = startSignInServer();
  const servers = await openServers({ web: { url: service.url } });
  await run(servers, "/mcp login web").said;
  const stop = new AbortController();
  const { said } = run(servers, "/mcp login web", {
    browser: () => stop.abort(),
    signal: stop.signal,
  });
  expect(await said).toBe("Stopped.");
  expect(await echo(servers)).toBe("echo: hi");
  await servers.close();
});

test("a server is added by its address, and signed in to on the way", async () => {
  using service = startSignInServer();
  await Bun.write(
    file("raharness-mcp.json"),
    '{"note": "mine", "mcpServers": {"other": {"command": "no-such-program"}}}',
  );
  const servers = await openServers();
  expect(await run(servers, `/mcp add web ${service.url}`).said).toBe(
    "Added web. Signed in. web is connected, with 4 tools.",
  );
  expect(await echo(servers)).toBe("echo: hi");
  expect(await Bun.file(file("raharness-mcp.json")).json()).toEqual({
    note: "mine",
    mcpServers: {
      other: { command: "no-such-program" },
      web: { url: service.url },
    },
  });
  expect(await run(servers, `/mcp add web ${service.url}`).said).toContain(
    "already a server",
  );
  expect(
    await run(servers, "/mcp add a__b https://example.com").said,
  ).toContain("letters, digits or -");
  expect(await run(servers, "/mcp add web").said).toContain("for example");

  expect(await run(servers, "/mcp remove web", { choice: 1 }).said).toBe(
    "Nothing was removed.",
  );
  expect(await run(servers, "/mcp remove web").said).toBe("Removed web.");
  expect(servers.tools).toEqual([]);
  expect(await Bun.file(file("raharness-sign-ins.json")).json()).toEqual({});
  expect(await run(servers, "/mcp login web").said).toContain(
    "There is no server 'web'",
  );
});

test("a program that the user registered is used, with its secret", async () => {
  using service = startSignInServer({ registers: false });
  Bun.env.SIGN_IN_SECRET = "from-the-environment";
  try {
    const own = {
      clientId: "mine",
      clientSecret: "${SIGN_IN_SECRET}",
      issuer: service.origin,
    };
    const servers = await openServers({
      web: { url: service.url, oauth: own },
      plain: { url: service.url },
      other: {
        url: service.url,
        oauth: { ...own, issuer: "https://a.example" },
      },
    });
    expect(await run(servers, "/mcp login web").said).toContain("Signed in");
    expect(await run(servers, "/mcp login plain").said).toContain(
      "does not support dynamic client registration",
    );
    // The secret only goes to whom it belongs to.
    expect(await run(servers, "/mcp login other").said).toContain("issuer");
    expect(service.log).toEqual([
      "authorize mine",
      "authorization_code from-the-environment",
    ]);
    const saved = await Bun.file(file("raharness-sign-ins.json")).text();
    expect(saved).not.toContain("from-the-environment");
    await servers.close();
  } finally {
    delete Bun.env.SIGN_IN_SECRET;
  }
});

test("only what waits for someone is a change", () => {
  expect(isMcpChange("/mcp login a")).toBe(true);
  expect(isMcpChange("/MCP add a https://a.example")).toBe(true);
  expect(isMcpChange("/mcp")).toBe(false);
  expect(isMcpChange("/mcp refresh")).toBe(false);
  expect(isMcpChange("/mcp loginx")).toBe(false);
});
