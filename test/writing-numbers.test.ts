import { expect, test } from "bun:test";
import { fileLinks, pageOf, webAddresses } from "../src/checks/links";
import {
  SeenNumbers,
  figuresIn,
  totalsOf,
  unknownNumbers,
} from "../src/checks/numbers";

test("finds the addresses in a text without what is around them", () => {
  expect(
    webAddresses(
      "See [a](https://a.org/x), (https://b.org/y). <https://c.org/z?a=1&b=2> https://en.wikipedia.org/wiki/Bar_(law)! `https://d.org`",
    ),
  ).toEqual([
    "https://a.org/x",
    "https://b.org/y",
    "https://c.org/z?a=1&b=2",
    "https://en.wikipedia.org/wiki/Bar_(law)",
    "https://d.org",
  ]);
});

test("knows a page by all of its addresses", () => {
  const page = pageOf("https://www.a.org/b/?utm_source=x&id=1#part");
  expect(page).toBe("a.org/b?id=1");
  expect(pageOf("http://A.org/b?id=1")).toBe(page);
  expect(pageOf("https://a.org/b?id=2")).not.toBe(page);
});

test("finds links to files, but not in code or to websites", () => {
  const text = [
    "[a](a.md) ![b](img/b%20c.png 'title') [c](<d e.md>) [f](x_(1).md)",
    "[web](https://a.org) [part](#x) [root](/docs) [mail](mailto:a@b.org)",
    "`[code](code.md)` ``[more](more.md)``",
    "```md\n[example](example.md)\n```",
    "[last](last.md#part)",
  ].join("\n");
  expect(fileLinks(text)).toEqual([
    "a.md",
    "img/b%20c.png",
    "d e.md",
    "x_(1).md",
    "last.md#part",
  ]);
});

test("reads numbers as people write them", () => {
  const values = (text: string) =>
    figuresIn(text).map(({ readings }) => readings.map(({ value }) => value));
  expect(values("1,234.50 and 1.234,50 and 12,34,567")).toEqual([
    [1234.5],
    [1234.5],
    [1234567],
  ]);
  expect(values("1.234 or 12.5")).toEqual([[1234, 1.234], [12.5]]);
  expect(values("On 2026-03-01 at 10:30, H100, v1.2.3, 01.02.2026")).toEqual(
    [],
  );
});

test("a number may be said with fewer digits, but not made up", () => {
  const seen = new SeenNumbers(["Sales: 1,234,567. Share: 0.4237. Units 812"]);
  const unknown = (text: string) => unknownNumbers(text, seen);
  expect(
    unknown("1.2 million, 1,234,567, 42%, 42.4 %, 812 units in 2025"),
  ).toEqual([]);
  expect(unknown("1.3 million, 47%, 815 units")).toEqual([
    "1.3 million",
    "47%",
    "815",
  ]);
  expect(unknown("3 ideas in 10 minutes for 500 people")).toEqual([]);
});

const INVOICE = (
  total: string,
  tax = "68.40",
) => `| Item | Count | Price | Amount |
| --- | ---: | ---: | ---: |
| Design | 2 | 120.00 | 240.00 |
| Print | 1 | 120.00 | 120.00 |
| Subtotal | | | 360.00 |
| VAT 19 % | | | ${tax} |
| **Total** | | | **${total}** |
`;

test("adds up totals, also with a subtotal and a tax", () => {
  const right = (text: string) => totalsOf(text).map(({ isRight }) => isRight);
  expect(right(INVOICE("428.40"))).toEqual([true, true]);
  expect(right(INVOICE("438.40"))).toEqual([true, false]);
  expect(
    right("| A | N |\n|--|--|\n| x | 10 |\n| y | -4 |\n| Total | 6 |"),
  ).toEqual([true]);
  // Rounded parts, and totals that are none.
  expect(
    right(
      "| A | N | % |\n|--|--|--|\n| x | 1.3 | 33% |\n| y | 1.3 | 33% |\n| z | 1.3 | 33% |\n| Total | 4.0 | 100% |",
    ),
  ).toEqual([true]);
  expect(right("| Total | 5 |\n|--|--|\n| x | 1 |")).toEqual([]);
});

test("numbers that follow from others in the table are explained", () => {
  const seen = new SeenNumbers(["Design 2 x 120, print 120, VAT 19 %"]);
  expect(unknownNumbers(INVOICE("428.40"), seen)).toEqual([]);
  expect(unknownNumbers(INVOICE("428.40", "71.10"), seen)).toContain("71.10");
});

test("finds the numbers of a CSV file, where a comma ends a number", () => {
  const seen = new SeenNumbers(["Room,410,275\nFood,1240.50,18"]);
  expect(unknownNumbers("410, 275, 1,240.50 and 512 in all", seen)).toEqual([
    "512",
  ]);
});
