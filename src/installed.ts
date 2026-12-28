import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { version } from "../package.json";

/** Set by scripts/build.ts, and only in the program that is made there. */
declare const INSTALLED_BUILD: boolean | undefined;

/** Whether this is the installed program, not the source code run by Bun. */
export const isInstalled =
  typeof INSTALLED_BUILD !== "undefined" && INSTALLED_BUILD;

export const VERSION = version;

/** How the user starts the harness, for hints. */
export const COMMAND = isInstalled ? "raharness" : "bun start";

/** Files that must be real files on the disk. They are installed next to the program. */
const assets = join(dirname(process.execPath), "assets");

export const builtInSkillsFolder = (): string =>
  isInstalled
    ? join(assets, "skills")
    : join(import.meta.dir, "skills", "built-in");

export const fontFolder = (): string =>
  isInstalled
    ? join(assets, "fonts")
    : join(
        dirname(fileURLToPath(import.meta.resolve("pdfmake/package.json"))),
        "fonts",
        "Roboto",
      );

/**
 * The installed program is started in any folder, also in projects of others. A
 * .env there could send the user's key and conversations to another address, so
 * only the user's own file counts. Run from source, it is the one in this project.
 */
export const environmentFile = (): string =>
  isInstalled ? join(homedir(), ".raharness", ".env") : ".env";

/** Given to the installed program, which then only searches; see search-files.ts. */
export const SEARCH_WORKER = "--internal-search-worker";

/** Given to the program in the Linux sandbox; see sandbox/gate-helper.ts. */
export const GATE_HELPER = "--internal-gate-helper";

/** Given to the harness by the system's scheduler, with the name of a task. */
export const SCHEDULED = "--internal-scheduled-run";

/** What the system's scheduler has to start for a task. */
export const scheduledCommand = (name: string): string[] => [
  process.execPath,
  ...(isInstalled ? [] : [Bun.main]),
  SCHEDULED,
  name,
];
