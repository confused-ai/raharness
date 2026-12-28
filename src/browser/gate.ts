import { createServer, request, type Server } from "node:http";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import { errorCode, errorMessage } from "../errors";
import {
  connectTo,
  connectToAny,
  CONNECT_MS,
  join,
  withoutBrackets,
} from "../gate/connections";
import { GatePassword } from "../gate/password";
import { GATE_PORTS } from "../gate/ports";
import { assertPublicHttps, publicAddresses } from "../tools/public-address";

const LOCAL_NAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The gate itself answers this address, so that the browser can sign in. */
export const SIGN_IN_URL = "http://sign-in.invalid/";
/** Without an icon of its own, the browser would ask for one. */
const SIGNED_IN = '<!doctype html><link rel="icon" href="data:,">';

/** Whether an address is that of a program on this computer. */
export const isLocal = ({ protocol, hostname }: URL): boolean =>
  protocol === "http:" && LOCAL_NAMES.has(hostname);

/**
 * All that the browser sends goes through here, whatever a page tries: only
 * public HTTPS addresses, and the one program on this computer that the user
 * let it open. Only the browser gets in, as it alone has the password.
 */
export class Gate {
  readonly password = new GatePassword("browser");
  /** The host and port of that program. */
  local?: string;
  /** Why the browser could not reach a host, for a better message than its own. */
  private readonly problems = new Map<string, string>();
  private server?: Server;
  private readonly sockets = new Set<Duplex>();

  async open(): Promise<number> {
    for (const port of GATE_PORTS)
      try {
        await this.listen(port);
        return port;
      } catch (error) {
        if (errorCode(error) !== "EADDRINUSE") throw error;
      }
    throw new Error("Too many browsers are open. Close another harness first.");
  }

  close(): void {
    this.server?.close();
    for (const socket of this.sockets) socket.destroy();
  }

  /** Why the last try to reach this host failed, if that was here. */
  problemWith(host: string): string | undefined {
    return this.problems.get(host);
  }

  private listen(port: number): Promise<void> {
    const listening = Promise.withResolvers<void>();
    const server = createServer((incoming, answer) => {
      if (!this.password.isIn(incoming)) {
        this.password.ask(answer);
        return;
      }
      const url = URL.parse(incoming.url ?? "");
      if (!url) {
        answer.writeHead(400).end();
        return;
      }
      if (url.href === SIGN_IN_URL) {
        answer.writeHead(200, { "content-type": "text/html" }).end(SIGNED_IN);
        return;
      }
      if (url.host !== this.local) {
        // Sites that still have links without encryption nearly all have it.
        if (url.protocol === "http:" && !url.port && !isLocal(url)) {
          url.protocol = "https:";
          answer.writeHead(307, { location: url.href }).end();
          return;
        }
        this.problems.set(url.host, "This address may not be opened.");
        answer.writeHead(403).end();
        return;
      }
      // The program behind the gate must not see the password.
      const headers = { ...incoming.headers };
      delete headers["proxy-connection"];
      delete headers["proxy-authorization"];
      const forwarded = request(
        {
          host: withoutBrackets(url.hostname),
          port: url.port || 80,
          method: incoming.method,
          path: `${url.pathname}${url.search}`,
          headers,
        },
        (response) => {
          answer.writeHead(response.statusCode ?? 502, response.headers);
          response.pipe(answer);
        },
      );
      forwarded.on("error", (error) => {
        this.problems.set(url.host, errorMessage(error));
        if (!answer.headersSent) answer.writeHead(502);
        answer.end();
      });
      incoming.pipe(forwarded);
    });
    server.on("connect", (incoming, socket: Duplex, head: Buffer) => {
      this.sockets.add(socket);
      socket.on("close", () => this.sockets.delete(socket));
      socket.on("error", () => socket.destroy());
      if (this.password.isIn(incoming))
        void this.tunnel(incoming.url ?? "", socket, head);
      else this.password.askOn(socket);
    });
    server.once("error", listening.reject);
    server.listen(port, "127.0.0.1", () => {
      this.server = server;
      listening.resolve();
    });
    return listening.promise;
  }

  private async tunnel(
    target: string,
    socket: Duplex,
    head: Buffer,
  ): Promise<void> {
    try {
      const remote = await this.reach(target);
      if (socket.destroyed) {
        remote.destroy();
        return;
      }
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) remote.write(head);
      join(socket, remote);
    } catch (error) {
      this.problems.set(target.replace(/:443$/, ""), errorMessage(error));
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    }
  }

  private async reach(target: string): Promise<Socket> {
    const url = new URL(`https://${target}`);
    // A live connection of the local program, such as that of a dev server.
    if (target === this.local)
      return connectTo(withoutBrackets(url.hostname), Number(url.port));
    assertPublicHttps(url);
    return connectToAny(
      await publicAddresses(
        withoutBrackets(url.hostname),
        AbortSignal.timeout(CONNECT_MS),
      ),
    );
  }
}
