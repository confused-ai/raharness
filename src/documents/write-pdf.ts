import { join } from "node:path";
// Must come before pdfmake, which cannot load it by itself in Bun.
import * as fontkit from "fontkit";
import {
  plain,
  textOf,
  titleOf,
  type Block,
  type ListItem,
  type Run,
} from "./blocks";
import { fontFolder } from "../installed";
import { dataOf, fitInto } from "./picture";
import type { Design } from "./worker";

/** The parts of a PDF as pdfmake wants them, which has no types. */
type Content = string | Content[] | { [key: string]: unknown };

const GREY = "#595959";
const LINES = "#BFBFBF";
const SHADE = "#F2F2F2";
/** In points. A picture leaves room for text on its page. */
const MAX_PICTURE = { width: 483, height: 420 };
const HEADING_SIZES = [22, 16, 13.5, 12, 11, 11];

const fonts = fontFolder();
const FONTS = {
  normal: join(fonts, "Roboto-Regular.ttf"),
  bold: join(fonts, "Roboto-Medium.ttf"),
  italics: join(fonts, "Roboto-Italic.ttf"),
  bolditalics: join(fonts, "Roboto-MediumItalic.ttf"),
};

/** The font would show an empty box for them, which nobody would notice here. */
function checkCharacters(blocks: Block[]): void {
  const font = fontkit.openSync(FONTS.normal) as {
    hasGlyphForCodePoint(code: number): boolean;
  };
  const characters = new Set(
    blocks.flatMap((block) =>
      textOf(block).flatMap((runs) => [...plain(runs)]),
    ),
  );
  const missing = [...characters].filter(
    (character) =>
      !/\s/.test(character) &&
      !font.hasGlyphForCodePoint(character.codePointAt(0) ?? 0),
  );
  if (missing.length > 0)
    throw new Error(
      `The font of the PDF has no ${missing.slice(0, 20).join(" ")}. Use other characters or words for them, or make a .docx, which can show them.`,
    );
}

const text = (runs: Run[]): Content[] =>
  runs.map((run) => ({
    text: run.text,
    ...(run.bold && { bold: true }),
    ...(run.italic && { italics: true }),
    ...(run.strike && { decoration: "lineThrough" }),
    ...(run.code && { background: SHADE }),
    ...(run.link && {
      link: run.link,
      color: "#0563C1",
      decoration: "underline",
    }),
  }));

/** Lists inside lists, which is how pdfmake wants them. */
function listOf(items: ListItem[]): Content {
  const [{ depth, number }] = items;
  const entries: Content[] = [];
  for (let at = 0; at < items.length;) {
    let end = at + 1;
    while (end < items.length && items[end].depth > depth) end++;
    const own: Content = { text: text(items[at].runs), margin: [0, 0, 0, 3] };
    entries.push(
      end > at + 1 ? { stack: [own, listOf(items.slice(at + 1, end))] } : own,
    );
    at = end;
  }
  return number === undefined
    ? { ul: entries, margin: [0, 0, 0, 7] }
    : { ol: entries, start: number, margin: [0, 0, 0, 7] };
}

const LINE_LAYOUT = {
  hLineColor: () => LINES,
  vLineColor: () => LINES,
  hLineWidth: () => 0.5,
  vLineWidth: () => 0.5,
  paddingTop: () => 4,
  paddingBottom: () => 4,
};

function contentOf(block: Block, design: Design): Content {
  const margin = [0, 0, 0, 7];
  switch (block.kind) {
    case "heading":
      return {
        text: text(block.runs),
        fontSize: HEADING_SIZES[block.level - 1],
        bold: true,
        color: `#${design.theme.ink}`,
        margin: [0, block.level === 1 ? 0 : 10, 0, 5],
        headlineLevel: block.level,
      };
    case "paragraph":
      return { text: text(block.runs), margin };
    case "list":
      return listOf(block.items);
    case "code":
      return {
        table: {
          widths: ["*"],
          body: [
            [
              {
                text: block.text,
                fontSize: 9,
                fillColor: SHADE,
                preserveLeadingSpaces: true,
              },
            ],
          ],
        },
        layout: "noBorders",
        margin,
      };
    case "quote":
      return {
        stack: block.paragraphs.map((runs) => ({
          text: text(runs),
          margin: [0, 0, 0, 4],
        })),
        italics: true,
        color: GREY,
        margin: [16, 0, 0, 7],
      };
    case "rule":
      return {
        canvas: [
          { type: "line", x1: 0, y1: 4, x2: 480, y2: 4, lineColor: LINES },
        ],
        margin: [0, 0, 0, 12],
      };
    case "image": {
      const picture = design.pictureOf(block);
      const { width } = fitInto(
        picture,
        Math.min(MAX_PICTURE.width, picture.width * 0.75),
        MAX_PICTURE.height,
      );
      const image = { image: `data:${dataOf(picture)}`, width };
      return {
        stack: [
          { ...image, margin: [0, 6, 0, block.caption ? 4 : 8] },
          block.caption
            ? { text: block.caption, fontSize: 9, color: GREY, italics: true }
            : "",
        ],
        alignment: "center",
        unbreakable: true,
        margin,
      };
    }
    case "chart":
      return contentOf(block.table, design);
    case "table":
      return {
        table: {
          headerRows: 1,
          dontBreakRows: true,
          widths: widthsOf(block.rows),
          body: block.rows.map((row, at) =>
            row.map((cell, column) => ({
              text: text(cell),
              alignment: block.align[column] ?? "left",
              ...(at === 0 && {
                bold: true,
                fillColor: `#${design.theme.shade}`,
              }),
            })),
          ),
        },
        layout: LINE_LAYOUT,
        margin: [0, 2, 0, 12],
      };
  }
}

/** Columns with long texts share the width; short ones take what they need. */
function widthsOf(rows: Run[][][]): string[] {
  const longest = rows[0].map((_, column) =>
    Math.max(...rows.map((row) => plain(row[column]).length)),
  );
  const isShort = longest.map((length) => length <= 14);
  return isShort.every(Boolean)
    ? longest.map(() => "*")
    : isShort.map((short) => (short ? "auto" : "*"));
}

export async function writePdf(
  blocks: Block[],
  design: Design,
): Promise<Uint8Array> {
  checkCharacters(blocks);
  const { default: pdfmake } = await import("pdfmake");
  pdfmake.addFonts({ Roboto: FONTS });
  // Nothing but the fonts is loaded, neither from the web nor from the disk.
  pdfmake.setUrlAccessPolicy(() => false);
  pdfmake.setLocalAccessPolicy((path) => path.startsWith(fonts));
  const buffer = await pdfmake
    .createPdf({
      info: { title: titleOf(blocks) ?? "" },
      pageSize: "A4",
      pageMargins: [56, 56, 56, 60],
      defaultStyle: { font: "Roboto", fontSize: 10.5, lineHeight: 1.25 },
      content: blocks.map((block) => contentOf(block, design)),
      footer: (page: number, pages: number) => ({
        text: `${page} / ${pages}`,
        alignment: "right",
        color: GREY,
        fontSize: 9,
        margin: [56, 20],
      }),
      // A heading does not stay behind at the end of a page.
      pageBreakBefore: (
        { headlineLevel }: { headlineLevel?: number },
        { getFollowingNodesOnPage }: { getFollowingNodesOnPage(): unknown[] },
      ) =>
        headlineLevel !== undefined && getFollowingNodesOnPage().length === 0,
    })
    .getBuffer();
  return new Uint8Array(buffer);
}
