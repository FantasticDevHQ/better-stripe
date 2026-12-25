// Shared secret and card-number text guard for renewal privacy admission.
const secretText =
  /(?:sk|rk)_(?:test|live)_|whsec_|_secret_|\bBearer\s+|\bAuthorization\s*:|-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/i;
const cardNumberText = /(?:^|\D)(?:\d[ -]?){12,18}\d(?:$|\D)/;
// A hyphenated UUID with RFC version and variant digits, not part of a longer token.
const uuidText =
  /(?<![0-9a-z])[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![0-9a-z])/gi;

/**
 * Whether text looks like it holds a secret or a payment card number. About 1 in
 * 50 random UUIDs has 13 digits in a row across its hyphens, so UUIDs are left out
 * of the card-number check only. Everything around them is still checked.
 */
export function hasCredentialText(text: string): boolean {
  return (
    secretText.test(text) ||
    (cardNumberText.test(text) &&
      cardNumberText.test(text.replace(uuidText, "uuid")))
  );
}
