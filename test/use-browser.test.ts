import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { Browser } from "../src/browser/browser";
import { findChrome } from "../src/browser/find-chrome";
import { Gate } from "../src/browser/gate";
import { parseKey } from "../src/browser/keys";
import { GATE_PORTS } from "../src/gate/ports";
import { approvalScope } from "../src/cli/approval";
import { OutsideText } from "../src/permissions/outside";
import { Rules, parseRules } from "../src/permissions/rules";
import { useBrowserTool } from "../src/tools/use-browser";
import type { Attachment } from "../src/types";

const chrome = findChrome({ ...Bun.env, CHROME_PATH: undefined });
const browserTest = test.skipIf(!chrome);

const page = (body: string) =>
  new Response(`<!doctype html><title>Shop</title>${body}`, {
    headers: { "content-type": "text/html" },
  });

let secretReached = 0;
const secret = Bun.serve({
  port: 0,
  fetch: () => {
    secretReached++;
    return page("a secret");
  },
});
const sent: string[] = [];
const headersSeen = new Set<string>();
const shop = Bun.serve({
  port: 0,
  fetch: async (request): Promise<Response> => {
    const { pathname, search } = new URL(request.url);
    for (const name of request.headers.keys()) headersSeen.add(name);
    if (pathname === "/order") {
      sent.push(await request.text());
      return page("<h1>Thank you</h1>");
    }
    if (pathname === "/scripted")
      return page(
        `<div id=root></div><script>setTimeout(() => { root.innerHTML = "<h2>Made by a script</h2>" }, 300)</script>`,
      );
    if (pathname === "/endless")
      return page(`<h1>Nearly there</h1><img src=/never>`);
    if (pathname === "/never") return new Promise<Response>(() => {});
    if (pathname === "/busy") return page(`<script>for (;;);</script>`);
    if (pathname === "/long") return page(`<p>${"word ".repeat(5000)}end</p>`);
    if (pathname === "/tricks")
      return page(
        `<p id=got>waiting</p><script>
          alert("hello"); const sure = confirm("Delete it?");
          fetch("http://localhost:${secret.port}/").then((r) => r.text(), () => "blocked").then((t) => { got.textContent = t + " " + sure });
        </script>`,
      );
    if (pathname === "/broken")
      return page(
        `<button onclick="undefinedThing()">Break</button><script>
          console.error("Bad thing", 7, { a: 1 }); console.log("only a note");
          fetch("/gone"); fetch("http://localhost:${secret.port}/api", { mode: "no-cors" });
        </script>`,
      );
    if (pathname === "/gone") return new Response("no", { status: 404 });
    if (pathname === "/cart")
      return page(`<style>button { min-width: 30px; min-height: 20px }</style>
        <button><svg width=9 height=9><use href="#icon-trash"/></svg></button>
        <button><i class="fa-solid fa-heart"></i></button>
        <ul><li>Blue mug <button>Delete</button></li><li>Red mug <button>Delete</button></li></ul>
        <div><h3>Green mug</h3><button>Buy</button></div><div><h3>White mug</h3><button>Buy</button></div>
        <button>Pay</button>`);
    if (pathname === "/list")
      return page(
        `<button onclick="more.textContent = 'Now there is one more'">Add</button><button>Nothing</button><p id=more>None yet</p>${Array.from({ length: 200 }, (_, index) => `<p>This is line ${index} of a long page</p>`).join("")}`,
      );
    if (pathname === "/strict")
      return new Response(
        `<!doctype html><title>Shop</title><body style="margin:0"><button>One</button><dialog id=d><button>Two</button></dialog><script nonce=x>d.showModal()</script>`,
        {
          headers: {
            "content-type": "text/html",
            "content-security-policy":
              "default-src 'none'; script-src 'nonce-x'",
          },
        },
      );
    if (pathname === "/forget")
      return new Response("<h1>Signed out</h1>", {
        headers: { "content-type": "text/html", "clear-site-data": '"*"' },
      });
    if (pathname === "/frames")
      return page(
        `<p style="height:2000px">Above</p><iframe src=/inner style="border:9px solid;padding:13px;height:120px"></iframe><iframe src="http://127.0.0.1:${shop.port}/inner"></iframe>`,
      );
    if (pathname === "/inner")
      return page(
        `<p style="height:300px">Inside</p><input aria-label=Coupon><button onclick="alert('from the frame'); this.textContent = 'Used'">Use</button>`,
      );
    if (pathname === "/keys")
      return page(
        `<style>#menu { display: none } #top:hover #menu { display: block }</style>
        <div id=top><button>Menu</button><div id=menu>Hidden choice</div></div>
        <input aria-label=Search><input type=password aria-label=Secret autofocus>
        <button onclick="got.textContent += ' clicked'">Go</button><p id=got>Keys:</p>
        <script>addEventListener("keydown", (e) => { got.textContent += " " + [e.ctrlKey && "ctrl", e.key, e.code].filter(Boolean).join("-") })</script>`,
      );
    if (pathname === "/cover")
      return page(
        `<button>Below</button><div style="position:fixed;inset:0;background:white">Accept cookies</div>`,
      );
    return page(`<h1>Order</h1>
      <p style="display:none">not visible</p>
      <form action=/order method=post target=_blank>
        <label>Name <input name=name value=Old></label>
        <label>Size <select name=size><option value=s>Small<option value=l>Large</select></label>
        <label>Day <input type=date name=day></label>
        <label>Gift <input type=checkbox name=gift></label>
        <label>Password <input type=password name=pw></label>
        <button>Send order</button> <button disabled>Not now</button>
      </form><a href="/scripted${search}" target=_blank>More</a>`);
  },
});
const site = `localhost:${shop.port}`;
const start = `http://${site}/`;

const browser = new Browser(chrome ?? "");
const tool = useBrowserTool(browser);
const images: Attachment[] = [];
const run = async (input: Record<string, unknown>) => {
  // The same object for both, as in a real call.
  const reason = await tool.approvalReason(input);
  const text = await tool.run(input, {
    timeoutMs: 20_000,
    attach: (image) => images.push(image),
  });
  return { reason, text };
};
const numberOf = (text: string, name: string): number =>
  Number(new RegExp(`\\[(\\d+) [^\\]"]*"${name}"`).exec(text)?.[1]);

beforeAll(async () => {
  if (chrome) await run({ action: "open", url: start });
}, 20_000);
afterAll(async () => {
  browser.close();
  await Promise.all([shop.stop(true), secret.stop(true)]);
});

browserTest(
  "fills in a form and sends it",
  async () => {
    const { reason, text } = await run({ action: "open", url: start });
    expect(reason).toContain("on this computer");
    expect(text).toContain("# Order");
    expect(text).toContain("Small | Large");
    expect(text).toContain('has "Old"');
    expect(text).not.toContain("not visible");
    const on = (name: string) => ({ site, element: numberOf(text, name) });
    const typed = await run({ action: "type", ...on("Name"), text: "Ada" });
    expect(typed.reason).toContain(`the field "Name" on ${site}`);
    expect(typed.text).toContain('has "Ada"');
    await run({ action: "type", ...on("Size"), text: "Large" });
    await run({ action: "type", ...on("Day"), text: "2026-03-04" });
    await run({ action: "click", ...on("Gift") });
    const done = await run({ action: "click", ...on("Send order") });
    expect(done.reason).toBe(`Clicks the button "Send order" on ${site}.`);
    expect(done.text).toContain("Thank you");
    expect(sent).toEqual(["name=Ada&size=l&day=2026-03-04&gift=on&pw="]);
    // The numbers of the last page mean nothing here.
    await expect(run({ action: "click", ...on("Send order") })).rejects.toThrow(
      "There is no element",
    );
  },
  30_000,
);

browserTest(
  "refuses what only the user may do, or what cannot work",
  async () => {
    const { text } = await run({ action: "open", url: start });
    const on = (name: string) => ({ site, element: numberOf(text, name) });
    for (const [input, problem] of [
      [{ action: "type", ...on("Password"), text: "x" }, "Only the user"],
      [{ action: "click", ...on("Not now") }, "is disabled"],
      [{ action: "type", ...on("Send order"), text: "x" }, "Click it instead"],
      [{ action: "type", ...on("Size"), text: "Huge" }, "Small | Large"],
      [{ action: "click", ...on("More"), site: "other.com" }, `is on ${site}`],
      [{ action: "click", site }, "needs 'element'"],
      [{ action: "open" }, "needs 'url'"],
      [{ action: "open", url: "file:///etc/passwd" }, "Only public HTTPS"],
      [{ action: "open", url: "https://127.0.0.1/" }, "non-public"],
      [{ action: "open", url: `http://localhost:${GATE_PORTS[0]}` }, "belongs"],
    ] as const)
      await expect(run(input)).rejects.toThrow(problem);
  },
  30_000,
);

browserTest(
  "follows links in its one tab, also to pages made by scripts",
  async () => {
    const { text } = await run({ action: "open", url: start });
    const next = await run({
      action: "click",
      site,
      element: numberOf(text, "More"),
    });
    expect(next.text).toContain("## Made by a script");
    const back = await run({ action: "back" });
    expect(back.reason).toBeUndefined();
    expect(back.text).toContain("# Order");
  },
  30_000,
);

browserTest(
  "reads a long page in parts, and takes a picture",
  async () => {
    const { text } = await run({ action: "open", url: `${start}long` });
    const from = Number(/with from (\d+)/.exec(text)?.[1]);
    expect(from).toBeGreaterThan(10_000);
    expect((await run({ action: "read", from: 24_990 })).text).toContain("end");
    await run({ action: "look" });
    expect(images.at(-1)).toMatchObject({ mediaType: "image/jpeg" });
  },
  30_000,
);

browserTest(
  "keeps pages away from other programs, and answers no",
  async () => {
    const { text } = await run({ action: "open", url: `${start}tricks` });
    expect(text).toContain("It said: hello");
    expect(text).toContain('It asked "Delete it?", and the answer was no.');
    expect(text).toMatch(/blocked false|^ ?false/m);
    expect(text).not.toContain("a secret");
    expect(secretReached).toBe(0);
  },
  30_000,
);

browserTest(
  "does not click what something else covers",
  async () => {
    const { text } = await run({ action: "open", url: `${start}cover` });
    await expect(
      run({ action: "click", site, element: numberOf(text, "Below") }),
    ).rejects.toThrow('"Accept cookies" is in front');
  },
  30_000,
);

browserTest(
  "tells about errors and failed requests, once",
  async () => {
    const { text } = await run({ action: "open", url: `${start}broken` });
    expect(text).toContain("- console.error: Bad thing 7 {a: 1}");
    expect(text).not.toContain("only a note");
    expect(text).toContain(`- GET ${start}gone was answered with 404`);
    expect(text).toMatch(/:\d+\/api was stopped by the harness/);
    const clicked = await run({
      action: "click",
      site,
      element: numberOf(text, "Break"),
    });
    expect(clicked.text).toContain("undefinedThing is not defined (/broken:");
    expect(clicked.text).not.toContain("Bad thing");
    expect((await run({ action: "read" })).text).not.toContain("Problems");
  },
  30_000,
);

browserTest(
  "tells elements apart that have the same label, or none",
  async () => {
    const { text } = await run({ action: "open", url: `${start}cart` });
    expect(text).toMatch(/\[\d+ button, icon "trash"\]/);
    expect(text).toMatch(/\[\d+ button, icon "heart"\]/);
    expect(text).toMatch(/button "Delete", in "Red mug"\]/);
    expect(text).toMatch(/button "Buy", in "White mug"\]/);
    expect(text).toMatch(/button "Pay"\]/);
    expect(text).toMatch(/button "Buy", in "Green mug"\]/);
    const element = Number(/\[(\d+) button "Delete", in "Red/.exec(text)?.[1]);
    const { reason } = await run({ action: "click", site, element });
    expect(reason).toBe(`Clicks the button "Delete", in "Red mug" on ${site}.`);
  },
  30_000,
);

browserTest(
  "shows only what a step changed on a long page",
  async () => {
    const { text } = await run({ action: "open", url: `${start}list` });
    const click = (name: string) =>
      run({ action: "click", site, element: numberOf(text, name) });
    const added = (await click("Add")).text;
    expect(added).toContain("+Now there is one more");
    expect(added).toContain("-None yet");
    expect(added).not.toContain("line 100");
    const nothing = (await click("Nothing")).text;
    expect(nothing).toContain("the same as before");
    expect((await run({ action: "read" })).text).toContain("line 100");
  },
  30_000,
);

browserTest(
  "writes numbers on a picture, and takes them away again",
  async () => {
    // Its rules forbid styles, and its dialog is on top of everything.
    const { text } = await run({ action: "open", url: `${start}strict` });
    const picture = async (numbers: boolean) => {
      await run({ action: "look", numbers });
      const image = images.at(-1)!;
      return "data" in image ? image.data : "";
    };
    const plain = await picture(false);
    expect(await picture(true)).not.toBe(plain);
    expect(await picture(false)).toBe(plain);
    expect((await run({ action: "read" })).text).toBe(text);
  },
  30_000,
);

browserTest(
  "reads and uses frames of the same site, and names others",
  async () => {
    const { text } = await run({ action: "open", url: `${start}frames` });
    expect(text.match(/Inside/g)).toHaveLength(1);
    expect(text).toContain(
      `another site is shown here: http://127.0.0.1:${shop.port}/inner`,
    );
    const on = (name: string) => ({ site, element: numberOf(text, name) });
    const typed = await run({ action: "type", ...on("Coupon"), text: "TEN" });
    expect(typed.text).toContain('has "TEN"');
    const used = await run({ action: "click", ...on("Use") });
    expect(used.text).toContain('button "Used"');
    expect(used.text).toContain("It said: from the frame");
  },
  30_000,
);

browserTest(
  "presses keys and opens menus with the mouse",
  async () => {
    const { text } = await run({ action: "open", url: `${start}keys` });
    expect(text).not.toContain("Hidden choice");
    const element = numberOf(text, "Menu");
    const hovered = await run({ action: "hover", element });
    expect(hovered.reason).toBeUndefined();
    expect(hovered.text).toContain("Hidden choice");
    const press = (key: string) => run({ action: "press", site, key });
    // The field for a password has the keyboard now.
    await expect(press("a")).rejects.toThrow('use action "type"');
    const { reason } = await press("Control+k");
    expect(reason).toBe(
      `Presses Control+K in the password field "Secret" on ${site}.`,
    );
    await press("Tab");
    expect((await press("/")).text).toContain("ctrl-k-KeyK Tab-Tab /-Slash");
    expect((await press("Enter")).text).toContain("clicked");
    await expect(
      run({ action: "press", site: "other.com", key: "Tab" }),
    ).rejects.toThrow(`is on ${site}`);
    await expect(run({ action: "press", site })).rejects.toThrow("needs 'key'");
  },
  30_000,
);

test("reads the names of keys", () => {
  expect(parseKey("ctrl+shift+p")).toMatchObject({
    name: "Control+Shift+P",
    key: "P",
    code: "KeyP",
    modifiers: 10,
    text: undefined,
  });
  expect(parseKey("esc").key).toBe("Escape");
  expect(parseKey("G")).toMatchObject({ key: "G", modifiers: 8, text: "G" });
  expect(() => parseKey("Cmd+V")).toThrow("clipboard");
  for (const key of ["", "F99", "Hyper+a", "Control", "ab"])
    expect(() => parseKey(key)).toThrow("There is no key");
});

browserTest(
  "leaves nothing behind",
  async () => {
    const other = () =>
      readdirSync(tmpdir()).filter((name) =>
        name.startsWith("raharness-browser-"),
      );
    expect(other().length).toBeGreaterThan(0);
    browser.close();
    expect(browser.site).toBeUndefined();
    await expect(run({ action: "read" })).rejects.toThrow("No page is open");
  },
  30_000,
);

browserTest(
  "goes on after a page that never finishes",
  async () => {
    for (const path of ["endless", "busy"]) {
      const stopped = AbortSignal.timeout(1500);
      await expect(browser.open(`${start}${path}`, stopped)).rejects.toThrow();
      const { text } = await run({ action: "open", url: start });
      expect(text).toContain("# Order");
    }
  },
  30_000,
);

test("the gate lets only public addresses through", async () => {
  const gate = new Gate();
  const { user, password } = gate.password;
  const proxy = `http://${user}:${password}@127.0.0.1:${await gate.open()}`;
  try {
    const blocked = await fetch(`http://localhost:${secret.port}/`, { proxy });
    expect(blocked.status).toBe(403);
    gate.local = `localhost:${secret.port}`;
    const allowed = await fetch(`http://localhost:${secret.port}/`, { proxy });
    expect(await allowed.text()).toContain("a secret");
    const inside = await fetch("https://127.0.0.1/", { proxy });
    expect(inside.status).toBe(403);
    const plain = await fetch("http://example.com/a?b", {
      proxy,
      redirect: "manual",
    });
    expect(plain.headers.get("location")).toBe("https://example.com/a?b");
  } finally {
    gate.close();
  }
});

test("only who knows its password can use the gate", async () => {
  const gate = new Gate();
  const port = await gate.open();
  gate.local = `localhost:${secret.port}`;
  const before = secretReached;
  // As a command with localhost would, which no sandbox keeps from the port.
  const connect = async (address: string, password?: string) => {
    const child = Bun.spawn(
      [
        "curl",
        "--silent",
        "--max-time",
        "10",
        ...["--proxy", `http://127.0.0.1:${port}`, "--proxytunnel"],
        ...["--output", "/dev/null", "--write-out", "%{http_connect}"],
        ...(password ? ["--proxy-user", `browser:${password}`] : []),
        address,
      ],
      { stdout: "pipe", env: { PATH: Bun.env.PATH } },
    );
    return new Response(child.stdout).text();
  };
  const local = `http://localhost:${secret.port}/`;
  try {
    const plain = await fetch(local, { proxy: `http://127.0.0.1:${port}` });
    expect(plain.status).toBe(407);
    expect(await connect(local)).toBe("407");
    expect(await connect(local, "wrong")).toBe("407");
    expect(await connect("https://example.com/")).toBe("407");
    expect(secretReached).toBe(before);
    expect(await connect(local, gate.password.password)).toBe("200");
  } finally {
    gate.close();
  }
});

browserTest("a site neither gets nor clears the password", async () => {
  const forgets = await run({ action: "open", url: `${start}forget` });
  expect(forgets.text).toContain("Signed out");
  const after = await run({ action: "open", url: start });
  expect(after.text).toContain("# Order");
  expect(headersSeen).toContain("user-agent");
  expect(headersSeen).not.toContain("proxy-authorization");
});

test("rules and approvals know which site a call is about", async () => {
  const call = (input: object) => ({
    type: "tool_use" as const,
    id: "1",
    name: "use_browser",
    input,
  });
  const click = call({ action: "click", site: "shop.com", element: 1 });
  const open = call({ action: "open", url: "https://shop.com/a" });
  const rules = new Rules([
    parseRules(
      "test",
      JSON.stringify({ allow: [{ tool: "use_browser", site: "shop.com" }] }),
    ),
  ]);
  expect(await rules.find("allow", click)).toBeDefined();
  expect(await rules.find("allow", open)).toBeDefined();
  expect(
    await rules.find("allow", call({ action: "open", url: "https://b.com" })),
  ).toBeUndefined();
  expect(approvalScope(click)?.label).toBe(
    "clicks, typing and keys on shop.com",
  );
  expect(approvalScope(open)?.label).toContain("https://shop.com");
  const outside = new OutsideText();
  outside.add(open);
  expect(outside.isThere).toBe(true);
});

test("finds a browser, or none if the user wants none", () => {
  expect(findChrome({ CHROME_PATH: "off" })).toBeUndefined();
  expect(findChrome({ CHROME_PATH: "/not/there" })).toBeUndefined();
  expect(findChrome({ CHROME_PATH: process.execPath })).toBe(process.execPath);
  expect(chrome === undefined || existsSync(chrome)).toBe(true);
});
