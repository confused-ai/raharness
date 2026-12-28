import { dirname, resolve } from "node:path";
import { isInstalled, SEARCH_WORKER } from "../installed";
import type { MapRequest } from "./code-map";
import type { SearchRequest } from "./search-worker";

/** Searches in a process of its own; search-worker.ts says why. */
export async function runSearchProcess<Result>(
  request: SearchRequest | MapRequest,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Result> {
  signal?.throwIfAborted();
  const child = Bun.spawn(
    isInstalled
      ? [process.execPath, SEARCH_WORKER]
      : [
          process.execPath,
          "--no-env-file",
          resolve(import.meta.dir, "search-worker.ts"),
        ],
    {
      // Not in the workspace: Bun would run code named in its bunfig.toml.
      cwd: isInstalled ? dirname(process.execPath) : import.meta.dir,
      env: { PATH: Bun.env.PATH ?? "" },
      stdin: new Blob([JSON.stringify(request)]),
      stdout: "pipe",
      stderr: "pipe",
      timeout: timeoutMs,
      killSignal: "SIGKILL",
      signal,
    },
  );
  const [output, problem, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (signal?.aborted) throw new Error("Search cancelled by user.");
  if (child.signalCode)
    throw new Error(
      `Search stopped after ${timeoutMs} ms. Use a simpler pattern or a smaller folder.`,
    );
  if (exitCode !== 0)
    throw new Error(`Search failed: ${problem.trim().slice(0, 300)}`);
  return JSON.parse(output) as Result;
}
