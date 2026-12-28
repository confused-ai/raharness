/** An element, or a text if it has no name. */
export type XmlNode = {
  name: string;
  attributes: Record<string, string>;
  children: XmlNode[];
  text: string;
};

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

const decoded = (text: string): string =>
  text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => {
    if (name) return NAMED[name] ?? all;
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });

/** For text and attributes. Leaves out what XML does not allow at all. */
export const escapeXml = (text: string): string =>
  text
    .replace(/[\0-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const PART =
  /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<!DOCTYPE[^>]*>|<(\/?)([^\s<>/]+)((?:\s+[^\s=<>/]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
const ATTRIBUTE = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/**
 * Reads the XML of Office files, which programs write. Names lose their
 * prefix: `w:p` and `a:p` are both `p`. No entities are defined or loaded.
 */
export function parseXml(xml: string): XmlNode {
  const root: XmlNode = { name: "", attributes: {}, children: [], text: "" };
  const open = [root];
  for (const [, cdata, closes, name, attributes, isEmpty, text] of xml.matchAll(
    PART,
  )) {
    const parent = open[open.length - 1];
    if (cdata !== undefined || text !== undefined)
      parent.children.push({
        name: "",
        attributes: {},
        children: [],
        text: cdata ?? decoded(text),
      });
    else if (closes) {
      if (open.length > 1) open.pop();
    } else if (name) {
      const node: XmlNode = {
        name: name.replace(/^.*:/, ""),
        attributes: {},
        children: [],
        text: "",
      };
      for (const [, key, double, single] of attributes.matchAll(ATTRIBUTE))
        node.attributes[key.replace(/^(?!r:).*:/, "")] = decoded(
          double ?? single,
        );
      parent.children.push(node);
      if (!isEmpty) open.push(node);
    }
  }
  return root;
}

/** All elements below with one of the names, in order, but none inside another. */
export function findAll(node: XmlNode, ...names: string[]): XmlNode[] {
  return node.children.flatMap((child) =>
    names.includes(child.name) ? [child] : findAll(child, ...names),
  );
}

export const child = (
  node: XmlNode | undefined,
  ...path: string[]
): XmlNode | undefined =>
  path.reduce<XmlNode | undefined>(
    (current, name) => current?.children.find((each) => each.name === name),
    node,
  );

/** All text inside. */
export const allText = (node: XmlNode): string =>
  node.name === "" && node.children.length === 0
    ? node.text
    : node.children.map(allText).join("");
