/**
 * Real pictures, for terminals that know the Kitty graphics protocol: VS Code
 * with terminal.integrated.enableImages, Kitty, Ghostty and WezTerm. Edges are
 * smooth there, and movements show in steps far smaller than a block character.
 */

import { deflateSync } from "node:zlib";

/** Dots with their opacity, row by row, four bytes each. */
export type Pixels = { width: number; height: number; data: Uint8Array };

/** A picture over some characters of the frame. */
export type Placement = {
  pixels: Pixels;
  column: number;
  /** How many rows its top is above the row below the frame. */
  up: number;
  columns: number;
  rows: number;
};

/** Far from the small numbers that other programs are likely to use. */
const IDS = [7_231_001, 7_231_002];
/** The longest part that the protocol allows. */
const CHUNK = 4_096;
export const GRAPHICS_QUESTION =
  "\u001b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\u001b\\";
export const GRAPHICS_ANSWER = /\u001b_Gi=31;OK\u001b\\/;
/** The size of a character in pixels, which pictures need to keep their shape. */
export const CELL_QUESTION = "\u001b[16t";
export const CELL_ANSWER = /\u001b\[6;(\d+);(\d+)t/;

const command = (keys: string, payload = ""): string =>
  `\u001b_G${keys}${payload && `;${payload}`}\u001b\\`;

/** The data of a picture can be long, so it is sent in parts. */
export function imageCodes(keys: string, data: string): string {
  let codes = "";
  for (let at = 0; at < data.length; at += CHUNK) {
    const more = at + CHUNK < data.length ? 1 : 0;
    codes += command(
      at === 0 ? `${keys},m=${more}` : `m=${more},q=2`,
      data.slice(at, at + CHUNK),
    );
  }
  return codes;
}

/** Sends a picture and shows it where the cursor is, which stays there. */
function show({ pixels, columns, rows }: Placement, id: number): string {
  const data = deflateSync(pixels.data, { level: 1 }).toString("base64");
  const keys = `a=T,f=32,o=z,s=${pixels.width},v=${pixels.height},i=${id},c=${columns},r=${rows},C=1,q=2`;
  return imageCodes(keys, data);
}

export class Graphics {
  /** Which of the two is on the screen. */
  private shown: number | undefined;
  private last: (Omit<Placement, "pixels"> & { data: Uint8Array }) | undefined;

  /** Takes the picture away. */
  remove(): string {
    if (this.shown === undefined) return "";
    const codes = command(`a=d,d=I,i=${IDS[this.shown]},q=2`);
    this.shown = this.last = undefined;
    return codes;
  }

  /**
   * What to write after the frame, with the cursor below it. The new picture
   * comes before the old one goes, so that it never flickers. `isRedrawn`: text
   * was written, which may have taken the picture with it.
   */
  draw(placement: Placement | undefined, isRedrawn: boolean): string {
    if (!placement) return this.remove();
    const { pixels, column, up, columns, rows } = placement;
    const { last } = this;
    const isSame =
      last &&
      last.column === column &&
      last.up === up &&
      last.columns === columns &&
      last.rows === rows &&
      Buffer.compare(last.data, pixels.data) === 0;
    if (isSame && !isRedrawn) return "";
    const next = this.shown === 0 ? 1 : 0;
    const old = this.remove();
    this.shown = next;
    this.last = { column, up, columns, rows, data: pixels.data };
    const right = column > 0 ? `\u001b[${column}C` : "";
    // Saves the cursor, goes to the corner, and comes back.
    return `\u001b7\u001b[${up}A\r${right}${show(placement, IDS[next])}\u001b8${old}`;
  }
}
