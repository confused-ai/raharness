import { lstat, realpath, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { errorCode } from "../errors";
import { GATE_HELPER, isInstalled } from "../installed";
import { findProgram } from "../outside-programs";
import { isWithin } from "../paths";
import { inputFor, type SandboxOptions, type SandboxedCommand } from "./index";
import {
  findProtectedPaths,
  findReadableFolders,
  type ProtectedPaths,
  type ReadableFolder,
} from "./protected-paths";

/** Where the sandbox shows what a command needs to reach its gate. */
const HELPER = {
  folder: "/run/raharness",
  program: "/run/raharness/program",
  source: "/run/raharness/gate-helper.ts",
  socket: "/run/raharness/gate.sock",
};

/** The mounts for the helper, and the command as the helper starts it. */
function besideGate(
  { port, socket }: { port: number; socket?: string },
  workspace: string,
  command: string[],
): { mounts: string[]; command: string[] } {
  if (!socket) throw new Error("The gate of this command has no socket.");
  const source = resolve(import.meta.dir, "gate-helper.ts");
  return {
    mounts: [
      // It may be in the home folder, which is hidden.
      ...["--ro-bind", process.execPath, HELPER.program],
      ...(isInstalled ? [] : ["--ro-bind", source, HELPER.source]),
      ...["--ro-bind", socket, HELPER.socket],
    ],
    command: [
      HELPER.program,
      ...(isInstalled ? [GATE_HELPER] : ["--no-env-file", HELPER.source]),
      String(port),
      HELPER.socket,
      workspace,
      ...command,
    ],
  };
}

/** Identifies files independently of their path. */
async function fileIds(paths: string[]): Promise<Map<string, string>> {
  const ids = await Promise.all(
    paths.map(async (path): Promise<[string, string][]> => {
      const details = await lstat(path, { bigint: true }).catch(
        () => undefined,
      );
      return details ? [[path, `${details.dev}:${details.ino}`]] : [];
    }),
  );
  return new Map(ids.flat());
}

/**
 * A mount can protect only what exists, so new hooks, config and
 * git folders are found afterwards and renamed, before git can use them.
 */
export async function disableNewGitFiles(
  workspace: string,
  before: Set<string>,
): Promise<string[]> {
  const { gitFolders, gitControl } = await findProtectedPaths(workspace);
  const disabled: string[] = [];
  for (const [path, id] of await fileIds([...gitFolders, ...gitControl])) {
    if (before.has(id)) continue;
    const newPath = `${path}.blocked-${crypto.randomUUID().slice(0, 8)}`;
    try {
      await rename(path, newPath);
    } catch (error) {
      // Its folder was renamed just before.
      if (errorCode(error) === "ENOENT") continue;
      throw error;
    }
    disabled.push(
      `Commands may not create git repositories, hooks or config: ${relative(workspace, path)} was renamed to ${basename(newPath)}.`,
    );
  }
  return disabled;
}

export function bubblewrapArgs(
  workspace: string,
  home: string | undefined,
  protectedPaths: ProtectedPaths,
  command: string[],
  readOnly = false,
  readable: ReadableFolder[] = [],
  gate?: SandboxOptions["gate"],
): string[] {
  const bind = readOnly ? "--ro-bind" : "--bind";
  const args = [
    "--die-with-parent",
    "--new-session",
    "--unshare-net",
    // Otherwise /proc would show the harness's environment, with its API token.
    "--unshare-pid",
    "--unshare-ipc",
    "--ro-bind",
    "/",
    "/",
    // Here are the sockets of services such as systemd, Docker, tmux and the SSH
    // agent. They work without a network, and could run a command outside.
    "--tmpfs",
    "/run",
    "--tmpfs",
    "/tmp",
    // The programs of NixOS.
    "--ro-bind-try",
    "/run/current-system",
    "/run/current-system",
  ];
  // Hide the home folder wherever the workspace is, then recreate only the
  // folders that lead to the workspace.
  if (home && home !== workspace && home !== "/") {
    args.push("--tmpfs", home);
    if (isWithin(home, workspace)) {
      let current = home;
      for (const part of relative(home, workspace).split("/").filter(Boolean)) {
        current = resolve(current, part);
        args.push("--dir", current);
      }
    }
  }
  for (const { path, realPath, secrets } of readable) {
    args.push("--ro-bind", realPath, path);
    for (const secret of secrets)
      args.push(
        "--ro-bind",
        "/dev/null",
        join(path, relative(realPath, secret)),
      );
  }
  args.push(bind, workspace, workspace);
  // As a mount point, .git cannot be swapped for a prepared folder. This comes
  // first, because it would uncover anything already hidden inside.
  for (const path of protectedPaths.gitFolders) args.push(bind, path, path);
  // Elsewhere nothing can be written, and a mount would show the hidden home folder.
  for (const path of protectedPaths.settings)
    if (isWithin(workspace, path)) args.push("--ro-bind-try", path, path);
  // Secret files appear empty, and as mount points they cannot be moved or linked.
  for (const path of protectedPaths.secrets)
    args.push("--ro-bind", "/dev/null", path);
  for (const path of protectedPaths.gitControl)
    args.push("--ro-bind", path, path);
  args.push("--dev", "/dev", "--proc", "/proc");
  if (!gate) return [...args, "--chdir", workspace, ...command];
  const beside = besideGate(gate, workspace, command);
  // The helper does not start in the workspace: Bun would run code that a
  // bunfig.toml there names.
  return [
    ...args,
    ...beside.mounts,
    "--chdir",
    HELPER.folder,
    ...beside.command,
  ];
}

export async function spawnInBubblewrap(
  shellArgs: string[],
  workspace: string,
  env: Record<string, string>,
  options: SandboxOptions = {},
): Promise<SandboxedCommand> {
  const bubblewrap = findProgram("bwrap", workspace);
  if (!bubblewrap)
    throw new Error(
      "Shell command blocked: bwrap is unavailable; refusing to run without an OS sandbox.",
    );
  // Use the real path: the workspace is resolved too, and the two must match.
  const home = await realpath(homedir()).catch(() => undefined);
  const protectedPaths = await findProtectedPaths(workspace);
  const { gitFolders, gitControl } = protectedPaths;
  const before = await fileIds([...gitFolders, ...gitControl]);
  const child = Bun.spawn(
    [
      bubblewrap,
      ...bubblewrapArgs(
        workspace,
        home,
        protectedPaths,
        shellArgs,
        options.readOnly,
        await findReadableFolders(workspace, options.readable),
        options.gate,
      ),
    ],
    {
      cwd: workspace,
      env,
      detached: true,
      stdin: inputFor(options),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  return {
    child,
    cleanUp: () => disableNewGitFiles(workspace, new Set(before.values())),
  };
}
