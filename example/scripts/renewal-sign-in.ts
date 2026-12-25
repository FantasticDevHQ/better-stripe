import { generateKeyPairSync, randomUUID, sign } from "node:crypto";

const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

/** One throwaway ES256 key pair and one customer token that matches it. */
export function createSignIn(siteUrl: string, subject = "renewal-customer") {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const kid = randomUUID();
  const issuer = `${siteUrl}/renewal-example`;
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${encode({ alg: "ES256", typ: "JWT", kid })}.${encode({
    iss: issuer,
    sub: subject,
    aud: "better-stripe-renewal-example",
    iat: now,
    exp: now + 12 * 60 * 60,
  })}`;
  const signature = sign("sha256", Buffer.from(unsigned), {
    key: privateKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return {
    jwks: JSON.stringify({
      keys: [
        {
          ...publicKey.export({ format: "jwk" }),
          kid,
          alg: "ES256",
          use: "sig",
        },
      ],
    }),
    token: `${unsigned}.${signature}`,
    tokenIdentifier: `${issuer}|${subject}`,
  };
}
