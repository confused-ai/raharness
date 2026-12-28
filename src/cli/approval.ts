import { keysForSites } from "../gate/site-keys";
import { hasSites, sitesOf } from "../permissions/sites";
import { printable, showHidden } from "../printable";
import type { ToolUseBlock } from "../types";

/** Shows the complete input: the user must be able to see all of what they approve. */
export function formatApprovalPrompt(
  { name, input }: Pick<ToolUseBlock, "name" | "input">,
  reason: string,
): string {
  const shownName = showHidden(JSON.stringify(name));
  const details = showHidden(JSON.stringify(input) ?? String(input));
  return `\nApproval required for ${shownName}:\n${details}\n${reason}\nApprove ${shownName} (${details.length} characters shown above)? [y/N] `;
}

/** What "don't ask again" covers. Calls with the same key count as approved. */
export type ApprovalScope = { key: string; label: string };

/** Undefined if a call like this must be approved every time. */
export function approvalScope({
  name,
  input,
}: ToolUseBlock): ApprovalScope | undefined {
  const values = (input ?? {}) as Record<string, unknown>;
  switch (name) {
    // Each one hands over something private.
    case "read_file":
    case "remember":
    case "forget":
    // Runs again and again, also when nobody looks.
    case "schedule_task":
    // Others see these, and they cannot be taken back.
    case "git_push":
    case "create_pull_request":
      return undefined;
    case "write_file":
    case "edit_file":
    case "create_document":
      return { key: "files", label: "file changes in this folder" };
    case "run_command": {
      const covers = [values.command, Boolean(values.localhost)];
      if (hasSites(input)) {
        const sites = sitesOf(input);
        // A key that the user adds later is more than they said yes to.
        covers.push(
          sites,
          keysForSites(sites).map((key) => key.name),
        );
      }
      return {
        key: `run_command ${JSON.stringify(covers)}`,
        label: "this exact command",
      };
    }
    case "fetch_url": {
      const origin = URL.parse(String(values.url))?.origin;
      return origin
        ? { key: `fetch_url ${origin}`, label: `pages of ${printable(origin)}` }
        : undefined;
    }
    case "use_browser": {
      const { action, url, site } = values;
      if (action === "click" || action === "type" || action === "press")
        return {
          key: `use_browser on ${site}`,
          label: `clicks, typing and keys on ${printable(String(site))}`,
        };
      const origin = URL.parse(String(url))?.origin;
      return origin
        ? {
            key: `use_browser ${origin}`,
            label: `opening ${printable(origin)} in the browser`,
          }
        : undefined;
    }
    case "create_media":
      return {
        key: `create_media ${values.kind}`,
        label: `making files of this kind: ${printable(String(values.kind))}`,
      };
    case "web_search":
      return { key: "web_search", label: "web searches" };
    default:
      return { key: `tool ${name}`, label: `the tool ${printable(name)}` };
  }
}

/** Makes questions wait for each other, so that only one is open at a time. */
export function oneAtATime(): <T>(ask: () => Promise<T>) => Promise<T> {
  let previous: Promise<unknown> = Promise.resolve();
  return (ask) => {
    const current = previous.then(ask);
    // A failed question must not stop the next ones.
    previous = current.catch(() => undefined);
    return current;
  };
}
