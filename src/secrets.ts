import { basename } from "node:path";

// Files that shell commands can never read. The macOS sandbox uses the same
// patterns, so keep to syntax that JavaScript and POSIX regexes share.
export const SECRET_FILE_NAMES = [
  "[.]env[^/]*",
  "[.](netrc|npmrc|pypirc|pgpass|git-credentials)",
  "id_(rsa|dsa|ecdsa|ed25519)",
  "[^/]*[.](pem|key|p8|p12|pfx|ppk|keystore|jks|kdbx)",
  "(credentials|secrets?)([.](json|ya?ml|toml|ini|txt))?",
  "[^/]*(service[-_]?account|credentials|client[-_]secret)[^/]*[.]json",
  "(kubeconfig|[.]htpasswd|[.]dockercfg)",
  "[^/]*[.](tfstate|tfvars)",
  // The harness's own history (storage/session-store.ts) and MCP settings.
  "raharness([.]db|-[^/]*[.](db|jsonl?))[^/]*",
];
const SECRET_FILE_NAME = new RegExp(`^(${SECRET_FILE_NAMES.join("|")})$`, "i");
const EXAMPLE_ENV_FILE = ".env.example";

type SecretPattern = {
  /** What must come before the secret, such as a name. It is not secret itself. */
  before?: RegExp;
  secret: RegExp;
  after?: RegExp;
  flags?: string;
};

// Secrets in text, whatever the file is called.
const SECRET_PATTERNS: SecretPattern[] = [
  {
    secret:
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[A-Za-z0-9+/=\s\\:,.-]*?(?:-----END [A-Z ]*PRIVATE KEY-----|(?![A-Za-z0-9+/=\s\\:,.-])|$)/,
  },
  { secret: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/ },
  { secret: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})/ },
  { secret: /\b(?:sk|rk)[-_](?:live|ant|proj)[-_][A-Za-z0-9_-]{16,}/ },
  { secret: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { secret: /\bAIza[A-Za-z0-9_-]{35,}/ },
  // The token of a Telegram bot.
  { secret: /\b\d{8,10}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/ },
  // The password in a URL.
  {
    before: /:\/\/[^\s/:@"']+:/,
    secret: /[^\s/@"'${}<>]{6,}/,
    after: /@/,
  },
  // Only literal values: code that reads a secret from elsewhere is harmless.
  {
    before:
      /(?:private_key|client_secret|secret_access_key|api_key)["']?\s*[:=]\s*["']/,
    secret: /[^\s"'${}<>]{12,}/,
    flags: "i",
  },
  {
    before:
      /^(?:export )?[A-Z_]*(?:PRIVATE_KEY|CLIENT_SECRET|SECRET_ACCESS_KEY|API_KEY)=/,
    secret: /[^\s"'${}<>]{12,}/,
    flags: "m",
  },
];

// Finding is separate from hiding, because a lookbehind is slow: it is tried at
// every position of the text.
const FIND_SECRET = SECRET_PATTERNS.map(
  ({ before, secret, after, flags }) =>
    new RegExp(
      `${before?.source ?? ""}${secret.source}${after?.source ?? ""}`,
      flags,
    ),
);
const HIDE_SECRET = SECRET_PATTERNS.map(
  ({ before, secret, after, flags = "" }) =>
    new RegExp(
      `${before ? `(?<=${before.source})` : ""}${secret.source}${after ? `(?=${after.source})` : ""}`,
      `g${flags}`,
    ),
);

export function isSecretFileName(name: string): boolean {
  return name !== EXAMPLE_ENV_FILE && SECRET_FILE_NAME.test(name);
}

export function isSensitivePath(path: string): boolean {
  const name = basename(path);
  // Reading source files such as secrets.ts needs approval, but shell commands
  // may use them: hiding them would break builds.
  return isSecretFileName(name) || /^(credentials|secrets?)[.]/i.test(name);
}

export function containsSecret(text: string): boolean {
  return FIND_SECRET.some((pattern) => pattern.test(text));
}

/** Stands where a secret was. */
export const HIDDEN_SECRET = "[hidden: looks like a secret]";

export function hideSecrets(text: string): string {
  // Finding is ten times as fast, and most texts have no secrets.
  if (!containsSecret(text)) return text;
  return HIDE_SECRET.reduce(
    (result, pattern) => result.replace(pattern, HIDDEN_SECRET),
    text,
  );
}
