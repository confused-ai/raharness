import { extname } from "node:path";

const FORMATS = {
  ".docx": "Word",
  ".pptx": "PowerPoint",
  ".xlsx": "Excel",
  ".pdf": "PDF",
} as const;

export type DocumentFormat = keyof typeof FORMATS;

export const DOCUMENT_FORMATS = Object.keys(FORMATS) as DocumentFormat[];

/** By the ending of the name. Undefined for text and all other files. */
export function documentFormat(path: string): DocumentFormat | undefined {
  const ending = extname(path).toLowerCase();
  return DOCUMENT_FORMATS.find((format) => format === ending);
}

export const formatName = (format: DocumentFormat): string => FORMATS[format];

/** For the tools that write text, which would leave a file no program can open. */
export function refuseDocument(path: string): void {
  const format = documentFormat(path);
  if (format)
    throw new Error(
      `Not changed: ${path} is a ${formatName(format)} file, not text. Use create_document, which writes all of it again.`,
    );
}
