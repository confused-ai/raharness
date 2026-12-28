/// <reference types="bun" />
/**
 * Makes the programs that users install. Bun is inside, so nothing else is needed.
 *
 *   bun run build              for this computer
 *   bun run build --all        for every system
 *   bun run build linux-arm64  for one or more named systems
 *   bun run test:installed     for this computer, and tests the result
 *
 * Writes dist/<system>/raharness/ and an archive of it. A release also gets
 * SHA256SUMS and the installers, which know the repository in GITHUB_REPOSITORY.
 */
import { chmod, cp, mkdir, readdir, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { $ } from "bun";
import { mapWithLimit } from "../src/concurrency";
import { version } from "../package.json";
import { makeMacApp } from "./macos-app";
import { setWindowsDetails } from "./windows-program";

// "baseline" also runs on older processors, which have no AVX2.
const TARGETS: Record<string, Bun.Build.CompileTarget> = {
  "darwin-arm64": "bun-darwin-arm64",
  "darwin-x64": "bun-darwin-x64-baseline",
  "linux-x64": "bun-linux-x64-baseline",
  "linux-arm64": "bun-linux-arm64",
  "linux-x64-musl": "bun-linux-x64-baseline-musl",
  "linux-arm64-musl": "bun-linux-arm64-musl",
  "windows-x64": "bun-windows-x64-baseline",
  "windows-arm64": "bun-windows-arm64",
};

/** What people see. The installers look for the Mac app under this name. */
const name = "Raharness";

const root = join(import.meta.dir, "..");
const dist = join(root, "dist");
const fonts = join(root, "node_modules/pdfmake/fonts/Roboto");

/** Changes imports that would look for files outside the program. */
const selfContained: Bun.BunPlugin = {
  name: "self-contained",
  setup(build) {
    // For PDFs. The variant for browsers has the data inside, not in a file.
    build.onResolve({ filter: /^#binary-trie$/ }, ({ importer }) => ({
      path: join(dirname(importer), "binaryTrie.browser.js"),
    }));
    // Ink loads its developer tools only with DEV=true, but the import must exist.
    build.onResolve({ filter: /^react-devtools-core$/ }, ({ path }) => ({
      path,
      namespace: "empty",
    }));
    build.onLoad({ filter: /.*/, namespace: "empty" }, () => ({
      contents: "export default {};",
      loader: "js",
    }));
  },
};

async function build(system: string): Promise<string> {
  const target = TARGETS[system];
  if (!target)
    throw new Error(
      `Unknown system '${system}'. Use: ${Object.keys(TARGETS).join(", ")}.`,
    );
  const isWindows = system.startsWith("windows");
  const parent = join(dist, system);
  const folder = join(parent, "raharness");
  const program = join(folder, isWindows ? "raharness.exe" : "raharness");
  await rm(parent, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });

  await Bun.build({
    entrypoints: [join(root, "main.ts"), join(root, "src/documents/worker.ts")],
    root,
    compile: {
      target,
      outfile: program,
      // Such files in the user's current folder must not change the program.
      autoloadDotenv: false,
      autoloadBunfig: false,
    },
    define: { INSTALLED_BUILD: "true", "process.env.DEV": '"false"' },
    plugins: [selfContained],
    minify: true,
    sourcemap: false,
  });
  if (isWindows)
    await setWindowsDetails(program, {
      icon: join(root, "brand/icons/raharness.ico"),
      name,
      version,
    });
  else await chmod(program, 0o755);
  // Without a signature, Macs with Apple chips refuse to start a program.
  if (system.startsWith("darwin") && process.platform === "darwin")
    await $`codesign --force --sign - ${program}`.quiet();
  if (system.startsWith("darwin") && process.platform === "darwin")
    await makeMacApp(folder, {
      icon: join(root, "brand/icons/raharness.icns"),
      squareIcon: join(root, "brand/icons/raharness-square.icns"),
      name,
      version,
    });

  const assets = join(folder, "assets");
  await cp(join(root, "src/skills/built-in"), join(assets, "skills"), {
    recursive: true,
  });
  await cp(fonts, join(assets, "fonts"), { recursive: true });
  await cp(join(root, ".env.example"), join(folder, "env.example"));
  await cp(join(root, "LICENSE"), join(folder, "LICENSE"));

  const archive = join(
    dist,
    `raharness-${system}.${isWindows ? "zip" : "tar.gz"}`,
  );
  await rm(archive, { force: true });
  if (isWindows) await $`zip -qr ${archive} raharness`.cwd(parent);
  else await $`tar -czf ${archive} raharness`.cwd(parent);
  return archive;
}

/** The installers download from the release that they are part of. */
async function addInstallers(repository: string): Promise<string[]> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository))
    throw new Error(`'${repository}' is not a repository like owner/name.`);
  return Promise.all(
    ["install.sh", "install.ps1"].map(async (name) => {
      const text = await Bun.file(join(root, "scripts", name)).text();
      const path = join(dist, name);
      await Bun.write(path, text.replaceAll("__REPOSITORY__", repository));
      return path;
    }),
  );
}

async function thisSystem(): Promise<string> {
  const os = process.platform === "win32" ? "windows" : process.platform;
  const isMusl =
    os === "linux" &&
    (await readdir("/lib")).some((name) => name.startsWith("ld-musl"));
  return `${os}-${process.arch}${isMusl ? "-musl" : ""}`;
}

const args = process.argv.slice(2);
const isRelease = args.includes("--all");
const named = args.filter((arg) => !arg.startsWith("--"));
// Only a Mac can sign programs for Macs, see release-mac.sh.
const possible = Object.keys(TARGETS).filter(
  (system) => process.platform === "darwin" || !system.startsWith("darwin"),
);
const systems = isRelease
  ? possible
  : named.length > 0
    ? named
    : [await thisSystem()];

// Each build needs much memory, so only some of them run at the same time.
const files = await mapWithLimit(systems, 3, async (system) => {
  const archive = await build(system);
  console.log(`Built ${system}`);
  return archive;
});
if (isRelease) {
  if (Bun.env.GITHUB_REPOSITORY)
    files.push(...(await addInstallers(Bun.env.GITHUB_REPOSITORY)));
  const sums = await Promise.all(
    files.map(async (file) => {
      const hash = new Bun.CryptoHasher("sha256");
      hash.update(await Bun.file(file).bytes());
      return `${hash.digest("hex")}  ${basename(file)}\n`;
    }),
  );
  await Bun.write(join(dist, "SHA256SUMS"), sums.join(""));
}
if (args.includes("--test"))
  await $`bun test test/installed.test.ts`
    .cwd(root)
    .env({ ...process.env, RAHARNESS_ARCHIVE: files[0] });
