import { expect, test } from "bun:test";
import { containsSecret, hideSecrets } from "../src/secrets";

const HIDDEN = "[hidden: looks like a secret]";
// Put together here, so that this file does not itself look like a secret.
const value = "a1B2c3D4".repeat(5);
const key = (end: string) =>
  `-----BEGIN RSA ${"PRIVATE"} KEY-----\nMIIE${value}\n${value}==\n${end}`;

test("hides secrets but keeps the names in front of them", () => {
  for (const [text, expected] of [
    [`x sk-${"ant"}-${value} y`, `x ${HIDDEN} y`],
    [`token gh${"p"}_${value}`, `token ${HIDDEN}`],
    [`id AK${"IA"}ABCDEFGHIJKLMNOP.`, `id ${HIDDEN}.`],
    [`postgres://bob:${value}@db/x`, `postgres://bob:${HIDDEN}@db/x`],
    [`{"api_key": "${value}"}`, `{"api_key": "${HIDDEN}"}`],
    [`A=1\nMY_API_KEY=${value}\nB=2`, `A=1\nMY_API_KEY=${HIDDEN}\nB=2`],
    [
      `before\n${key(`-----END RSA ${"PRIVATE"} KEY-----`)}\nafter`,
      `before\n${HIDDEN}\nafter`,
    ],
    // Cut off before its end.
    [`before\n${key("")}`, `before\n${HIDDEN}`],
  ] as const) {
    expect(containsSecret(text)).toBe(true);
    expect(hideSecrets(text)).toBe(expected);
  }
});

test("hides every secret in a text, not only the first", () => {
  const secret = `sk-${"ant"}-${value}`;
  expect(hideSecrets(`${secret} ${secret}`)).toBe(`${HIDDEN} ${HIDDEN}`);
});

test("leaves ordinary code and output alone", () => {
  for (const text of [
    "const api_key = process.env.API_KEY;",
    'api_key: "${API_KEY}"',
    "API_KEY=$OTHER_VARIABLE_NAME",
    "https://example.com:8080/path?user=me@example.com",
    "commit 68ba0f4c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f60",
    "task-anthropic-integration-tests-are-slow",
  ]) {
    expect(containsSecret(text)).toBe(false);
    expect(hideSecrets(text)).toBe(text);
  }
});
