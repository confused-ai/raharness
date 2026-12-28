import { expect, test } from "bun:test";
import { z } from "zod";
import { runToolCalls } from "../src/agent/tool-calls";
import { Toolbox } from "../src/tools";
import { defineTool } from "../src/tools/tool";
import { testConfig } from "./support";

const done: string[] = [];
const tool = defineTool({
  name: "work",
  description: "Works for a while.",
  input: z.object({
    name: z.string(),
    /** How long it takes to find out whether to ask. */
    checkMs: z.number(),
    asks: z.boolean(),
    workMs: z.number(),
  }),
  approvalReason: async ({ checkMs, asks }) => {
    await Bun.sleep(checkMs);
    return asks ? "It asks." : undefined;
  },
  run: async ({ name, workMs }) => {
    await Bun.sleep(workMs);
    done.push(name);
    return name;
  },
});

async function questions(
  ...calls: [name: string, checkMs: number, asks: boolean, workMs: number][]
): Promise<string[]> {
  done.length = 0;
  const asked: string[] = [];
  await runToolCalls(
    calls.map(([name, checkMs, asks, workMs]) => ({
      type: "tool_use",
      id: name,
      name: "work",
      input: { name, checkMs, asks, workMs },
    })),
    testConfig("http://127.0.0.1:9"),
    {
      tools: new Toolbox([tool]),
      requestId: "test",
      approveTool: async ({ id }) => {
        asked.push(`${id} after ${done.join(", ") || "nothing"}`);
        return true;
      },
    },
  );
  return asked;
}

test("calls ask in their order, whichever is ready first", async () => {
  expect(
    await questions(["a", 60, true, 0], ["b", 20, true, 0], ["c", 0, true, 0]),
  ).toEqual(["a after nothing", "b after nothing", "c after nothing"]);
});

test("a call that does not ask holds up no question while it runs", async () => {
  expect(await questions(["a", 10, false, 150], ["b", 0, true, 0])).toEqual([
    "b after nothing",
  ]);
});
