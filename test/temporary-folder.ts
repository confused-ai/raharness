import { afterAll } from "bun:test";
import {
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configureLogger } from "../src/logger";

/**
 * Loaded before the tests, see bunfig.toml. Gives them a temporary folder of their
 * own, also for the programs that they start, and deletes it in the end. Tests
 * need not clean up after themselves then.
 */
const PREFIX = "harness-tests-";
const DAY_MS = 24 * 60 * 60 * 1_000;

const shared = realpathSync(tmpdir());

const remove = (folder: string): void => {
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // A program may still be writing there. The next run of the tests tries again.
  }
};

/** What is left of runs that were stopped. Others may be running right now. */
for (const name of readdirSync(shared)) {
  if (!name.startsWith(PREFIX)) continue;
  const folder = join(shared, name);
  const changed = statSync(folder, { throwIfNoEntry: false })?.mtimeMs;
  if (changed !== undefined && Date.now() - changed > DAY_MS) remove(folder);
}

const own = mkdtempSync(join(shared, PREFIX));
// Windows has its own names for it.
for (const name of ["TMPDIR", "TEMP", "TMP"]) process.env[name] = own;
// Not into the log of whoever runs the tests.
configureLogger(join(own, "tests.log"));

const project = process.cwd();
afterAll(() => {
  // Windows does not delete the folder that a program is in.
  process.chdir(project);
  remove(own);
});
