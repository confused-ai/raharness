import {
  createPrivateKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  X509Certificate,
} from "node:crypto";

const DAY_MS = 24 * 60 * 60_000;
/** Longer than any command runs. Some programs refuse those for over a year. */
const VALID_DAYS = 90;

const OID = {
  ecdsaWithSha256: "2a8648ce3d040302",
  commonName: "550403",
  subjectAltName: "551d11",
  basicConstraints: "551d13",
  keyUsage: "551d0f",
  extendedKeyUsage: "551d25",
  subjectKeyIdentifier: "551d0e",
  authorityKeyIdentifier: "551d23",
  serverAuth: "2b06010505070301",
};

/** One value in DER, the format of certificates: its kind, its length, itself. */
function der(tag: number, ...parts: Uint8Array[]): Buffer {
  const content = Buffer.concat(parts);
  const { length } = content;
  const size =
    length < 0x80
      ? [length]
      : length < 0x100
        ? [0x81, length]
        : [0x82, length >> 8, length & 0xff];
  return Buffer.concat([Buffer.from([tag, ...size]), content]);
}

const sequence = (...parts: Uint8Array[]): Buffer => der(0x30, ...parts);
const oid = (hex: string): Buffer => der(0x06, Buffer.from(hex, "hex"));
/** With two digits for the year, which is the only form allowed before 2050. */
const time = (at: number): Buffer =>
  der(
    0x17,
    Buffer.from(new Date(at).toISOString().replace(/^\d\d|[-:T]|\.\d+/g, "")),
  );
const extension = (
  id: string,
  content: Buffer,
  ...critical: Buffer[]
): Buffer => sequence(oid(id), ...critical, der(0x04, content));

const nameOf = (name: string): Buffer =>
  sequence(
    der(0x31, sequence(oid(OID.commonName), der(0x0c, Buffer.from(name)))),
  );

const newKeys = () =>
  generateKeyPairSync("ec", {
    namedCurve: "P-256",
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

type Unsigned = {
  issuer: string;
  subject: string;
  publicKey: Buffer;
  extensions: Buffer[];
};

/** Signs a certificate, and returns it as PEM. */
function signed(
  { issuer, subject, publicKey, extensions }: Unsigned,
  issuerKey: string,
): string {
  const algorithm = sequence(oid(OID.ecdsaWithSha256));
  const serial = randomBytes(16);
  // Neither negative nor with a zero in front: both would be invalid.
  serial[0] = (serial[0] & 0x7f) | 0x01;
  const content = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))), // version 3
    der(0x02, serial),
    algorithm,
    nameOf(issuer),
    // Clocks differ a little, also those of virtual machines.
    sequence(time(Date.now() - DAY_MS), time(Date.now() + VALID_DAYS * DAY_MS)),
    nameOf(subject),
    publicKey,
    der(0xa3, sequence(...extensions)),
  );
  const signature = sign("sha256", content, createPrivateKey(issuerKey));
  return new X509Certificate(
    sequence(content, algorithm, der(0x03, Buffer.from([0]), signature)),
  ).toString();
}

export type Certificate = {
  cert: string;
  key: string;
  /** What a command has to trust. */
  issuer: string;
};

/**
 * A certificate for these sites and no others. Its issuer signs only this one:
 * the issuer's key is gone when this returns, so a command that trusts it trusts
 * nothing else. The key of the certificate stays in the memory of the harness.
 */
export function certificateFor(sites: string[]): Certificate {
  const issuer = `raharness ${randomBytes(6).toString("hex")}`;
  const issuerKeys = newKeys();
  const keys = newKeys();
  const critical = der(0x01, Buffer.from([0xff]));
  // Any number would do, but Python wants the two to refer to each other.
  const issuerId = randomBytes(20);
  return {
    key: keys.privateKey,
    cert: signed(
      {
        issuer,
        subject: "raharness gate",
        publicKey: keys.publicKey,
        extensions: [
          extension(
            OID.subjectAltName,
            sequence(...sites.map((site) => der(0x82, Buffer.from(site)))),
          ),
          extension(OID.extendedKeyUsage, sequence(oid(OID.serverAuth))),
          extension(OID.authorityKeyIdentifier, sequence(der(0x80, issuerId))),
        ],
      },
      issuerKeys.privateKey,
    ),
    issuer: signed(
      {
        issuer,
        subject: issuer,
        publicKey: issuerKeys.publicKey,
        extensions: [
          extension(
            OID.basicConstraints,
            sequence(der(0x01, Buffer.from([0xff]))),
            critical,
          ),
          extension(OID.subjectKeyIdentifier, der(0x04, issuerId)),
          // May sign certificates, and nothing else.
          extension(OID.keyUsage, der(0x03, Buffer.from([2, 0x04])), critical),
        ],
      },
      issuerKeys.privateKey,
    ),
  };
}
