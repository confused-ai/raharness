import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { findProgram } from "../outside-programs";
import { launchd } from "./launchd";
import type { SystemScheduler } from "./system-scheduler";
import { systemd } from "./systemd";

/** Undefined where scheduled tasks do not work, such as on Windows. */
export function systemScheduler(): SystemScheduler | undefined {
  if (process.platform === "darwin")
    return launchd(join(homedir(), "Library", "LaunchAgents"), userInfo().uid);
  if (process.platform === "linux" && findProgram("systemctl"))
    return systemd(
      join(
        Bun.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
        "systemd",
        "user",
      ),
    );
  return undefined;
}
