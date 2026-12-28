/** Not Math.max(...): a sheet can have more rows than a call can have arguments. */
export const longest = (rows: { length: number }[]): number =>
  rows.reduce((most, { length }) => Math.max(most, length), 0);

/** Shorter rows are filled up: programs leave out empty cells at the end. */
export function markdownTable(rows: string[][]): string {
  const width = longest(rows);
  if (width === 0) return "";
  const line = (cells: string[]): string =>
    `| ${Array.from({ length: width }, (_, at) =>
      (cells[at] ?? "").replace(/(?<!\s)\s*\n\s*/g, " ").replaceAll("|", "\\|"),
    ).join(" | ")} |`;
  const [first, ...rest] = rows.map(line);
  return [first, `|${" --- |".repeat(width)}`, ...rest].join("\n");
}
