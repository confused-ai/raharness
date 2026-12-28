import { mkdir, rm, writeFile } from "node:fs/promises";
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import {
  createServer as createHttpsServer,
  request as httpsRequest,
  type RequestOptions,
} from "node:https";
import { connect, type Socket } from "node:net";
import { join as joinPath } from "node:path";
import type { Duplex } from "node:stream";
import { rootCertificates } from "node:tls";
import { errorCode, errorMessage } from "../errors";
import { userFolder } from "../paths";
import { publicAddresses } from "../tools/public-address";
import { certificateFor } from "./certificate";
import { CONNECT_MS, connectToAny, join } from "./connections";
import { hideKeys, withKeys, withoutKeys, type Swap } from "./hide-keys";
import { GatePassword } from "./password";
import { COMMAND_GATE_PORTS } from "./ports";
import { SITE, standInFor, type SiteKey } from "./site-keys";

/** More would only fill the conversation. */
const MAX_NOTED = 10;

/** They are about one connection, and there are two: to the gate and from it. */
const PER_CONNECTION = [
  "connection",
  "expect",
  "keep-alive",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
];

/** Where programs look for the issuers of certificates that they trust. */
const TRUST_VARIABLES = [
  "AWS_CA_BUNDLE",
  "CARGO_HTTP_CAINFO",
  "CURL_CA_BUNDLE",
  "DENO_CERT",
  "GIT_SSL_CAINFO",
  "NODE_EXTRA_CA_CERTS",
  "PIP_CERT",
  "REQUESTS_CA_BUNDLE",
  "SSL_CERT_FILE",
];

/** How the gate gets to a site. Only tests need another way. */
export type Upstream = {
  addressesOf: typeof publicAddresses;
  port: number;
  /** The issuer of its certificates, if it is not one of the usual ones. */
  ca?: string;
};
const INTERNET: Upstream = { addressesOf: publicAddresses, port: 443 };

export type GateOptions = {
  /** What the user approved for this command, and nothing else gets through. */
  sites: string[];
  /** Those of the user for these sites. */
  keys: SiteKey[];
  /** A folder that the command can read. */
  folder: string;
  upstream?: Upstream;
};

const listen = (server: Server, where: number | string): Promise<void> => {
  const listening = Promise.withResolvers<void>();
  server.once("error", listening.reject);
  const ready = (): void => listening.resolve();
  if (typeof where === "string") server.listen(where, ready);
  else server.listen(where, "127.0.0.1", ready);
  return listening.promise;
};

/** With the keys in place, also in the one form that hides them: user:password. */
function filledIn(header: string, swaps: Swap[]): string {
  const [, scheme, encoded] = /^(basic) +(\S+)$/i.exec(header) ?? [];
  if (!encoded) return withKeys(header, swaps);
  const plain = Buffer.from(encoded, "base64").toString("latin1");
  const filled = Buffer.from(withKeys(plain, swaps), "latin1");
  return `${scheme} ${filled.toString("base64")}`;
}

function changedHeaders(
  headers: IncomingHttpHeaders,
  change: (value: string) => string,
): Record<string, string | string[]> {
  return Object.fromEntries(
    Object.entries(headers).flatMap(([name, value]) =>
      value === undefined || PER_CONNECTION.includes(name)
        ? []
        : [[name, Array.isArray(value) ? value.map(change) : change(value)]],
    ),
  );
}

/**
 * The only way out of the sandbox for one command, to the sites that the user
 * approved for it. What goes to most sites passes through unread. For a site with
 * a key, the gate is that site for the command: it reads each request, puts the
 * key where the command wrote its stand-in, and sends it on. So the key is never
 * in the sandbox, and a stand-in is worth nothing elsewhere.
 */
export class CommandGate {
  private readonly sites: Set<string>;
  private readonly keys: (SiteKey & Swap)[];
  private readonly keySites: Set<string>;
  private readonly upstream: Upstream;
  private readonly refused = new Set<string>();
  private readonly problems = new Map<string, string>();
  private readonly sockets = new Set<Duplex>();
  private readonly servers: Server[] = [];
  private readonly files: string[] = [];
  /** Where the gate itself answers for the sites with a key. */
  private readonly inner = joinPath(
    userFolder(),
    `gate-${crypto.randomUUID().slice(0, 8)}.sock`,
  );
  private trusted?: string;
  /** Other programs on this computer can reach the port, but do not know this. */
  private readonly door = new GatePassword("command");
  port = 0;
  /**
   * On Linux a command has a network of its own, so it cannot reach a port here.
   * The gate then opens none, and the sandbox shows the command this socket.
   */
  readonly socket =
    process.platform === "linux"
      ? joinPath(userFolder(), `door-${crypto.randomUUID().slice(0, 8)}.sock`)
      : undefined;

  private constructor({ sites, keys, upstream = INTERNET }: GateOptions) {
    this.sites = new Set(sites);
    this.keys = keys.map((key) => ({ ...key, standIn: standInFor(key) }));
    this.keySites = new Set(
      keys.flatMap((key) => key.sites).filter((site) => this.sites.has(site)),
    );
    this.upstream = upstream;
  }

  static async open(options: GateOptions): Promise<CommandGate> {
    const gate = new CommandGate(options);
    try {
      if (gate.keySites.size > 0) await gate.answerForKeySites(options.folder);
      await gate.openDoor();
      return gate;
    } catch (error) {
      await gate.close();
      throw error;
    }
  }

  /** What the command needs to find the gate, and the stand-ins for the keys. */
  get env(): Record<string, string> {
    const proxy = `http://${this.door.user}:${this.door.password}@127.0.0.1:${this.port}`;
    const local = "localhost,127.0.0.1,::1";
    return {
      ...Object.fromEntries(
        this.keys.map(({ name, standIn }) => [name, standIn]),
      ),
      HTTP_PROXY: proxy,
      HTTPS_PROXY: proxy,
      http_proxy: proxy,
      https_proxy: proxy,
      NO_PROXY: local,
      no_proxy: local,
      // Node looks at these only if it is told to.
      NODE_USE_ENV_PROXY: "1",
      // Git would offer the gate's password to the keychain, which is closed to
      // commands, and wait for it.
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "credential.helper",
      GIT_CONFIG_VALUE_0: "",
      ...(this.trusted &&
        Object.fromEntries(
          TRUST_VARIABLES.map((name) => [name, this.trusted!]),
        )),
    };
  }

  /** What did not work, which the command itself often does not say. */
  notes(): string[] {
    const refused = [...this.refused];
    const problems = [...this.problems].slice(0, MAX_NOTED);
    return [
      ...(refused.length > 0
        ? [
            `Blocked, because it was not in sites: ${refused.join(", ")}. If the command needs that, run it again with it in sites.`,
          ]
        : []),
      ...problems.map(([site, problem]) => `${site}: ${problem}`),
    ];
  }

  async close(): Promise<void> {
    for (const server of this.servers) {
      server.close();
      server.closeAllConnections();
    }
    for (const socket of this.sockets) socket.destroy();
    await Promise.all(this.files.map((file) => rm(file, { force: true })));
  }

  private async openDoor(): Promise<void> {
    for (const port of COMMAND_GATE_PORTS) {
      const door = createServer((incoming, answer) =>
        this.answerPlain(incoming, answer),
      );
      door.on("connect", (incoming, socket: Duplex, head: Buffer) => {
        this.follow(socket);
        if (this.door.isIn(incoming))
          void this.tunnel(incoming.url ?? "", socket, head);
        else this.door.askOn(socket);
      });
      try {
        if (this.socket) {
          await mkdir(userFolder(), { recursive: true, mode: 0o700 });
          this.files.push(this.socket);
        }
        await listen(door, this.socket ?? port);
        this.servers.push(door);
        this.port = port;
        return;
      } catch (error) {
        if (errorCode(error) !== "EADDRINUSE") throw error;
      }
    }
    throw new Error(
      "Too many commands use the internet at the same time. Wait until one has ended.",
    );
  }

  private follow(socket: Duplex): void {
    this.sockets.add(socket);
    socket.on("close", () => this.sockets.delete(socket));
    socket.on("error", () => socket.destroy());
  }

  /** Nothing leaves without encryption, but most sites have the same with it. */
  private answerPlain(incoming: IncomingMessage, answer: ServerResponse): void {
    if (!this.door.isIn(incoming)) {
      this.door.ask(answer);
      return;
    }
    const url = URL.parse(incoming.url ?? "");
    if (
      url?.protocol === "http:" &&
      this.lets(url.hostname, url.port || "80", "80")
    ) {
      url.protocol = "https:";
      answer.writeHead(307, { location: url.href }).end();
      return;
    }
    answer.writeHead(403).end("Blocked: this is not in sites.\n");
  }

  private lets(host: string, port: string, wanted: string): boolean {
    if (this.sites.has(host) && port === wanted) return true;
    // Only what looks like a name: the command wrote it, and the model reads it.
    const name = SITE.test(host)
      ? host
      : "an address that is not a site's name";
    if (this.refused.size < MAX_NOTED)
      this.refused.add(this.sites.has(host) ? `${name} on another port` : name);
    return false;
  }

  private async tunnel(
    target: string,
    socket: Duplex,
    head: Buffer,
  ): Promise<void> {
    const [, host = "", port = ""] = /^(.*):(\d+)$/.exec(target) ?? [];
    const site = host.toLowerCase();
    if (!this.lets(site, port, "443")) {
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    try {
      const remote = await (this.keySites.has(site)
        ? this.toInner()
        : this.reach(site));
      if (socket.destroyed) {
        remote.destroy();
        return;
      }
      this.follow(remote);
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) remote.write(head);
      join(socket, remote);
    } catch (error) {
      this.problems.set(site, errorMessage(error));
      socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    }
  }

  private toInner(): Promise<Socket> {
    const connected = Promise.withResolvers<Socket>();
    const socket = connect(this.inner);
    socket.once("connect", () => connected.resolve(socket));
    socket.once("error", connected.reject);
    return connected.promise;
  }

  private async reach(site: string): Promise<Socket> {
    const { addressesOf, port } = this.upstream;
    const signal = AbortSignal.timeout(CONNECT_MS);
    return connectToAny(await addressesOf(site, signal), port);
  }

  private async answerForKeySites(folder: string): Promise<void> {
    const { cert, key, issuer } = certificateFor([...this.keySites]);
    // Some programs trust only what is in this file, so it has the usual ones too.
    const trusted = joinPath(folder, `trusted-${crypto.randomUUID()}.crt`);
    this.files.push(trusted, this.inner);
    await writeFile(trusted, [...rootCertificates, issuer].join("\n"));
    this.trusted = trusted;
    await mkdir(userFolder(), { recursive: true, mode: 0o700 });
    const server = createHttpsServer({ cert, key }, (incoming, answer) => {
      void this.forward(incoming, answer);
    });
    await listen(server, this.inner);
    this.servers.push(server);
  }

  /** Sends a request on to the site that it names, with only the keys for that. */
  private async forward(
    incoming: IncomingMessage,
    answer: ServerResponse,
  ): Promise<void> {
    const site = (incoming.headers.host ?? "")
      .toLowerCase()
      .replace(/:443$/, "");
    if (!this.keySites.has(site)) {
      answer.writeHead(421).end();
      return;
    }
    const swaps = this.keys.filter(({ sites }) => sites.includes(site));
    const fail = (error: unknown): void => {
      this.problems.set(site, withoutKeys(errorMessage(error), swaps));
      if (answer.headersSent) answer.destroy();
      else answer.writeHead(502).end();
    };
    try {
      const addresses = (
        await this.upstream.addressesOf(site, AbortSignal.timeout(CONNECT_MS))
      ).toSorted((a, b) => a.family - b.family);
      const headers = changedHeaders(incoming.headers, (value) =>
        filledIn(value, swaps),
      );
      const forwarded = httpsRequest(
        {
          hostname: site,
          servername: site,
          port: this.upstream.port,
          ca: this.upstream.ca,
          rejectUnauthorized: true,
          method: incoming.method,
          path: withKeys(incoming.url ?? "/", swaps),
          // Compressed, a key in the answer could not be seen.
          headers: { ...headers, host: site, "accept-encoding": "identity" },
          // Only the addresses that were checked: another lookup could give others.
          lookup: ((_hostname, options, callback) => {
            const [{ address, family }] = addresses;
            if (options.all) callback(null, addresses);
            else callback(null, address, family);
          }) as NonNullable<RequestOptions["lookup"]>,
        },
        (response) => {
          answer.writeHead(
            response.statusCode ?? 502,
            changedHeaders(response.headers, (value) =>
              withoutKeys(value, swaps),
            ),
          );
          response.on("error", fail);
          response.pipe(hideKeys(swaps)).pipe(answer);
        },
      );
      forwarded.on("error", fail);
      // The command may stop listening before the site has said everything.
      answer.on("close", () => forwarded.destroy());
      incoming.on("error", () => forwarded.destroy());
      incoming.pipe(forwarded);
    } catch (error) {
      fail(error);
    }
  }
}
