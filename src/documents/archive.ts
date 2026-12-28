import { posix } from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { findAll, parseXml, type XmlNode } from "./xml";

/** Small files can unpack to far more than fits into memory. */
const MAX_UNPACKED_BYTES = 200_000_000;

/** The parts of an Office file: a ZIP archive with XML files. */
export class Archive {
  private constructor(private readonly files: Record<string, Uint8Array>) {}

  /** Throws if this is not such an archive. */
  static open(data: Uint8Array): Archive {
    let left = MAX_UNPACKED_BYTES;
    let isTooBig = false;
    let files: Record<string, Uint8Array>;
    try {
      files = unzipSync(data, {
        // Pictures and videos have no text.
        filter: ({ name, originalSize }) => {
          if (!/\.(xml|rels)$/i.test(name)) return false;
          left -= originalSize;
          if (left < 0) isTooBig = true;
          return left >= 0;
        },
      });
    } catch {
      throw new Error(
        "This is not a valid file of its kind: it is damaged, protected with a password, or something else with that ending.",
      );
    }
    if (isTooBig) throw new Error("The file is too big to be read.");
    return new Archive(files);
  }

  xml(path: string): XmlNode | undefined {
    const file = this.files[path];
    return file && parseXml(strFromU8(file));
  }

  /** The parts that another part refers to: id → path. */
  related(path: string): Map<string, { type: string; path: string }> {
    const { dir, base } = posix.parse(path);
    const relations = this.xml(posix.join(dir, "_rels", `${base}.rels`));
    return new Map(
      (relations ? findAll(relations, "Relationship") : [])
        .filter(({ attributes }) => attributes.TargetMode !== "External")
        .map(({ attributes: { Id, Type = "", Target = "" } }) => [
          Id,
          {
            type: posix.basename(Type),
            path: Target.startsWith("/")
              ? Target.slice(1)
              : posix.join(dir, Target),
          },
        ]),
    );
  }

  /** The part that has the content, wherever the program put it. */
  mainPart(): string {
    for (const { type, path } of this.related("").values())
      if (type === "officeDocument" && this.files[path]) return path;
    throw new Error("The file has no content that can be read.");
  }
}

export const packArchive = (files: Record<string, string>): Uint8Array =>
  zipSync(
    Object.fromEntries(
      Object.entries(files).map(([path, text]) => [path, strToU8(text)]),
    ),
  );
