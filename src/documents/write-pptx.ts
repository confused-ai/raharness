import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import PptxGenJS from "pptxgenjs";
import {
  plain,
  titleOf,
  type Block,
  type Chart,
  type ImageBlock,
  type Run,
  type Table as Rows,
} from "./blocks";
import { dataOf, fitInto } from "./picture";
import { mix, type Theme } from "./theme";
import type { Design } from "./worker";

type TextProps = PptxGenJS.TextProps;

type Slide = {
  level: number;
  title: Run[];
  blocks: Block[];
  /** What the speaker says. */
  notes: string[];
};

/** In inches. */
type Box = { x: number; y: number; w: number; h: number };
const PAGE = { w: 13.33, h: 7.5 };
const LEFT = 0.7;
const WIDTH = 11.93;
const BODY: Box = { x: LEFT, y: 1.6, w: WIDTH, h: 5.25 };
const GAP = 0.15;
/** Between things that are side by side. */
const GUTTER = 0.45;
const CARD_PADDING = 0.25;
const CAPTION = 0.35;
/** The part of the first slide that a picture covers. */
const COVER_PICTURE: Box = { x: 7.6, y: 0, w: PAGE.w - 7.6, h: PAGE.h };

const CODE_FONT = "Consolas";
const WHITE = "FFFFFF";
/** The largest one with which everything fits is used. */
const FONT_SIZES = [22, 20, 18, 16, 14];
/** One short sentence is all that a slide says. */
const STATEMENT = { chars: 160, size: 32 };
const TITLE_CHARS = 110;
const MAX_VISUALS = 4;
const MAX_CARDS = 4;

function splitSlides(blocks: Block[]): Slide[] {
  const slides: Slide[] = [];
  for (const block of blocks) {
    if (block.kind === "heading" && block.level <= 2) {
      const length = plain(block.runs).length;
      if (length > TITLE_CHARS)
        throw new Error(
          `The heading of slide ${slides.length + 1} has ${length} characters. Use at most ${TITLE_CHARS}.`,
        );
      slides.push({
        ...{ level: block.level, title: block.runs },
        ...{ blocks: [], notes: [] },
      });
      continue;
    }
    const slide = slides.at(-1);
    if (!slide)
      throw new Error(
        "Start with a heading: every # or ## heading starts a slide.",
      );
    if (block.kind === "quote")
      slide.notes.push(...block.paragraphs.map(plain));
    // The next heading separates slides already.
    else if (block.kind !== "rule") slide.blocks.push(block);
  }
  return slides;
}

/** The runs of one paragraph; the first has the options of all. */
function paragraph(
  runs: Run[],
  size: number,
  { bodyFont, text: color }: Theme,
  options: PptxGenJS.TextPropsOptions = {},
): TextProps[] {
  const shown = runs.length > 0 ? runs : [{ text: " " }];
  return shown.map(
    ({ text, bold, italic, strike, code, link }, at): TextProps => ({
      text,
      options: {
        fontSize: size,
        fontFace: code ? CODE_FONT : bodyFont,
        color,
        bold,
        italic,
        strike: strike ? "sngStrike" : undefined,
        ...(link && { hyperlink: { url: link } }),
        ...(at === 0 && options),
        breakLine: at === shown.length - 1,
      },
    }),
  );
}

function paragraphsOf(block: Block, size: number, theme: Theme): TextProps[] {
  const after = { paraSpaceAfter: 6 };
  switch (block.kind) {
    case "heading":
      return paragraph(
        block.runs.map((run) => ({ ...run, bold: true })),
        size,
        { ...theme, text: theme.title },
        after,
      );
    case "paragraph":
      return paragraph(block.runs, size, theme, after);
    case "list":
      return block.items.flatMap(({ depth, number, runs }) =>
        paragraph(runs, size - Math.min(depth, 2) * 2, theme, {
          ...after,
          indentLevel: depth,
          bullet:
            number === undefined
              ? { indent: size }
              : { type: "number", numberStartAt: number, indent: size * 1.4 },
        }),
      );
    case "code":
      return block.text
        .split("\n")
        .flatMap((text) =>
          paragraph([{ text: text || " ", code: true }], size - 4, theme),
        );
    default:
      return [];
  }
}

/** How high a text gets. Letters are about half as wide as high. */
function textHeight(text: string, size: number, width: number): number {
  const perLine = Math.max(1, Math.floor((width * 72) / (size * 0.5)));
  const lines = text
    .split("\n")
    .reduce(
      (sum, line) => sum + Math.max(1, Math.ceil(line.length / perLine)),
      0,
    );
  return (lines * size * 1.22) / 72;
}

const CELL_PADDING = 0.14;

function rowHeights({ rows }: Rows, size: number, w: number): number[] {
  const width = w / rows[0].length - 0.2;
  return rows.map(
    (row) =>
      Math.max(...row.map((cell) => textHeight(plain(cell), size, width))) +
      CELL_PADDING,
  );
}

function heightOf(block: Block, size: number, w: number): number {
  if (block.kind === "table")
    return rowHeights(block, size - 4, w).reduce(
      (sum, height) => sum + height,
      0,
    );
  const texts =
    block.kind === "list"
      ? block.items.map(({ runs }) => plain(runs))
      : block.kind === "code"
        ? [block.text]
        : block.kind === "heading" || block.kind === "paragraph"
          ? [plain(block.runs)]
          : [];
  return texts.reduce(
    (sum, text) => sum + textHeight(text, size, w - 0.6) + 6 / 72,
    0,
  );
}

type Area = { blocks: Block[]; height: number };

/** Texts that follow each other share a box. */
function areasFor(blocks: Block[], size: number, w: number): Area[] {
  const areas: Area[] = [];
  let isText = false;
  for (const block of blocks) {
    const height = heightOf(block, size, w);
    const last = areas.at(-1);
    if (last && isText && block.kind !== "table") {
      last.blocks.push(block);
      last.height += height;
    } else areas.push({ blocks: [block], height });
    isText = block.kind !== "table";
  }
  return areas;
}

const heightOfAll = (areas: Area[]): number =>
  areas.reduce((sum, { height }) => sum + height + GAP, -GAP);

type Visual = ImageBlock | Chart;
const isVisual = (block: Block): block is Visual =>
  block.kind === "image" || block.kind === "chart";

/** Boxes of the same width next to each other. */
const columnsOf = ({ x, y, w, h }: Box, count: number): Box[] => {
  const width = (w - GUTTER * (count - 1)) / count;
  return Array.from({ length: count }, (_, at) => ({
    ...{ x: x + at * (width + GUTTER), y, w: width, h },
  }));
};

const rowsOf = ({ x, y, w, h }: Box, count: number): Box[] => {
  const height = (h - GAP * (count - 1)) / count;
  return Array.from({ length: count }, (_, at) => ({
    ...{ x, y: y + at * (height + GAP), w, h: height },
  }));
};

/** Two next to each other, and the next two below, from four on. */
const gridOf = (box: Box, count: number): Box[] =>
  count < 4
    ? columnsOf(box, count)
    : rowsOf(box, 2).flatMap((row) => columnsOf(row, 2));

/** Parts of the same rank that begin with a heading, such as two to compare. */
function cardsOf(blocks: Block[]): Block[][] | undefined {
  const [first] = blocks;
  if (first?.kind !== "heading") return undefined;
  const cards: Block[][] = [];
  for (const block of blocks)
    if (block.kind === "heading" && block.level <= first.level)
      cards.push([block]);
    else cards.at(-1)!.push(block);
  const areFull = cards.every((card) => card.length > 1);
  return cards.length > 1 && cards.length <= MAX_CARDS && areFull
    ? cards
    : undefined;
}

/** Puts what one heading has onto its slide. */
class SlideWriter {
  constructor(
    private readonly slide: PptxGenJS.Slide,
    private readonly number: number,
    private readonly design: Design,
  ) {}

  write(blocks: Block[]): void {
    const visuals = blocks.filter(isVisual);
    const others = blocks.filter((block) => !isVisual(block));
    if (visuals.length > MAX_VISUALS)
      throw new Error(
        `Slide ${this.number} has ${visuals.length} images and charts. Use at most ${MAX_VISUALS}.`,
      );
    if (visuals.length === 0) this.writeTexts(others);
    else if (others.length === 0) this.writeVisuals(visuals, BODY);
    else if (
      visuals.length > 1 &&
      others.length === 1 &&
      others[0].kind === "paragraph"
    ) {
      // An introduction, and what it is about below it.
      const h = heightOf(others[0], 18, WIDTH);
      this.writeStack(others, { ...BODY, h: Math.min(h, 1.5) }, 18);
      const below = h + GAP;
      this.writeVisuals(visuals, {
        ...{ ...BODY, y: BODY.y + below, h: BODY.h - below },
      });
    } else {
      const [left, right] = columnsOf(BODY, 2);
      const isFirst = isVisual(blocks[0]);
      this.writeStack(others, isFirst ? right : left);
      const boxes = rowsOf(isFirst ? left : right, visuals.length);
      visuals.forEach((visual, at) => this.writeVisual(visual, boxes[at]));
    }
  }

  private writeTexts(blocks: Block[]): void {
    const [first] = blocks;
    if (
      blocks.length === 1 &&
      first.kind === "paragraph" &&
      plain(first.runs).length <= STATEMENT.chars
    ) {
      const { theme } = this.design;
      this.slide.addText(paragraph(first.runs, STATEMENT.size, theme), {
        ...{ ...BODY, h: BODY.h - 0.8, margin: 0, valign: "middle" },
      });
      return;
    }
    const cards = cardsOf(blocks);
    if (!cards || !this.writeCards(cards)) this.writeStack(blocks, BODY);
  }

  /** False if they do not fit next to each other. */
  private writeCards(cards: Block[][]): boolean {
    const boxes = columnsOf(BODY, cards.length);
    const width = boxes[0].w - 2 * CARD_PADDING;
    const heightAt = (size: number) =>
      Math.max(
        ...cards.map((card) => heightOfAll(areasFor(card, size, width))),
      ) +
      2 * CARD_PADDING;
    const size = FONT_SIZES.slice(1).find((each) => heightAt(each) <= BODY.h);
    if (!size) return false;
    // Room for a line more than estimated.
    const h = Math.min(BODY.h, Math.max(2.5, heightAt(size) + 0.4));
    cards.forEach((card, at) => {
      const { x, y, w } = boxes[at];
      const { shade, accent } = this.design.theme;
      this.slide.addShape("rect", { x, y, w, h, fill: { color: shade } });
      this.slide.addShape("rect", {
        x,
        y,
        w,
        h: 0.07,
        fill: { color: accent },
      });
      this.writeStack(
        card,
        {
          ...{ x: x + CARD_PADDING, y: y + CARD_PADDING },
          ...{ w: width, h: h - 2 * CARD_PADDING },
        },
        size,
      );
    });
    return true;
  }

  /** One below the other. */
  private writeStack(blocks: Block[], box: Box, chosen?: number): void {
    const { theme } = this.design;
    const size =
      chosen ??
      FONT_SIZES.find(
        (each) => heightOfAll(areasFor(blocks, each, box.w)) <= box.h,
      );
    if (!size)
      throw new Error(
        `Slide ${this.number} has more than fits on it. Shorten it, or split it into two slides.`,
      );
    const areas = areasFor(blocks, size, box.w);
    let { y } = box;
    for (const { blocks: inside, height } of areas) {
      const [block] = inside;
      if (block.kind === "table") this.writeTable(block, size, { ...box, y });
      else
        this.slide.addText(
          inside.flatMap((each) => paragraphsOf(each, size, theme)),
          {
            ...{ x: box.x, y, w: box.w },
            // A text that is alone may be longer than estimated.
            h: areas.length === 1 ? box.h : height,
            margin: 0,
            valign: "top",
          },
        );
      y += height + GAP;
    }
  }

  private writeTable(table: Rows, size: number, { x, y, w }: Box): void {
    const { theme } = this.design;
    this.slide.addTable(
      table.rows.map((row, at) =>
        row.map((cell, column) => ({
          text: plain(cell),
          options: {
            align: table.align[column] ?? "left",
            bold: at === 0,
            color: at === 0 ? WHITE : theme.text,
            fill: {
              color:
                at === 0
                  ? theme.cover
                  : at % 2
                    ? theme.background
                    : theme.shade,
            },
          },
        })),
      ),
      {
        ...{ x, y, w },
        rowH: rowHeights(table, size - 4, w),
        fontFace: theme.bodyFont,
        fontSize: size - 4,
        valign: "middle",
        border: { type: "solid", pt: 0.5, color: theme.lines },
      },
    );
  }

  private writeVisuals(visuals: Visual[], box: Box): void {
    const boxes = gridOf(box, visuals.length);
    visuals.forEach((visual, at) => this.writeVisual(visual, boxes[at]));
  }

  private writeVisual(visual: Visual, box: Box): void {
    if (visual.kind === "chart") this.writeChart(visual, box);
    else this.writeImage(visual, box);
  }

  /** As large as fits, in the middle of the box. */
  private writeImage(image: ImageBlock, box: Box): void {
    const { theme, pictureOf } = this.design;
    const picture = pictureOf(image);
    const room = box.h - (image.caption ? CAPTION : 0);
    const { width: w, height: h } = fitInto(picture, box.w, room);
    const y = box.y + (room - h) / 2;
    this.slide.addImage({
      ...{ data: dataOf(picture), altText: image.alt },
      ...{ x: box.x + (box.w - w) / 2, y, w, h },
    });
    if (image.caption)
      this.slide.addText(image.caption, {
        ...{ x: box.x, y: y + h, w: box.w, h: CAPTION, margin: 0 },
        ...{ align: "center", valign: "middle" },
        ...{ fontFace: theme.bodyFont, fontSize: 12, color: theme.muted },
      });
  }

  /** One that Office can change, not a picture of one. */
  private writeChart({ type, labels, series, format }: Chart, box: Box): void {
    const { theme } = this.design;
    const isRound = type === "pie" || type === "doughnut";
    const isBar = type === "column" || type === "bar";
    const colors = [theme.accent, ...theme.charts];
    const amounts = labels.length * series.length;
    const small = {
      ...{ color: theme.text, fontFace: theme.bodyFont, fontSize: 14 },
    };
    this.slide.addChart(
      isBar ? "bar" : type,
      series.map(({ name, values }) => ({ name, labels, values })),
      {
        ...box,
        barDir: type === "bar" ? "bar" : "col",
        // Otherwise the first row would be at the bottom. The types lack it.
        ...(type === "bar" && { catAxisOrientation: "maxMin" as "minMax" }),
        barGapWidthPct: 60,
        holeSize: 58,
        lineSize: 3,
        chartColors: isRound
          ? labels.map((_, at) => colors[at % colors.length])
          : colors.slice(0, Math.max(1, series.length)),
        ...(isRound && { dataBorder: { pt: 1.5, color: theme.background } }),
        showLegend: isRound || series.length > 1,
        legendPos: "b",
        ...{ legendColor: small.color, legendFontFace: small.fontFace },
        legendFontSize: small.fontSize,
        // With few numbers, reading them is easier than comparing with a scale.
        showValue: !isRound && type !== "area" && amounts <= 12,
        showPercent: isRound,
        ...{ showSerName: false, showLeaderLines: false },
        dataLabelFormatCode: isRound ? "0%" : format,
        dataLabelColor: isRound ? theme.background : small.color,
        dataLabelFontBold: isRound,
        dataLabelFontFace: small.fontFace,
        dataLabelFontSize: isRound ? 16 : small.fontSize,
        ...(isBar && { dataLabelPosition: "outEnd" }),
        ...(type === "line" && { dataLabelPosition: "t" }),
        ...{ catAxisLabelColor: small.color, valAxisLabelColor: theme.muted },
        catAxisLabelFontFace: small.fontFace,
        valAxisLabelFontFace: small.fontFace,
        ...{ catAxisLabelFontSize: 14, valAxisLabelFontSize: 12 },
        valAxisLabelFormatCode: format,
        valAxisHidden: isBar && amounts <= 12,
        valGridLine:
          isBar && amounts <= 12
            ? { style: "none" }
            : { color: theme.lines, size: 0.5 },
        catGridLine: { style: "none" },
      },
    );
  }
}

function defineMasters(deck: PptxGenJS, theme: Theme): void {
  const title = (
    { y, h, w = WIDTH }: { y: number; h: number; w?: number },
    fontSize: number,
    color: string,
    valign: "bottom" | "middle" = "bottom",
  ) => ({
    placeholder: {
      options: {
        ...{ name: "title", type: "title" as const },
        ...{ x: LEFT, y, w, h, margin: 0 },
        ...{ fontFace: theme.headFont, fontSize, bold: true, color },
        ...{ align: "left" as const, valign },
      },
      text: "",
    },
  });
  const strip = (color: string, w: number) => ({
    rect: { x: 0, y: 0, w, h: PAGE.h, fill: { color } },
  });
  const cover = { background: { color: theme.cover } };
  // On a cover of the same color, it could not be seen.
  const onCover = mix(theme.accent, WHITE, 0.35);
  deck.defineSlideMaster({
    ...{ title: "OPENING", ...cover },
    objects: [strip(onCover, 0.22), title({ y: 1.6, h: 2 }, 44, WHITE)],
  });
  deck.defineSlideMaster({
    ...{ title: "PICTURE", ...cover },
    objects: [
      strip(onCover, 0.22),
      title({ y: 1.2, h: 2.4, w: 6.4 }, 40, WHITE),
    ],
  });
  deck.defineSlideMaster({
    ...{ title: "PART", ...cover },
    objects: [strip(onCover, 0.22), title({ y: 1.9, h: 1.7 }, 38, WHITE)],
  });
  deck.defineSlideMaster({
    ...{ title: "CONTENT", background: { color: theme.background } },
    objects: [
      strip(theme.accent, 0.12),
      title({ y: 0.4, h: 0.95 }, 30, theme.title, "middle"),
    ],
    slideNumber: {
      ...{ x: 12.2, y: 7, w: 0.6, h: 0.3, align: "right" },
      ...{ fontFace: theme.bodyFont, fontSize: 11, color: theme.muted },
    },
  });
}

/** Fills a box and cuts off what is too much, on both sides the same. */
function coverWith(
  slide: PptxGenJS.Slide,
  image: ImageBlock,
  { pictureOf }: Design,
): void {
  const picture = pictureOf(image);
  const { x, y, w, h } = COVER_PICTURE;
  const scale = Math.max(w / picture.width, h / picture.height);
  const full = { w: picture.width * scale, h: picture.height * scale };
  slide.addImage({
    ...{ data: dataOf(picture), altText: image.alt, x, y, ...full },
    sizing: {
      ...{ type: "crop", x: (full.w - w) / 2, y: (full.h - h) / 2, w, h },
    },
  });
}

export async function writePptx(
  blocks: Block[],
  design: Design,
): Promise<Uint8Array> {
  const { theme } = design;
  const deck = new PptxGenJS();
  deck.layout = "LAYOUT_WIDE";
  deck.title = titleOf(blocks) ?? "";
  deck.author = "";
  deck.company = "";
  deck.theme = { headFontFace: theme.headFont, bodyFontFace: theme.bodyFont };
  defineMasters(deck, theme);

  const slides = splitSlides(blocks);
  // Where # is used for every slide, it says nothing about parts.
  const hasParts = slides.some(({ level }) => level === 2);
  slides.forEach((content, at) => {
    const texts = content.blocks.filter(({ kind }) => kind === "paragraph");
    const [image, ...others] = content.blocks.filter(
      (block) => block.kind !== "paragraph",
    );
    const isCover =
      others.length === 0 &&
      (at === 0
        ? !image || image.kind === "image"
        : !image && hasParts && content.level === 1);
    const slide = deck.addSlide({
      masterName: !isCover
        ? "CONTENT"
        : image
          ? "PICTURE"
          : at === 0
            ? "OPENING"
            : "PART",
    });
    slide.addText(plain(content.title), { placeholder: "title" });
    if (!isCover) new SlideWriter(slide, at + 1, design).write(content.blocks);
    else {
      if (image?.kind === "image") coverWith(slide, image, design);
      const soft = { ...theme, text: mix(theme.cover, WHITE, 0.82) };
      if (texts.length > 0)
        slide.addText(
          texts.flatMap((block) => paragraphsOf(block, 22, soft)),
          {
            ...{ x: LEFT, y: 3.85, w: image ? 6.4 : WIDTH, h: 2 },
            ...{ margin: 0, valign: "top" },
          },
        );
    }
    if (content.notes.length > 0) slide.addNotes(content.notes.join("\n"));
  });
  return withoutRepeats(
    (await deck.write({ outputType: "uint8array" })) as Uint8Array,
  );
}

/**
 * pptxgenjs repeats the settings of a paragraph after each of its runs. The
 * format allows them only at the start, and there the last ones win: an item
 * with a bold word would lose its bullet.
 */
function withoutRepeats(deck: Uint8Array): Uint8Array {
  const files = unzipSync(deck);
  for (const name of Object.keys(files))
    if (/^ppt\/slides\/[^/]+\.xml$/.test(name))
      files[name] = strToU8(
        strFromU8(files[name]).replace(
          /(<\/a:r>|<a:br\/>)<a:pPr\b[^>]*?(?:\/>|>.*?<\/a:pPr>)/gs,
          "$1",
        ),
      );
  return zipSync(files);
}
