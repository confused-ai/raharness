import { FFIType, dlopen, ptr } from "bun:ffi";

// From <sandbox.h>: check a service name, and do not log the denial.
const CHECK_SERVICE_NAME = 2 | 0x40000000;

type SandboxCheck = (pid: number, serviceName: string) => boolean;
let sandboxCheck: SandboxCheck | undefined;

function loadSandboxCheck(): SandboxCheck {
  const { i32, i64, ptr: pointer } = FFIType;
  // sandbox_check takes a variable number of arguments. Apple silicon expects
  // those on the stack, which is where arguments after the eighth go.
  const padding = process.arch === "arm64" ? [0, 0, 0, 0, 0] : [];
  const { symbols } = dlopen("/usr/lib/libSystem.B.dylib", {
    sandbox_check: {
      args: [i32, pointer, i32, ...padding.map(() => i64), pointer],
      returns: i32,
    },
  });
  const check = symbols.sandbox_check as (...args: unknown[]) => number;
  const operation = Buffer.from("mach-lookup\0");
  return (pid, serviceName) => {
    const name = Buffer.from(`${serviceName}\0`);
    return (
      check(pid, ptr(operation), CHECK_SERVICE_NAME, ...padding, ptr(name)) ===
      1
    );
  };
}

/**
 * Sandbox rules that mark a command's processes. They cannot get rid of them.
 * The first one tells them apart from apps that are denied every name.
 */
export const markerRules = (marker: string): string[] => [
  `(allow mach-lookup (global-name "raharness.other.${marker}"))`,
  `(deny mach-lookup (global-name "raharness.${marker}"))`,
];

/**
 * macOS only: kills every process with this marker, also those that left the
 * command's process group.
 */
export async function killMarkedProcesses(marker: string): Promise<void> {
  sandboxCheck ??= loadSandboxCheck();
  // Repeat, because a process may start another one while we look.
  for (let round = 0; round < 5; round++) {
    const list = Bun.spawn(
      ["/bin/ps", "-U", String(process.getuid!()), "-o", "pid="],
      { stdout: "pipe", stderr: "ignore" },
    );
    const pids = (await new Response(list.stdout).text())
      .split(/\s+/)
      .filter(Boolean)
      .map(Number);
    let found = false;
    for (const pid of pids) {
      // Other sandboxed apps may be denied every name; ours only its marker.
      if (
        !sandboxCheck(pid, `raharness.${marker}`) ||
        sandboxCheck(pid, `raharness.other.${marker}`)
      )
        continue;
      found = true;
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // It has just ended.
      }
    }
    if (!found) return;
  }
}
