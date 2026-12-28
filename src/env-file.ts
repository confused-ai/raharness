import { chmod, mkdir, readFile, realpath, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse } from "dotenv";
import { errorCode } from "./errors";
import { writeAtomically } from "./tools/write-atomically";

/** New values by name; undefined takes the setting out. */
export type SettingChanges = Record<string, string | undefined>;

const isMissing = (error: unknown): boolean => errorCode(error) === "ENOENT";

const lineWith = (name: string): RegExp =>
  new RegExp(`^\\s*(?:export\\s+)?${name}\\s*[=:]`);

function written(name: string, value: string): string {
  if (/^[\w./:@+,=~-]+$/.test(value)) return `${name}=${value}`;
  const quote = ["'", "`", '"'].find((mark) => !value.includes(mark)) ?? "'";
  return `${name}=${quote}${value}${quote}`;
}

/** Changes only the lines of these settings; comments and the rest stay. */
export function changedSettings(text: string, changes: SettingChanges): string {
  const lineEnd = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  const expected = parse(text);

  for (const [name, value] of Object.entries(changes)) {
    const isSetting = (line: string): boolean => lineWith(name).test(line);
    const first = lines.findIndex(isSetting);
    if (value === undefined) delete expected[name];
    else {
      expected[name] = value;
      if (first === -1) lines.push(written(name, value));
      else lines[first] = written(name, value);
    }
    // The last one would count, so none may be left over.
    for (let index = lines.length - 1; index >= 0; index--) {
      const isNew = value !== undefined && index === first;
      if (first !== -1 && !isNew && isSetting(lines[index]))
        lines.splice(index, 1);
    }
  }

  const result = lines.map((line) => line + lineEnd).join("");
  // A value over several lines, for example, is not understood above.
  if (!isDeepStrictEqual({ ...parse(result) }, { ...expected }))
    throw new Error(
      `The settings could not be changed safely. Please change ${Object.keys(changes).join(", ")} by hand.`,
    );
  return result;
}

export async function readSettings(
  file: string,
): Promise<Record<string, string>> {
  return parse(await readText(file));
}

const readText = (file: string): Promise<string> =>
  readFile(file, "utf8").catch((error: unknown) => {
    if (isMissing(error)) return "";
    throw error;
  });

/** The file holds keys, so nobody else on this computer may read it. */
export async function saveSettings(
  file: string,
  changes: SettingChanges,
): Promise<void> {
  // A link, as from a folder of dotfiles, should stay one.
  const path = await realpath(file).catch((error: unknown) => {
    if (isMissing(error)) return file;
    throw error;
  });
  const text = changedSettings(await readText(path), changes);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const mode = await stat(path).then(
    (details) => details.mode,
    () => 0,
  );
  if (mode & 0o077) await chmod(path, mode & 0o700);
  await writeAtomically(path, text, 0o600);
}
