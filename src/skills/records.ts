import { z } from "zod";
import { readEntries, writeEntries } from "../storage/json-file";
import type { Skill } from "./load";
import type { SkillSource } from "./source";

/** Days on which the harness was used, but the skill was not. */
export const MAX_IDLE_DAYS = 30;

const sourceSchema: z.ZodType<SkillSource> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("folder"), folder: z.string() }),
  z.object({
    kind: z.literal("git"),
    url: z.string(),
    name: z.string(),
    branch: z.string().optional(),
    path: z.string().optional(),
  }),
]);

const originSchema = z.object({
  source: sourceSchema,
  /** The folder of the skill in the source. */
  path: z.string(),
});
/** Where a skill was copied from. */
export type SkillOrigin = z.infer<typeof originSchema>;

const recordSchema = z.object({
  /** What was saved. If the skill has another version now, somebody changed it. */
  version: z.string(),
  origin: originSchema.optional(),
  /** Only for skills that the harness wrote and saved without asking. */
  learned: z
    .object({ idleDays: z.int().min(0), lastDay: z.string() })
    .optional(),
});
export type SkillRecord = z.infer<typeof recordSchema>;

const today = (): string => new Date().toISOString().slice(0, 10);

/** What the harness remembers about the user's own skills, by name. */
export class SkillRecords {
  constructor(
    private readonly file: string,
    private readonly day = today,
  ) {}

  private read(): Map<string, SkillRecord> {
    return new Map(
      readEntries(this.file).flatMap(([name, entry]) => {
        const { data } = recordSchema.safeParse(entry);
        return data ? [[name, data] as const] : [];
      }),
    );
  }

  private change(name: string, record: SkillRecord | undefined): void {
    const records = this.read();
    if (!record && !records.has(name)) return;
    if (record) records.set(name, record);
    else records.delete(name);
    writeEntries(this.file, Object.fromEntries(records));
  }

  get(name: string): SkillRecord | undefined {
    return this.read().get(name);
  }

  forget(name: string): void {
    this.change(name, undefined);
  }

  added({ name, version }: Skill, origin: SkillOrigin): void {
    this.change(name, { version, origin });
  }

  learned({ name, version }: Skill): void {
    const learned = { idleDays: 0, lastDay: this.day() };
    this.change(name, { version, learned });
  }

  /** Whether the harness wrote this skill by itself, and nobody has changed it since. */
  isLearned({ name, version }: Skill): boolean {
    const record = this.get(name);
    return record?.learned !== undefined && record.version === version;
  }

  used({ name }: Skill): void {
    const record = this.get(name);
    if (!record?.learned) return;
    const learned = { idleDays: 0, lastDay: this.day() };
    if (Bun.deepEquals(record.learned, learned)) return;
    this.change(name, { ...record, learned });
  }

  /**
   * Counts a day on which the harness is used, once. Returns the learned skills
   * that were not used for too long. Time away from the harness does not count.
   */
  countDay(skills: Skill[]): Skill[] {
    const records = this.read();
    const day = this.day();
    let hasChanged = false;
    const idle = skills.filter((skill) => {
      const record = records.get(skill.name);
      if (!record?.learned || record.version !== skill.version) return false;
      if (record.learned.lastDay !== day) {
        record.learned.idleDays++;
        record.learned.lastDay = day;
        hasChanged = true;
      }
      return record.learned.idleDays >= MAX_IDLE_DAYS;
    });
    if (hasChanged) writeEntries(this.file, Object.fromEntries(records));
    return idle;
  }
}
