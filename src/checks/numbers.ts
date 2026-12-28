import { webAddresses, withoutCode } from "./links";

/** A number in a text, with everything that it can mean. */
export type Figure = {
  /** As the reader sees it. */
  text: string;
  /** "1.234" is a thousand and more in some languages, and one and a bit in others. */
  readings: { value: number; decimals: number }[];
  isPercent: boolean;
  /** What the word behind it stands for: 1,000,000 in "3 million". */
  unit: number;
};

const UNITS: [RegExp, number][] = [
  [/^(?:k|thousand|tsd)\b/i, 1e3],
  [/^(?:m|mio|mn|million(?:en|s)?)\b/i, 1e6],
  [/^(?:b|bn|mrd|billion(?:en|s)?|milliarden?)\b/i, 1e9],
  [/^(?:lakhs?)\b/i, 1e5],
  [/^(?:crores?|cr)\b/i, 1e7],
];

const DATES =
  /\b\d{4}-\d{1,2}(?:-\d{1,2})?(?:T[\d:.]+Z?)?\b|\b\d{1,2}[./]\d{1,2}[./]\d{2,4}\b|\b\d{1,2}:\d{2}(?::\d{2})?\b/g;
/** Not part of a name such as "H100", a version such as "1.2.3" or a phone number. */
const NUMBER =
  /(?<![\p{L}\d_#/.,+-])(?:(?<=^|[\s(|:=~≈<>])[-−+])?(\d+(?:[.,'’\u00a0\u202f]\d+)*)(?![\p{L}\d_/]*[\d_/])(?!-\d)/gu;

/** What a number can mean, by the usual ways to write one. */
export function readingsOf(digits: string): Figure["readings"] {
  const signs = [...digits.matchAll(/\D/g)].map(([sign]) => sign);
  const parts = digits.split(/\D/);
  const whole = { value: Number(parts.join("")), decimals: 0 };
  const last = parts.at(-1)!;
  if (signs.length === 0) return [whole];
  const decimal = {
    value: Number(`${parts.slice(0, -1).join("")}.${last}`),
    decimals: last.length,
  };
  // Indian numbers have groups of two in front of the last three.
  const isGrouped = parts
    .slice(1)
    .every(
      ({ length }, at, all) =>
        length === 3 || (length === 2 && at < all.length - 1),
    );
  const allSame = signs.every((sign) => sign === signs[0]);
  if (allSame && isGrouped)
    return signs.length === 1 && /[.,]/.test(signs[0]!)
      ? [whole, decimal]
      : [whole];
  if (signs.length === 1) return [decimal];
  // 1,234.50 has one sign for groups, and another one for the decimals.
  const isDecimal =
    signs.slice(0, -1).every((sign) => sign === signs[0]) &&
    signs.at(-1) !== signs[0];
  return isDecimal ? [decimal] : [];
}

/** All numbers in a text, but no dates, times, addresses or versions. */
export function figuresIn(text: string): Figure[] {
  const plain = webAddresses(text)
    .reduce((rest, address) => rest.replaceAll(address, " "), text)
    .replace(DATES, " ");
  return [...plain.matchAll(NUMBER)].flatMap((match) => {
    const [all, digits] = match;
    const readings = readingsOf(digits!);
    if (readings.length === 0) return [];
    const after = plain
      .slice(match.index + all.length)
      .match(/^[\s\u00a0\u202f]?(\S*)/)![1]!;
    const isPercent = /^(?:%|percent|prozent)/i.test(after);
    const unit = UNITS.find(([word]) => word.test(after))?.[1] ?? 1;
    return [
      {
        text: `${digits}${isPercent ? "%" : unit > 1 ? ` ${after.replace(/\W+$/, "")}` : ""}`,
        readings,
        isPercent,
        unit,
      },
    ];
  });
}

/** Small and round ones are everywhere: a list of 3, 10 minutes, page 12. */
function isTelling({ readings, isPercent, unit }: Figure): boolean {
  const { value, decimals } = readings[0]!;
  if (decimals > 0 || unit > 1) return true;
  if (value >= 1900 && value <= 2100) return false;
  if (isPercent) return value > 0 && value !== 100;
  return value >= 100 && !/^[1-9]0+$/.test(String(value));
}

const near = (a: number, b: number, decimals: number): boolean =>
  Math.abs(a - b) <= 0.5 * 10 ** -decimals + 1e-9 * Math.abs(a);

/** The numbers that the agent has seen, to look others up in. */
export class SeenNumbers {
  private readonly sorted: number[];

  constructor(texts: string[]) {
    const values = new Set<number>();
    for (const text of texts)
      for (const { readings, unit } of figuresIn(text))
        for (const { value } of readings) values.add(value).add(value * unit);
    // In a CSV file "Room,410,275" has two numbers, and in a source each counts.
    for (const text of texts)
      for (const [digits] of text.matchAll(/\d+(?:\.\d+)?/g))
        values.add(Number(digits));
    this.sorted = [...values].sort((a, b) => a - b);
  }

  /** Also if the text says it with fewer digits, or as a share. */
  has({ readings, isPercent, unit }: Figure): boolean {
    return readings.some(
      ({ value, decimals }) =>
        this.isNear(value, 0.5 * 10 ** -decimals) ||
        (unit > 1 && this.isNear(value * unit, 0.5 * unit * 10 ** -decimals)) ||
        (isPercent && this.isNear(value / 100, 0.005 * 10 ** -decimals)),
    );
  }

  private isNear(value: number, range: number): boolean {
    const least = value - range - 1e-9 * Math.abs(value);
    let [from, to] = [0, this.sorted.length];
    while (from < to) {
      const middle = (from + to) >> 1;
      if (this.sorted[middle]! < least) from = middle + 1;
      else to = middle;
    }
    const found = this.sorted[from];
    return (
      found !== undefined && found <= value + range + 1e-9 * Math.abs(value)
    );
  }
}

const TOTAL =
  /^\W*(?:grand |sub-?|zwischen|gesamt)?(?:total|sum|summe|gesamt|gesamtsumme|gesamtbetrag|suma|somme|totale)\b/i;
/** A total of something else than the rows above. */
const OTHER_TOTAL = /average|mean|median|schnitt|previous|last year|vorjahr/i;

type Row = string[];

/** The tables of a Markdown text, without the line under the headings. */
export function tablesIn(markdown: string): Row[][] {
  const tables: Row[][] = [];
  let table: Row[] = [];
  for (const line of [...withoutCode(markdown).split("\n"), ""]) {
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const cells = line
        .trim()
        .slice(1, -1)
        .split(/(?<!\\)\|/);
      if (!cells.every((cell) => /^\s*:?-+:?\s*$/.test(cell)))
        table.push(cells.map((cell) => cell.replace(/[*_]{2}/g, "").trim()));
    } else if (table.length > 0) {
      tables.push(table);
      table = [];
    }
  }
  return tables;
}

/** The number of a cell that has nothing else than one, and perhaps a unit. */
function cellFigure(cell = ""): Figure | undefined {
  if (cell.startsWith("=")) return undefined;
  const figures = figuresIn(cell);
  return figures.length === 1 &&
    cell.replace(/[\p{L}\s]/gu, "").length <= figures[0]!.text.length + 4
    ? figures[0]
    : undefined;
}

const signed = (cell: string, value: number): number =>
  /^\W*[-−]|^\(.*\)$/.test(cell) ? -value : value;

export type Total = {
  /** The name of its row, and what it says. */
  name: string;
  figure: Figure;
  isRight: boolean;
};

const MAX_COMBINED = 12;

/**
 * Looks at rows that are named as a total. They may hold the sum of all rows
 * above, of those since the last total, or of a subtotal and what comes on top.
 */
function totalsIn(table: Row[]): Total[] {
  const totals: Total[] = [];
  const isTotal = (row: Row) => TOTAL.test(row.find(Boolean) ?? "");
  const width = Math.max(...table.map(({ length }) => length));
  for (let column = 1; column < width; column++) {
    const above: { value: number; decimals: number; isTotal: boolean }[] = [];
    for (const row of table) {
      const cell = row[column] ?? "";
      const figure = cellFigure(cell);
      if (!figure) continue;
      const values = figure.readings.map((reading) => ({
        ...reading,
        value: signed(cell, reading.value),
      }));
      const name = row.find(Boolean)!;
      if (
        isTotal(row) &&
        !figure.isPercent &&
        !OTHER_TOTAL.test(name) &&
        above.filter((each) => !each.isTotal).length > 1
      ) {
        const plain = above.filter((each) => !each.isTotal);
        const last = above.findLastIndex((each) => each.isTotal);
        const sums = [
          plain,
          above.slice(last + 1),
          last < 0 ? [] : above.slice(last),
          above.filter((each) => each.isTotal),
        ].filter(({ length }) => length > 0);
        const isRight = sums.some((parts) => {
          const sum = parts.reduce((all, { value }) => all + value, 0);
          // Each of the parts may be rounded.
          const decimals = Math.min(...parts.map((part) => part.decimals));
          const slack = parts.length * 0.5 * 10 ** -decimals;
          return values.some(({ value, decimals: own }) =>
            decimals === 0 &&
            own === 0 &&
            parts.every(({ value: part }) => Number.isInteger(part))
              ? value === sum ||
                (parts.length > 2 && Math.abs(value - sum) <= 1)
              : Math.abs(value - sum) <= slack + 1e-6,
          );
        });
        totals.push({ name, figure: { ...figure, text: cell }, isRight });
      }
      above.push({ ...values[0]!, isTotal: isTotal(row) });
    }
  }
  return totals;
}

export const totalsOf = (markdown: string): Total[] =>
  tablesIn(markdown).flatMap(totalsIn);

/** What a reader can work out from the numbers next to it. */
function isWorkedOut(figure: Figure, others: number[]): boolean {
  const is = (result: number) =>
    figure.readings.some(({ value, decimals }) =>
      near(Math.abs(result), value, decimals),
    );
  return others.some((a, at) =>
    others.some(
      (b, other) =>
        at !== other &&
        (is(a + b) ||
          is(a - b) ||
          is(a * b) ||
          is((a * b) / 100) ||
          (b !== 0 &&
            (is(a / b) || is((a / b) * 100) || is(((a - b) / b) * 100)))),
    ),
  );
}

/** The numbers of a table that follow from others in it. */
function workedOut(markdown: string): Set<string> {
  const found = new Set<string>();
  for (const table of tablesIn(markdown)) {
    table.forEach((row, line) =>
      row.forEach((cell, column) => {
        const figure = cellFigure(cell);
        if (!figure || !isTelling(figure)) return;
        const valueIn = (other?: string) =>
          cellFigure(other)?.readings[0]!.value;
        const rowValues = row.filter((_, at) => at !== column).map(valueIn);
        const columnValues = table
          .slice(Math.max(0, line - 6), line)
          .map((each) => valueIn(each[column]));
        // A tax or a discount has its rate in the name of the row.
        const rates = figuresIn(row[0] ?? "").map(
          ({ readings }) => readings[0]!.value,
        );
        const isKnown = (value?: number): value is number =>
          value !== undefined;
        if (
          isWorkedOut(
            figure,
            rowValues.filter(isKnown).slice(0, MAX_COMBINED),
          ) ||
          isWorkedOut(figure, [...columnValues.filter(isKnown), ...rates])
        )
          found.add(figure.text);
      }),
    );
    for (const { figure, isRight } of totalsIn(table))
      if (isRight)
        for (const { text } of figuresIn(figure.text)) found.add(text);
  }
  return found;
}

/** Numbers in a text that nothing explains which the agent has seen. */
export function unknownNumbers(markdown: string, seen: SeenNumbers): string[] {
  const text = withoutCode(markdown);
  const explained = workedOut(text);
  return [
    ...new Set(
      figuresIn(text)
        .filter(
          (figure) =>
            isTelling(figure) &&
            !explained.has(figure.text) &&
            !seen.has(figure),
        )
        .map((figure) => figure.text),
    ),
  ];
}
