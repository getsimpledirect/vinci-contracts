import { describe, expect, it } from "vitest";
import { Buffer } from "node:buffer";
import { canonicalBudget, canonicalByteLength } from "./control-canonical-size.ts";

// A small limit, so each boundary case is a short string whose size is worked out by hand.
const limit = 64;
const over = "Control data exceeds the canonical size limit";

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

// Each case is checked three ways: the real canonical text has the size worked out in its
// comment (so the arithmetic is pinned, not trusted), canonicalByteLength returns that size
// or saturates at limit + 1, and a fresh canonicalBudget refuses it or lets it through.
function expectAtLimit(value: unknown, bytes: number): void {
  expect(jsonBytes(value)).toBe(bytes);
  expect(canonicalByteLength(value, limit)).toBe(Math.min(bytes, limit + 1));
  expect(canonicalBudget(limit)(value)).toBe(bytes > limit ? over : undefined);
}

describe("control canonical size at the last array element and record key", () => {
  it("counts an array whose last element passes the limit by one byte as over it, and its exact-fit twin as at it", () => {
    // [S], S of n ASCII bytes: brackets 2 + quoted S (n + 2) = n + 4. The only element is also
    // the first, so no comma: it is measured against the remaining budget limit - 2 = 62.
    // n = 61: S costs 63, one byte over the remaining 62, and the array is 65 = limit + 1.
    expectAtLimit(["s".repeat(61)], 65);
    // n = 60: S costs 62, exactly the remaining budget, and the array is 64 = limit.
    expectAtLimit(["s".repeat(60)], 64);
    // ["x", S]: brackets 2 + "x" 3 + comma 1 + (n + 2) = n + 8. S is measured against
    // limit - 5 = 59 (the comma is not in that remainder).
    // n = 57: S costs 59 and the array is 65 = limit + 1.
    expectAtLimit(["x", "s".repeat(57)], 65);
    // n = 56: S costs 58 and the array is 64 = limit.
    expectAtLimit(["x", "s".repeat(56)], 64);
  });

  it("counts a record whose last key passes the limit by one byte as over it, and its exact-fit twin as at it", () => {
    // {K: 1}, K of n ASCII bytes: braces 2 + quoted K (n + 2) + colon 1 + "1" 1 = n + 6. The
    // key is measured against the remaining budget limit - 2 = 62.
    // n = 59: K costs 61 and the record is 65 = limit + 1.
    expectAtLimit({ ["k".repeat(59)]: 1 }, 65);
    // n = 58: K costs 60 and the record is 64 = limit.
    expectAtLimit({ ["k".repeat(58)]: 1 }, 64);
    // n = 61: K costs 63, one byte over the remaining 62; with the colon and value the record
    // is 67, saturated at 65. n = 60: K costs exactly 62; the record is 66, saturated at 65.
    expectAtLimit({ ["k".repeat(61)]: 1 }, 67);
    expectAtLimit({ ["k".repeat(60)]: 1 }, 66);
    // {a: 1, K: 1}: braces 2 + "a":1 5 + comma 1 + (n + 2) + colon 1 + "1" 1 = n + 12. K is the
    // last key, measured against limit - 7 = 57.
    // n = 53: K costs 55 and the record is 65 = limit + 1.
    expectAtLimit({ a: 1, ["k".repeat(53)]: 1 }, 65);
    // n = 52: K costs 54 and the record is 64 = limit.
    expectAtLimit({ a: 1, ["k".repeat(52)]: 1 }, 64);
  });
});
