import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import type { Skill } from "./load";

/** By workspace and skill: the version that the user allowed. */
const approvalsSchema = z.record(z.string(), z.record(z.string(), z.string()));
type Approvals = z.output<typeof approvalsSchema>;

function read(file: string): Approvals {
  try {
    const result = approvalsSchema.safeParse(
      JSON.parse(readFileSync(file, "utf8")),
    );
    return result.success ? result.data : {};
  } catch {
    return {};
  }
}

/**
 * Which skills of projects the user allowed. They are instructions from
 * whoever wrote the project, or from an agent, so a changed one counts as new.
 */
export class SkillApprovals {
  constructor(
    private readonly file: string,
    private readonly workspace: string,
  ) {}

  allows({ name, version }: Skill): boolean {
    return read(this.file)[this.workspace]?.[name] === version;
  }

  /** These skills, and no others of this workspace, may be used from now on. */
  allowOnly(skills: Skill[]): void {
    const all = read(this.file);
    if (skills.length > 0)
      all[this.workspace] = Object.fromEntries(
        skills.map(({ name, version }) => [name, version]),
      );
    else delete all[this.workspace];
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    writeFileSync(this.file, `${JSON.stringify(all, null, 2)}\n`, {
      mode: 0o600,
    });
  }
}
