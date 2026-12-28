import { extractText, getDocumentProxy } from "unpdf";

export async function readPdf(data: Uint8Array): Promise<string> {
  const document = await getDocumentProxy(data).catch((error: Error) => {
    throw new Error(
      error.name === "PasswordException"
        ? "The PDF is protected with a password."
        : "This is not a valid PDF file, or it is damaged.",
    );
  });
  const { text: pages } = await extractText(document, { mergePages: false });
  if (pages.every((page) => page.trim() === ""))
    throw new Error(
      `The PDF has ${pages.length} page${pages.length === 1 ? "" : "s"}, but no text: it is probably scanned. The user can add the file to a message, with @ and its path, so that the model sees the pages.`,
    );
  return pages
    .map((page, at) => `## Page ${at + 1}\n${page.trim()}`)
    .join("\n\n");
}
