import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";

const ASK = 'Basic realm="raharness"';

/**
 * Keeps all others on this computer out of a gate, as a gate leads to the
 * internet. The rules of a sandbox cannot do that: macOS ignores some of them if
 * there are several for ports.
 */
export class GatePassword {
  readonly password = randomBytes(24).toString("hex");

  constructor(readonly user: string) {}

  isIn({ headers }: IncomingMessage): boolean {
    const expected = Buffer.from(`${this.user}:${this.password}`);
    return (
      headers["proxy-authorization"] === `Basic ${expected.toString("base64")}`
    );
  }

  ask(answer: ServerResponse): void {
    answer.writeHead(407, { "proxy-authenticate": ASK }).end();
  }

  /** The same for a connection that has no answer of its own. */
  askOn(socket: Duplex): void {
    socket.end(
      `HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: ${ASK}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
    );
  }
}
