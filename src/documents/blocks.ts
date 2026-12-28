import type { Token, Tokens } from "marked";
import { markdownTokens } from "../markdown";

/** A piece of text that looks the same all through. */
export type Run = {
  text: string;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
  link?: string;
};

type Style = Omit<Run, "text">;

export type ListItem = {
  depth: number;
  /** The number of the item, or undefined for a bullet. */
  number?: number;
  runs: Run[];
};

export type Table = {
  kind: "table";
  align: ("left" | "center" | "right" | null)[];
  /** The first row has the headings. All rows have the same length. */
  rows: Run[][][];
};

export const CHART_TYPES = [
  "column",
  "bar",
  "line",
  "area",
  "pie",
  "doughnut",
] as const;

export type Chart = {
  kind: "chart";
  type: (typeof CHART_TYPES)[number];
  /** The same numbers, for formats without charts. */
  table: Table;
  labels: string[];
  series: { name: string; values: number[] }[];
  /** How Office shows the numbers, such as 0%. */
  format: string;
};

export type ImageBlock = {
  kind: "image";
  /** As written in the Markdown. */
  path: string;
  /** For people who cannot see it. */
  alt: string;
  caption: string;
};

/** What documents can show. */
export type Block =
  | { kind: "heading"; level: number; runs: Run[] }
  | { kind: "paragraph"; runs: Run[] }
  | { kind: "list"; items: ListItem[] }
  | { kind: "code"; text: string }
  /** One entry for each paragraph. */
  | { kind: "quote"; paragraphs: Run[][] }
  | { kind: "rule" }
  | ImageBlock
  | Chart
  | Table;

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  "#39": "'",
  nbsp: "\u00a0",
};

const withoutEntities = (text: string): string =>
  text.replace(
    /&(amp|lt|gt|quot|#39|nbsp);/g,
    (_, name: string) => ENTITIES[name],
  );

export const plain = (runs: Run[]): string =>
  runs.map(({ text }) => text).join("");

const IMAGES =
  "Write an image as ![what it shows](file.png) on a line of its own, outside of lists, tables and quotes.";

function runsOf(tokens: Token[], style: Style = {}): Run[] {
  return tokens.flatMap((token): Run[] => {
    const inner = (more: Style): Run[] =>
      runsOf((token as Tokens.Generic).tokens ?? [], { ...style, ...more });
    switch (token.type) {
      case "strong":
        return inner({ bold: true });
      case "em":
        return inner({ italic: true });
      case "del":
        return inner({ strike: true });
      case "link": {
        const { href } = token as Tokens.Link;
        // Others could start a program, or lead to a file of the reader.
        return inner(/^(https?|mailto):/i.test(href) ? { link: href } : {});
      }
      case "codespan":
        return [
          { ...style, code: true, text: (token as Tokens.Codespan).text },
        ];
      case "br":
        return [{ ...style, text: "\n" }];
      case "image":
        throw new Error(IMAGES);
      case "checkbox":
        return [];
      case "html": {
        const { raw } = token;
        if (/^<img\b/i.test(raw)) throw new Error(IMAGES);
        return [{ ...style, text: /^<br\s*\/?>$/i.test(raw) ? "\n" : raw }];
      }
      default: {
        const { tokens: parts, text = token.raw } = token as Tokens.Text;
        if (parts) return runsOf(parts, style);
        // A line break in Markdown is only a space.
        return [
          {
            ...style,
            text: withoutEntities(text).replace(/(?<!\s)\s*\n\s*/g, " "),
          },
        ];
      }
    }
  });
}

function itemsOf(list: Tokens.List, depth = 0): ListItem[] {
  return list.items.flatMap((item, at) => {
    const runs: Run[] = item.task
      ? [{ text: item.checked ? "[x] " : "[ ] " }]
      : [];
    const below: ListItem[] = [];
    for (const token of item.tokens) {
      if (token.type === "list")
        below.push(...itemsOf(token as Tokens.List, depth + 1));
      else if (token.type !== "space" && token.type !== "checkbox") {
        if (plain(runs).trim() && !item.task) runs.push({ text: "\n" });
        runs.push(
          ...(token.type === "code"
            ? [{ text: (token as Tokens.Code).text, code: true }]
            : runsOf([token])),
        );
      }
    }
    const number = list.ordered ? Number(list.start || 1) + at : undefined;
    return [{ depth, number, runs }, ...below];
  });
}

function blockOf(token: Token): Block[] {
  switch (token.type) {
    case "space":
    case "def":
      return [];
    case "heading": {
      const { depth, tokens } = token as Tokens.Heading;
      return [{ kind: "heading", level: depth, runs: runsOf(tokens) }];
    }
    case "list":
      return [{ kind: "list", items: itemsOf(token as Tokens.List) }];
    case "code": {
      const { lang = "", text } = token as Tokens.Code;
      const [name, type = ""] = lang.trim().toLowerCase().split(/\s+/);
      return [name === "chart" ? chartOf(type, text) : { kind: "code", text }];
    }
    case "hr":
      return [{ kind: "rule" }];
    case "blockquote": {
      const inside = blocksOf((token as Tokens.Blockquote).tokens);
      return [
        {
          kind: "quote",
          paragraphs: inside.flatMap((block) => textOf(block)),
        },
      ];
    }
    case "table": {
      const { header, rows, align } = token as Tokens.Table;
      return [
        {
          kind: "table",
          align,
          rows: [header, ...rows].map((row) =>
            row.map((cell) => runsOf(cell.tokens)),
          ),
        },
      ];
    }
    default: {
      const images = imagesOf(token);
      return images.length > 0
        ? images
        : [{ kind: "paragraph", runs: runsOf([token]) }];
    }
  }
}

/** The images of a paragraph that has nothing else. */
function imagesOf(token: Token): ImageBlock[] {
  const inside = (token as Tokens.Paragraph).tokens ?? [];
  const isGap = ({ type, raw }: Token) => type === "br" || !raw.trim();
  const images = inside.filter((each) => !isGap(each));
  if (!images.every(({ type }) => type === "image")) return [];
  return (images as Tokens.Image[]).map(({ href, text, title }) => ({
    kind: "image",
    path: href,
    alt: text,
    caption: title ?? "",
  }));
}

const NUMBER = /^([-+]?)([$€£]?)(\d[\d,]*(?:\.\d+)?|\.\d+)\s*(%?)$/;

/** Reads the table in a code block that starts with ```chart. */
function chartOf(type: string, markdown: string): Chart {
  const known = CHART_TYPES.find((each) => each === (type || "column"));
  if (!known)
    throw new Error(
      `There is no chart '${type}'. Use one of: ${CHART_TYPES.join(", ")}.`,
    );
  const [table, ...rest] = blocksOf(markdownTokens(markdown));
  if (table?.kind !== "table" || rest.length > 0 || table.rows.length < 2)
    throw new Error(
      "A chart needs one Markdown table: the first column has the labels, every other column the numbers of one series.",
    );
  const [head, ...rows] = table.rows.map((row) =>
    row.map((cell) => plain(cell).trim()),
  );
  if (head.length < 2) throw new Error("The chart has no column with numbers.");
  if (/pie|doughnut/.test(known) && head.length > 2)
    throw new Error(`A ${known} chart shows only one column of numbers.`);
  let format = "General";
  const numberOf = (text: string): number => {
    const [, sign, currency, digits, percent] = NUMBER.exec(text) ?? [];
    if (!digits)
      throw new Error(`The chart has '${text}' where a number belongs.`);
    if (currency)
      format = `"${currency}"#,##0${text.includes(".") ? ".00" : ""}`;
    else if (percent) format = text.includes(".") ? "0.0%" : "0%";
    else if (digits.includes(",") && format === "General") format = "#,##0";
    const value = Number(`${sign}${digits.replaceAll(",", "")}`);
    return percent ? value / 100 : value;
  };
  return {
    ...{ kind: "chart", type: known, table },
    labels: rows.map(([label]) => label),
    series: head.slice(1).map((name, at) => ({
      name,
      values: rows.map((row) => numberOf(row[at + 1])),
    })),
    format,
  };
}

const blocksOf = (tokens: Token[]): Block[] => tokens.flatMap(blockOf);

/** The text of a block, one entry for each paragraph, item or row. */
export function textOf(block: Block): Run[][] {
  switch (block.kind) {
    case "heading":
    case "paragraph":
      return [block.runs];
    case "list":
      return block.items.map(({ depth, number, runs }) => [
        {
          text: `${"  ".repeat(depth)}${number === undefined ? "•" : `${number}.`} `,
        },
        ...runs,
      ]);
    case "quote":
      return block.paragraphs;
    case "code":
      return block.text.split("\n").map((text) => [{ text, code: true }]);
    case "table":
      return block.rows.map((row) => [{ text: row.map(plain).join(" | ") }]);
    case "chart":
      return textOf(block.table);
    case "image":
      return block.caption ? [[{ text: block.caption }]] : [];
    case "rule":
      return [];
  }
}

/** Reads Markdown. Throws on what no document can show. */
export function parseBlocks(markdown: string): Block[] {
  const blocks = blocksOf(markdownTokens(markdown.replace(/^\uFEFF/, "")));
  if (blocks.length === 0) throw new Error("There is no content.");
  return blocks;
}

/** The text of the first heading, which names the document. */
export function titleOf(blocks: Block[]): string | undefined {
  const first = blocks.find((block) => block.kind === "heading");
  return first && plain(first.runs).trim();
}
