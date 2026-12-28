import { errorMessage } from "../errors";
import { Archive } from "./archive";
import { parseBlocks, type Block, type ImageBlock } from "./blocks";
import type { DocumentFormat } from "./format";
import type { Picture } from "./picture";
import { themeOf, type Look, type Theme } from "./theme";

/** One conversion. The answer is a text for "read" and a file for "write". */
export type Job =
  | { kind: "read"; format: DocumentFormat; bytes: Uint8Array }
  | ({ kind: "write"; format: DocumentFormat; content: string } & Extras);

/** What a document has besides its text. */
export type Extras = Look & {
  /** By the path in the Markdown. */
  pictures?: Map<string, Picture>;
};

/** What the writers of documents need besides the blocks. */
export type Design = {
  theme: Theme;
  pictureOf: (image: ImageBlock) => Picture;
};

function designOf({ pictures, ...look }: Extras): Design {
  return {
    theme: themeOf(look),
    pictureOf: ({ path }) => {
      const picture = pictures?.get(path);
      if (!picture) throw new Error(`The image ${path} is missing.`);
      return picture;
    },
  };
}

export type Answer = { result: string | Uint8Array } | { error: string };

declare const self: Worker;

// Libraries print warnings about odd files, which would land in the terminal.
for (const print of ["log", "info", "warn", "error", "debug"] as const)
  console[print] = () => {};

/** Each library is only loaded when it is needed. */
async function read(format: DocumentFormat, bytes: Uint8Array) {
  switch (format) {
    case ".docx":
      return (await import("./read-docx")).readDocx(Archive.open(bytes));
    case ".pptx":
      return (await import("./read-pptx")).readPptx(Archive.open(bytes));
    case ".xlsx":
      return (await import("./read-xlsx")).readXlsx(Archive.open(bytes));
    case ".pdf":
      return (await import("./read-pdf")).readPdf(bytes);
  }
}

async function write(format: DocumentFormat, blocks: Block[], design: Design) {
  switch (format) {
    case ".docx":
      return (await import("./write-docx")).writeDocx(blocks, design);
    case ".pptx":
      return (await import("./write-pptx")).writePptx(blocks, design);
    case ".xlsx":
      return (await import("./write-xlsx")).writeXlsx(blocks);
    case ".pdf":
      return (await import("./write-pdf")).writePdf(blocks, design);
  }
}

self.onmessage = async ({ data: job }: MessageEvent<Job>) => {
  let answer: Answer;
  try {
    answer = {
      result:
        job.kind === "read"
          ? await read(job.format, job.bytes)
          : await write(job.format, parseBlocks(job.content), designOf(job)),
    };
  } catch (error) {
    answer = { error: errorMessage(error) };
  }
  self.postMessage(answer);
};
