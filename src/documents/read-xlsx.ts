import type { Archive } from "./archive";
import { longest, markdownTable } from "./markdown-table";
import {
  DAY_MS,
  FIRST_DAY,
  FIRST_DAY_1904,
  columnName,
  columnOf,
} from "./sheet";
import { allText, child, findAll, type XmlNode } from "./xml";

/** The formats for dates and times that every program knows by number. */
const isDateId = (id: number): boolean =>
  (id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 47);

/** Whether each cell style shows a number as a date. */
function dateStyles(styles: XmlNode | undefined): boolean[] {
  if (!styles) return [];
  const own = new Map(
    findAll(styles, "numFmt").map(({ attributes }) => [
      Number(attributes.numFmtId),
      // Without texts and colors, which can have the same letters.
      /[ymdhs]/i.test(
        attributes.formatCode.replace(/"[^"]*"|\\.|\[(?!h|m|s)[^\]]*\]/gi, ""),
      ),
    ]),
  );
  const [formats] = findAll(styles, "cellXfs");
  return (formats ? findAll(formats, "xf") : []).map(({ attributes }) => {
    const id = Number(attributes.numFmtId ?? 0);
    return own.get(id) ?? isDateId(id);
  });
}

function dateText(days: number, firstDay: number): string {
  const time = new Date(firstDay + Math.round(days * DAY_MS));
  if (Number.isNaN(time.getTime())) return String(days);
  const [date, clock] = time.toISOString().slice(0, 19).split("T");
  if (days < 1) return clock;
  return clock === "00:00:00" ? date : `${date} ${clock}`;
}

/** The text in shared and inline strings, without help for pronouncing it. */
const stringText = (node: XmlNode): string =>
  node.name === "rPh"
    ? ""
    : node.name === "t"
      ? allText(node)
      : node.children.map(stringText).join("");

export function readXlsx(archive: Archive): string {
  const main = archive.mainPart();
  const parts = archive.related(main);
  const partOf = (type: string): XmlNode | undefined => {
    const path = [...parts.values()].find((part) => part.type === type)?.path;
    return path === undefined ? undefined : archive.xml(path);
  };
  const workbook = archive.xml(main);
  const book = workbook && child(workbook, "workbook");
  const strings = partOf("sharedStrings");
  const shared = strings ? findAll(strings, "si").map(stringText) : [];
  const isDate = dateStyles(partOf("styles"));
  const uses1904 = ["1", "true"].includes(
    child(book, "workbookPr")?.attributes.date1904 ?? "",
  );
  const firstDay = uses1904 ? FIRST_DAY_1904 : FIRST_DAY;

  const valueOf = (cell: XmlNode): string => {
    const { t: type, s: style } = cell.attributes;
    const inline = child(cell, "is");
    if (inline) return stringText(inline);
    const value = child(cell, "v");
    if (!value) return "";
    const text = allText(value);
    if (type === "s") return shared[Number(text)] ?? "";
    if (type === "b") return text === "1" ? "TRUE" : "FALSE";
    if (type === "str" || type === "e" || type === "d") return text;
    return isDate[Number(style ?? 0)] ? dateText(Number(text), firstDay) : text;
  };
  const cellText = (cell: XmlNode): string => {
    const value = valueOf(cell);
    const formula = child(cell, "f");
    const text = formula && allText(formula).replaceAll("_xlfn.", "");
    if (!text) return value;
    return value ? `${value} (=${text})` : `=${text}`;
  };

  return (book ? findAll(book, "sheet") : [])
    .map(({ attributes }) => {
      const path = parts.get(attributes["r:id"])?.path;
      const sheet = path === undefined ? undefined : archive.xml(path);
      const rows = (sheet ? findAll(sheet, "row") : []).map((row, at) => {
        const cells: string[] = [];
        for (const cell of findAll(row, "c")) {
          const column = cell.attributes.r
            ? columnOf(cell.attributes.r)
            : cells.length;
          // Holes stay undefined, and are shown as empty cells.
          cells[column] = cellText(cell);
        }
        return { number: Number(row.attributes.r ?? at + 1), cells };
      });
      const filled = rows.filter(({ cells }) => cells.some(Boolean));
      const width = longest(filled.map(({ cells }) => cells));
      const heading = `## Sheet: ${attributes.name}${attributes.state && attributes.state !== "visible" ? " (hidden)" : ""}`;
      if (width === 0) return `${heading}\n(empty)`;
      return `${heading}\n${markdownTable([
        // With the names of rows and columns, formulas can be followed.
        ["", ...Array.from({ length: width }, (_, at) => columnName(at))],
        ...filled.map(({ number, cells }) => [String(number), ...cells]),
      ])}`;
    })
    .join("\n\n");
}
