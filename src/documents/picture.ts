import { mediaTypeOf } from "./image";

/** An image that goes into a document. */
export type Picture = {
  type: "png" | "jpg";
  bytes: Uint8Array;
  /** In pixels. */
  width: number;
  height: number;
};

export const dataOf = ({ type, bytes }: Picture): string =>
  `image/${type === "jpg" ? "jpeg" : type};base64,${Buffer.from(bytes).toString("base64")}`;

/** Whether the camera was held another way than the picture is stored. */
function isTurned(exif: Buffer): boolean {
  const isLittle = exif.toString("latin1", 0, 2) === "II";
  const short = (at: number) =>
    isLittle ? exif.readUInt16LE(at) : exif.readUInt16BE(at);
  const first = isLittle ? exif.readUInt32LE(4) : exif.readUInt32BE(4);
  for (let entry = 0; entry < short(first); entry++) {
    const at = first + 2 + entry * 12;
    if (short(at) === 0x0112) return short(at + 8) > 1;
  }
  return false;
}

function jpegSize(bytes: Buffer) {
  let turned = false;
  for (let at = 2; at + 9 < bytes.length;) {
    if (bytes[at] !== 0xff) break;
    const marker = bytes[at + 1];
    const length = bytes.readUInt16BE(at + 2);
    if (marker === 0xe1 && bytes.toString("latin1", at + 4, at + 8) === "Exif")
      try {
        turned = isTurned(bytes.subarray(at + 10, at + 2 + length));
      } catch {
        // Damaged details do not matter if the picture itself is fine.
      }
    // The frame, with its size. Three of these markers mean something else.
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      ![0xc4, 0xc8, 0xcc].includes(marker)
    )
      return {
        height: bytes.readUInt16BE(at + 5),
        width: bytes.readUInt16BE(at + 7),
        turned,
      };
    at += 2 + length;
  }
  return undefined;
}

/** Throws if documents cannot show it. `name` is for the message. */
export function pictureOf(name: string, bytes: Uint8Array): Picture {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
  const kind = mediaTypeOf(buffer);
  if (kind === "image/png" && buffer.length > 24)
    return {
      ...{ type: "png", bytes },
      ...{ width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) },
    };
  const size = kind === "image/jpeg" ? jpegSize(buffer) : undefined;
  if (!size)
    throw new Error(
      `${name} is not a PNG or JPEG image, which documents need. Convert it first with a command, such as: ffmpeg -i ${name} new.png`,
    );
  if (size.turned)
    throw new Error(
      `${name} is stored turned, as phones do, and would lie on its side. Make an upright copy first with a command, such as: ffmpeg -i ${name} new.jpg`,
    );
  return { type: "jpg", bytes, width: size.width, height: size.height };
}

/** The largest size with the same proportions that fits. */
export function fitInto(
  { width, height }: Pick<Picture, "width" | "height">,
  maxWidth: number,
  maxHeight: number,
): { width: number; height: number } {
  const scale = Math.min(maxWidth / width, maxHeight / height);
  return { width: width * scale, height: height * scale };
}
