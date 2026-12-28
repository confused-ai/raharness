import { expect, test } from "bun:test";
import { PasteFilter } from "../src/cli/paste-filter";

const START = "\u001b[200~";
const END = "\u001b[201~";

test("a pasted text becomes one label, however the terminal splits it", () => {
  const input = `see ${START}one\r\ny\rthree\u0003 é${END} ok\r`;
  for (let at = 0; at <= input.length; at++) {
    // Splitting the first bytes of a marker is not supported: they could be a key.
    if (input.slice(0, at).match(/\u001b\[?$/) && at < 10) continue;
    const filter = new PasteFilter();
    const line = filter.push(input.slice(0, at)) + filter.push(input.slice(at));
    expect(line).toBe("see [Pasted text #1, 3 lines] ok\r");
    expect(filter.expand(line.trim())).toBe("see one\ny\nthree é ok");
  }
});

test("a short paste is typed in, without pressing Enter", () => {
  expect(new PasteFilter().push(`${START}hello\n${END}`)).toBe("hello");
});

test("several lines at once are one paste in terminals without paste markers", () => {
  const filter = new PasteFilter();
  const line = filter.push("one\ry\r");
  expect(line).toBe("[Pasted text #1, 2 lines]\r");
  expect(filter.expand(line.trim())).toBe("one\ny");
});

test("keys pass through unchanged", () => {
  const filter = new PasteFilter();
  for (const key of ["y", "\r", "\u001b", "\u001b[A", "\u001b[2~", "\u0003"])
    expect(filter.push(key)).toBe(key);
});
