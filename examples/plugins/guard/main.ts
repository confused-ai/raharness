import { appendFile } from "node:fs/promises";
// Only a type, so the copy in ~/.raharness runs without this file.
import type { PluginSetup } from "../../../src/plugins/api";

/**
 * Settings: `blocked` lists regular expressions for commands that never run, `ask`
 * for those that you approve each time, and `auditFile` is where every tool call is
 * recorded, if it is set.
 *
 * This catches mistakes. It is no protection against someone who tries to get
 * around it, as the same thing can be written in many ways.
 */
const setup: PluginSetup = ({ z, config, addGuard, addTool, on }) => {
  const { blocked, ask, auditFile } = z
    .strictObject({
      blocked: z.string().array().default([]),
      ask: z.string().array().default([]),
      auditFile: z.string().optional(),
    })
    .parse(config);
  const toPatterns = (texts: string[]) => texts.map((text) => new RegExp(text));
  const never = toPatterns(blocked);
  const careful = toPatterns(ask);

  addGuard(({ tool, input }) => {
    if (tool !== "run_command") return;
    const { command } = input as { command?: unknown };
    const matches = (pattern: RegExp) => pattern.test(String(command));
    const match = never.find(matches);
    if (match) return `commands that match ${match} are not allowed.`;
    if (careful.some(matches)) return { ask: "You want to see such commands." };
  });

  addTool({
    name: "rules",
    description:
      "Lists the commands that are not allowed here, or need approval",
    input: z.object({}),
    readOnly: true,
    run: () => ({ blocked, ask }),
  });

  if (auditFile)
    on("toolEnd", async ({ tool, input, agent, failed }) => {
      const entry = {
        at: new Date().toISOString(),
        agent,
        tool,
        input,
        failed,
      };
      await appendFile(auditFile, `${JSON.stringify(entry)}\n`, {
        mode: 0o600,
      });
    });
};

export default setup;
