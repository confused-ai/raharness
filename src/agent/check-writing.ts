import { access, readFile } from "node:fs/promises";
import { dirname, join, normalize } from "node:path";
import { fileLinks, isExample, pageOf, webAddresses } from "../checks/links";
import { SeenNumbers, totalsOf, unknownNumbers } from "../checks/numbers";
import { documentText } from "../documents/convert";
import { documentFormat } from "../documents/format";
import type { FileChange } from "../storage/file-history";
import type { Seen } from "./seen";

const MARKDOWN = /\.(?:md|markdown)$/i;
const MAX_LISTED = 5;
/** Longer files are data, whatever their ending says. */
const MAX_TEXT_CHARS = 500_000;

/** What code can say about texts, tables and sources. It asks no model. */
export type Findings = {
  passed: string[];
  /** Wrong, whoever looks at it. */
  problems: string[];
  /** For the user to look at: it may well be right. */
  doubts: string[];
};

export type Writing = {
  path: string;
  text: string;
  /** What was in the file before the work, if it is known. */
  before: string;
  /** It is not known what the agent has added to it. */
  isPartlyOld: boolean;
};

const some = (items: string[]): string => {
  const rest = items.length - MAX_LISTED;
  return `${items.slice(0, MAX_LISTED).join(", ")}${rest > 0 ? ` and ${rest} more` : ""}`;
};
const count = (items: number, name: string): string =>
  `${items} ${name}${items === 1 ? "" : "s"}`;

/** The texts among what has changed. Files that cannot be read are left out. */
export async function changedWriting(
  changes: FileChange[],
  seen: Seen,
  before: (path: string) => Promise<string | undefined>,
): Promise<Writing[]> {
  const read = async ({ path, kind }: FileChange) => {
    if (kind === "deleted") return undefined;
    if (MARKDOWN.test(path)) {
      const old = kind === "changed" ? await before(path) : "";
      return {
        path,
        text: await readFile(path, "utf8"),
        before: old ?? "",
        isPartlyOld: old === undefined,
      };
    }
    const format = documentFormat(path);
    if (!format) return undefined;
    const source = seen.documents.get(normalize(path));
    return {
      path,
      text: source ?? (await documentText(format, await readFile(path))),
      before: "",
      isPartlyOld: source === undefined && kind === "changed",
    };
  };
  const found = await Promise.all(
    changes.map((change) => read(change).catch(() => undefined)),
  );
  return found
    .filter((each) => each !== undefined)
    .filter(({ text }) => text.length <= MAX_TEXT_CHARS);
}

/** Pages that a text names, but that nothing has led the agent to. */
function checkPages(texts: string[], seen: Seen, findings: Findings): void {
  if (!seen.usedWeb) return;
  const cited = new Map(
    texts
      .flatMap(webAddresses)
      .filter((address) => !isExample(address))
      .map((address) => [pageOf(address), address]),
  );
  const known = [...seen.opened, ...seen.named, ...seen.searched];
  const hosts = new Set(known.map((page) => page.split("/", 1)[0]!));
  const invented: string[] = [];
  const unopened: string[] = [];
  let opened = 0;
  for (const [page, address] of cited) {
    const path = page.slice(page.indexOf("/"));
    if (seen.opened.has(page)) opened++;
    else if (seen.named.has(page)) continue;
    else if (seen.searched.has(page)) unopened.push(address);
    // The front page of a site, or a link that a page wrote without the site.
    else if (
      hosts.has(page.split("/", 1)[0]!) &&
      (!page.includes("/") ||
        (path.length > 4 && seen.texts.some((text) => text.includes(path))))
    )
      continue;
    else invented.push(address);
  }
  if (invented.length > 0)
    findings.problems.push(
      `nothing that the agent has read names ${invented.length === 1 ? "this address" : "these addresses"}: ${some(invented)}`,
    );
  if (unopened.length > 0)
    findings.doubts.push(
      `${count(unopened.length, "cited page")} ${unopened.length === 1 ? "was" : "were"} found but not opened: ${some(unopened)}`,
    );
  if (opened > 0)
    findings.passed.push(
      `${count(opened, "cited page")} ${opened === 1 ? "was" : "were"} opened`,
    );
}

async function leadsToFile(from: string, target: string): Promise<boolean> {
  const [plain] = target.split(/[?#]/, 1);
  const names = [plain!];
  try {
    names.push(decodeURIComponent(plain!));
  } catch {
    // Then it is meant as it is written.
  }
  // Websites made from Markdown leave out the ending.
  const paths = names
    .flatMap((name) => [name, `${name}.md`, `${name}.mdx`, `${name}.html`])
    .map((name) => join(dirname(from), name));
  for (const path of paths)
    if (
      await access(path).then(
        () => true,
        () => false,
      )
    )
      return true;
  return false;
}

async function checkFileLinks(
  { path, text, before, isPartlyOld }: Writing,
  findings: Findings,
): Promise<void> {
  if (!MARKDOWN.test(path) || isPartlyOld) return;
  const old = new Set(fileLinks(before));
  const added = fileLinks(text).filter((target) => !old.has(target));
  const results = await Promise.all(
    added.map((target) => leadsToFile(path, target)),
  );
  const broken = added.filter((_, index) => !results[index]);
  if (broken.length > 0)
    findings.problems.push(
      `${path} links to files that do not exist: ${some(broken)}`,
    );
  const working = added.length - broken.length;
  if (working > 0)
    findings.passed.push(
      `${count(working, "link")} in ${path} ${working === 1 ? "leads to a file" : "lead to files"}`,
    );
}

function checkTotals(
  { path, text, before, isPartlyOld }: Writing,
  findings: Findings,
) {
  if (isPartlyOld) return;
  const totals = totalsOf(text).filter(
    ({ figure }) => !before.includes(figure.text),
  );
  const wrong = totals.filter(({ isRight }) => !isRight);
  if (wrong.length > 0)
    findings.problems.push(
      `${path} has totals that are not the sum of their rows: ${some(wrong.map(({ name, figure }) => `${name} ${figure.text}`))}`,
    );
  else if (totals.length > 0)
    findings.passed.push(
      `${count(totals.length, "total")} in ${path} ${totals.length === 1 ? "adds" : "add"} up`,
    );
}

/** Only of texts: a number in the notes about code may come from anywhere. */
function checkNumbers(writing: Writing[], seen: Seen, findings: Findings) {
  if (!seen.hasSources || seen.hasPictures) return;
  const texts = writing.filter(({ isPartlyOld }) => !isPartlyOld);
  if (texts.length === 0) return;
  const numbers = new SeenNumbers([
    ...seen.texts,
    ...texts.map(({ before }) => before),
  ]);
  for (const { path, text } of texts) {
    const unknown = unknownNumbers(text, numbers);
    if (unknown.length > 0)
      findings.doubts.push(
        `${path} has numbers that are in nothing the agent has read, so it worked them out or made them up: ${some(unknown)}`,
      );
  }
}

/** Checks what an agent has written against what it has read. */
export async function checkWriting(
  writing: Writing[],
  reply: string,
  seen: Seen,
  { withNumbers }: { withNumbers: boolean },
): Promise<Findings> {
  const findings: Findings = { passed: [], problems: [], doubts: [] };
  const added = writing.map(({ text, before }) => {
    const old = new Set(webAddresses(before));
    return webAddresses(text)
      .filter((address) => !old.has(address))
      .join("\n");
  });
  checkPages([reply, ...added], seen, findings);
  for (const each of writing) {
    await checkFileLinks(each, findings);
    checkTotals(each, findings);
  }
  if (withNumbers) checkNumbers(writing, seen, findings);
  return findings;
}
