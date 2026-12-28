import { beforeEach, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { strFromU8, unzipSync } from "fflate";
import { parseBlocks } from "../src/documents/blocks";
import { documentText, makeDocument } from "../src/documents/convert";
import { fitInto, pictureOf } from "../src/documents/picture";
import { contrast, THEME_NAMES, themeOf } from "../src/documents/theme";
import { Toolbox, builtInTools } from "../src/tools";
import { KnownFiles } from "../src/tools/known-files";
import { enterWorkspace } from "./support";

const toolbox = new Toolbox(builtInTools);
const create = (path: string, content: string, more: object = {}) =>
  toolbox.execute(
    "create_document",
    { path, content, ...more },
    { timeoutMs: 30_000, maxOutputChars: 20_000, files: new KnownFiles() },
  );

/** A gray image. */
function png(width: number, height: number): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    sum.writeUInt32BE(Bun.hash.crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const head = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 0, 0, 0, 0]);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  return new Uint8Array(
    Buffer.concat([
      Buffer.from("89504e470d0a1a0a", "hex"),
      chunk("IHDR", head),
      chunk("IDAT", deflateSync(Buffer.alloc((width + 1) * height, 128))),
      chunk("IEND", Buffer.alloc(0)),
    ]),
  );
}

/** Only the parts of a JPEG that tell its size and how it was held. */
function jpeg(orientation: number): Uint8Array {
  const exif = `45786966000049492a0008000000010012010300010000000${orientation}00000000000000`;
  const length = (exif.length / 2 + 2).toString(16).padStart(4, "0");
  return new Uint8Array(
    Buffer.from(
      `ffd8ffe1${length}${exif}ffc0000b08002800500101110000ffd9`,
      "hex",
    ),
  );
}

const slidesOf = async (content: string, extras = {}): Promise<string[]> => {
  const files = unzipSync(
    await makeDocument(".pptx", content, undefined, extras),
  );
  return Object.keys(files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .map((name) => strFromU8(files[name]));
};

const CHART = `\`\`\`chart column
| Quarter | Web | Shops |
| --- | ---: | ---: |
| Q1 | $1,200 | $900 |
| Q2 | $2,400 | $950 |
\`\`\``;

beforeEach(async () => void (await enterWorkspace()));

test("every kind of document shows images with their captions", async () => {
  await Bun.write("a photo.png", png(80, 40));
  const content = `# Trip\n\n## The coast\n\nWe walked.\n\n![A beach](a%20photo.png "On day two")`;
  for (const end of ["docx", "pdf", "pptx"]) {
    await create(`trip.${end}`, content);
    const bytes = await Bun.file(`trip.${end}`).bytes();
    const has =
      end === "pdf"
        ? Buffer.from(bytes).includes("/Subtype /Image")
        : Object.keys(unzipSync(bytes)).some((name) =>
            /\/media\/.+\.png$/.test(name),
          );
    expect(has).toBe(true);
    expect(
      await documentText(`.${end}` as ".docx" | ".pdf" | ".pptx", bytes),
    ).toContain("On day two");
  }
});

test("images that documents cannot use are explained", async () => {
  await Bun.write("a.webp", "RIFF1234WEBPVP8 ");
  await Bun.write("turned.jpg", jpeg(6));
  await Bun.write(".env", "KEY=1");
  const fails = (image: string, message: string) =>
    expect(create("a.docx", image)).rejects.toThrow(message);
  await fails("![x](none.png)", "none.png does not exist");
  await fails("![x](https://example.com/a.png)", "not a file in this folder");
  await fails("![x](../a.png)", "");
  await fails("![x](.env)", "may hold secrets");
  await fails("![x](a.webp)", "ffmpeg -i a.webp new.png");
  await fails("![x](turned.jpg)", "is stored turned");
  await fails("Text ![x](a.png) text", "on a line of its own");
  await fails("- ![x](a.png)", "on a line of its own");
  expect(await Bun.file("a.docx").exists()).toBe(false);
});

test("the size of an image is known and kept in proportion", () => {
  expect(pictureOf("a.png", png(80, 40))).toMatchObject({
    ...{ type: "png", width: 80, height: 40 },
  });
  expect(pictureOf("a.jpg", jpeg(1))).toMatchObject({
    ...{ type: "jpg", width: 80, height: 40 },
  });
  expect(fitInto({ width: 80, height: 40 }, 10, 10)).toEqual({
    ...{ width: 10, height: 5 },
  });
});

test("a chart is a real one on slides and a table elsewhere", async () => {
  const content = `# Sales\n\n## Web sales doubled\n\n${CHART}`;
  const files = unzipSync(await makeDocument(".pptx", content));
  const chart = Object.keys(files).find((name) =>
    /charts\/chart\d+\.xml$/.test(name),
  );
  const xml = strFromU8(files[chart!]);
  expect(xml).toContain("<c:barChart>");
  for (const value of ["Web", "Shops", "Q2", "2400"])
    expect(xml).toContain(`<c:v>${value}</c:v>`);
  for (const format of [".docx", ".pdf"] as const) {
    const text = await documentText(
      format,
      await makeDocument(format, content),
    );
    expect(text).toContain("$2,400");
  }
});

test("a chart that cannot be drawn says why", () => {
  const chart = (type: string, table: string) => () =>
    parseBlocks(`\`\`\`chart ${type}\n${table}\n\`\`\``);
  const table = "| A | B |\n| --- | --- |\n| x | 1 |";
  expect(chart("radar", table)).toThrow("Use one of: column, bar, line");
  expect(chart("bar", "Some text")).toThrow("needs one Markdown table");
  expect(chart("bar", table.replace("1", "many"))).toThrow(
    "'many' where a number belongs",
  );
  expect(chart("pie", "| A | B | C |\n|-|-|-|\n| x | 1 | 2 |")).toThrow(
    "only one column",
  );
  expect(chart("", table.replace("1", "-12.5%"))()[0]).toMatchObject({
    ...{ type: "column", format: "0.0%", labels: ["x"] },
    series: [{ name: "B", values: [-0.125] }],
  });
});

test("an item with a bold word keeps its bullet", async () => {
  const [, slide] = await slidesOf(
    "# A\n\n## B\n\n- **Bold** and *more* text\n- Other",
  );
  const item = slide
    .match(/<a:p>.*?<\/a:p>/gs)!
    .find((each) => each.includes("Bold"))!;
  expect(item).toContain("more");
  expect(item.match(/<a:pPr/g)).toHaveLength(1);
  expect(item).toContain("<a:buChar");
});

test("### headings of a slide become cards", async () => {
  const [, cards] = await slidesOf(
    "# A\n\n## Three ways\n\n### One\n\n- a\n\n### Two\n\n- b\n\n### Three\n\n- c",
  );
  const left = [...cards.matchAll(/<a:off x="(\d+)" y="(\d+)"/g)].map(
    ([, x, y]) => `${x} ${y}`,
  );
  expect(new Set(left).size).toBeGreaterThanOrEqual(4);
  const text = await documentText(
    ".pptx",
    await makeDocument(
      ".pptx",
      "# A\n\n## B\n\n### One\n\n- a\n\n### Two\n\nb",
    ),
  );
  for (const part of ["One", "a", "Two", "b"]) expect(text).toContain(part);
});

test("colors stay readable in every theme and with any main color", () => {
  for (const theme of THEME_NAMES)
    for (const color of [undefined, "#FFFF00", "#000000", "#7B2CBF"]) {
      const { background, title, text, cover, accent, charts, ink } = themeOf({
        ...{ theme, color },
      });
      expect(contrast(title, background)).toBeGreaterThan(4.5);
      expect(contrast(text, background)).toBeGreaterThan(4.5);
      expect(contrast("FFFFFF", cover)).toBeGreaterThan(4.5);
      expect(contrast("FFFFFF", ink)).toBeGreaterThan(4.5);
      for (const part of [accent, ...charts])
        expect(contrast(part, background)).toBeGreaterThanOrEqual(3);
    }
});

test("the theme and the color are used, and others are refused", async () => {
  const content = "# A\n\n## B\n\nText";
  const [, plain] = await slidesOf(content);
  const [, elegant] = await slidesOf(content, { theme: "elegant" });
  expect(plain).not.toBe(elegant);
  await create("a.docx", content, { theme: "modern", color: "#7B2CBF" });
  await expect(create("b.docx", content, { theme: "neon" })).rejects.toThrow(
    "classic, modern",
  );
  await expect(create("b.docx", content, { color: "red" })).rejects.toThrow(
    "#7B2CBF",
  );
});
