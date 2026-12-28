// A small MCP server for the tests that needs a sign-in, with the service for it.
import { answer } from "./mcp-server";

export type SignInServer = ReturnType<typeof startSignInServer>;

export function startSignInServer({ registers = true } = {}) {
  /** What was asked for, in order. */
  const log: string[] = [];
  const codes = new Map<string, { challenge: string; redirect: string }>();
  let access = new Set<string>();
  let refresh = new Set<string>();
  let count = 0;

  const giveTokens = (): Response => {
    count++;
    access = new Set([`access-${count}`]);
    refresh = new Set([`refresh-${count}`]);
    return Response.json({
      access_token: `access-${count}`,
      refresh_token: `refresh-${count}`,
      token_type: "Bearer",
      expires_in: 3600,
    });
  };

  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const { pathname, origin, searchParams } = new URL(request.url);
      if (pathname === "/.well-known/oauth-protected-resource/mcp")
        return Response.json({
          resource: `${origin}/mcp`,
          authorization_servers: [origin],
        });
      if (pathname === "/.well-known/oauth-authorization-server")
        return Response.json({
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          ...(registers && { registration_endpoint: `${origin}/register` }),
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
        });
      if (pathname === "/register") {
        log.push("register");
        return Response.json(
          { ...((await request.json()) as object), client_id: "registered" },
          { status: 201 },
        );
      }
      // The user agrees at once.
      if (pathname === "/authorize") {
        log.push(`authorize ${searchParams.get("client_id")}`);
        const redirect = searchParams.get("redirect_uri")!;
        const code = crypto.randomUUID();
        const challenge = searchParams.get("code_challenge")!;
        codes.set(code, { challenge, redirect });
        const back = new URL(redirect);
        back.searchParams.set("code", code);
        back.searchParams.set("state", searchParams.get("state")!);
        return Response.redirect(back.href);
      }
      if (pathname === "/token") {
        const form = new URLSearchParams(await request.text());
        const secret = form.get("client_secret");
        log.push(`${form.get("grant_type")}${secret ? ` ${secret}` : ""}`);
        if (form.get("grant_type") === "refresh_token")
          return refresh.has(form.get("refresh_token")!)
            ? giveTokens()
            : Response.json({ error: "invalid_grant" }, { status: 400 });
        const { challenge, redirect } = codes.get(form.get("code")!)!;
        const hash = new Bun.CryptoHasher("sha256")
          .update(form.get("code_verifier")!)
          .digest("base64url");
        return hash === challenge && redirect === form.get("redirect_uri")
          ? giveTokens()
          : Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      if (pathname !== "/mcp") return new Response("", { status: 404 });
      if (request.method !== "POST") return new Response("", { status: 405 });
      const key = request.headers.get("authorization")?.replace("Bearer ", "");
      if (!key || !access.has(key))
        return new Response("", {
          status: 401,
          headers: {
            "WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
          },
        });
      const reply = answer((await request.json()) as never);
      return reply ? Response.json(reply) : new Response("", { status: 202 });
    },
  });

  return {
    url: `http://localhost:${server.port}/mcp`,
    origin: `http://localhost:${server.port}`,
    log,
    /** As after an hour. */
    expire: () => access.clear(),
    /** The user took the access back. */
    revoke: () => (access.clear(), refresh.clear()),
    [Symbol.dispose]: () => void server.stop(true),
  };
}
