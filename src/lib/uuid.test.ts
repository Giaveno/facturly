import { describe, expect, it } from "vitest";
import { isUuid } from "./uuid";
import { isUuid as guardIsUuid } from "./upload/guard";

const cases: [string, boolean][] = [
  ["6ba7b810-9dad-11d1-80b4-00c04fd430c8", true],
  ["6BA7B810-9DAD-11D1-80B4-00C04FD430C8", true],
  ["00000000-0000-0000-0000-000000000000", true],
  ["ffffffff-ffff-ffff-ffff-ffffffffffff", true],
  ["12345678-1234-9234-0234-123456789abc", true],
  ["", false],
  ["client-123", false],
  ["../../etc/passwd", false],
  ["6ba7b8109dad11d180b400c04fd430c8", false],
  ["{6ba7b810-9dad-11d1-80b4-00c04fd430c8}", false],
  ["urn:uuid:6ba7b810-9dad-11d1-80b4-00c04fd430c8", false],
  [" 6ba7b810-9dad-11d1-80b4-00c04fd430c8", false],
  ["6ba7b810-9dad-11d1-80b4-00c04fd430c8 ", false],
  ["6ba7b810-9dad-11d1-80b4-00c04fd430c8\n", false],
  ["6ba7b810-9dad-11d1-80b4-00c04fd430c8\r\n", false],
  ["6ba7b810-9dad-11d1-80b4-00c04fd430c", false],
  ["6ba7b810-9dad-11d1-80b4-00c04fd430c80", false],
  ["6ba7b810-9dad-11d1-80b4-00c04fd430cg", false],
];

describe("UUID shape compatibility", () => {
  it("preserves the upload guard public export as the same validator", () => {
    expect(guardIsUuid).toBe(isUuid);
  });
  it.each(cases)("validates %j as %s", (value, expected) => {
    expect(isUuid(value)).toBe(expected);
    expect(guardIsUuid(value)).toBe(expected);
  });
});
