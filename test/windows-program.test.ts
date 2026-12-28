import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setWindowsDetails } from "../scripts/windows-program";

const ICON = join(import.meta.dir, "../brand/icons/raharness.ico");
const DETAILS = { icon: ICON, name: "Raharness", version: "1.2.3-beta.4" };
const ADDRESS = 0x5000;
const OFFSET = 4096;
const AFTER = "the next section";

/** The smallest program with one resource: a manifest (type 24). */
function program(room: number): Buffer {
  const file = Buffer.alloc(OFFSET + room + AFTER.length);
  file.writeUInt32LE(64, 0x3c);
  file.write("PE\0\0", 64, "latin1");
  file.writeUInt16LE(1, 64 + 6);
  const section = 64 + 24;
  file.write(".rsrc", section);
  file.writeUInt32LE(room, section + 8);
  file.writeUInt32LE(ADDRESS, section + 12);
  file.writeUInt32LE(room, section + 16);
  file.writeUInt32LE(OFFSET, section + 20);
  const levels: [number, number, number][] = [
    [0, 24, 24 + 0x80000000],
    [24, 1, 48 + 0x80000000],
    [48, 1033, 72],
  ];
  for (const [at, key, target] of levels) {
    file.writeUInt16LE(1, OFFSET + at + 14);
    file.writeUInt32LE(key, OFFSET + at + 16);
    file.writeUInt32LE(target, OFFSET + at + 20);
  }
  file.writeUInt32LE(ADDRESS + 88, OFFSET + 72);
  file.writeUInt32LE(8, OFFSET + 76);
  file.write("manifest", OFFSET + 88);
  file.write(AFTER, OFFSET + room);
  return file;
}

async function withProgram(room: number, use: (path: string) => Promise<void>) {
  const folder = await mkdtemp(join(tmpdir(), "raharness-icon-"));
  try {
    const path = join(folder, "program.exe");
    await Bun.write(path, program(room));
    await use(path);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

test("puts the icon, name and version in a Windows program", async () => {
  await withProgram(200_000, async (path) => {
    await setWindowsDetails(path, DETAILS);
    // A second time reads what the first time wrote.
    await setWindowsDetails(path, DETAILS);
    const result = Buffer.from(await Bun.file(path).bytes());
    const ico = Buffer.from(await Bun.file(ICON).bytes());
    const count = ico.readUInt16LE(4);
    expect(count).toBe(9);
    for (let at = 6; at < 6 + count * 16; at += 16) {
      const start = ico.readUInt32LE(at + 12);
      const image = ico.subarray(start, start + ico.readUInt32LE(at + 8));
      expect(result.includes(image)).toBe(true);
    }
    for (const [key, text] of [
      ["FileDescription", "Raharness"],
      ["ProductName", "Raharness"],
      ["OriginalFilename", "program.exe"],
      ["ProductVersion", "1.2.3-beta.4"],
    ]) {
      // One or two empty characters, so that the text starts at a multiple of 4.
      const start = result.indexOf(Buffer.from(`${key}\0`, "utf16le"));
      const found = result.toString("utf16le", start, start + 100).split(/\0+/);
      expect(found.slice(0, 2)).toEqual([key, text]);
    }
    const fixed = result.indexOf(Buffer.from([0xbd, 0x04, 0xef, 0xfe]));
    expect(result.readUInt32LE(fixed + 8)).toBe(0x10002);
    expect(result.readUInt32LE(fixed + 12)).toBe(0x30000);
    expect(result.includes("manifest")).toBe(true);
    expect(result.toString("latin1").endsWith(AFTER)).toBe(true);
    expect(result.length).toBe(OFFSET + 200_000 + AFTER.length);
  });
});

test("changes nothing if the details do not fit", async () => {
  await withProgram(512, async (path) => {
    await expect(setWindowsDetails(path, DETAILS)).rejects.toThrow(
      "has room for 512",
    );
    expect(program(512).equals(await Bun.file(path).bytes())).toBe(true);
  });
});
