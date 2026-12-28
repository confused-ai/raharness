import { calculate } from "./calculate";
import { checkCommand } from "./check-command";
import { createDocument } from "./create-document";
import { editFile } from "./edit-file";
import { gitPushTool } from "./git-push";
import { createPullRequest } from "./pull-request";
import { fetchUrl } from "./fetch-url";
import { readFile } from "./read-file";
import { runCommand } from "./run-command";
import { searchFiles } from "./search-files";
import { mapCodeTool } from "./map-code";
import type { Tool } from "./tool";
import { updateParts } from "./update-parts";
import { updateTasks } from "./update-tasks";
import { writeFile } from "./write-file";

export { MAX_TOOL_OUTPUT_CHARS } from "./output";
export { Toolbox } from "./toolbox";

/** Adding a tool means adding it here; nothing else needs to know its name. */
export const builtInTools: Tool[] = [
  calculate,
  fetchUrl,
  readFile,
  searchFiles,
  mapCodeTool,
  writeFile,
  editFile,
  createDocument,
  runCommand,
  checkCommand,
  gitPushTool(),
  createPullRequest,
  updateTasks,
  updateParts,
];
