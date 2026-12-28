import { expect, test } from "bun:test";
import { SMOOTH_DETAIL, Canvas } from "../src/cli/terminal/canvas";
import {
  GRAPHICS_QUESTION,
  Graphics,
  type Placement,
} from "../src/cli/terminal/graphics";
import { lastLines } from "../src/cli/terminal/display";
import { octopusPixels, SMALL, STAGE } from "../src/cli/terminal/octopus";
import { fitPicture, pictureBlock } from "../src/cli/terminal/preview";
import { Prompt } from "../src/cli/terminal/prompt";
import { renderScreen, type ScreenState } from "../src/cli/terminal/screen";
import { color, plainText } from "../src/cli/terminal/style";
import { madePath, madePicture } from "../src/cli/terminal/tool-text";
import {
  answer,
  call,
  cliEnv,
  enterWorkspace,
  mainFile,
  PNG,
  startModel,
} from "./support";

const placement: Placement = {
  pixels: octopusPixels({ mood: "asking", age: 3 }, 1, STAGE),
  column: 4,
  up: 8,
  columns: STAGE.columns,
  rows: STAGE.rows,
};

test("a real picture has smooth edges and nothing around them", () => {
  const { width, height, data } = placement.pixels;
  expect([width, height]).toEqual([
    (STAGE.columns * 6 * SMOOTH_DETAIL) / 2,
    (STAGE.rows * 12 * SMOOTH_DETAIL) / 2,
  ]);
  const alphas = new Set(data.filter((_, index) => index % 4 === 3));
  expect(data[3]).toBe(0);
  expect(alphas.has(255)).toBe(true);
  expect([...alphas].some((alpha) => alpha > 0 && alpha < 255)).toBe(true);
});

test("a picture can be laid on a larger one", () => {
  const size = { columns: 2, rows: 1 };
  const small = new Canvas({ columns: 1, rows: 1 }, 1, 0, true, 0.5, 2);
  small.box(0, 0, 1, 1, [255, 0, 0]);
  const large = new Canvas(size, 1, 0, true, 1, 2);
  large.paste(small, 1);
  const { width, data } = large.pixels();
  expect(data[3]).toBe(0);
  expect([...data.slice((width / 2) * 4, (width / 2) * 4 + 4)]).toEqual([
    255, 0, 0, 255,
  ]);
});

test("the next picture is shown before the last one goes", () => {
  const graphics = new Graphics();
  const first = graphics.draw(placement, false);
  expect(first).toContain("\u001b[8A\r\u001b[4C");
  expect(first).toContain("a=T,f=32,o=z");
  expect(first).not.toContain("a=d");
  // Parts are no longer than the protocol allows.
  for (const [, payload] of first.matchAll(/\u001b_G[^;]*;([^\u001b]*)/g))
    expect(payload.length).toBeLessThanOrEqual(4096);
  expect(graphics.draw(placement, false)).toBe("");
  // Text was written over it.
  const again = graphics.draw(placement, true);
  expect(again.indexOf("a=T")).toBeLessThan(again.indexOf("a=d"));
  expect(graphics.draw(undefined, true)).toContain("a=d,d=I");
  expect(graphics.draw(undefined, true)).toBe("");
});

test("the frame leaves room where the picture goes", () => {
  const state: ScreenState = {
    status: {
      agent: "general",
      model: "some-model",
      tools: 9,
      tokens: 0,
      context: 0,
      mode: "manual",
      settings: [],
    },
    folder: "~/project",
    prompt: new Prompt(
      async () => [],
      () => {},
    ),
    openText: "",
    startsReply: true,
    explored: [],
    activities: [],
    tasks: [],
    queued: [],
    octopus: { mood: "thinking", age: 3 },
  };
  const level = color.level;
  color.level = 3;
  try {
    const work = {
      startedAt: 0,
      tokens: () => 5,
      stopping: false,
      doing: "Reading a file with a rather long name ".repeat(3),
    };
    for (const [extra, size] of [
      [{ work }, STAGE],
      [{ isNew: true }, SMALL],
    ] as const) {
      let picture: Placement | undefined;
      const lines = plainText(
        renderScreen(
          { ...state, ...extra, graphics: (next) => (picture = next) },
          { columns: 100, rows: 30 },
          1,
        ),
      ).split("\n");
      const { up, column, columns, rows } = picture!;
      expect(rows).toBe(size.rows);
      const under = lines.slice(lines.length - up, lines.length - up + rows);
      expect(under).toHaveLength(rows);
      for (const line of under)
        expect(line.slice(column, column + columns).trim()).toBe("");
    }
  } finally {
    color.level = level;
  }
});

/** The app in a terminal that can show pictures, as VS Code answers. */
async function startInTerminal(env: Record<string, string>, cwd: string) {
  let output = "";
  let isAnswered = false;
  const decoder = new TextDecoder();
  const cli = Bun.spawn([process.execPath, mainFile], {
    cwd,
    env: { ...env, TERM_PROGRAM: "vscode", COLORTERM: "truecolor" },
    terminal: {
      cols: 100,
      rows: 40,
      data: (terminal, data) => {
        output += decoder.decode(data, { stream: true });
        if (isAnswered || !output.includes("\u001b[c")) return;
        isAnswered = true;
        terminal.write("\u001b_Gi=31;OK\u001b\\\u001b[6;17;8t\u001b[?1;2c");
      },
    },
  });
  return {
    output: () => output,
    type: (text: string) => cli.terminal!.write(text),
    async seen(text: string) {
      const end = Date.now() + 10_000;
      while (!output.includes(text)) {
        if (Date.now() > end)
          throw new Error(
            `No "${text}" in ${JSON.stringify(output.slice(-800))}`,
          );
        await Bun.sleep(20);
      }
    },
    async [Symbol.asyncDispose]() {
      cli.kill("SIGKILL");
      await cli.exited;
    },
  };
}

test("a terminal that can show pictures gets the octopus as one", async () => {
  const workspace = await enterWorkspace();
  using model = startModel([]);
  await using app = await startInTerminal(
    cliEnv(model.url, workspace) as Record<string, string>,
    workspace,
  );
  await app.seen("a=T,f=32");
  expect(app.output()).toContain(GRAPHICS_QUESTION);
  // It moves, so another one follows, and the first goes.
  await app.seen("a=d,d=I");
  // The answers to the questions are not taken for typed text.
  expect(plainText(app.output())).not.toContain("i=31;OK");
  expect(plainText(app.output())).not.toContain("6;17;8t");
}, 20_000);

test("a picture that was made shows in the conversation", async () => {
  const workspace = await enterWorkspace();
  const picture = await new Bun.Image(PNG).resize(320, 170).png().bytes();
  using images = Bun.serve({
    port: 0,
    fetch: () =>
      Response.json({
        created: 1,
        data: [{ b64_json: Buffer.from(picture).toString("base64") }],
      }),
  });
  using model = startModel([
    call("create_media", { kind: "image", path: "cat.png", text: "A cat" }),
    answer("Here is your cat."),
  ]);
  await using app = await startInTerminal(
    {
      ...(cliEnv(model.url, workspace) as Record<string, string>),
      OPENAI_API_KEY: "k",
      OPENAI_BASE_URL: `${images.url.origin}/v1`,
    },
    workspace,
  );
  await app.seen("a=T,f=32");
  app.type("draw a cat");
  await Bun.sleep(100);
  app.type("\r");
  await app.seen("Make this file?");
  await Bun.sleep(300);
  app.type("\r");
  // 320 by 170 pixels, in characters of 8 by 17.
  await app.seen("c=40,r=10,C=1");
  await app.seen("Here is your cat.");
}, 30_000);

test("a picture keeps its shape, and fits the room that there is", () => {
  const cell = { width: 8, height: 16 };
  const room = { columns: 100, rows: 40 };
  const square = { width: 1024, height: 1024 };
  expect(fitPicture(square, room, cell)).toEqual({ columns: 36, rows: 18 });
  expect(fitPicture(square, { columns: 20, rows: 40 }, cell)).toEqual({
    columns: 20,
    rows: 10,
  });
  // A small one is not made larger.
  expect(fitPicture({ width: 80, height: 64 }, room, cell)).toEqual({
    columns: 10,
    rows: 4,
  });
  expect(fitPicture(square, { columns: 100, rows: 3 }, cell)).toBeUndefined();
});

test("a picture of any usual format is shown in rows of its own", async () => {
  const workspace = await enterWorkspace();
  const png = Buffer.from(
    await new Bun.Image(PNG).resize(320, 160).png().bytes(),
  );
  for (const [name, bytes] of [
    ["a.png", png],
    ["a.jpg", await new Bun.Image(png).jpeg().bytes()],
    ["a.webp", await new Bun.Image(png).webp().bytes()],
  ] as const) {
    await Bun.write(`${workspace}/${name}`, bytes);
    const block = await pictureBlock(`${workspace}/${name}`, {
      room: { columns: 80, rows: 30 },
      cell: { width: 8, height: 16 },
      margin: "│",
    });
    expect(block).toStartWith("│\r\n│\r\n");
    expect(block).toContain("a=T,f=100,");
    expect(block).toContain("c=40,r=10,C=1");
    expect(block).toContain("\u001b[9A\r\u001b[4C");
  }
  await Bun.write(`${workspace}/bad.png`, "no picture");
  expect(
    await pictureBlock(`${workspace}/bad.png`, {
      room: { columns: 80, rows: 30 },
      margin: "",
    }),
  ).toBeUndefined();
});

test("a picture in the output counts as the rows that it takes", () => {
  const block = `\r\n\r\n\u001b7\u001b_Ga=T,f=100;${"A".repeat(500)}\u001b\\\u001b8`;
  expect(lastLines(["before", block], 20, 3)).toEqual([block]);
  expect(lastLines(["before", block], 20, 2)).toEqual([]);
});

test("the link and the picture use the name that the file got", () => {
  const call = {
    name: "create_media",
    input: { kind: "image", path: "cat.png" },
  };
  expect(madePicture(call)).toBe(true);
  expect(
    madePath(
      call,
      "Made cat.jpg with m from Some Provider (12 KB). It is not cat.png, because the model made another format.",
    ),
  ).toBe("cat.jpg");
  expect(madePath(call, "Cancelled")).toBe("cat.png");
});
