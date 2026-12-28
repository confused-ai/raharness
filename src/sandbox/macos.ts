import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { errorMessage } from "../errors";
import { GATE_PORTS } from "../gate/ports";
import { logEvent } from "../logger";
import { isWithin } from "../paths";
import { SECRET_FILE_NAMES, isSecretFileName } from "../secrets";
import { killMarkedProcesses, markerRules } from "./escaped-processes";
import { inputFor, type SandboxOptions, type SandboxedCommand } from "./index";
import {
  GIT_CONTROL_PATHS,
  findProtectedPaths,
  findReadableFolders,
  type ProtectedPaths,
  type ReadableFolder,
} from "./protected-paths";

function sandboxPath(path: string): string {
  if (/["\\\u0000-\u001f\u007f]/.test(path)) {
    throw new Error(
      "Workspace path cannot be safely represented in the OS sandbox profile.",
    );
  }
  return `"${path}"`;
}

/**
 * No name lookups: they are a way to the internet. A rule cannot say "only
 * 127.0.0.1", so a server on all addresses is open to the network as well.
 */
const LOCALHOST_RULES = [
  '(allow network-bind (local ip "localhost:*"))',
  '(allow network-inbound (local ip "localhost:*"))',
  '(allow network-outbound (remote ip "localhost:*"))',
  // Behind these is the way to the internet that only the browser may use. Do not
  // add ports: with more of these rules, macOS ignores some of them. The gates of
  // commands have a password instead.
  ...GATE_PORTS.map(
    (port) => `(deny network-outbound (remote ip "localhost:${port}"))`,
  ),
];

/**
 * Services outside the sandbox that commands may talk to. Others would do things
 * for a command that it may not do itself: open an app that has no sandbox, read
 * the keychain, or search the user's files. A tool that needs one more service
 * gets it here only if that service cannot do such a thing.
 */
const SERVICES = [
  // User and group names, and the user's temporary folder.
  "com.apple.system.opendirectoryd.libinfo",
  "com.apple.system.opendirectoryd.membership",
  "com.apple.bsd.dirhelper",
  // Logs and notifications of the system.
  "com.apple.logd",
  "com.apple.system.logger",
  "com.apple.system.notification_center",
  // File watchers.
  "com.apple.FSEvents",
];

/**
 * These check the certificates of websites. They could download an address that a
 * certificate names, so only commands that may use the internet get them.
 */
const CERTIFICATE_SERVICES = [
  "com.apple.trustd",
  "com.apple.trustd.agent",
  "com.apple.TrustEvaluationAgent",
];

function serviceRules(internet: boolean): string[] {
  const names = [...SERVICES, ...(internet ? CERTIFICATE_SERVICES : [])];
  return [
    "(deny lsopen)",
    "(deny appleevent-send)",
    "(deny job-creation)",
    "(deny mach-lookup)",
    ...names.map((name) => `(allow mach-lookup (global-name "${name}"))`),
  ];
}

/**
 * What mktemp makes, which ignores TMPDIR. The rest of the user's temporary
 * folder stays closed: it has caches that decide which program runs, such as the
 * one that macOS uses to find git, and the user's own tools trust them.
 */
const TEMPORARY_FILES = `(regex #"^/private/var/folders/[^/]+/[^/]+/T/[^/]+[.]${"[A-Za-z0-9]".repeat(10)}(/|$)")`;

/** Sandbox patterns have no option to ignore case, but macOS file names do. */
function anyCase(pattern: string): string {
  return pattern.replace(
    /[a-z]/g,
    (letter) => `[${letter}${letter.toUpperCase()}]`,
  );
}

/** The folders above a path. */
function parentsOf(path: string): string[] {
  const parent = dirname(path);
  return parent === path ? [] : [parent, ...parentsOf(parent)];
}

function readableRules(home: string, folders: ReadableFolder[]): string[] {
  const names = anyCase(SECRET_FILE_NAMES.join("|"));
  return folders.flatMap(({ path, realPath, secrets }) => {
    const folder = sandboxPath(realPath);
    // Node looks at every folder that leads to a script. This does not list them.
    const parents = new Set([...parentsOf(path), ...parentsOf(realPath)]);
    return [
      ...[...parents]
        .filter((parent) => isWithin(home, parent))
        .map(
          (parent) =>
            `(allow file-read-metadata (literal ${sandboxPath(parent)}))`,
        ),
      `(allow file-read* (subpath ${folder}))`,
      `(deny file-read-data file-read-xattr (require-all (subpath ${folder}) (vnode-type REGULAR-FILE) (regex #"/(${names})$")))`,
      ...secrets.map(
        (secret) =>
          `(deny file-read-data file-read-xattr (literal ${sandboxPath(secret)}))`,
      ),
    ];
  });
}

function protectionRules(
  root: string,
  { secrets, settings }: ProtectedPaths,
): string[] {
  const names = anyCase(SECRET_FILE_NAMES.join("|"));
  // Also stop renaming and hard-linking, which would give the file a name that
  // these rules do not match.
  const operations =
    "file-read-data file-read-xattr file-link file-write-unlink";
  return [
    `(deny ${operations} (require-all (subpath ${root}) (vnode-type REGULAR-FILE) (regex #"/(${names})$") (require-not (regex #"/[.]env[.]example$"))))`,
    // Link targets can have any name, so they are listed one by one.
    ...secrets
      .filter((path) => !isSecretFileName(basename(path)))
      .map((path) => `(deny ${operations} (literal ${sandboxPath(path)}))`),
    ...settings.map(
      (path) => `(deny file-write* (subpath ${sandboxPath(path)}))`,
    ),
    // The .git entry itself too, or it could be swapped for a prepared folder.
    `(deny file-write* (require-all (subpath ${root}) (regex #"/${anyCase(`[.]git(/${GIT_CONTROL_PATHS})?`)}$")))`,
    // The same goes for the folders of submodules and worktrees.
    `(deny file-write-unlink (require-all (subpath ${root}) (vnode-type DIRECTORY) (regex #"/${anyCase("[.]git/(modules|worktrees)(/.*)?")}$")))`,
    // Commands could otherwise read the harness's environment, with its API token.
    '(deny sysctl-read (sysctl-name-prefix "kern.procargs2"))',
    "(deny process-info* (target others))",
  ];
}

function sandboxProfile(
  workspace: string,
  searchPath: string,
  protectedPaths: ProtectedPaths,
  marker: string,
  localhost: boolean,
  { readOnly, gatePort }: SandboxOptions,
  readable: ReadableFolder[],
): string {
  const home = homedir();
  const root = sandboxPath(workspace);
  // Tools installed in the home folder stay usable.
  const homePathRules = searchPath
    .split(":")
    .filter(Boolean)
    .map((path) => resolve(path))
    .filter((path) => isWithin(home, path))
    .map((path) => `(allow file-read* (subpath ${sandboxPath(path)}))`);
  // The last rule that matches decides.
  return [
    "(version 1)",
    "(allow default)",
    ...serviceRules(gatePort !== undefined),
    "(deny network*)",
    ...(localhost
      ? LOCALHOST_RULES
      : gatePort
        ? [`(allow network-outbound (remote ip "localhost:${gatePort}"))`]
        : []),
    ...markerRules(marker),
    `(deny file-read* (subpath ${sandboxPath(home)}))`,
    `(allow file-read* (subpath ${root}))`,
    ...homePathRules,
    ...readableRules(home, readable),
    '(deny file-write* (subpath "/"))',
    ...(readOnly
      ? []
      : [
          `(allow file-write* ${TEMPORARY_FILES})`,
          ...readable.map(
            ({ realPath }) =>
              `(deny file-write* (subpath ${sandboxPath(realPath)}))`,
          ),
          `(allow file-write* (subpath ${root}))`,
        ]),
    '(allow file-write* (literal "/dev/null") (literal "/dev/dtracehelper"))',
    ...protectionRules(root, protectedPaths),
  ].join("\n");
}

/** Not looked for in PATH: a command could have put another program in there. */
const SANDBOX = "/usr/bin/sandbox-exec";

/** Tells a sandbox that does not work apart from a command that fails. */
async function assertSandboxStarts(
  profile: string,
  env: Record<string, string>,
): Promise<void> {
  const probe = Bun.spawn([SANDBOX, "-p", profile, "/usr/bin/true"], {
    env,
    stdout: "ignore",
    stderr: "pipe",
  });
  const [problem, exitCode] = await Promise.all([
    new Response(probe.stderr).text(),
    probe.exited,
  ]);
  if (exitCode !== 0)
    throw new Error(
      `Shell command blocked: OS sandbox failed to start${problem ? `: ${problem.trim().slice(0, 300)}` : "."}`,
    );
}

export async function spawnInSandboxExec(
  shellArgs: string[],
  workspace: string,
  env: Record<string, string>,
  localhost: boolean,
  options: SandboxOptions = {},
): Promise<SandboxedCommand> {
  if (!existsSync(SANDBOX))
    throw new Error(
      "Shell command blocked: macOS sandbox-exec is unavailable.",
    );
  const marker = crypto.randomUUID();
  const protectedPaths = await findProtectedPaths(workspace);
  const profile = sandboxProfile(
    workspace,
    env.PATH ?? "",
    protectedPaths,
    marker,
    localhost,
    options,
    await findReadableFolders(workspace, options.readable),
  );
  await assertSandboxStarts(profile, env);
  const child = Bun.spawn([SANDBOX, "-p", profile, ...shellArgs], {
    cwd: workspace,
    env,
    detached: true,
    stdin: inputFor(options),
    stdout: "pipe",
    stderr: "pipe",
  });
  const cleanUp = async (): Promise<string[]> => {
    try {
      await killMarkedProcesses(marker);
    } catch (error) {
      // The process group has been stopped already; this only adds to that.
      logEvent("warn", "sandbox.cleanup_failed", marker, {
        error: errorMessage(error),
      });
    }
    return [];
  };
  return { child, cleanUp };
}
