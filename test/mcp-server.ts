// A small MCP server for the tests: over stdio when run as a program, or over HTTP.
type Request = { id?: number; method: string; params?: any };

const tools = [
  {
    name: "echo",
    description: "Repeats the text",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
    },
    annotations: { readOnlyHint: true },
  },
  { name: "info", inputSchema: { type: "object", properties: {} } },
  { name: "hang", inputSchema: { type: "object", properties: {} } },
  { name: "fail", inputSchema: { type: "object", properties: {} } },
];

function callTool({ name, arguments: input }: any) {
  const text = (value: string) => ({
    content: [{ type: "text", text: value }],
  });
  if (name === "echo" && input.text === "crash") process.exit(1);
  // Answers first, and ends while nobody waits for it.
  if (name === "echo" && input.text === "leave")
    setTimeout(() => process.exit(1), 20);
  if (name === "echo") return text(`echo: ${input.text}`);
  if (name === "info")
    return text(
      JSON.stringify({
        cwd: process.cwd(),
        args: process.argv.slice(2),
        given: Bun.env.GIVEN,
        token: Bun.env.AUTH_TOKEN ?? "none",
      }),
    );
  return { ...text("it broke"), isError: true };
}

export function answer({ id, method, params }: Request): object | undefined {
  if (id === undefined || params?.name === "hang") return undefined;
  const results: Record<string, () => object> = {
    initialize: () => ({
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "test", version: "1" },
    }),
    // One tool per page.
    "tools/list": () => {
      const page = Number(params?.cursor ?? 0);
      return {
        tools: [tools[page]],
        ...(page + 1 < tools.length && { nextCursor: String(page + 1) }),
      };
    },
    "tools/call": () => callTool(params),
  };
  const result = results[method];
  return result
    ? { jsonrpc: "2.0", id, result: result() }
    : { jsonrpc: "2.0", id, error: { code: -32601, message: "Not found" } };
}

if (import.meta.main)
  for await (const line of console) {
    const reply = answer(JSON.parse(line));
    if (reply) console.log(JSON.stringify(reply));
  }
