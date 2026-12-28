import { beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmod } from "node:fs/promises";
import { bubblewrapArgs } from "../src/sandbox/linux";
import { enterWorkspace, executeTool } from "./support";

// What a command could ask other programs of the computer to do for it.

setDefaultTimeout(30_000);

const onMac = test.if(process.platform === "darwin");
const run = (command: string) =>
  executeTool("run_command", { command }, 20_000);

let workspace: string;
beforeEach(async () => void (workspace = await enterWorkspace()));

/** An app without a window that leaves a file, if anything starts it. */
async function makeApp(): Promise<void> {
  const program = "Probe.app/Contents/MacOS/probe";
  await Bun.write(program, `#!/bin/sh\ntouch '${workspace}/app-ran'\n`);
  await chmod(program, 0o755);
  await Bun.write(
    "Probe.app/Contents/Info.plist",
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>probe</string>
<key>CFBundleIdentifier</key><string>raharness.test.probe</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSUIElement</key><true/>
</dict></plist>`,
  );
}

onMac("commands cannot start a program outside the sandbox", async () => {
  await makeApp();
  for (const attempt of [
    "open -g ./Probe.app",
    `launchctl submit -l raharness.test.probe -- /usr/bin/touch '${workspace}/app-ran'`,
    `osascript -e 'tell application "Finder" to get name of startup disk'`,
  ])
    expect(`${attempt}: ${await run(attempt)}`).not.toContain("exit code: 0");
  // An app would start only after the command has ended.
  await Bun.sleep(1_000);
  expect(await Bun.file("app-ran").exists()).toBe(false);
});

onMac(
  "commands cannot list the keychain or search the user's files",
  async () => {
    expect(await run("security dump-keychain | grep -c svce")).toContain("\n0");
    expect(await run("mdfind -count 'kMDItemFSName == *'")).not.toMatch(
      /^\d+$/m,
    );
  },
);

onMac("commands can write only temporary files of their own", async () => {
  // Checks the permission, and changes nothing if the test fails.
  const output = await run(
    `for path in "$(getconf DARWIN_USER_TEMP_DIR)" "$(getconf DARWIN_USER_CACHE_DIR)"; do
      test -d "$path" && echo found; test -w "$path/xcrun_db" && echo writable; test -w "$path" && echo writable
    done; true`,
  );
  expect(output.match(/found/g)).toHaveLength(2);
  expect(output).not.toContain("writable");

  const made = await run(
    'file=$(mktemp) && folder=$(mktemp -d) && echo a > "$file" && echo b > "$folder/b" && cat "$file" "$folder/b"; rm -r "$file" "$folder"',
  );
  expect(made).toStartWith("exit code: 0");
  expect(made).toContain("a\nb");
});

test("the Linux sandbox hides the sockets of services, but not the workspace", () => {
  const none = { secrets: [], gitFolders: [], gitControl: [], settings: [] };
  const args = bubblewrapArgs("/tmp/w", "/home/me", none, ["true"]).join(" ");
  expect(args).toContain(
    "--unshare-ipc --ro-bind / / --tmpfs /run --tmpfs /tmp",
  );
  expect(args.indexOf("--bind /tmp/w /tmp/w")).toBeGreaterThan(
    args.indexOf("--tmpfs /tmp"),
  );
});
