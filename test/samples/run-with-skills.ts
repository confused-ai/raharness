import { join } from "node:path";
import { userFolder } from "../../src/paths";
import { SkillSet } from "../../src/skills/skill-set";
import { runCommandTool } from "../../src/tools/run-command";

/** Runs the commands of its arguments with the user's own skills. HOME decides whose. */
const skills = new SkillSet({ ownFolder: join(userFolder(), "skills") });
await skills.readOwn();
const tool = runCommandTool(skills);
const outputs: string[] = [];
for (const command of process.argv.slice(2))
  outputs.push(await tool.run({ command }, { timeoutMs: 20_000 }));
console.log(JSON.stringify(outputs));
