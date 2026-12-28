import { beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { enterWorkspace } from "./support";

const SKILLS = join(import.meta.dir, "../src/skills/built-in");
const FILM = join(SKILLS, "video/scripts/make_film.py");
const AUDIO = join(SKILLS, "audio/scripts/join_audio.py");
const LONG = 60_000;

/** The scripts of the skills video and audio need both. */
const canRun = Boolean(Bun.which("python3") && Bun.which("ffmpeg"));

beforeEach(enterWorkspace);

async function run(...command: string[]) {
  const started = Bun.spawn(command, {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [output, errors, code] = await Promise.all([
    new Response(started.stdout).text(),
    new Response(started.stderr).text(),
    started.exited,
  ]);
  return { output, errors, code };
}

/** Makes a file from one of the sources that ffmpeg has itself. */
const makeFile = async (source: string, path: string, ...more: string[]) => {
  const made = await run(
    ...["ffmpeg", "-v", "error", "-f", "lavfi", "-i", source, ...more, path],
  );
  expect(made.errors).toBe("");
};

const probe = async (path: string) => {
  const shown = "stream=codec_type,width,height:format=duration";
  const { output } = await run(
    ...["ffprobe", "-v", "error", "-show_entries", shown, "-of", "json", path],
  );
  const { streams, format } = JSON.parse(output);
  const video = streams.find((s: any) => s.codec_type === "video");
  return {
    seconds: Number(format.duration),
    size: video && `${video.width}x${video.height}`,
    hasSound: streams.some((s: any) => s.codec_type === "audio"),
  };
};

const writeJson = (path: string, value: object) =>
  Bun.write(path, JSON.stringify(value));

describe.skipIf(!canRun)("scripts of the skills", () => {
  test(
    "a storyboard becomes a film with sound, captions and pictures to check",
    async () => {
      await Promise.all([
        makeFile("color=red:s=320x240", "a.png", "-frames:v", "1"),
        makeFile("sine=300:d=1.5", "voice.wav"),
        makeFile("sine=100:d=1", "music.wav"),
      ]);
      await writeJson("board.json", {
        size: "180x320",
        fps: 12,
        fade: 0.2,
        music: "music.wav",
        scenes: [
          { file: "a.png", title: "Hello", seconds: 1 },
          { file: "a.png", voice: "voice.wav", text: "Good coffee." },
        ],
      });
      const made = await run("python3", FILM, "board.json", "film.mp4");
      expect(made.errors).toBe("");
      expect(made.code).toBe(0);
      const film = await probe("film.mp4");
      expect(film).toMatchObject({ size: "180x320", hasSound: true });
      expect(film.seconds).toBeGreaterThan(2);
      expect(film.seconds).toBeLessThan(5);
      expect(await Bun.file("film.srt").text()).toContain("Good coffee.");
      expect(await Bun.file("film-check.jpg").exists()).toBeTrue();
    },
    LONG,
  );

  test("a storyboard with a mistake says what to change", async () => {
    await makeFile("color=red:s=64x64", "a.png", "-frames:v", "1");
    for (const [board, problem] of [
      [{}, "needs 'scenes'"],
      [{ scenes: [{ file: "a.png", secs: 1 }] }, "secs, which is not known"],
      [{ scenes: [{ file: "b.png" }] }, "b.png does not exist"],
      [{ size: "big", scenes: [{ file: "a.png" }] }, "like 1920x1080"],
    ] as const) {
      await writeJson("board.json", board);
      const made = await run("python3", FILM, "board.json", "film.mp4");
      expect(made.code).toBe(1);
      expect(made.errors).toStartWith("No film was made.");
      expect(made.errors).toContain(problem);
      expect(await Bun.file("film.mp4").exists()).toBeFalse();
    }
  });

  test(
    "spoken parts become one episode with music and chapters",
    async () => {
      await Promise.all([
        makeFile("sine=300:d=1.5", "one.wav"),
        makeFile("sine=400:d=1.5", "two.wav"),
        makeFile("sine=100:d=1", "music.wav"),
      ]);
      await writeJson("episode.json", {
        music: "music.wav",
        intro: 1,
        outro: 1,
        parts: [
          { file: "one.wav", chapter: "Start" },
          { file: "two.wav", chapter: "End" },
        ],
      });
      const made = await run("python3", AUDIO, "episode.json", "episode.mp3");
      expect(made.errors).toBe("");
      expect(made.output).toMatch(/0:00 Start\n.*End\n/);
      const { seconds, hasSound } = await probe("episode.mp3");
      expect(hasSound).toBeTrue();
      expect(seconds).toBeGreaterThan(4);
      expect(seconds).toBeLessThan(8);
    },
    LONG,
  );

  test("an episode with a mistake says what to change", async () => {
    for (const [episode, problem] of [
      [{}, "needs 'parts'"],
      [{ parts: [{ file: "none.wav" }] }, "none.wav does not exist"],
    ] as const) {
      await writeJson("episode.json", episode);
      const made = await run("python3", AUDIO, "episode.json", "episode.mp3");
      expect(made.code).toBe(1);
      expect(made.errors).toStartWith("Nothing was made.");
      expect(made.errors).toContain(problem);
    }
  });
});
