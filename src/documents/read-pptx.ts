import type { Archive } from "./archive";
import { markdownTable } from "./markdown-table";
import { allText, child, findAll, type XmlNode } from "./xml";

function paragraphText(node: XmlNode): string {
  return node.children
    .map((each) =>
      each.name === "br"
        ? "\n"
        : each.name === "r" || each.name === "fld"
          ? findAll(each, "t").map(allText).join("")
          : "",
    )
    .join("");
}

const paragraphs = (node: XmlNode): string[] =>
  findAll(node, "p")
    .map(paragraphText)
    .filter((text) => text.trim() !== "");

const kindOf = (shape: XmlNode): string | undefined =>
  child(shape, "nvSpPr", "nvPr", "ph")?.attributes.type;

/** Numbers, dates and footers that are on every slide. */
const FURNITURE = new Set(["sldNum", "dt", "ftr", "hdr"]);

function slideText(slide: XmlNode): { title: string; lines: string[] } {
  let title = "";
  const lines: string[] = [];
  for (const shape of findAll(slide, "sp", "graphicFrame", "pic")) {
    const kind = kindOf(shape);
    if (kind && FURNITURE.has(kind)) continue;
    if (shape.name === "pic") lines.push("[picture]");
    else if (shape.name === "graphicFrame") {
      const [table] = findAll(shape, "tbl");
      lines.push(
        table
          ? markdownTable(
              findAll(table, "tr").map((row) =>
                findAll(row, "tc").map((cell) => paragraphs(cell).join(" ")),
              ),
            )
          : "[chart or diagram]",
      );
    } else if (!title && (kind === "title" || kind === "ctrTitle"))
      title = paragraphs(shape).join(" ").replace(/\s+/g, " ");
    else
      for (const paragraph of findAll(shape, "p")) {
        const text = paragraphText(paragraph);
        if (!text.trim()) continue;
        const settings = child(paragraph, "pPr");
        const depth = Number(settings?.attributes.lvl ?? 0);
        const isItem =
          depth > 0 ||
          child(settings, "buChar") !== undefined ||
          child(settings, "buAutoNum") !== undefined;
        lines.push(`${isItem ? `${"  ".repeat(depth)}- ` : ""}${text}`);
      }
  }
  return { title, lines };
}

export function readPptx(archive: Archive): string {
  const main = archive.mainPart();
  const parts = archive.related(main);
  const presentation = archive.xml(main);
  const slides = (presentation ? findAll(presentation, "sldId") : []).flatMap(
    ({ attributes }) => parts.get(attributes["r:id"]) ?? [],
  );
  if (slides.length === 0) throw new Error("The presentation has no slides.");
  return slides
    .map(({ path }, at) => {
      const slide = archive.xml(path);
      const { title, lines } = slide
        ? slideText(slide)
        : { title: "", lines: [] };
      const notes = [...archive.related(path).values()]
        .filter(({ type }) => type === "notesSlide")
        .flatMap((part) => archive.xml(part.path) ?? [])
        .flatMap((part) => findAll(part, "sp"))
        .filter((shape) => kindOf(shape) === "body")
        .flatMap(paragraphs)
        .map((text) => `> ${text}`);
      return [
        `## Slide ${at + 1}${title ? `: ${title}` : ""}`,
        ...lines,
        ...(notes.length > 0 ? ["", ...notes] : []),
      ].join("\n");
    })
    .join("\n\n");
}
