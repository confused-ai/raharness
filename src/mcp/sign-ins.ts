import type {
  OAuthClientInformation,
  OAuthClientMetadata,
  OAuthClientProvider,
  OAuthTokens,
} from "@ai-sdk/mcp";
import { z } from "zod";
import { readEntries, writeEntries } from "../storage/json-file";
import type { RemoteServer } from "./settings";

/** What a service gave when the user signed in. */
export type SignIn = {
  /** Undefined if the client is in the settings. */
  client?: OAuthClientInformation;
  tokens?: OAuthTokens;
};

const signInSchema = z.object({
  client: z.looseObject({ client_id: z.string() }).optional(),
  tokens: z
    .looseObject({ access_token: z.string(), token_type: z.string() })
    .optional(),
});

/** Another address is another service, even if it has the same name. */
const keyOf = (name: string, url: string): string => `${name} ${url}`;

/** The sign-ins of all servers. Each is read again, as other sessions change them. */
export class SignIns {
  constructor(private readonly file: string) {}

  get(name: string, url: string): SignIn | undefined {
    const key = keyOf(name, url);
    const entry = readEntries(this.file).find(([each]) => each === key);
    return signInSchema.safeParse(entry?.[1]).data as SignIn | undefined;
  }

  /** Undefined takes it out. */
  set(name: string, url: string, signIn: SignIn | undefined): void {
    const entries = Object.fromEntries(readEntries(this.file));
    const key = keyOf(name, url);
    if (signIn) entries[key] = signIn;
    else delete entries[key];
    writeEntries(this.file, entries, 0o600);
  }
}

/** The user has to do something before the server can be used. */
export class SignInNeeded extends Error {
  constructor(readonly server: string) {
    super(`sign in first, with /mcp login ${server}`);
    this.name = "SignInNeeded";
  }
}

export const clientMetadata = (
  redirectUrl: string,
  { oauth }: RemoteServer,
): OAuthClientMetadata => ({
  client_name: "Raharness",
  redirect_uris: [redirectUrl],
  application_type: "native",
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
  ...(oauth?.scope && { scope: oauth.scope }),
});

/** The client in the settings, if there is one. */
export const ownClient = ({
  oauth,
}: RemoteServer): OAuthClientInformation | undefined =>
  oauth?.clientId
    ? {
        client_id: oauth.clientId,
        ...(oauth.clientSecret && { client_secret: oauth.clientSecret }),
        ...(oauth.issuer && { issuer: oauth.issuer }),
      }
    : undefined;

/**
 * Uses and renews what an earlier sign-in gave. It never starts a new one: that
 * opens a browser, so only the user does.
 */
export class SavedSignIn implements OAuthClientProvider {
  /** The registration that was used last, as others may have a newer one. */
  private usedClient: string | undefined;

  constructor(
    private readonly name: string,
    /** With everything filled in. */
    private readonly server: RemoteServer,
    private readonly signIns: SignIns,
  ) {}

  /** Never used, as no new sign-in is started. */
  readonly redirectUrl = "http://localhost/callback";

  get clientMetadata(): OAuthClientMetadata {
    return clientMetadata(this.redirectUrl, this.server);
  }

  tokens(): OAuthTokens | undefined {
    return this.saved?.tokens;
  }

  saveTokens(tokens: OAuthTokens): void {
    // The user may have signed out while they were renewed.
    if (this.saved) this.save({ ...this.saved, tokens });
  }

  clientInformation(): OAuthClientInformation | undefined {
    const client = ownClient(this.server) ?? this.saved?.client;
    this.usedClient = client?.client_id;
    return client;
  }

  isClientInformationDynamicallyRegistered(): boolean {
    return !ownClient(this.server);
  }

  /** Asked before anything is sent: without this, a program would be registered. */
  validateAuthorizationServerURL(): void {
    if (!this.saved?.tokens?.refresh_token) throw new SignInNeeded(this.name);
  }

  invalidateCredentials(
    what: "all" | "client" | "tokens" | "verifier",
    context?: { tokens: OAuthTokens },
  ): void {
    const { saved } = this;
    if (!saved || what === "verifier") return;
    if (what !== "tokens") {
      if (!saved.client || saved.client.client_id === this.usedClient)
        this.save(undefined);
      return;
    }
    // Another session may have renewed them in the meantime.
    const isSame =
      !context || saved.tokens?.access_token === context.tokens.access_token;
    if (isSame) this.save({ ...saved, tokens: undefined });
  }

  redirectToAuthorization(): never {
    throw new SignInNeeded(this.name);
  }

  saveClientInformation(): never {
    throw new SignInNeeded(this.name);
  }

  /** Kept with the tokens and the client. */
  saveAuthorizationServerInformation(): void {}
  saveCodeVerifier(): void {}

  codeVerifier(): never {
    throw new SignInNeeded(this.name);
  }

  private get saved(): SignIn | undefined {
    return this.signIns.get(this.name, this.server.url);
  }

  private save(signIn: SignIn | undefined): void {
    this.signIns.set(this.name, this.server.url, signIn);
  }
}

/** A key in the settings comes first; the sign-in would replace it. */
export const usesSignIn = ({ headers }: RemoteServer): boolean =>
  !Object.keys(headers).some((name) => name.toLowerCase() === "authorization");
