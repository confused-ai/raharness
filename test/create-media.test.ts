import { beforeEach, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { MEDIA_KINDS, findMediaModel } from "../src/model/media";
import { providerInfo } from "../src/model/providers";
import { createMediaTool } from "../src/tools/create-media";
import type { Tool, ToolContext } from "../src/tools/tool";
import { PNG, enterWorkspace } from "./support";

const GATEWAY_KEY = providerInfo("vercel").keyName!;
const GOOGLE_KEY = providerInfo("google").keyName!;
const MP3 = Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0]);
const MP4 = Buffer.from("\0\0\0\x18ftypmp42\0\0\0\0mp42isom", "latin1");

beforeEach(async () => {
  await enterWorkspace();
});

const toolWith = (
  env: Record<string, string>,
  options: Parameters<typeof createMediaTool>[1] = {},
): Tool => {
  const tool = createMediaTool(env, options);
  if (!tool) throw new Error("There is no tool.");
  return tool;
};

const make = (tool: Tool, input: object, more: Partial<ToolContext> = {}) =>
  tool.run(input, { timeoutMs: 2_000, ...more });

/** A stand-in for a provider that keeps what it was sent. */
function provider(answer: (request: Request) => Response | Promise<Response>) {
  const requests: { path: string; headers: Headers; body: any }[] = [];
  const server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const type = request.headers.get("content-type") ?? "";
      const copy = request.clone();
      requests.push({
        path: new URL(request.url).pathname,
        headers: request.headers,
        body: type.includes("json")
          ? await copy.json()
          : type.includes("form")
            ? Object.fromEntries(await copy.formData())
            : undefined,
      });
      return answer(request);
    },
  });
  return {
    requests,
    openai: {
      OPENAI_API_KEY: "k",
      OPENAI_BASE_URL: `${server.url.origin}/v1`,
    },
    google: {
      [GOOGLE_KEY]: "k",
      GOOGLE_BASE_URL: `${server.url.origin}/v1beta`,
    },
    gateway: { [GATEWAY_KEY]: "k", VERCEL_BASE_URL: `${server.url.origin}/v4` },
    [Symbol.dispose]: () => void server.stop(true),
  };
}

const imageAnswer = () =>
  Response.json({ created: 1, data: [{ b64_json: PNG.toString("base64") }] });

test("there is a tool only for what can be made", () => {
  expect(createMediaTool({}, {})).toBeUndefined();
  const mac = toolWith({}, { voice: async () => new Uint8Array(1) });
  expect(mac.definition.description).toContain("spoken audio (.");
  expect(mac.definition.description).not.toContain("video (.");
  const all = toolWith({ [GATEWAY_KEY]: "k" }).definition.description;
  for (const name of ["image", "spoken audio", "music", "sound", "video"])
    expect(all).toContain(`${name} (.`);
});

test("the first provider with a key makes it, or the one that was chosen", () => {
  const env = { OPENAI_API_KEY: "a", GEMINI_API_KEY: "b", XAI_API_KEY: "c" };
  const keys = { OPENAI_API_KEY: "a", [GOOGLE_KEY]: "b", XAI_API_KEY: "c" };
  const providers = MEDIA_KINDS.map(
    (kind) => findMediaModel(keys, kind)?.provider,
  );
  expect(providers).toEqual([
    "openai",
    "google",
    undefined,
    undefined,
    "google",
  ]);
  // OpenAI has no model for speech after 6 January 2027, but one can be named.
  expect(findMediaModel({ OPENAI_API_KEY: "a" }, "speech")).toBeUndefined();
  expect(
    findMediaModel({ ...env, SPEECH_MODEL: "openai:x" }, "speech"),
  ).toMatchObject({ provider: "openai", model: "x" });
  expect(
    findMediaModel({ ...env, IMAGE_MODEL: "xai:some-model" }, "image"),
  ).toMatchObject({ provider: "xai", model: "some-model" });
  expect(() =>
    findMediaModel({ ...env, VIDEO_MODEL: "openai:x" }, "video"),
  ).toThrow("VIDEO_MODEL must be <provider>:<model>");
  expect(() =>
    findMediaModel({ ...env, SPEECH_MODEL: "mistral:x" }, "speech"),
  ).toThrow("MISTRAL_API_KEY is not set");
});

test("a wrong setting is said when it is needed, not at the start", async () => {
  const tool = toolWith({ OPENAI_API_KEY: "k", IMAGE_MODEL: "nonsense" });
  const input = { kind: "image", path: "a.png", text: "x" };
  await expect(tool.approvalReason(input)).rejects.toThrow("IMAGE_MODEL");
});

test("makes an image and shows it to the agent", async () => {
  using service = provider(imageAnswer);
  const attached: unknown[] = [];
  const input = {
    kind: "image",
    path: "art/cat.png",
    text: "A cat",
    shape: "wide",
  };
  const tool = toolWith(service.openai);
  expect(await tool.approvalReason(input)).toMatch(/OpenAI charges for this/);
  const result = await make(tool, input, {
    attach: (image) => void attached.push(image),
  });
  expect(result).toStartWith("Made art/cat.png with gpt-image");
  expect(await Bun.file("art/cat.png").bytes()).toEqual(new Uint8Array(PNG));
  expect(attached).toHaveLength(1);
  expect(service.requests).toHaveLength(1);
  expect(service.requests[0]).toMatchObject({
    path: "/v1/images/generations",
    body: { prompt: "A cat", size: "1536x1024", output_format: "png" },
  });
  // Nothing is paid for if the file could not be written.
  await expect(tool.approvalReason(input)).rejects.toThrow("exists already");
  await expect(make(tool, input)).rejects.toThrow("exists already");
  expect(service.requests).toHaveLength(1);
});

test("changes a picture", async () => {
  using service = provider(imageAnswer);
  await Bun.write("in.png", PNG);
  const input = {
    kind: "image",
    path: "out.png",
    text: "Make it blue",
    from: "in.png",
  };
  const tool = toolWith(service.openai);
  expect(await tool.approvalReason(input)).toContain("the picture in.png");
  await make(tool, input);
  expect(service.requests[0].path).toBe("/v1/images/edits");
  expect(service.requests[0].body.prompt).toBe("Make it blue");

  await Bun.write("notes.png", "not a picture");
  await Bun.write(".env", "A=b");
  for (const [from, why] of [
    ["notes.png", "must be a PNG"],
    [".env", "secrets"],
    ["/etc/hosts", "must stay inside"],
  ])
    await expect(
      tool.approvalReason({ ...input, path: "b.png", from }),
    ).rejects.toThrow(why);
});

test("makes speech, music and sounds", async () => {
  using service = provider(() =>
    Response.json({ audio: MP3.toString("base64"), warnings: [] }),
  );
  const tool = toolWith(service.gateway);
  await make(tool, {
    ...{ kind: "speech", path: "a.wav", text: "Hello" },
    ...{ voice: "nova", style: "calm" },
  });
  await make(tool, { kind: "music", path: "b.mp3", text: "Jazz", seconds: 30 });
  await make(tool, { kind: "sound", path: "c.mp3", text: "Door", seconds: 2 });
  expect(await Bun.file("c.mp3").bytes()).toEqual(new Uint8Array(MP3));
  const [speech, music, sound] = service.requests.map(({ body }) => body);
  expect(speech).toMatchObject({
    ...{ text: "Hello", voice: "nova", instructions: "calm" },
    outputFormat: "wav",
  });
  expect(music.providerOptions.elevenlabs).toEqual({ musicLengthMs: 30_000 });
  expect(sound.providerOptions.elevenlabs).toEqual({ durationSeconds: 2 });
  expect(service.requests[1].headers.get("ai-model-id")).toContain("music");
});

test("makes a video, and says what was not followed", async () => {
  let asked = 0;
  using service = provider(({ url }) => {
    if (url.endsWith("/start"))
      return Response.json({
        operation: { id: "1" },
        warnings: [{ type: "unsupported", feature: "duration" }],
      });
    if (++asked < 3) return Response.json({ status: "pending" });
    const data = MP4.toString("base64");
    return Response.json({
      status: "completed",
      videos: [{ type: "base64", data, mediaType: "video/mp4" }],
    });
  });
  const result = await make(toolWith(service.gateway, { pollMs: 10 }), {
    ...{ kind: "video", path: "v.mp4", text: "Waves" },
    ...{ shape: "tall", seconds: 6 },
  });
  expect(result).toContain("Made v.mp4");
  expect(result).toContain("Not fully followed: duration.");
  expect(await Bun.file("v.mp4").bytes()).toEqual(new Uint8Array(MP4));
  expect(service.requests[0].body).toMatchObject({
    ...{ prompt: "Waves", aspectRatio: "9:16", duration: 6 },
  });
});

/** Answers like Google: a link first, then a file that is not ready at once. */
const googleVideo =
  (states: (string | number)[], more: { moved?: string } = {}) =>
  ({ url }: Request) => {
    if (url.endsWith("/interactions"))
      return Response.json({
        ...{ id: "i", status: "completed", usage: {} },
        steps: [
          {
            type: "model_output",
            content: [
              {
                ...{ type: "video", mime_type: "video/mp4" },
                // Never asked, because the key would go to it.
                uri: "https://elsewhere.example/v1beta/files/abc-1:download?alt=media",
              },
            ],
          },
        ],
      });
    if (url.includes(":download"))
      return more.moved
        ? new Response(null, {
            ...{ status: 302, headers: { location: more.moved } },
          })
        : new Response(new Uint8Array(MP4));
    const state = states.length > 1 ? states.shift()! : states[0]!;
    return typeof state === "number"
      ? new Response("busy", { status: state })
      : Response.json({ name: "files/abc-1", state });
  };

test("Google makes a video, which is fetched when it is ready", async () => {
  using service = provider(googleVideo(["PROCESSING", 503, "ACTIVE"]));
  await Bun.write("in.png", PNG);
  const tool = toolWith(service.google, { pollMs: 5 });
  const result = await make(tool, {
    ...{ kind: "video", path: "v.mp4", text: "Waves", from: "in.png" },
    ...{ shape: "tall", seconds: 6 },
  });
  expect(result).toStartWith("Made v.mp4 with gemini-omni");
  expect(result).not.toContain("Not fully followed");
  expect(await Bun.file("v.mp4").bytes()).toEqual(new Uint8Array(MP4));
  const [first, ...others] = service.requests;
  expect(first!.body).toMatchObject({
    store: true,
    response_format: [
      {
        ...{ type: "video", delivery: "uri" },
        ...{ aspect_ratio: "9:16", duration: "6s" },
      },
    ],
  });
  expect(first!.body.input[0].content).toEqual([
    { type: "image", data: PNG.toString("base64"), mime_type: "image/png" },
    { type: "text", text: "Waves" },
  ]);
  expect(others.map(({ path }) => path)).toEqual([
    ...Array(3).fill("/v1beta/files/abc-1"),
    "/v1beta/files/abc-1:download",
  ]);
  for (const { headers } of others)
    expect(headers.get("x-goog-api-key")).toBe("k");
});

test("a video that Google cannot make as asked says what is different", async () => {
  using service = provider(googleVideo(["ACTIVE"]));
  const result = await make(toolWith(service.google, { pollMs: 5 }), {
    ...{ kind: "video", path: "v.mp4", text: "Waves" },
    ...{ shape: "square", seconds: 40 },
  });
  expect(result).toContain("Not fully followed: shape (it is wide");
  expect(result).toContain("seconds (it has 15 s");
  expect(service.requests[0]!.body.response_format[0]).toMatchObject({
    ...{ aspect_ratio: "16:9", duration: "15s" },
  });
});

test("the key for Google does not follow the video to another server", async () => {
  using other = provider(() => new Response(new Uint8Array(MP4)));
  const moved = `${other.google.GOOGLE_BASE_URL}/elsewhere`;
  using service = provider(googleVideo(["ACTIVE"], { moved }));
  const input = { kind: "video", path: "v.mp4", text: "Waves" };
  await make(toolWith(service.google, { pollMs: 5 }), input);
  expect(await Bun.file("v.mp4").bytes()).toEqual(new Uint8Array(MP4));
  expect(other.requests).toHaveLength(1);
  expect(other.requests[0]!.headers.get("x-goog-api-key")).toBeNull();
});

test("a video that Google fails to finish or give is said", async () => {
  for (const [state, why] of [
    ["FAILED", "could not finish the video"],
    [403, "getting it failed with status 403"],
  ] as const) {
    using service = provider(googleVideo([state]));
    const input = { kind: "video", path: "v.mp4", text: "Waves" };
    await expect(
      make(toolWith(service.google, { pollMs: 5 }), input),
    ).rejects.toThrow(why);
    expect(
      service.requests.filter(({ path }) => path.endsWith("/interactions")),
    ).toHaveLength(1);
  }
  expect(await Bun.file("v.mp4").exists()).toBe(false);
});

test("the voice of the computer is free and needs no key", async () => {
  const said: string[] = [];
  const tool = toolWith(
    {},
    {
      voice: async (text) => {
        said.push(text);
        return new Uint8Array([1, 2]);
      },
    },
  );
  const input = { kind: "speech", path: "a.wav", text: "Hi there" };
  expect(await tool.approvalReason(input)).toContain("This is free");
  expect(await make(tool, input)).toContain("the voice of this computer");
  expect(said).toEqual(["Hi there"]);
  await expect(
    tool.approvalReason({ ...input, path: "b.mp3" }),
  ).rejects.toThrow("must end with .wav");
  await expect(
    tool.approvalReason({ kind: "video", path: "v.mp4", text: "x" }),
  ).rejects.toThrow("There is no key for video");
});

test("another format than asked for gets its own ending", async () => {
  using service = provider(() =>
    Response.json({ audio: Buffer.from("RIFF0000WAVE").toString("base64") }),
  );
  const result = await make(toolWith(service.gateway), {
    ...{ kind: "music", path: "a.mp3", text: "Jazz" },
  });
  expect(result).toContain("Made a.wav");
  expect(result).toContain("not a.mp3");
  expect(await Bun.file("a.mp3").exists()).toBe(false);
});

test("a failure is said once and is not paid for twice", async () => {
  for (const [status, hint] of [
    [401, "check the key"],
    [404, "may not have the model"],
    [429, "Ask the user before trying again"],
    [500, "failed"],
  ] as const) {
    using service = provider(() =>
      Response.json({ error: { message: "No." } }, { status }),
    );
    await expect(
      make(toolWith(service.openai), {
        ...{ kind: "image", path: "a.png", text: "x" },
      }),
    ).rejects.toThrow(hint);
    expect(service.requests).toHaveLength(1);
  }
  expect(await Bun.file("a.png").exists()).toBe(false);
});

test("it ends when it takes too long or the user stops it", async () => {
  using service = provider(() => new Promise<Response>(() => {}));
  const input = { kind: "image", path: "a.png", text: "x" };
  const short = Object.fromEntries(
    MEDIA_KINDS.map((kind) => [kind, 50]),
  ) as Record<(typeof MEDIA_KINDS)[number], number>;
  await expect(
    make(toolWith(service.openai, { timeouts: short }), input),
  ).rejects.toThrow("Nothing came within");
  await expect(
    make(toolWith(service.openai), input, { signal: AbortSignal.timeout(50) }),
  ).rejects.toThrow("Cancelled by user");
});

test("no secret is sent, and no folder outside is written to", async () => {
  const tool = toolWith({ OPENAI_API_KEY: "k" });
  const input = { kind: "image", path: "a.png", text: "x" };
  const secret = `ghp_${"a1B2".repeat(9)}`;
  await expect(
    tool.approvalReason({ ...input, text: `Draw ${secret}` }),
  ).rejects.toThrow("contains a secret");
  await expect(
    tool.approvalReason({ ...input, path: "../a.png" }),
  ).rejects.toThrow();
  await mkdir("d");
  await expect(
    tool.approvalReason({ ...input, path: "d/a.gif" }),
  ).rejects.toThrow("must end with .png");
});
