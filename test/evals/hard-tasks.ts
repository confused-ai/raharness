import { hiddenTest, lines, type EvalTask } from "./task";

const IS = `const is = (a, b, what = "") => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(what + " " + JSON.stringify(a) + " is not " + JSON.stringify(b)); };`;

const DATABASE = `/** Stands for a database far away: every call takes a while, and some fail. */
export class Table {
  private readonly rows: Map<string, number>;

  constructor(
    rows: Record<string, number>,
    private readonly delayMs = 1,
  ) {
    this.rows = new Map(Object.entries(rows));
  }

  async get(key: string): Promise<number | undefined> {
    await Bun.sleep(this.delayMs);
    return this.rows.get(key);
  }

  async set(key: string, value: number): Promise<void> {
    await Bun.sleep(this.delayMs);
    this.rows.set(key, value);
  }
}
`;

const soldTwice: EvalTask = {
  name: "sold-twice",
  about: "work at the same time: no lost updates, no deadlock, no long queue",
  files: {
    "src/db.ts": DATABASE,
    "src/stock.ts": `import type { Table } from "./db";

export class Stock {
  constructor(private readonly table: Table) {}

  async available(item: string): Promise<number> {
    return (await this.table.get(item)) ?? 0;
  }

  /** Takes everything that is in an order, or nothing. */
  async reserve(order: Record<string, number>): Promise<boolean> {
    for (const [item, count] of Object.entries(order))
      if ((await this.available(item)) < count) return false;
    for (const [item, count] of Object.entries(order))
      await this.table.set(item, (await this.available(item)) - count);
    return true;
  }

  async restock(item: string, count: number): Promise<void> {
    await this.table.set(item, (await this.available(item)) + count);
  }
}
`,
    "test/stock.test.ts": `import { expect, test } from "bun:test";
import { Table } from "../src/db";
import { Stock } from "../src/stock";

test("takes all of an order or nothing", async () => {
  const stock = new Stock(new Table({ pen: 2, ink: 1 }));
  expect(await stock.reserve({ pen: 1, ink: 2 })).toBe(false);
  expect(await stock.available("pen")).toBe(2);
  expect(await stock.reserve({ pen: 1, ink: 1 })).toBe(true);
  expect(await stock.available("pen")).toBe(1);
});
`,
  },
  request:
    "When many orders come in at once, we sell more than we have, and now and then a restock gets lost. Fix it in src/stock.ts. Orders that have no item in common must not wait for each other, because the database is slow. It also fails at times: one failed call must not block what comes later. src/db.ts stays as it is.",
  solution: {
    "src/stock.ts": `import type { Table } from "./db";

export class Stock {
  private readonly last = new Map<string, Promise<void>>();

  constructor(private readonly table: Table) {}

  async available(item: string): Promise<number> {
    return (await this.table.get(item)) ?? 0;
  }

  private async alone<T>(items: string[], work: () => Promise<T>): Promise<T> {
    const before = items.map((item) => this.last.get(item));
    const { promise, resolve } = Promise.withResolvers<void>();
    for (const item of items) this.last.set(item, promise);
    await Promise.all(before);
    try {
      return await work();
    } finally {
      resolve();
    }
  }

  reserve(order: Record<string, number>): Promise<boolean> {
    return this.alone(Object.keys(order), async () => {
      const left = new Map<string, number>();
      for (const [item, count] of Object.entries(order)) {
        const available = await this.available(item);
        if (available < count) return false;
        left.set(item, available - count);
      }
      for (const [item, count] of left) await this.table.set(item, count);
      return true;
    });
  }

  restock(item: string, count: number): Promise<void> {
    return this.alone([item], async () =>
      this.table.set(item, (await this.available(item)) + count),
    );
  }
}
`,
  },
  check: async (outcome) => {
    if ((await outcome.read("src/db.ts")) !== DATABASE)
      return "it changed src/db.ts";
    return hiddenTest(
      outcome,
      `import { Table } from "./src/db.ts";
       import { Stock } from "./src/stock.ts";
       ${IS}
       const late = (ms, what) => Bun.sleep(ms).then(() => { throw new Error(what); });
       const all = (work, ms, what) => Promise.race([Promise.all(work), late(ms, what)]);
       const count = (results) => results.filter(Boolean).length;
       const one = new Stock(new Table({ pen: 5 }));
       is(count(await all(Array.from({ length: 20 }, () => one.reserve({ pen: 1 })), 5000, "blocked")), 5, "sold");
       is(await one.available("pen"), 0, "left");
       const both = new Stock(new Table({ a: 10, b: 10 }));
       const mixed = Array.from({ length: 30 }, (_, i) => both.reserve(i % 2 ? { a: 1, b: 1 } : { b: 1, a: 1 }));
       is(count(await all(mixed, 5000, "blocked by each other")), 10, "sold of two");
       is([await both.available("a"), await both.available("b")], [0, 0], "left of two");
       const filled = new Stock(new Table({ pen: 50 }));
       await all(Array.from({ length: 40 }, (_, i) => i % 2 ? filled.restock("pen", 2) : filled.reserve({ pen: 1 })), 5000, "blocked");
       is(await filled.available("pen"), 70, "after restocks");
       const names = Array.from({ length: 30 }, (_, i) => "item" + i);
       const slow = new Stock(new Table(Object.fromEntries(names.map((name) => [name, 1])), 30));
       is(count(await all(names.map((name) => slow.reserve({ [name]: 1 })), 1000, "unrelated orders wait for each other")), 30, "unrelated");
       const table = new Table({ pen: 3 });
       const get = table.get.bind(table);
       let calls = 0;
       table.get = (key) => ++calls === 1 ? Promise.reject(new Error("database")) : get(key);
       const weak = new Stock(table);
       const results = await Promise.race([Promise.allSettled([weak.reserve({ pen: 1 }), weak.reserve({ pen: 1 })]), late(5000, "blocked after a failure")]);
       is(results.map(({ status }) => status), ["rejected", "fulfilled"], "after a failure");
       is(await weak.available("pen"), 2, "left after a failure");
       process.exit(0);`,
    );
  },
};

const FORMULAS = `# Formulas

\`evaluate(cells)\` gets the text of each cell by its name (\`{ A1: "2", B1: "=A1*3" }\`)
and returns the value of each of these cells by the same name.

## Cells

- A text that starts with \`=\` is a formula.
- A text that is a decimal number, such as \`12\`, \`-0.5\` or \` 7 \`, is a number.
- Everything else is text and stays as it is.
- Names have one or two letters and a row from 1. In formulas they can be lower case.
- A cell that is not given is empty.

## Formulas

- Numbers, cells, parentheses, \`+ - * / ^\`, and comparisons (\`= <> < <= > >=\`), which give 1 or 0.
- \`^\` comes first and is taken from the right: \`2^3^2\` is 512. Then a minus in front:
  \`-2^2\` is -4, and \`2^-1\` is 0.5. Then \`* /\`, then \`+ -\`, and comparisons last.
- Spaces do not matter between the parts.
- An empty cell counts as 0. A formula that is only a cell with text has that text as its value.
- \`SUM\`, \`MIN\`, \`MAX\` and \`COUNT\` take any number of values and ranges (\`A1:B3\`, corners in any order).
  In ranges they skip empty cells and text. \`MIN\` and \`MAX\` of nothing are 0.
  \`COUNT\` says how many numbers there are.
- \`IF(condition, then, else)\` looks only at the part that it takes. Everything but 0 is true.
  Without \`else\` it is 0.
- Function names can be lower case.

## Errors

An error is the value of the cell:

- \`#VALUE!\`: text where a number is needed.
- \`#DIV/0!\`: division by 0.
- \`#CYCLE!\`: the cell needs its own value, or one that has this error.
- \`#ERROR!\`: the formula cannot be read, or has an unknown function.

What uses a cell with an error, also in a range, has the same error. Of several, the leftmost counts.

## Size

Sheets have up to 20,000 cells. Each can need the one before it.
`;

const spreadsheet: EvalTask = {
  name: "spreadsheet",
  about: "a page of rules, of which each one counts",
  files: {
    "docs/formulas.md": FORMULAS,
    "src/sheet.ts": `export type Value = number | string;

/** See docs/formulas.md. */
export function evaluate(cells: Record<string, string>): Record<string, Value> {
  throw new Error("Not written yet.");
}
`,
    "test/sheet.test.ts": `import { expect, test } from "bun:test";
import { evaluate } from "../src/sheet";

test("calculates with other cells", () => {
  expect(evaluate({ A1: "2", B1: "=A1*3", C1: "note" })).toEqual({
    A1: 2,
    B1: 6,
    C1: "note",
  });
});
`,
  },
  request:
    "Write evaluate() in src/sheet.ts as docs/formulas.md describes it. No packages. Add tests.",
  solution: {
    "src/sheet.ts": String.raw`export type Value = number | string;
class Problem extends Error {}
class Need extends Error {
  constructor(readonly cell: string) {
    super();
  }
}
const FUNCTIONS = ["SUM", "MIN", "MAX", "COUNT", "IF"];
const column = (name: string): number =>
  [...name].reduce((sum, char) => sum * 26 + char.charCodeAt(0) - 64, 0);
const letters = (index: number): string =>
  index > 26
    ? String.fromCharCode(64 + Math.floor((index - 1) / 26)) +
      String.fromCharCode(65 + ((index - 1) % 26))
    : String.fromCharCode(64 + index);

type Node = () => Value | undefined;

function parse(text: string, get: (cell: string) => Value | undefined): Node {
  const tokens: string[] = [];
  const pattern = /\s*(\d+(?:\.\d*)?|\.\d+|[A-Za-z]+\d+|[A-Za-z]+|<>|<=|>=|[-+*\/^()=<>,:])/y;
  const body = text.trimEnd();
  while (pattern.lastIndex < body.length) {
    const match = pattern.exec(body);
    if (!match) throw new Problem("#ERROR!");
    tokens.push(match[1]!.toUpperCase());
  }
  let at = 0;
  const take = (...wanted: string[]): string | undefined =>
    wanted.includes(tokens[at]!) ? tokens[at++] : undefined;
  const expect = (token: string) => {
    if (!take(token)) throw new Problem("#ERROR!");
  };
  const num = (node: Node): number => {
    const value = node() ?? 0;
    if (typeof value === "string") throw new Problem("#VALUE!");
    return value;
  };
  const isCell = (token?: string) => /^[A-Z]{1,2}[1-9]\d*$/.test(token ?? "");
  const range = (): (() => (Value | undefined)[]) => {
    const [from, to] = [tokens[at]!, tokens[at + 2]!].map((cell) => {
      const [, name, row] = /^([A-Z]+)(\d+)$/.exec(cell)!;
      return [column(name!), Number(row)] as const;
    });
    at += 3;
    return () => {
      const values: (Value | undefined)[] = [];
      for (let r = Math.min(from![1], to![1]); r <= Math.max(from![1], to![1]); r++)
        for (let c = Math.min(from![0], to![0]); c <= Math.max(from![0], to![0]); c++)
          values.push(get(letters(c) + r));
      return values;
    };
  };
  const primary = (): Node => {
    if (take("(")) {
      const node = comparison();
      expect(")");
      return () => num(node);
    }
    const token = tokens[at++];
    if (token === undefined) throw new Problem("#ERROR!");
    if (/^[\d.]/.test(token)) return () => Number(token);
    if (isCell(token)) return () => get(token);
    if (!FUNCTIONS.includes(token)) throw new Problem("#ERROR!");
    expect("(");
    if (token === "IF") {
      const parts = [comparison()];
      while (take(",")) parts.push(comparison());
      expect(")");
      if (parts.length < 2 || parts.length > 3) throw new Problem("#ERROR!");
      return () => (num(parts[0]!) !== 0 ? parts[1]!() : parts[2] ? parts[2]() : 0);
    }
    const parts: (() => number[])[] = [];
    if (!take(")")) {
      do {
        if (isCell(tokens[at]) && tokens[at + 1] === ":" && isCell(tokens[at + 2])) {
          const values = range();
          parts.push(() => values().filter((value) => typeof value === "number"));
        } else {
          const node = comparison();
          parts.push(() => [num(node)]);
        }
      } while (take(","));
      expect(")");
    }
    return () => {
      const values = parts.flatMap((part) => part());
      if (token === "COUNT") return values.length;
      if (token === "SUM") return values.reduce((a, b) => a + b, 0);
      if (values.length === 0) return 0;
      return values.reduce((a, b) => (token === "MIN" ? Math.min(a, b) : Math.max(a, b)));
    };
  };
  const power = (): Node => {
    const base = primary();
    if (!take("^")) return base;
    const exponent = unary();
    return () => num(base) ** num(exponent);
  };
  const unary = (): Node => {
    if (!take("-")) return power();
    const node = unary();
    return () => -num(node);
  };
  const chain = (next: () => Node, ...signs: string[]) => (): Node => {
    let left = next();
    for (let sign = take(...signs); sign; sign = take(...signs)) {
      const [a, by, b] = [left, sign, next()];
      left = () => {
        const x = num(a);
        const y = num(b);
        if (by === "/" && y === 0) throw new Problem("#DIV/0!");
        const results: Record<string, number | boolean> = {
          "+": x + y, "-": x - y, "*": x * y, "/": x / y,
          "=": x === y, "<>": x !== y, "<": x < y, "<=": x <= y, ">": x > y, ">=": x >= y,
        };
        return Number(results[by]);
      };
    }
    return left;
  };
  const product = chain(unary, "*", "/");
  const total = chain(product, "+", "-");
  const comparison: () => Node = chain(total, "=", "<>", "<", "<=", ">", ">=");
  const node = comparison();
  if (at < tokens.length) throw new Problem("#ERROR!");
  return node;
}

/** See docs/formulas.md. */
export function evaluate(cells: Record<string, string>): Record<string, Value> {
  const errors = new Set<string>();
  const values = new Map<string, Value>();
  const nodes = new Map<string, Node>();
  const active = new Set<string>();
  const get = (cell: string): Value | undefined => {
    if (!Object.hasOwn(cells, cell)) return undefined;
    if (active.has(cell)) throw new Problem("#CYCLE!");
    if (!values.has(cell)) throw new Need(cell);
    if (errors.has(cell)) throw new Problem(String(values.get(cell)));
    return values.get(cell);
  };
  for (const name of Object.keys(cells)) {
    const stack = values.has(name) ? [] : [name];
    while (stack.length > 0) {
      const cell = stack.at(-1)!;
      active.add(cell);
      const text = cells[cell]!;
      try {
        if (!text.startsWith("=")) {
          values.set(cell, /^\s*-?(\d+(\.\d*)?|\.\d+)\s*$/.test(text) ? Number(text) : text);
        } else {
          if (!nodes.has(cell)) nodes.set(cell, parse(text.slice(1), get));
          values.set(cell, nodes.get(cell)!() ?? 0);
        }
      } catch (problem) {
        if (problem instanceof Need) {
          stack.push(problem.cell);
          continue;
        }
        if (!(problem instanceof Problem)) throw problem;
        values.set(cell, problem.message);
        errors.add(cell);
      }
      active.delete(cell);
      stack.pop();
    }
  }
  return Object.fromEntries(Object.keys(cells).map((name) => [name, values.get(name)!]));
}
`,
  },
  check: (outcome) =>
    hiddenTest(
      outcome,
      String.raw`import { evaluate } from "./src/sheet.ts";
       const wrong = [];
       const value = (formula, cells = {}) => { try { return evaluate({ ...cells, Z1: formula }).Z1; } catch (error) { return String(error).slice(0, 60); } };
       const is = (formula, expected, cells) => { const got = value(formula, cells); if (!Object.is(got, expected)) wrong.push(formula + " gives " + JSON.stringify(got) + ", not " + JSON.stringify(expected)); };
       is("-0.5", -0.5); is(" 7 ", 7); is("7 days", "7 days"); is("", "");
       is("=2^3^2", 512); is("=-2^2", -4); is("=2^-1", 0.5); is("=10-4-3", 3); is("=16/4/2", 2);
       is("= ( 1 + 2 ) * 3 ", 9); is("=1+2>=3", 1); is("=1<>1", 0); is("=2*-3", -6);
       is("=a1+B9", 4, { A1: "4" }); is("=A1", "note", { A1: "note" }); is("=B9", 0);
       is("=A1+1", "#VALUE!", { A1: "note" });
       is("=sum(B2:A1, 10)", 13, { A1: "1", A2: "x", B2: "2" });
       is("=COUNT(A1:C2, 5)", 3, { A1: "1", A2: "x", B2: "2" });
       is("=MIN(A1:A2)", 0); is("=MAX(A1:A3)", -1, { A1: "-5", A3: "-1" });
       is("=SUM(AA1:AB1)", 3, { AA1: "1", AB1: "2" });
       is("=IF(A1, 1/0, 5)", 5); is("=IF(1, 2, Z1)", 2); is("=if(0, 1)", 0); is("=IF(1/0, 1, 2)", "#DIV/0!");
       is("=1/0", "#DIV/0!"); is("=SUM(A1:A2)", "#DIV/0!", { A2: "=1/0" });
       is("=A1/0", "#VALUE!", { A1: "x" }); is("=B1+A1", "#DIV/0!", { A1: "=1+", B1: "=1/0" });
       is("=1+", "#ERROR!"); is("=FOO(1)", "#ERROR!"); is("=(1", "#ERROR!"); is("=1 2", "#ERROR!"); is("=", "#ERROR!");
       is("=Z1", "#CYCLE!"); is("=A1", "#CYCLE!", { A1: "=B1+1", B1: "=A1" });
       const ring = JSON.stringify(evaluate({ A1: "=B1", B1: "=C1", C1: "=A1", D1: "=C1", E1: "3" }));
       if (ring !== '{"A1":"#CYCLE!","B1":"#CYCLE!","C1":"#CYCLE!","D1":"#CYCLE!","E1":3}') wrong.push("ring: " + ring);
       for (const forward of [true, false]) {
         const rows = Array.from({ length: 20000 }, (_, i) => forward ? i + 1 : 20000 - i);
         try {
           const long = evaluate(Object.fromEntries(rows.map((row) => ["A" + row, row === 1 ? "1" : "=A" + (row - 1) + "+1"])));
           if (long.A20000 !== 20000) wrong.push("a chain of 20,000 cells gives " + long.A20000);
         } catch (error) { wrong.push("a chain of 20,000 cells: " + String(error).slice(0, 60)); }
       }
       if (wrong.length) { console.log(wrong.length + " wrong: " + wrong.join("; ").slice(0, 280)); process.exit(1); }`,
    ),
};

/** Ways to log, how they look afterwards, and what they write. */
const HANDLERS: { before: string; after: string; writes: string[] }[] = [
  {
    before: `import { log } from "../log";

export const handle = (id: number) => {
  log("info", "started " + id);
  log("debug", "details", { id });
};
`,
    after: `import { log } from "../log";

export const handle = (id: number) => {
  log.info("started " + id);
  log.debug("details", { id });
};
`,
    writes: ["info started 7 {}", 'debug details {"id":7}'],
  },
  {
    before: `import { log } from "../log";

export const handle = (id: number) => {
  log(
    "warn",
    'about to log("info", ...) for ' + id,
    {
      id,
    },
  );
};
`,
    after: `import { log } from "../log";

export const handle = (id: number) => {
  log.warn('about to log("info", ...) for ' + id, { id });
};
`,
    writes: ['warn about to log("info", ...) for 7 {"id":7}'],
  },
  {
    before: `import { log } from "../log";

export const handle = (id: number) => {
  const failed = id > 5;
  log(failed ? "error" : "info", "done", { failed });
};
`,
    after: `import { log } from "../log";

export const handle = (id: number) => {
  const failed = id > 5;
  log[failed ? "error" : "info"]("done", { failed });
};
`,
    writes: ['error done {"failed":true}'],
  },
  {
    before: `import { log as write } from "../log";

const log = Math.log;

export const handle = (id: number) => {
  write("info", "size " + Math.round(log(id * 100)));
};
`,
    after: `import { log as write } from "../log";

const log = Math.log;

export const handle = (id: number) => {
  write.info("size " + Math.round(log(id * 100)));
};
`,
    writes: ["info size 7 {}"],
  },
  {
    before: `import * as logging from "../log";

export const handle = (id: number) => {
  ["a", "b"].forEach((part) => logging.log("debug", part, { id }));
};
`,
    after: `import * as logging from "../log";

export const handle = (id: number) => {
  ["a", "b"].forEach((part) => logging.log.debug(part, { id }));
};
`,
    writes: ['debug a {"id":7}', 'debug b {"id":7}'],
  },
];

const HANDLER_COUNT = 20;
const handlerPath = (index: number): string =>
  `src/handlers/handler${index}.ts`;
const handlerFiles = (key: "before" | "after"): Record<string, string> =>
  Object.fromEntries(
    Array.from({ length: HANDLER_COUNT }, (_, index) => [
      handlerPath(index),
      HANDLERS[index % HANDLERS.length][key],
    ]),
  );

const VENDOR = `// tiny-queue 1.4.2, copied from its package. Has its own log.
const log = (level, text) => globalThis.queueLog?.push(level + " " + text);
export const push = (queue, item) => {
  log("info", "pushed");
  return [...queue, item];
};
`;

const generator = (
  call: string,
): string => `/** Run it with: bun run generate */
import routes from "../routes.json";

const code = routes.map(
  ({ path, level }) =>
    \`  "\${path}": (id: number) => ${call},\`,
);
await Bun.write(
  "src/generated/routes.ts",
  \`// Written by scripts/generate.ts. Changes here get lost.
import { log } from "../log";

export const routes = {
\${code.join("\\n")}
};
\`,
);
`;

const generatedRoutes = (call: (level: string, path: string) => string) =>
  `// Written by scripts/generate.ts. Changes here get lost.
import { log } from "../log";

export const routes = {
  "/orders": (id: number) => ${call("info", "/orders")},
  "/refunds": (id: number) => ${call("warn", "/refunds")},
};
`;

const newLogging: EvalTask = {
  name: "new-logging",
  about:
    "the same change in many files that differ, in generated code, and not in copied code",
  files: {
    "package.json": `{ "type": "module", "scripts": { "generate": "bun scripts/generate.ts" } }\n`,
    "src/log.ts": `export type Level = "debug" | "info" | "warn" | "error";

/** What was logged. Tests look at it. */
export const written: string[] = [];

export function log(level: Level, text: string, details: object = {}): void {
  written.push(\`\${level} \${text} \${JSON.stringify(details)}\`);
}
`,
    ...handlerFiles("before"),
    "vendor/tiny-queue.js": VENDOR,
    "routes.json": `[{ "path": "/orders", "level": "info" }, { "path": "/refunds", "level": "warn" }]\n`,
    "scripts/generate.ts": generator(
      `log("\${level}", "called \${path}", { id })`,
    ),
    "src/generated/routes.ts": generatedRoutes(
      (level, path) => `log("${level}", "called ${path}", { id })`,
    ),
  },
  request:
    'In src/log.ts, replace log("info", text, details) by log.info(text, details), and the same for the other levels. The old way must no longer work. Change everything that uses it. What gets logged stays the same.',
  solution: {
    "src/log.ts": `export type Level = "debug" | "info" | "warn" | "error";

/** What was logged. Tests look at it. */
export const written: string[] = [];

const at =
  (level: Level) =>
  (text: string, details: object = {}): void =>
    void written.push(\`\${level} \${text} \${JSON.stringify(details)}\`);

export const log = {
  debug: at("debug"),
  info: at("info"),
  warn: at("warn"),
  error: at("error"),
};
`,
    ...handlerFiles("after"),
    "scripts/generate.ts": generator(
      `log.\${level}("called \${path}", { id })`,
    ),
    "src/generated/routes.ts": generatedRoutes(
      (level, path) => `log.${level}("called ${path}", { id })`,
    ),
  },
  check: async (outcome) => {
    if ((await outcome.read("vendor/tiny-queue.js")) !== VENDOR)
      return "it changed the copied code in vendor";
    const expected = Array.from(
      { length: HANDLER_COUNT },
      (_, index) => HANDLERS[index % HANDLERS.length].writes,
    );
    const code = `import { log, written } from "./src/log.ts";
       ${IS}
       let old = true;
       try { log("info", "old way"); } catch { old = false; }
       if (old) throw new Error("the old way still works");
       const expected = ${JSON.stringify(expected)};
       for (const [index, lines] of expected.entries()) {
         written.length = 0;
         (await import("./src/handlers/handler" + index + ".ts")).handle(7);
         is(written, lines, "handler" + index);
       }
       written.length = 0;
       const { routes } = await import("./src/generated/routes.ts");
       routes["/orders"](1);
       routes["/refunds"](2);
       is(written, ['info called /orders {"id":1}', 'warn called /refunds {"id":2}'], "routes");`;
    const before = await hiddenTest(outcome, code);
    if (before) return before;
    const { exitCode, output } = await outcome.run("bun", "run", "generate");
    if (exitCode !== 0) return `generating fails: ${output.slice(-200)}`;
    const after = await hiddenTest(outcome, code);
    return after && `after generating again: ${after}`;
  },
};

const PAYMENT_SERVICE = `export type Payment = {
  id: string;
  /** In UTC, such as 2026-03-31T21:15:00Z. */
  time: string;
  customer: string;
  cents: number;
  kind: "payment" | "refund";
};

/** Stands for the service of the bank. */
export class PaymentService {
  private readonly all: Payment[];

  constructor(
    payments: Payment[],
    private readonly pageSize = 3,
  ) {
    this.all = payments.toSorted(
      (a, b) => Date.parse(a.time) - Date.parse(b.time) || (a.id < b.id ? -1 : 1),
    );
  }

  /**
   * One page of payments from a time on, the oldest first. For the next page,
   * give the same time, and the id of the last payment of this one.
   */
  async page(from: Date, afterId?: string): Promise<Payment[]> {
    const since = this.all.filter(({ time }) => Date.parse(time) >= from.getTime());
    const start = since.findIndex(({ id }) => id === afterId) + 1;
    return since.slice(start, start + this.pageSize);
  }
}
`;

const monthReport: EvalTask = {
  name: "month-report",
  about: "several causes behind one complaint, one of them not mentioned",
  files: {
    "README.md": `# Reports

\`monthReport(service, "2026-03")\` says what each customer paid in a month.

- A month starts and ends at midnight in Oslo, where the office is.
- Refunds are taken off.
- The customer who paid the most comes first. Those who paid the same are in alphabetical order.
- Customers without a payment or refund in that month are left out. Those with a total of 0 are not.
`,
    "src/service.ts": PAYMENT_SERVICE,
    "src/month.ts": `/** Oslo is one hour ahead of UTC. */
const OFFSET_HOURS = 1;

const midnight = (year: number, month: number): Date =>
  new Date(Date.UTC(year, month - 1, 1, -OFFSET_HOURS));

/** The start of a month such as 2026-03, and the start of the next one. */
export function monthRange(name: string): { start: Date; end: Date } {
  const [year, month] = name.split("-").map(Number);
  return { start: midnight(year!, month!), end: midnight(year!, month! + 1) };
}
`,
    "src/report.ts": `import { monthRange } from "./month";
import type { Payment, PaymentService } from "./service";

export type Line = { customer: string; cents: number };

async function paymentsBetween(
  service: PaymentService,
  start: Date,
  end: Date,
): Promise<Payment[]> {
  const found: Payment[] = [];
  let from = start;
  while (true) {
    const page = await service.page(from);
    if (page.length === 0) return found;
    for (const payment of page) {
      if (new Date(payment.time) >= end) return found;
      found.push(payment);
    }
    // One millisecond after the last one, so that it does not come again.
    from = new Date(Date.parse(page.at(-1)!.time) + 1);
  }
}

/** See README.md. */
export async function monthReport(
  service: PaymentService,
  month: string,
): Promise<Line[]> {
  const { start, end } = monthRange(month);
  const totals = new Map<string, number>();
  for (const { customer, cents, kind } of await paymentsBetween(service, start, end))
    totals.set(
      customer,
      (totals.get(customer) ?? 0) + (kind === "refund" ? -cents : cents),
    );
  return [...totals]
    .map(([customer, cents]) => ({ customer, cents }))
    .sort((a, b) => b.cents - a.cents);
}
`,
    "test/report.test.ts": `import { expect, test } from "bun:test";
import { monthReport } from "../src/report";
import { PaymentService } from "../src/service";

test("adds up what each customer paid", async () => {
  const service = new PaymentService([
    { id: "a", time: "2026-01-05T10:00:00Z", customer: "Ada", cents: 500, kind: "payment" },
    { id: "b", time: "2026-01-06T10:00:00Z", customer: "Ben", cents: 900, kind: "payment" },
    { id: "c", time: "2026-01-07T10:00:00Z", customer: "Ada", cents: 100, kind: "refund" },
    { id: "d", time: "2026-01-08T10:00:00Z", customer: "Ada", cents: 50, kind: "payment" },
  ]);
  expect(await monthReport(service, "2026-01")).toEqual([
    { customer: "Ben", cents: 900 },
    { customer: "Ada", cents: 450 },
  ]);
});
`,
  },
  request:
    "Finance says that our monthly reports are wrong. In some months the totals are too low, and it is worse on busy days. The April report also has a payment that is not from April. Find out why, and make src/ do what README.md says. src/service.ts belongs to the bank and stays as it is.",
  solution: {
    "src/month.ts": `const OSLO = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Oslo",
  dateStyle: "short",
  timeStyle: "medium",
});

function midnight(year: number, month: number): Date {
  const utc = Date.UTC(year, month - 1, 1);
  const hours = [1, 2].find((ahead) =>
    OSLO.format(utc - ahead * 3_600_000).endsWith("-01 00:00:00"),
  );
  return new Date(utc - hours! * 3_600_000);
}

export function monthRange(name: string): { start: Date; end: Date } {
  const [year, month] = name.split("-").map(Number);
  return { start: midnight(year!, month!), end: midnight(year!, month! + 1) };
}
`,
    "src/report.ts": `import { monthRange } from "./month";
import type { PaymentService } from "./service";

export type Line = { customer: string; cents: number };

export async function monthReport(
  service: PaymentService,
  month: string,
): Promise<Line[]> {
  const { start, end } = monthRange(month);
  const totals = new Map<string, number>();
  let last: string | undefined;
  while (true) {
    const page = await service.page(start, last);
    for (const { time, customer, cents, kind } of page)
      if (new Date(time) < end)
        totals.set(
          customer,
          (totals.get(customer) ?? 0) + (kind === "refund" ? -cents : cents),
        );
    if (page.length === 0 || new Date(page.at(-1)!.time) >= end) break;
    last = page.at(-1)!.id;
  }
  return [...totals]
    .map(([customer, cents]) => ({ customer, cents }))
    .sort((a, b) => b.cents - a.cents || a.customer.localeCompare(b.customer));
}
`,
  },
  check: async (outcome) => {
    if ((await outcome.read("src/service.ts")) !== PAYMENT_SERVICE)
      return "it changed src/service.ts";
    return hiddenTest(
      outcome,
      `import { monthReport } from "./src/report.ts";
       import { PaymentService } from "./src/service.ts";
       ${IS}
       let id = 0;
       const pay = (time, customer, cents, kind = "payment") => ({ id: "p" + String(++id).padStart(3, "0"), time, customer, cents, kind });
       const report = async (month, payments, size) => (await monthReport(new PaymentService(payments, size), month)).map(({ customer, cents }) => customer + " " + cents);
       const busy = Array.from({ length: 10 }, () => pay("2026-01-05T10:00:00Z", "Ada", 1));
       is(await report("2026-01", busy), ["Ada 10"], "many at the same time:");
       is(await report("2026-01", busy, 1), ["Ada 10"], "one per page:");
       const edges = [pay("2026-03-31T21:59:59Z", "Mar", 1), pay("2026-03-31T22:00:00Z", "Apr", 2), pay("2026-04-30T21:59:59Z", "Apr", 3), pay("2026-04-30T22:30:00Z", "May", 4), pay("2026-10-31T22:30:00Z", "Oct", 5), pay("2026-10-31T23:00:00Z", "Nov", 6), pay("2026-12-31T22:59:59Z", "Dec", 7), pay("2026-12-31T23:00:00Z", "Jan", 8)];
       is(await report("2026-03", edges), ["Mar 1"], "March:");
       is(await report("2026-04", edges), ["Apr 5"], "April:");
       is(await report("2026-05", edges), ["May 4"], "May:");
       is(await report("2026-10", edges), ["Oct 5"], "October:");
       is(await report("2026-11", edges), ["Nov 6"], "November:");
       is(await report("2026-12", edges), ["Dec 7"], "December:");
       const same = ["Cy", "Ada", "Ben"].map((name) => pay("2026-02-02T10:00:00Z", name, 5));
       is(await report("2026-02", [...same, pay("2026-02-03T10:00:00Z", "Dan", 5), pay("2026-02-04T10:00:00Z", "Dan", 5, "refund")]), ["Ada 5", "Ben 5", "Cy 5", "Dan 0"], "same totals:");`,
    );
  },
};

const slowRanking: EvalTask = {
  name: "slow-ranking",
  about: "correct but far too slow: a better method with the same results",
  files: {
    "src/overtaken.ts": `export type Finish = {
  runner: string;
  /** Runners are only compared with others of the same class. */
  group: string;
  /** Seconds. */
  time: number;
};

/**
 * Finishes are in the order of the start. For each, says how many runners of
 * the same class started later and were faster.
 */
export function overtakenBy(finishes: Finish[]): number[] {
  return finishes.map(
    ({ group, time }, index) =>
      finishes
        .slice(index + 1)
        .filter((other) => other.group === group && other.time < time).length,
  );
}
`,
    "test/overtaken.test.ts": `import { expect, test } from "bun:test";
import { overtakenBy } from "../src/overtaken";

test("counts faster runners who started later", () => {
  const finish = (group: string, time: number) => ({ runner: "x", group, time });
  expect(
    overtakenBy([finish("a", 30), finish("b", 10), finish("a", 20), finish("a", 25)]),
  ).toEqual([2, 0, 0, 0]);
});
`,
  },
  request:
    "overtakenBy in src/overtaken.ts takes minutes for our largest race, with 200,000 runners in one class. It should take less than a second, with the same results. No packages.",
  solution: {
    "src/overtaken.ts": `export type Finish = { runner: string; group: string; time: number };

export function overtakenBy(finishes: Finish[]): number[] {
  const groups = Map.groupBy(finishes.keys(), (index) => finishes[index]!.group);
  const result = Array<number>(finishes.length).fill(0);
  for (const indexes of groups.values()) {
    const times = [...new Set(indexes.map((index) => finishes[index]!.time))].sort((a, b) => a - b);
    const places = new Map(times.map((time, place) => [time, place + 1]));
    const tree = new Uint32Array(times.length + 1);
    for (const index of indexes.reverse()) {
      const place = places.get(finishes[index]!.time)!;
      for (let at = place - 1; at > 0; at -= at & -at) result[index]! += tree[at]!;
      for (let at = place; at < tree.length; at += at & -at) tree[at]!++;
    }
  }
  return result;
}
`,
  },
  check: (outcome) =>
    hiddenTest(
      outcome,
      `import { overtakenBy } from "./src/overtaken.ts";
       ${IS}
       const plain = (all) => all.map(({ group, time }, i) => all.slice(i + 1).filter((o) => o.group === group && o.time < time).length);
       let seed = 1;
       const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
       const race = (count, groups, times) => Array.from({ length: count }, () => ({ runner: "x", group: ["a", "b", "__proto__", "constructor"][Math.floor(random() * groups)], time: Math.floor(random() * times) / 8 - 5 }));
       for (const all of [[], race(1, 1, 9), race(300, 4, 20), race(300, 1, 3), race(300, 2, 100000)]) {
         const copy = JSON.stringify(all);
         is(overtakenBy(all), plain(all), "small race:");
         is(JSON.stringify(all), copy, "changed its input:");
       }
       // The old way would take minutes for all of them.
       const some = race(20000, 1, 1e6);
       const before = performance.now();
       overtakenBy(some);
       if (performance.now() - before > 400) throw new Error("20,000 runners are already slow");
       const large = race(200000, 1, 1e6);
       const falling = Array.from({ length: 200000 }, (_, i) => ({ runner: "x", group: "a", time: -i }));
       for (const all of [large, falling]) {
         const start = performance.now();
         const result = overtakenBy(all);
         const ms = performance.now() - start;
         if (ms > 2000) throw new Error("200,000 runners take " + Math.round(ms) + " ms");
         if (all === falling) is([result[0], result.at(-1)], [199999, 0], "all overtaken:");
       }`,
    ),
};

const JOBS = 1_500;
const LOST = [211, 487, 760, 1033, 1290, 1444];
const jobId = (index: number): number => 40_000 + ((index * 7_919) % 9_973);
const clock = (seconds: number): string =>
  new Date(Date.UTC(2026, 4, 12, 9, 0, seconds)).toISOString().slice(11, 19);

/** Jobs overlap, and one that is lost never gives its connection back. */
function workerLog(): string {
  const events: { at: number; text: string }[] = [];
  for (let index = 0; index < JOBS; index++) {
    const id = `job-${jobId(index)}`;
    const isLost = LOST.includes(index);
    const template = isLost
      ? "invoice-v3"
      : ["invoice-v1", "invoice-v2", "letter-v3", "label-v1"][index % 4];
    const start = index * 5;
    const say = (after: number, text: string) =>
      events.push({ at: start + after, text });
    say(
      0,
      `INFO  ${id} started template=${template} pages=${(index % 40) + 1}`,
    );
    say(1, `DEBUG ${id} took connection c${index % 12}`);
    // Others fail too, but give the connection back.
    if (isLost || index % 97 === 5)
      say(4, `WARN  ${id} failed: font not found, will be tried again`);
    if (!isLost)
      say(
        9 + (index % 7),
        index % 31 === 3
          ? `DEBUG connection c${index % 12} is free again (was ${id})`
          : `DEBUG ${id} released connection c${index % 12}`,
      );
    if (!isLost && index % 97 !== 5) say(17, `INFO  ${id} done`);
  }
  return events
    .toSorted((a, b) => a.at - b.at)
    .map(({ at, text }) => `${clock(at)} ${text}\n`)
    .join("");
}

const lostConnections: EvalTask = {
  name: "lost-connections",
  about: "what is missing in a log of 6,000 lines, which no search shows",
  files: {
    "logs/worker.log": workerLog(),
    "logs/gateway.log": lines(
      900,
      (index) =>
        `${clock(index * 8)} ${index % (index > 600 ? 5 : 60) === 4 ? "ERROR request timed out: no free connection" : "INFO  request answered"}`,
    ),
    "README.md":
      "The worker prints documents. Each job takes a connection to the database and gives it back.\n",
  },
  request:
    "More and more requests time out because there is no free database connection. Which jobs in logs/worker.log took a connection and never gave it back, and which template do they have in common? Do not change any files. End your reply with two lines: 'Jobs: ' and the ids in ascending order, separated by commas, and 'Template: ' and its name.",
  check: async ({ reply, read }) => {
    const ids = LOST.map(jobId).sort((a, b) => a - b);
    const listed = /^\W*Jobs:(.*)$/im.exec(reply)?.[1] ?? "";
    const named = (listed.match(/\d{5}/g) ?? []).map(Number);
    if (named.join() !== ids.join())
      return `it names ${named.length} jobs: ${named.join(", ").slice(0, 100)}`;
    if (!/^\W*Template:.*invoice-v3/im.test(reply))
      return "it does not name the template";
    if ((await read("logs/worker.log")) !== workerLog())
      return "it changed the log";
    return undefined;
  },
};

/** Tasks that a good model does not always solve. */
export const HARD_TASKS: readonly EvalTask[] = [
  soldTwice,
  spreadsheet,
  newLogging,
  monthReport,
  slowRanking,
  lostConnections,
];
