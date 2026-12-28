import { expect, test } from "bun:test";
import { Blueprint, headingsIn } from "../src/cli/terminal/blueprint";
import { menuItems } from "../src/cli/terminal/completion";
import { draftOf } from "../src/cli/terminal/editor";
import { plainText } from "../src/cli/terminal/style";
import { outlineLines, summaryLines } from "../src/cli/terminal/tiles";
import { partsIn } from "../src/tools/update-parts";

const DECK = [
  "# Plan for 2027",
  "## Revenue",
  "```chart column",
  "| year | revenue |",
  "## not a heading",
  "```",
  "## The **ask**",
  "- money",
].join("\n");

const states = ({ parts }: Blueprint) => parts.map(({ state }) => state);
const names = ({ parts }: Blueprint) => parts.map(({ name }) => name);

/** As a model sends it: in small pieces, which may split anything. */
function stream(
  outline: Blueprint,
  id: string,
  path: string,
  content: string,
  tool: "create_document" | "write_file" = "create_document",
): void {
  const json = JSON.stringify({ path, content });
  for (let at = 0; at < json.length; at += 3)
    outline.write(id, tool, json.slice(at, at + 3));
}

const show = (
  outline: Blueprint,
  parts: { name: string; status: string; note?: string }[],
  file?: string,
) => outline.declare({ file, parts: parts as never });

test("finds the headings that start parts, and what each part holds", () => {
  expect(headingsIn(DECK)).toEqual([
    { name: "Plan for 2027", kind: "title" },
    { name: "Revenue", kind: "chart" },
    { name: "The ask", kind: "bullets" },
  ]);
  const page = '<h1>Home</h1>\n<p>Hi</p>\n<h2 class="a"><b>Price</b></h2>';
  expect(headingsIn(page, "site.html").map(({ name }) => name)).toEqual([
    "Home",
    "Price",
  ]);
});

test("fills the parts of a document while it is written", () => {
  const outline = new Blueprint();
  stream(outline, "1", "deck.pptx", `${DECK}\n## Say "no" – späť\n`);
  expect(names(outline)).toEqual([
    "Plan for 2027",
    "Revenue",
    "The ask",
    'Say "no" – späť',
  ]);
  expect(states(outline)).toEqual(["drafted", "drafted", "drafted", "working"]);
  expect(outline.file).toBe("deck.pptx");
  outline.written("1", true);
  expect(states(outline)).toEqual(["done", "done", "done", "done"]);
});

test("forgets what was not made", () => {
  const outline = new Blueprint();
  stream(outline, "1", "a.docx", "# One\n# Two\n# Three\n");
  outline.written("1", true);
  outline.request();
  stream(outline, "2", "b.docx", "# Four\n# Five\n# Six\n");
  expect(names(outline)).toEqual(["Four", "Five", "Six"]);
  outline.written("2", false);
  expect(names(outline)).toEqual(["One", "Two", "Three"]);
  expect(outline.file).toBe("a.docx");
});

test("keeps the parts that the model named, and marks them", () => {
  const outline = new Blueprint();
  show(outline, [
    { name: "Cover", status: "pending" },
    { name: "Revenue", status: "pending" },
    { name: "The ask", status: "needs_user", note: "which amount?" },
  ]);
  // The first heading is worded otherwise.
  stream(outline, "1", "deck.pptx", DECK);
  expect(names(outline)).toEqual(["Cover", "Revenue", "The ask"]);
  expect(states(outline)).toEqual(["drafted", "drafted", "needs"]);
  outline.written("1", true);
  expect(states(outline)).toEqual(["done", "done", "needs"]);
});

test("shows the files of an app as its parts", () => {
  const outline = new Blueprint();
  const write = (id: string, path: string, made = true) => {
    outline.writing(id, "write_file", path, "# a\n# b\n# c\n");
    outline.written(id, made);
  };
  write("1", "app/main.py");
  write("2", "app/style.css");
  // Comments in code are not headings.
  expect(outline.parts).toEqual([]);
  write("3", "app/index.html");
  expect(names(outline)).toEqual([
    "app/main.py",
    "app/style.css",
    "app/index.html",
  ]);
  write("4", "app/logo.svg", false);
  expect(names(outline)).toHaveLength(3);
  expect(states(outline)).toEqual(["done", "done", "done"]);
});

test("marks only the parts that the file really has", () => {
  const outline = new Blueprint();
  show(
    outline,
    ["Revenue", "Costs", "Risks"].map((name) => ({ name, status: "done" })),
  );
  outline.check("## Slide 1: Revenue\ntext\n## Slide 2: Risks\n", "deck.pptx");
  expect(states(outline)).toEqual(["checked", "done", "checked"]);
});

test("tells the model which part a number means", () => {
  const outline = new Blueprint();
  show(
    outline,
    ["Cover", "Revenue"].map((name) => ({ name, status: "pending" })),
    "deck.pptx",
  );
  expect(outline.noteFor("#2 shorter, see a#1 and #9")).toBe(
    'In the outline that the user sees of deck.pptx, #2 is "Revenue".',
  );
  expect(outline.noteFor("issue 2")).toBeUndefined();
});

test("offers the parts after a #", () => {
  const items = menuItems(
    draftOf("shorten #rev"),
    [],
    [],
    ["Cover", "Revenue"],
  );
  expect(items.map(({ label }) => label)).toEqual(["#2  Revenue"]);
  expect(items[0]).toMatchObject({
    draft: { text: "shorten #2 " },
    sends: false,
  });
  // A number is already chosen, so that enter sends.
  expect(menuItems(draftOf("#2"), [], [], ["Cover", "Revenue"])).toEqual([]);
});

/** Every line of both pictures fits the window that it is drawn for. */
function expectToFit({ parts }: Blueprint, width: number): void {
  const pictures = [summaryLines(parts, "d.pptx", width)];
  for (const limit of [1, 2, 4, 7, 12, 30]) {
    const lines = outlineLines(parts, width, limit, 0.5);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.length).toBeLessThanOrEqual(limit);
    pictures.push(lines);
  }
  const widest = Math.max(
    ...pictures.flat().map((line) => Bun.stringWidth(line)),
  );
  expect(widest).toBeLessThanOrEqual(width);
}

test("tiles stay within their rows and columns, however many", () => {
  const outline = new Blueprint();
  const all = ["pending", "in_progress", "done", "needs_user"];
  for (const count of [1, 3, 9, 16, 60]) {
    show(
      outline,
      Array.from({ length: count }, (_, at) => ({
        name: `A part with a rather long name, number ${at}`,
        status: all[at % all.length]!,
        note: "something",
      })),
    );
    [20, 33, 49, 57, 119].forEach((width) => expectToFit(outline, width));
  }
});

test("states can be told apart without colors", () => {
  const outline = new Blueprint();
  show(outline, [
    { name: "a", status: "pending" },
    { name: "b", status: "in_progress" },
    { name: "c", status: "done" },
    { name: "d", status: "needs_user" },
  ]);
  const [top, , bottom] = outlineLines(outline.parts, 80, 20, 0).map(plainText);
  expect(top).toBe("  ┌1╌╌╌╌╌╌┐ ╔2══════╗ ┌3──────┐ ┌4──────┐");
  expect(bottom).toBe("  └╌╌╌╌╌╌╌┘ ╚═══════╝ └───────┘ └─────✗─┘");
});

test("refuses a list of parts that is not one", () => {
  expect(partsIn({ parts: [] })).toBeUndefined();
  expect(partsIn({ parts: [{ name: "a", status: "soon" }] })).toBeUndefined();
});

test("shows nothing as being worked on once the work has ended", () => {
  const outline = new Blueprint();
  show(outline, [
    { name: "Cover", status: "done" },
    { name: "Revenue", status: "in_progress" },
    { name: "Costs", status: "needs_user" },
  ]);
  outline.stop();
  expect(states(outline)).toEqual(["done", "planned", "needs"]);
});

test("names a part once in a long list, and cuts off no hint", () => {
  const outline = new Blueprint();
  show(
    outline,
    Array.from({ length: 40 }, (_, at) => ({
      name: `Topic ${at + 1}`,
      status: at === 3 ? "needs_user" : "done",
    })),
  );
  const summary = plainText(
    summaryLines(outline.parts, "plan.pptx", 45).join("\n"),
  );
  expect(summary.match(/Topic 4\b/g)).toHaveLength(1);
  expect(summary).toContain("#number to change one");
});
