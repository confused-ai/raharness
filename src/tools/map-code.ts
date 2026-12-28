import { z } from "zod";
import type { MapRequest, MapResult } from "./code-map";
import { limitOutput, MAX_TOOL_OUTPUT_CHARS } from "./output";
import { runSearchProcess } from "./search-process";
import { defineTool, nonEmptyText } from "./tool";
import { resolveSearchPath } from "./workspace-paths";

/** About 2,000 tokens. */
const MAX_MAP_CHARS = 6_000;
/** For the last lines, which say what is not in the map. */
const NOTE_CHARS = 300;

export const mapCodeTool = defineTool({
  name: "code_map",
  readOnly: true,
  description:
    "Get to know a code project: shows the definitions that the rest of its code uses most, by file, as line: text. Use it once before you search code that you do not know. Read-only; no approval needed.",
  input: z.object({
    path: nonEmptyText(
      "Relative folder. Default: the whole working directory.",
    ).optional(),
    focus: nonEmptyText(
      "Names or words of the task; what has to do with them comes first.",
    ).optional(),
  }),
  effect: () => ({ kind: "read-workspace" }),
  run: async (
    { path, focus = "" },
    { timeoutMs, signal, maxOutputChars = MAX_TOOL_OUTPUT_CHARS },
  ) => {
    const request: MapRequest = {
      kind: "map",
      ...(await resolveSearchPath(path)),
      focus,
      maxChars: Math.max(
        0,
        Math.min(MAX_MAP_CHARS, maxOutputChars - NOTE_CHARS),
      ),
    };
    const { output } = await runSearchProcess<MapResult>(
      request,
      timeoutMs,
      signal,
    );
    return limitOutput(output, maxOutputChars);
  },
});
