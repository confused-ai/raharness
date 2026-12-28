/** Addresses that only show how something is written. */
const EXAMPLE_HOST =
  /^(?:localhost|127\.|0\.0\.0\.0|\[?::1|(?:.+\.)?example(?:\.(?:com|org|net))?$|.+\.(?:test|invalid|local|localhost)$)/;
/** Says where a visitor came from, not which page it is. */
const TRACKING = /^(?:utm_\w+|gclid|fbclid|ref|ref_src)$/;

/** Up to the bracket that was opened in front of the address. */
function untilClosed(address: string): string {
  let open = 0;
  for (let at = 0; at < address.length; at++) {
    if (address[at] === "(") open++;
    if (address[at] === ")" && open-- === 0) return address.slice(0, at);
  }
  return address;
}

/** The addresses of web pages in a text, as they are written there. */
export const webAddresses = (text: string): string[] =>
  [...text.matchAll(/https?:\/\/[^\s<>"'`|\]\\]+/gi)]
    .map(([address]) => untilClosed(address).replace(/[.,;:!?*_~…]+$/, ""))
    .filter((address) => URL.canParse(address));

/** The same for all ways to write the address of one page. */
export function pageOf(address: string): string {
  const url = new URL(address);
  const kept = [...url.searchParams].filter(([name]) => !TRACKING.test(name));
  const query = kept.map((pair) => pair.join("=")).join("&");
  const path = url.pathname.replace(/\/+$/, "");
  const page = `${url.host.replace(/^www\./, "")}${path}${query && `?${query}`}`;
  try {
    return decodeURI(page);
  } catch {
    return page;
  }
}

export const isExample = (address: string): boolean =>
  EXAMPLE_HOST.test(new URL(address).hostname);

/** Code shows links that are not meant to lead anywhere. */
export const withoutCode = (markdown: string): string =>
  markdown
    .replace(
      /^( {0,3})(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\2[`~]*\s*$|$(?![\s\S]))/gm,
      "",
    )
    .replace(/(`+)(?!`)[^\n]*?[^`\n]\1(?!`)/g, "");

/** The files that a Markdown text links to, as they are written there. */
export const fileLinks = (markdown: string): string[] => [
  ...new Set(
    [
      ...withoutCode(markdown).matchAll(
        /\]\(\s*(?:<([^>\n]+)>|([^\s()]+(?:\([^\s()]*\)[^\s()]*)*))(?:\s+["'(][^\n]*?)?\s*\)/g,
      ),
    ]
      .map(([, quoted, plain]) => (quoted ?? plain)!)
      // Of a website it is not known where its root is.
      .filter((target) => !/^(?:[a-z][a-z0-9+.-]*:|[/#?{])/i.test(target)),
  ),
];
