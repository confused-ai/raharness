/**
 * Runs inside the Linux sandbox, where a command has a network of its own with
 * nothing in it. It opens the port of the gate there, passes on what comes in to
 * the gate's socket, and starts the command beside it.
 *
 * It is mounted into the sandbox as one file, so it may import nothing of ours.
 */
import { createConnection, createServer } from "node:net";

export async function runBesideGate([
  port,
  socketPath,
  folder,
  ...command
]: string[]): Promise<number> {
  const server = createServer({ allowHalfOpen: true }, (incoming) => {
    const gate = createConnection({ path: socketPath!, allowHalfOpen: true });
    for (const socket of [incoming, gate])
      socket.on("error", () => {
        incoming.destroy();
        gate.destroy();
      });
    incoming.pipe(gate).pipe(incoming);
  });
  await new Promise<void>((ready, fail) => {
    server.once("error", fail);
    server.listen(Number(port), "127.0.0.1", ready);
  });
  const child = Bun.spawn(command, {
    cwd: folder,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  // For an end by a signal this is 128 and its number, as a shell says it.
  return child.exited;
}

if (import.meta.main) process.exit(await runBesideGate(process.argv.slice(2)));
