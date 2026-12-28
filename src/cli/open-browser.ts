import { findProgram } from "../outside-programs";

/** The program that opens addresses. None of them gets the address through a shell. */
const opener = (address: string): string[] =>
  process.platform === "darwin"
    ? ["/usr/bin/open", address]
    : process.platform === "win32"
      ? ["rundll32", "url.dll,FileProtocolHandler", address]
      : ["xdg-open", address];

/** Opens the user's browser. If there is none, the user still has the address. */
export function openBrowser(address: string): void {
  const [name = "", ...args] = opener(address);
  const program = findProgram(name);
  if (!program) return;
  try {
    Bun.spawn([program, ...args], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    }).unref();
  } catch {
    // The address is shown as well.
  }
}
