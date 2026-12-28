/**
 * Gives a Windows program its icon, name and version. Bun can do this only when it
 * runs on Windows, and on other systems it leaves its own there without an error.
 *
 * They are resources of the program. The new resources are written over the old
 * ones, so nothing else in the program moves.
 */
import { open } from "node:fs/promises";
import { basename } from "node:path";

const ICON = 3;
const ICON_GROUP = 14;
const VERSION = 16;
const LANGUAGE = 1033; // English (United States), like Bun's own resources.

type Resource = { type: number; id: number; language: number; data: Buffer };

type Details = { icon: string; name: string; version: string };

export async function setWindowsDetails(
  program: string,
  { icon, name, version }: Details,
) {
  const added = [
    ...iconResources(Buffer.from(await Bun.file(icon).bytes())),
    versionResource(name, version, basename(program)),
  ];
  const file = await open(program, "r+");
  try {
    const head = Buffer.alloc(4096);
    await file.read(head, 0, head.length, 0);
    const section = findSection(head);
    const old = Buffer.alloc(section.size);
    await file.read(old, 0, old.length, section.offset);
    const kept = readResources(old, section.address).filter(
      ({ type }) => ![ICON, ICON_GROUP, VERSION].includes(type),
    );
    const resources = writeResources([...kept, ...added], section.address);
    if (resources.length > section.size)
      throw new Error(
        `The icon and details need ${resources.length} bytes, but ${program} has room for ${section.size}.`,
      );
    // Zeros after the new resources remove the rest of the old ones.
    const full = Buffer.alloc(section.size);
    resources.copy(full);
    await file.write(full, 0, full.length, section.offset);
  } finally {
    await file.close();
  }
}

/** Where the resources are in the file, and at which address Windows loads them. */
function findSection(head: Buffer) {
  const start = head.readUInt32LE(0x3c);
  if (head.toString("latin1", start, start + 4) !== "PE\0\0")
    throw new Error("This is not a Windows program.");
  const count = head.readUInt16LE(start + 6);
  const sections = start + 24 + head.readUInt16LE(start + 20);
  for (let at = sections; at < sections + count * 40; at += 40)
    if (head.toString("latin1", at, at + 8) === ".rsrc\0\0\0")
      return {
        address: head.readUInt32LE(at + 12),
        // The smaller one: Windows does not load what is beyond either of them.
        size: Math.min(head.readUInt32LE(at + 8), head.readUInt32LE(at + 16)),
        offset: head.readUInt32LE(at + 20),
      };
  throw new Error("This program has no resources.");
}

/** Resources are a tree of three levels: type, then id, then language. */
function readResources(section: Buffer, address: number): Resource[] {
  const found: Resource[] = [];
  const walk = (at: number, path: number[]) => {
    const count = section.readUInt16LE(at + 12) + section.readUInt16LE(at + 14);
    for (let entry = at + 16; entry < at + 16 + count * 8; entry += 8) {
      const key = section.readUInt32LE(entry);
      const next = section.readUInt32LE(entry + 4);
      // The highest bit marks another level.
      if (next >= 0x80000000) {
        walk(next - 0x80000000, [...path, key]);
        continue;
      }
      const [type = 0, id = 0] = path;
      const start = section.readUInt32LE(next) - address;
      const data = section.subarray(
        start,
        start + section.readUInt32LE(next + 4),
      );
      found.push({ type, id, language: key, data });
    }
  };
  walk(0, []);
  return found;
}

function writeResources(resources: Resource[], address: number): Buffer {
  // A name instead of a number would need its text too. Only Bun's icon has one.
  if (resources.some(({ type, id }) => type >= 0x80000000 || id >= 0x80000000))
    throw new Error("The program has a resource with a name, not a number.");
  // Windows searches each level, so the numbers must be in order.
  const sorted = resources.toSorted((a, b) => a.type - b.type || a.id - b.id);
  const types = [...Map.groupBy(sorted, ({ type }) => type)];
  const level = (entries: number) => 16 + entries * 8;

  let nextLevel = level(types.length);
  let nextEntry =
    nextLevel +
    types.reduce((sum, [, items]) => sum + level(items.length), 0) +
    sorted.length * level(1);
  let nextData = align(nextEntry + sorted.length * 16);
  const size = sorted.reduce(
    (sum, { data }) => sum + align(data.length),
    nextData,
  );
  const out = Buffer.alloc(size);

  const writeLevel = (at: number, entries: [key: number, target: number][]) => {
    out.writeUInt16LE(entries.length, at + 14);
    entries.forEach(([key, target], index) => {
      out.writeUInt32LE(key, at + 16 + index * 8);
      out.writeUInt32LE(target, at + 20 + index * 8);
    });
  };
  const reserve = (entries: number) => {
    const at = nextLevel;
    nextLevel += level(entries);
    return at;
  };

  const top = types.map(([type, items]): [number, number] => {
    const typeLevel = reserve(items.length);
    const ids = items.map(({ id, language, data }): [number, number] => {
      const idLevel = reserve(1);
      writeLevel(idLevel, [[language, nextEntry]]);
      out.writeUInt32LE(address + nextData, nextEntry);
      out.writeUInt32LE(data.length, nextEntry + 4);
      data.copy(out, nextData);
      nextEntry += 16;
      nextData += align(data.length);
      return [id, idLevel + 0x80000000];
    });
    writeLevel(typeLevel, ids);
    return [type, typeLevel + 0x80000000];
  });
  writeLevel(0, top);
  return out;
}

/** An .ico file as resources: each image, and the group that lists them. */
function iconResources(ico: Buffer): Resource[] {
  const count = ico.readUInt16LE(4);
  // The group is the start of the file, but with an id in place of each offset.
  const group = Buffer.alloc(6 + count * 14);
  ico.copy(group, 0, 0, 6);
  const images = Array.from({ length: count }, (_, index): Resource => {
    const from = 6 + index * 16;
    const id = index + 1;
    ico.copy(group, 6 + index * 14, from, from + 12);
    group.writeUInt16LE(id, 6 + index * 14 + 12);
    const start = ico.readUInt32LE(from + 12);
    const data = ico.subarray(start, start + ico.readUInt32LE(from + 8));
    return { type: ICON, id, language: LANGUAGE, data };
  });
  return [
    ...images,
    { type: ICON_GROUP, id: 1, language: LANGUAGE, data: group },
  ];
}

/** What Windows shows in the file's properties and in Task Manager. */
function versionResource(
  name: string,
  version: string,
  file: string,
): Resource {
  const numbers = /^(\d+)\.(\d+)\.(\d+)/.exec(version)?.slice(1).map(Number);
  if (!numbers) throw new Error(`'${version}' is not a version like 1.2.3.`);
  const [major = 0, minor = 0, patch = 0] = numbers;
  const fixed = Buffer.alloc(52);
  fixed.writeUInt32LE(0xfeef04bd, 0); // Marks this structure.
  fixed.writeUInt32LE(0x10000, 4); // Its own version, 1.0.
  // The version of the file, then of the product.
  for (const at of [8, 16]) {
    fixed.writeUInt32LE(major * 0x10000 + minor, at);
    fixed.writeUInt32LE(patch * 0x10000, at + 4);
  }
  fixed.writeUInt32LE(0x3f, 24); // Which of the next flags count. None is set.
  fixed.writeUInt32LE(0x40004, 32); // For Windows NT, 32 bits or more.
  fixed.writeUInt32LE(1, 36); // An application.

  const texts = Object.entries({
    FileDescription: name,
    FileVersion: version,
    InternalName: name,
    OriginalFilename: file,
    ProductName: name,
    ProductVersion: version,
  }).map(([key, text]) => versionBlock(key, text));
  const translation = Buffer.alloc(4);
  translation.writeUInt16LE(LANGUAGE, 0);
  translation.writeUInt16LE(1200, 2); // Unicode
  const data = versionBlock("VS_VERSION_INFO", fixed, [
    // The language and Unicode again, as hexadecimal digits.
    versionBlock("StringFileInfo", "", [versionBlock("040904B0", "", texts)]),
    versionBlock("VarFileInfo", "", [versionBlock("Translation", translation)]),
  ]);
  return { type: VERSION, id: 1, language: LANGUAGE, data };
}

/** Its length, its value's length, whether that is text, its key, value and children. */
function versionBlock(
  key: string,
  value: string | Buffer,
  children: Buffer[] = [],
) {
  const isText = typeof value === "string";
  const bytes = isText ? Buffer.from(value && `${value}\0`, "utf16le") : value;
  const head = Buffer.alloc(6);
  const parts = [head, Buffer.from(`${key}\0`, "utf16le"), bytes, ...children];
  // Each part starts at a multiple of 4, except the key.
  let block = Buffer.alloc(0);
  for (const [index, part] of parts.entries()) {
    const gap = index === 1 || part.length === 0 ? 0 : -block.length & 3;
    block = Buffer.concat([block, Buffer.alloc(gap), part]);
  }
  block.writeUInt16LE(block.length, 0);
  block.writeUInt16LE(isText ? bytes.length / 2 : bytes.length, 2);
  block.writeUInt16LE(isText ? 1 : 0, 4);
  return block;
}

function align(size: number): number {
  return Math.ceil(size / 8) * 8;
}
