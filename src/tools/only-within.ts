import type { Tool } from "./tool";
import { overlap, resolveArea, resolveWritePath } from "./workspace-paths";
import { createDocument } from "./create-document";
import { editFile } from "./edit-file";
import { writeFile } from "./write-file";

const FILE_TOOLS = new Set(
  [writeFile, editFile, createDocument].map((tool) => tool.definition.name),
);

/**
 * Those of the tools that change one file, and only work in these files and
 * folders. So agents that work side by side cannot change the same file.
 */
export async function fileToolsWithin(
  tools: Tool[],
  paths: string[],
): Promise<Tool[]> {
  const areas = await Promise.all(paths.map(resolveArea));
  const check = async (tool: Tool, rawInput: unknown): Promise<void> => {
    const effect = tool.effect(rawInput);
    if (effect.kind !== "write-file") throw new Error("Not available here.");
    const target = await resolveWritePath(effect.path);
    // The target is a file, so an area cannot be inside of it.
    if (!areas.some((area) => overlap(area, target)))
      throw new Error(
        `Not changed: in this task you may only change ${paths.join(", ")}. Say in your answer what else has to change.`,
      );
  };
  return tools
    .filter(({ definition }) => FILE_TOOLS.has(definition.name))
    .map((tool) => ({
      ...tool,
      approvalReason: async (rawInput, context) => {
        await check(tool, rawInput);
        return tool.approvalReason(rawInput, context);
      },
      run: async (rawInput, context) => {
        await check(tool, rawInput);
        return tool.run(rawInput, context);
      },
    }));
}
