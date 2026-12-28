import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  Footer,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type ILevelsOptions,
  type IParagraphOptions,
  type ParagraphChild,
} from "docx";
import { titleOf, type Block, type Run, type Table as Rows } from "./blocks";
import { fitInto } from "./picture";
import type { Design } from "./worker";

const CODE_FONT = "Consolas";
const LINK_COLOR = "0563C1";
const GREY = "595959";
const SHADE = "F2F2F2";
/** In twentieths of a point, as everywhere in Word. */
const INDENT = 360;
const MARGIN = 1_300;
const A4 = { width: 11_906, height: 16_838 };
const TEXT_WIDTH = A4.width - 2 * MARGIN;
/** In pixels, 96 to the inch. A picture leaves room for text on its page. */
const MAX_PICTURE = { width: TEXT_WIDTH / 15, height: 560 };
const MAX_DEPTH = 8;

const HEADINGS = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
];

const levels = (isOrdered: boolean): ILevelsOptions[] =>
  Array.from({ length: MAX_DEPTH + 1 }, (_, level) => ({
    level,
    format: isOrdered ? LevelFormat.DECIMAL : LevelFormat.BULLET,
    text: isOrdered ? `%${level + 1}.` : level % 2 ? "–" : "•",
    alignment: AlignmentType.LEFT,
    style: {
      paragraph: { indent: { left: INDENT * (level + 1), hanging: INDENT } },
    },
  }));

function textRuns(
  runs: Run[],
  more: { bold?: boolean } = {},
): ParagraphChild[] {
  return runs.flatMap((run): ParagraphChild[] => {
    const pieces = run.text.split("\n").map(
      (text, at) =>
        new TextRun({
          text,
          break: at > 0 ? 1 : undefined,
          bold: run.bold || more.bold,
          italics: run.italic,
          strike: run.strike,
          ...(run.code && {
            font: CODE_FONT,
            shading: { type: ShadingType.CLEAR, fill: SHADE },
          }),
          ...(run.link && { color: LINK_COLOR, underline: {} }),
        }),
    );
    return run.link
      ? [new ExternalHyperlink({ link: run.link, children: pieces })]
      : pieces;
  });
}

function tableOf({ rows, align }: Rows, shade: string): Table {
  const width = Math.floor(TEXT_WIDTH / rows[0].length);
  const line = { style: BorderStyle.SINGLE, size: 4, color: "BFBFBF" };
  return new Table({
    width: { size: TEXT_WIDTH, type: WidthType.DXA },
    columnWidths: rows[0].map(() => width),
    borders: {
      top: line,
      bottom: line,
      left: line,
      right: line,
      insideHorizontal: line,
      insideVertical: line,
    },
    rows: rows.map(
      (row, at) =>
        new TableRow({
          // Repeated on every page that the table reaches.
          tableHeader: at === 0,
          cantSplit: true,
          children: row.map(
            (cell, column) =>
              new TableCell({
                width: { size: width, type: WidthType.DXA },
                margins: { top: 60, bottom: 60, left: 100, right: 100 },
                ...(at === 0 && {
                  shading: { type: ShadingType.CLEAR, fill: shade },
                }),
                children: [
                  new Paragraph({
                    spacing: { after: 0 },
                    alignment: align[column] ?? AlignmentType.LEFT,
                    children: textRuns(cell, { bold: at === 0 }),
                  }),
                ],
              }),
          ),
        }),
    ),
  });
}

export async function writeDocx(
  blocks: Block[],
  { theme, pictureOf }: Design,
): Promise<Uint8Array> {
  // With one title, the sections below it are the first level of the outline.
  const [first] = blocks;
  const hasTitle =
    first.kind === "heading" &&
    first.level === 1 &&
    blocks.filter((block) => block.kind === "heading" && block.level === 1)
      .length === 1;
  /** Every numbered list counts from its own start. */
  let lists = 0;
  const numbered: { reference: string; levels: ILevelsOptions[] }[] = [];

  const children = blocks.flatMap((block, at): (Paragraph | Table)[] => {
    const paragraph = (options: IParagraphOptions) => [new Paragraph(options)];
    switch (block.kind) {
      case "heading": {
        const heading =
          hasTitle && at === 0
            ? HeadingLevel.TITLE
            : HEADINGS[Math.max(0, block.level - (hasTitle ? 2 : 1))];
        return paragraph({ heading, children: textRuns(block.runs) });
      }
      case "paragraph":
        return paragraph({ children: textRuns(block.runs) });
      case "list": {
        const reference = `numbers-${++lists}`;
        numbered.push({
          reference,
          levels: levels(true).map((level) => ({
            ...level,
            start:
              block.items.find(
                ({ depth, number }) =>
                  depth === level.level && number !== undefined,
              )?.number ?? 1,
          })),
        });
        return block.items.map(
          ({ depth, number, runs }) =>
            new Paragraph({
              spacing: { after: 60 },
              numbering: {
                reference: number === undefined ? "bullets" : reference,
                level: Math.min(depth, MAX_DEPTH),
              },
              children: textRuns(runs),
            }),
        );
      }
      case "code":
        return paragraph({
          shading: { type: ShadingType.CLEAR, fill: SHADE },
          children: block.text.split("\n").map(
            (text, line) =>
              new TextRun({
                text,
                font: CODE_FONT,
                size: 18,
                break: line > 0 ? 1 : undefined,
              }),
          ),
        });
      case "quote":
        return block.paragraphs.map(
          (runs) =>
            new Paragraph({
              indent: { left: INDENT },
              border: {
                left: {
                  style: BorderStyle.SINGLE,
                  size: 12,
                  space: 8,
                  color: "BFBFBF",
                },
              },
              children: textRuns(runs.map((run) => ({ ...run, italic: true }))),
            }),
        );
      case "rule":
        return paragraph({
          border: {
            bottom: { style: BorderStyle.SINGLE, size: 6, color: "BFBFBF" },
          },
        });
      case "image": {
        const picture = pictureOf(block);
        const { width, height } = fitInto(
          picture,
          Math.min(MAX_PICTURE.width, picture.width),
          MAX_PICTURE.height,
        );
        const image = new ImageRun({
          type: picture.type,
          data: picture.bytes,
          transformation: {
            width: Math.round(width),
            height: Math.round(height),
          },
          altText: { name: block.path, description: block.alt },
        });
        const isCentered = { alignment: AlignmentType.CENTER };
        const caption = new Paragraph({
          ...isCentered,
          children: [
            new TextRun({
              ...{ text: block.caption, italics: true, size: 18, color: GREY },
            }),
          ],
        });
        return [
          new Paragraph({
            ...isCentered,
            keepNext: block.caption !== "",
            spacing: { before: 120, after: block.caption ? 60 : 160 },
            children: [image],
          }),
          ...(block.caption ? [caption] : []),
        ];
      }
      case "chart":
      case "table":
        return [
          tableOf(block.kind === "chart" ? block.table : block, theme.shade),
          // Word joins tables that have nothing between them.
          new Paragraph({ spacing: { after: 60 } }),
        ];
    }
  });

  const heading = (size: number, before: number) => ({
    run: { size, bold: true, color: theme.ink, font: theme.headFont },
    paragraph: { spacing: { before, after: 120 }, keepNext: true },
  });
  const document = new Document({
    title: titleOf(blocks),
    creator: "",
    styles: {
      default: {
        document: {
          run: { font: theme.bodyFont, size: 22 },
          paragraph: { spacing: { after: 140, line: 276 } },
        },
        title: heading(44, 0),
        heading1: heading(32, 320),
        heading2: heading(26, 260),
        heading3: heading(24, 200),
        heading4: heading(22, 160),
        heading5: heading(22, 160),
        heading6: heading(22, 160),
      },
    },
    numbering: {
      config: [{ reference: "bullets", levels: levels(false) }, ...numbered],
    },
    sections: [
      {
        properties: {
          page: {
            size: A4,
            margin: {
              top: MARGIN,
              bottom: MARGIN,
              left: MARGIN,
              right: MARGIN,
            },
          },
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [
                  new TextRun({
                    children: [
                      PageNumber.CURRENT,
                      " / ",
                      PageNumber.TOTAL_PAGES,
                    ],
                    size: 18,
                    color: GREY,
                  }),
                ],
              }),
            ],
          }),
        },
        children,
      },
    ],
  });
  return new Uint8Array(await Packer.toBuffer(document));
}
