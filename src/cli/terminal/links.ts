import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { printable } from "../../printable";
import { style, truncate } from "./style";

/**
 * A file's name and folder, as a link that terminals which know such links open
 * on a click. Others show the same text. The address is encoded, so no name can
 * smuggle codes into it.
 */
export function fileLink(path: string, width: number): string {
  const shown = printable(path, 500);
  const at = shown.lastIndexOf("/");
  const folder = at < 0 ? "" : `  ${style.dim(shown.slice(0, at) || "/")}`;
  const text = truncate(style.strong(shown.slice(at + 1)) + folder, width);
  const url = pathToFileURL(resolve(path)).href;
  return `\u001b]8;;${url}\u0007${text}\u001b]8;;\u0007`;
}
