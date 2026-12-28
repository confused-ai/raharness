import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { findProgram } from "../outside-programs";

/** Browsers that work the same inside. Safari and Firefox do not. */
const MAC_APPS = [
  "Google Chrome",
  "Chromium",
  "Microsoft Edge",
  "Brave Browser",
];
const LINUX_COMMANDS = [
  "google-chrome",
  "google-chrome-stable",
  "chromium",
  "chromium-browser",
  "microsoft-edge",
  "brave-browser",
];
const WINDOWS_FILES = [
  "Google\\Chrome\\Application\\chrome.exe",
  "Microsoft\\Edge\\Application\\msedge.exe",
  "BraveSoftware\\Brave-Browser\\Application\\brave.exe",
];

function candidates(env: Record<string, string | undefined>): string[] {
  switch (process.platform) {
    case "darwin":
      return ["/Applications", join(homedir(), "Applications")].flatMap(
        (folder) =>
          MAC_APPS.map((app) =>
            join(folder, `${app}.app`, "Contents", "MacOS", app),
          ),
      );
    case "win32":
      return [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA]
        .filter((folder) => folder !== undefined)
        .flatMap((folder) => WINDOWS_FILES.map((file) => join(folder, file)));
    default:
      return LINUX_COMMANDS.flatMap((command) => findProgram(command) ?? []);
  }
}

/**
 * The program of a browser on this computer. `CHROME_PATH` names another one,
 * or is "off" for none.
 */
export function findChrome(
  env: Record<string, string | undefined>,
): string | undefined {
  const chosen = env.CHROME_PATH?.trim();
  if (chosen?.toLowerCase() === "off") return undefined;
  if (chosen) return existsSync(chosen) ? chosen : undefined;
  return candidates(env).find((path) => existsSync(path));
}
