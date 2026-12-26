import { describe, expect, it } from "vitest";
import { requiredJSONSnapshot as c10Snapshot } from "./c10/privacy.js";
import { requiredJSONSnapshot as materialSnapshot } from "./material/requiredJson.js";

// Each has 13 to 19 digits in a row once hyphens are ignored.
const digitHeavyUuids = [
  "a92866d8-6ffd-42d3-9681-065735620e06",
  "12345678-1234-4123-8abc-abcdefabcdef",
  "abcdefab-cdef-4abc-8123-123456789012",
  "ABCDEFAB-CDEF-4ABC-8123-123456789012",
  // "4242-8242-42424243" holds 16 digits that pass the Luhn check.
  "abcdefab-cdef-4242-8242-42424243abcd",
  "01941234-5678-7123-8abc-abcdefabcdef",
];
const uuid = digitHeavyUuids[0]!;
const card = "4242424242424242";

describe.each([
  ["c10 privacy", c10Snapshot],
  ["required material", materialSnapshot],
])("%s credential text", (_name, snapshot) => {
  it.each(digitHeavyUuids)("admits the UUID %s", (id) => {
    const value = {
      id,
      key: `renewal:${id}:attach`,
      underscored: `attach_${id}_1`,
      pair: `${id}:${id}`,
      [id]: "as a key",
    };
    expect(snapshot(value)).toEqual(value);
  });

  it.each([
    card,
    "4242 4242 4242 4242",
    "4242-4242-4242-4242",
    "4222222222222",
    "378282246310005",
    "6304000000000000000",
    `order ${card} paid`,
    `customer_${card}_x`,
    // Beside a UUID, on either side or between two.
    `${uuid}:${card}`,
    `${card}-${uuid}`,
    `${uuid} 4242-4242-4242-4242 ${uuid}`,
  ])("refuses the card number in %s", (text) => {
    expect(() => snapshot({ text })).toThrow("REQUIRED_JSON_PRIVACY_STOP");
    expect(() => snapshot({ [text]: null })).toThrow(
      "REQUIRED_JSON_PRIVACY_STOP",
    );
  });

  it.each([
    ["wrong version", "a92866d8-6ffd-02d3-9681-065735620e06"],
    ["wrong variant", "a92866d8-6ffd-42d3-7681-065735620e06"],
    ["longer first group", "1a92866d8-6ffd-42d3-9681-065735620e06"],
    ["longer last group", "a92866d8-6ffd-42d3-9681-065735620e06a"],
    ["moved hyphen", "a92866d-86ffd-42d3-9681-065735620e06"],
  ])("still checks a malformed UUID: %s", (_reason, id) => {
    expect(() => snapshot(id)).toThrow("REQUIRED_JSON_PRIVACY_STOP");
  });

  it.each([
    `sk_test_${uuid}`,
    `whsec_${uuid}`,
    `pi_1_secret_${uuid}`,
    `Bearer ${uuid}`,
    `Authorization: ${uuid}`,
  ])("still refuses the secret in %s", (text) => {
    expect(() => snapshot(text)).toThrow("REQUIRED_JSON_PRIVACY_STOP");
  });
});
