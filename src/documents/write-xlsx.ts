import { packArchive } from "./archive";
import { plain, type Block, type Table } from "./blocks";
import { DAY_MS, FIRST_DAY, columnName } from "./sheet";
import { escapeXml } from "./xml";

const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RELATIONS =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE = "http://schemas.openxmlformats.org/package/2006";
const TYPES = "application/vnd.openxmlformats-officedocument.spreadsheetml";
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

const MAX_SHEET_NAME = 31;
const MAX_CELL_CHARS = 32_767;
const MAX_COLUMN_WIDTH = 60;

type Sheet = { name: string; table: Table };

/** Positions in the list of formats in `STYLES`. */
const STYLE = { heading: 1, percent: 2, date: 3 };

const STYLES = `${HEAD}<styleSheet xmlns="${MAIN}"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1F3864"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

/** They can send what is in the sheet to others, or start programs. */
const REACHES_OUT =
  /\b(?:WEBSERVICE|IMAGE|HYPERLINK|RTD|CALL|REGISTER(?:\.ID)?|EXEC|FILTERXML|IMPORT\w+)\s*\(|\||\[/i;

/** Give more than one value, which a cell without more settings cannot show. */
const SPILLS =
  /\b(?:FILTER|SORT|SORTBY|UNIQUE|SEQUENCE|RANDARRAY|TEXTSPLIT|VSTACK|HSTACK)\s*\(/i;

/** Excel only knows newer functions by their long names in a file. */
const NEWER =
  /(?<![\w.])(XLOOKUP|XMATCH|TEXTJOIN|CONCAT|IFS|SWITCH|MAXIFS|MINIFS|LET|IFNA|DAYS|STDEV\.[SP]|VAR\.[SP]|PERCENTILE\.(?:INC|EXC)|QUARTILE\.(?:INC|EXC)|RANK\.(?:EQ|AVG)|MODE\.SNGL|NORM\.(?:S\.)?(?:DIST|INV))(?=\s*\()/gi;

function formulaOf(text: string, at: string): string {
  if (REACHES_OUT.test(text))
    throw new Error(
      `The formula in ${at} could reach other files or the web. If it was meant as text, write it without the = at the start.`,
    );
  if (SPILLS.test(text))
    throw new Error(
      `The formula in ${at} gives more than one value, which is not supported. Write the values, or a formula for each cell.`,
    );
  // Names in quotes, such as those of sheets, stay as they are.
  return text
    .slice(1)
    .split(/("[^"]*"|'[^']*')/)
    .map((part, index) =>
      index % 2
        ? part
        : part.replace(NEWER, (name) => `_xlfn.${name.toUpperCase()}`),
    )
    .join("");
}

function dateNumber(text: string): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return undefined;
  const time = Date.parse(`${text}T00:00:00Z`);
  // Excel counts from 1900, and gets the first two months of it wrong.
  return text < "1900-03-01" || Number.isNaN(time)
    ? undefined
    : (time - FIRST_DAY) / DAY_MS;
}

function cellXml(text: string, at: string, isHeading: boolean): string {
  if (text === "") return "";
  const number = (value: number, style?: number) =>
    `<c r="${at}"${style ? ` s="${style}"` : ""}><v>${value}</v></c>`;
  if (!isHeading) {
    if (/^=./.test(text))
      return `<c r="${at}"><f>${escapeXml(formulaOf(text, at))}</f></c>`;
    // Not such as 007 or 4111111111111111, where digits would get lost.
    if (/^-?(0|[1-9]\d{0,14})(\.\d{1,14})?$/.test(text))
      return number(Number(text));
    if (/^-?\d{1,12}(\.\d{1,10})?\s?%$/.test(text))
      // Without the small errors of a division.
      return number(Number(`${text.replace(/\s?%$/, "")}e-2`), STYLE.percent);
    const date = dateNumber(text);
    if (date !== undefined) return number(date, STYLE.date);
  }
  if (text.length > MAX_CELL_CHARS)
    throw new Error(
      `The text in ${at} has ${text.length} characters. A cell holds at most ${MAX_CELL_CHARS}.`,
    );
  return `<c r="${at}" t="inlineStr"${isHeading ? ` s="${STYLE.heading}"` : ""}><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
}

function sheetXml({ table: { rows } }: Sheet): string {
  const texts = rows.map((row) => row.map((cell) => plain(cell).trim()));
  const columns = texts[0].map((_, column) => {
    const longest = Math.max(
      ...texts.map((row) =>
        // What a formula gives is shorter than the formula.
        row[column].startsWith("=") ? 10 : row[column].length,
      ),
    );
    const width = Math.min(MAX_COLUMN_WIDTH, Math.max(8, longest)) + 3;
    return `<col min="${column + 1}" max="${column + 1}" width="${width}" customWidth="1"/>`;
  });
  const body = texts.map(
    (row, at) =>
      `<row r="${at + 1}">${row.map((text, column) => cellXml(text, `${columnName(column)}${at + 1}`, at === 0)).join("")}</row>`,
  );
  const last = `${columnName(texts[0].length - 1)}${texts.length}`;
  return `${HEAD}<worksheet xmlns="${MAIN}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${columns.join("")}</cols><sheetData>${body.join("")}</sheetData><autoFilter ref="A1:${last}"/></worksheet>`;
}

function splitSheets(blocks: Block[]): Sheet[] {
  const sheets: Sheet[] = [];
  let name: string | undefined;
  for (const block of blocks) {
    if (block.kind === "heading") name = plain(block.runs).trim();
    else if (block.kind === "table") {
      sheets.push({ name: name || `Sheet ${sheets.length + 1}`, table: block });
      name = undefined;
    } else if (block.kind !== "rule")
      throw new Error(
        "A workbook has only headings, which name the sheets, and one table below each. Put other text into a cell, or leave it out.",
      );
  }
  if (sheets.length === 0)
    throw new Error("There is no table. Every sheet needs one.");
  return sheets.map((sheet, at) => {
    const problem =
      sheet.name.length > MAX_SHEET_NAME
        ? `has more than ${MAX_SHEET_NAME} characters`
        : /[\\/?*[\]:]|^'|'$/.test(sheet.name)
          ? "has a character that Excel does not allow there: \\ / ? * [ ] : or a ' at the start or end"
          : sheets
                .slice(0, at)
                .some(
                  ({ name: other }) =>
                    other.toLowerCase() === sheet.name.toLowerCase(),
                )
            ? "is used twice"
            : undefined;
    if (problem) throw new Error(`The sheet name '${sheet.name}' ${problem}.`);
    return sheet;
  });
}

/** Excel works out the formulas when it opens the file. */
export function writeXlsx(blocks: Block[]): Uint8Array {
  const sheets = splitSheets(blocks);
  const each = (text: (sheet: Sheet, number: number) => string): string =>
    sheets.map((sheet, at) => text(sheet, at + 1)).join("");
  return packArchive({
    "[Content_Types].xml": `${HEAD}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${TYPES}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${TYPES}.styles+xml"/>${each((_, number) => `<Override PartName="/xl/worksheets/sheet${number}.xml" ContentType="${TYPES}.worksheet+xml"/>`)}</Types>`,
    "_rels/.rels": `${HEAD}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${RELATIONS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${RELATIONS}"><sheets>${each(({ name }, number) => `<sheet name="${escapeXml(name)}" sheetId="${number}" r:id="rId${number}"/>`)}</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`,
    "xl/_rels/workbook.xml.rels": `${HEAD}<Relationships xmlns="${PACKAGE}/relationships">${each((_, number) => `<Relationship Id="rId${number}" Type="${RELATIONS}/worksheet" Target="worksheets/sheet${number}.xml"/>`)}<Relationship Id="rId${sheets.length + 1}" Type="${RELATIONS}/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml": STYLES,
    ...Object.fromEntries(
      sheets.map((sheet, at) => [
        `xl/worksheets/sheet${at + 1}.xml`,
        sheetXml(sheet),
      ]),
    ),
  });
}
