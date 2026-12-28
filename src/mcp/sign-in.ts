import { timingSafeEqual } from "node:crypto";
import {
  auth,
  type OAuthAuthorizationServerInformation,
  type OAuthClientInformation,
  type OAuthClientProvider,
  type OAuthTokens,
} from "@ai-sdk/mcp";
import { waitAtMost } from "../concurrency";
import { checkedUrl } from "../config";
import { errorCode } from "../errors";
import type { RemoteServer } from "./settings";
import { clientMetadata, ownClient, type SignIn } from "./sign-ins";

/** Time for the user to sign in, maybe with a second factor. */
const SIGN_IN_MS = 5 * 60_000;
const REQUEST_MS = 30_000;
const CALLBACK_PATH = "/callback";

type Callback = { code: string; issuer?: string };

const page = (title: string, text: string): Response =>
  new Response(
    `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font: 18px system-ui; margin: 4rem auto; max-width: 30rem"><h1>${title}</h1><p>${text}</p>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'",
        "Referrer-Policy": "no-referrer",
      },
    },
  );

const isSame = (a: string, b: string): boolean =>
  Buffer.byteLength(a) === Buffer.byteLength(b) &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Waits on this computer for the browser to come back from the service. */
class CallbackServer {
  readonly state = crypto.randomUUID() + crypto.randomUUID();
  readonly url: string;
  readonly callback: Promise<Callback>;
  private readonly server: ReturnType<typeof Bun.serve>;
  private settle!: (answer: Callback | Error) => void;

  constructor(port = 0) {
    this.callback = new Promise((resolve, reject) => {
      this.settle = (answer) =>
        answer instanceof Error ? reject(answer) : resolve(answer);
    });
    // Nobody may be waiting yet when it fails.
    this.callback.catch(() => undefined);
    try {
      this.server = Bun.serve({
        hostname: "127.0.0.1",
        port,
        fetch: (request) => this.answer(new URL(request.url)),
      });
    } catch (error) {
      if (errorCode(error) !== "EADDRINUSE") throw error;
      throw new Error(
        `Port ${port} is used by another program. Close it and try again.`,
      );
    }
    this.url = `http://localhost:${this.server.port}${CALLBACK_PATH}`;
  }

  /** The page that says how it went still has to arrive. */
  close = (): Promise<void> => this.server.stop();

  private answer({ pathname, searchParams }: URL): Response {
    if (pathname !== CALLBACK_PATH)
      return new Response("Not found", { status: 404 });
    // Any page can send the browser here. Only the service knows the state.
    if (!isSame(searchParams.get("state") ?? "", this.state))
      return new Response("This is not the sign-in that was started.", {
        status: 400,
      });
    const code = searchParams.get("code");
    if (!code) {
      const reason =
        searchParams.get("error_description") ?? searchParams.get("error");
      this.settle(
        new Error(`The service did not allow it: ${reason ?? "no reason"}`),
      );
      return page("Not signed in", "You can close this page.");
    }
    this.settle({ code, issuer: searchParams.get("iss") ?? undefined });
    return page(
      "Almost done",
      "You can close this page and go back to Raharness, which says whether it worked.",
    );
  }
}

/** Kept here until all has worked, so that an earlier sign-in is not lost. */
class NewSignIn implements OAuthClientProvider {
  result: SignIn = {};
  authorizationUrl: URL | undefined;
  private verifier = "";
  private authorizationServer: OAuthAuthorizationServerInformation | undefined;

  constructor(
    private readonly server: RemoteServer,
    readonly redirectUrl: string,
    private readonly expected: string,
  ) {}

  get clientMetadata() {
    return clientMetadata(this.redirectUrl, this.server);
  }

  clientInformation = () => ownClient(this.server) ?? this.result.client;
  saveClientInformation(client: OAuthClientInformation): void {
    this.result.client = client;
  }

  tokens = () => this.result.tokens;
  saveTokens(tokens: OAuthTokens): void {
    this.result.tokens = tokens;
  }

  state = () => this.expected;
  storedState = () => this.expected;
  codeVerifier = () => this.verifier;
  saveCodeVerifier(verifier: string): void {
    this.verifier = verifier;
  }

  authorizationServerInformation = () => this.authorizationServer;
  saveAuthorizationServerInformation(
    server: OAuthAuthorizationServerInformation,
  ): void {
    this.authorizationServer = server;
  }

  redirectToAuthorization(url: URL): void {
    // It is handed to the system, which would also open files and programs.
    checkedUrl("The address to sign in", url.href);
    this.authorizationUrl = url;
  }
}

const INITIALIZE = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "raharness", version: "1" },
  },
});

/** What a server says about signing in when it refuses a request. */
async function askWhere(
  { url, headers }: RemoteServer,
  signal: AbortSignal,
): Promise<{ scope?: string; resourceMetadataUrl?: URL }> {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      ...headers,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: INITIALIZE,
    redirect: "error",
    signal,
  });
  await response.body?.cancel();
  const said = response.headers.get("www-authenticate") ?? "";
  const valueOf = (name: string): string | undefined =>
    new RegExp(`(?:^|[,\\s])${name}="([^"]*)"`, "i").exec(said)?.[1];
  const address = valueOf("resource_metadata");
  return {
    scope: valueOf("scope"),
    resourceMetadataUrl:
      address && URL.canParse(address) ? new URL(address) : undefined,
  };
}

/**
 * Lets the user sign in to a server in the browser, and returns what it gave.
 * `open` gets the address to go to. `server` has everything filled in.
 */
export async function signIn(
  server: RemoteServer,
  open: (address: string) => void,
  signal: AbortSignal,
  timeoutMs = SIGN_IN_MS,
): Promise<SignIn> {
  const callbacks = new CallbackServer(server.oauth?.callbackPort);
  try {
    const provider = new NewSignIn(server, callbacks.url, callbacks.state);
    const { scope, resourceMetadataUrl } = await waitAtMost(
      REQUEST_MS,
      "Asking the server",
      () => askWhere(server, signal),
      signal,
    );
    const where = {
      serverUrl: server.url,
      scope: server.oauth?.scope ?? scope,
      resourceMetadataUrl,
    };
    await waitAtMost(
      REQUEST_MS,
      "Asking where to sign in",
      () => auth(provider, where),
      signal,
    );
    if (!provider.authorizationUrl)
      throw new Error("The service gave no address to sign in at.");
    open(provider.authorizationUrl.href);
    const { code, issuer } = await waitAtMost(
      timeoutMs,
      "Signing in",
      () => callbacks.callback,
      signal,
    );
    await waitAtMost(
      REQUEST_MS,
      "Finishing the sign-in",
      () =>
        auth(provider, {
          ...where,
          authorizationCode: code,
          callbackState: callbacks.state,
          callbackIssuer: issuer,
        }),
      signal,
    );
    return provider.result;
  } finally {
    void callbacks.close();
  }
}
