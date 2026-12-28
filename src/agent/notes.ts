import { withoutContextNote } from "../plugins/context-note";
import { withoutSkillNote } from "../skills/skill-note";
import { withoutEarlierWork } from "../storage/earlier-work-note";
import { withoutMemoryNote } from "../storage/memory-note";
import { withoutBackgroundNote } from "../tools/background-note";
import { withoutFolderNote } from "./folder-note";
import { splitNote } from "./harness-note";
import { withoutPlanNote } from "./plan-note";

/** There can be one about the last turn, and one about this message. */
function withoutHarnessNotesAtEnd(text: string): string {
  const { output, note } = splitNote(text);
  return note === undefined ? text : withoutHarnessNotesAtEnd(output);
}

/** What the user wrote, without what the harness added to it. */
export const withoutNotes = (text: string): string =>
  // Once more at the end: one about the message itself can be further inside.
  withoutHarnessNotesAtEnd(
    withoutMemoryNote(
      withoutEarlierWork(
        withoutBackgroundNote(
          withoutSkillNote(
            withoutHarnessNotesAtEnd(
              withoutContextNote(withoutFolderNote(withoutPlanNote(text))),
            ),
          ),
        ),
      ),
    ),
  );
