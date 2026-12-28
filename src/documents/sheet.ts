/** Days are counted from here, so that all dates after February 1900 are right. */
export const FIRST_DAY = Date.UTC(1899, 11, 30);
/** For files that count from 1904, as old versions for the Mac did. */
export const FIRST_DAY_1904 = Date.UTC(1904, 0, 1);
export const DAY_MS = 86_400_000;

/** 0 → A, 25 → Z, 26 → AA. */
export function columnName(at: number): string {
  const rest = Math.floor(at / 26);
  return `${rest > 0 ? columnName(rest - 1) : ""}${String.fromCharCode(65 + (at % 26))}`;
}

/** "AB12" → 27. */
export function columnOf(cell: string): number {
  let column = 0;
  for (const letter of cell.replace(/[^A-Z]/g, ""))
    column = column * 26 + letter.charCodeAt(0) - 64;
  return column - 1;
}
