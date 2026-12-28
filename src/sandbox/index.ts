import { spawnInBubblewrap } from "./linux";
import { spawnInSandboxExec } from "./macos";

export type SandboxedCommand = {
  child: Bun.Subprocess<"ignore" | Blob, "pipe", "pipe">;
  /** Call this when the command has ended. Returns what the model should know. */
  cleanUp: () => Promise<string[]>;
};

export type SandboxOptions = {
  /** The command can write nowhere, not even in the workspace. */
  readOnly?: boolean;
  /** What the command reads from its standard input. Default: nothing. */
  input?: string;
  /** Folders outside the workspace that it can read, also in the hidden home folder. */
  readable?: string[];
  /** Its own gate to the internet; see CommandGate. On Linux it has a socket. */
  gate?: { port: number; socket?: string };
};

export const inputFor = ({ input }: SandboxOptions): "ignore" | Blob =>
  input === undefined ? "ignore" : new Blob([input]);

/**
 * Runs a shell command, or throws if there is no sandbox to run it in. With
 * `localhost` it can use the ports of this computer; the internet stays closed,
 * except for what a gate lets through.
 */
export async function spawnSandboxedCommand(
  command: string,
  workspace: string,
  env: Record<string, string>,
  localhost: boolean,
  options: SandboxOptions = {},
): Promise<SandboxedCommand> {
  const shellArgs = ["/bin/sh", "-lc", command];
  switch (process.platform) {
    case "darwin":
      return spawnInSandboxExec(shellArgs, workspace, env, localhost, options);
    case "linux":
      // Every command has its own localhost here, which is open to it anyway.
      return spawnInBubblewrap(shellArgs, workspace, env, options);
    default:
      throw new Error(
        `Shell command blocked: no supported OS sandbox for ${process.platform}.`,
      );
  }
}
