/**
 * Pictures that were made, shown in the conversation itself, for terminals that
 * can show real pictures. They scroll away with the text around them.
 */

import { imageCodes } from "./graphics";

/** The size of a character, in the pixels of the terminal. */
export type Cell = { width: number; height: number };
type Size = { columns: number; rows: number };

/** For terminals that do not tell the size of their characters. */
const USUAL_CELL: Cell = { width: 8, height: 17 };
const MAX_SIZE: Size = { columns: 60, rows: 18 };
/** Sharp also where a pixel of the terminal is two dots of the screen. */
const DENSITY = 2;
/** Under the title of the step that made it. */
export const PICTURE_INDENT = 4;

/** Other programs, and earlier runs, have pictures on the screen too. */
let lastId = Math.floor(Math.random() * 2 ** 30);

/**
 * How many characters a picture takes: as large as it is if there is room, and
 * in its own shape. Undefined if there is no room worth using.
 */
export function fitPicture(
  image: { width: number; height: number },
  room: Size,
  cell = USUAL_CELL,
): Size | undefined {
  const columns = Math.min(room.columns, MAX_SIZE.columns);
  const rows = Math.min(room.rows, MAX_SIZE.rows);
  if (columns < 8 || rows < 4) return undefined;
  const scale = Math.min(
    1,
    (columns * cell.width) / image.width,
    (rows * cell.height) / image.height,
  );
  const tall = Math.max(Math.round((image.height * scale) / cell.height), 2);
  const wide = (tall * cell.height * image.width) / image.height / cell.width;
  return {
    columns: Math.min(Math.max(Math.round(wide), 1), columns),
    rows: tall,
  };
}

/**
 * Lines of finished output that show the picture of a file. Each line begins
 * with `margin`. Undefined if the file is no picture that can be read.
 */
export async function pictureBlock(
  path: string,
  { room, cell, margin }: { room: Size; cell?: Cell; margin: string },
): Promise<string | undefined> {
  try {
    const bytes = await Bun.file(path).bytes();
    const size = fitPicture(await new Bun.Image(bytes).metadata(), room, cell);
    if (!size) return undefined;
    const { width, height } = cell ?? USUAL_CELL;
    // Terminals only take PNG, and a large one is only slow.
    const png = await new Bun.Image(bytes)
      .resize(
        Math.round(size.columns * width * DENSITY),
        Math.round(size.rows * height * DENSITY),
        { fit: "inside", withoutEnlargement: true },
      )
      .png()
      .bytes();
    const lines = Array<string>(size.rows).fill(margin).join("\r\n");
    const codes = imageCodes(
      `a=T,f=100,i=${++lastId},c=${size.columns},r=${size.rows},C=1,q=2`,
      Buffer.from(png).toString("base64"),
    );
    // The rows are written first, then it goes back up into them.
    return `${lines}\u001b7\u001b[${size.rows - 1}A\r\u001b[${PICTURE_INDENT}C${codes}\u001b8`;
  } catch {
    // The link to the file is there, which is what counts.
    return undefined;
  }
}
