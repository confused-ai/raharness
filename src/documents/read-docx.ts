import type { Archive } from "./archive";
import { markdownTable } from "./markdown-table";
import { child, findAll, type XmlNode } from "./xml";

/** What was deleted, and copies for old programs of what is there already. */
const SKIPPED = new Set(["del", "moveFrom", "Fallback", "instrText"]);

function inlineText(node: XmlNode): string {
  if (SKIPPED.has(node.name)) return "";
  switch (node.name) {
    case "t":
      return node.children.map(({ text }) => text).join("");
    case "tab":
      return "\t";
    case "br":
    case "cr":
      return "\n";
    case "noBreakHyphen":
      return "-";
    case "drawing":
    case "pict": {
      // Text boxes are drawings with paragraphs in them.
      const inside = findAll(node, "txbxContent")
        .flatMap((box) => findAll(box, "p").map(inlineText))
        .filter(Boolean);
      return inside.length > 0 ? inside.join("\n") : "[picture]";
    }
    case "footnoteReference":
    case "endnoteReference":
      return `[^${node.attributes.id}]`;
    // Its settings are no text.
    case "pPr":
    case "rPr":
      return "";
    default:
      return node.children.map(inlineText).join("");
  }
}

/** Word may give styles other ids in other languages, but the names stay. */
function headingStyles(styles: XmlNode | undefined): Map<string, number> {
  const levels = new Map<string, number>();
  for (const style of styles ? findAll(styles, "style") : []) {
    const name = child(style, "name")?.attributes.val?.toLowerCase() ?? "";
    const id = style.attributes.styleId;
    const level = /^heading ([1-6])$/.exec(name)?.[1];
    if (level) levels.set(id, Number(level));
    else if (name === "title") levels.set(id, 0);
  }
  return levels;
}

const isOn = (node: XmlNode | undefined): boolean =>
  node !== undefined && !["0", "false"].includes(node.attributes.val);

export function readDocx(archive: Archive): string {
  const main = archive.mainPart();
  const parts = [...archive.related(main).values()];
  const partOf = (type: string): XmlNode | undefined => {
    const path = parts.find((part) => part.type === type)?.path;
    return path === undefined ? undefined : archive.xml(path);
  };
  const levels = headingStyles(partOf("styles"));
  const document = archive.xml(main);
  const body = document && child(document, "document", "body");
  if (!body) throw new Error("The document has no content that can be read.");

  const usedStyles = findAll(body, "pStyle").map(({ attributes }) =>
    levels.get(attributes.val),
  );
  // Below a title, the first level of headings is the second one.
  const extra = usedStyles.includes(0) ? 1 : 0;

  const paragraph = (node: XmlNode): string => {
    const settings = child(node, "pPr");
    const text = inlineText(node).trimEnd();
    if (!text.trim()) return "";
    const level = levels.get(child(settings, "pStyle")?.attributes.val ?? "");
    if (level !== undefined)
      return `${"#".repeat(Math.max(1, level + extra))} ${text}`;
    const list = child(settings, "numPr");
    if (!list || child(list, "numId")?.attributes.val === "0") return text;
    const depth = Number(child(list, "ilvl")?.attributes.val ?? 0);
    return `${"  ".repeat(depth)}- ${text}`;
  };

  const cellText = (cell: XmlNode): string =>
    blocks(cell).join(" ").replace(/\s+/g, " ");

  /** Paragraphs and tables, also those in containers such as content controls. */
  function blocks(node: XmlNode): string[] {
    return node.children.flatMap((each): string[] => {
      if (SKIPPED.has(each.name)) return [];
      if (each.name === "p") return [paragraph(each)];
      if (each.name === "tbl")
        return [
          "",
          markdownTable(
            findAll(each, "tr")
              .filter((row) => !isOn(child(row, "trPr", "del")))
              .map((row) => findAll(row, "tc").map(cellText)),
          ),
          "",
        ];
      return blocks(each);
    });
  }

  const notes = ["footnotes", "endnotes"].flatMap((type) => {
    const part = partOf(type);
    return (part ? findAll(part, "footnote", "endnote") : [])
      .filter(({ attributes }) => attributes.type === undefined)
      .map((note) => `[^${note.attributes.id}]: ${cellText(note)}`);
  });
  return [...blocks(body), "", ...notes].join("\n");
}
