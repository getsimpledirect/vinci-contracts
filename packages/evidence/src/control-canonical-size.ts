import { Buffer } from "node:buffer";

/**
 * Most canonical control text, in UTF-8 bytes (the unit the digest hashes), that one
 * guard call may hash in total, across every digest it computes.
 */
export const MAX_CANONICAL_BYTES = 8 * 1024 * 1024;

const utf8Bytes = (text: string): number => Buffer.byteLength(text, "utf8");

/**
 * The exact UTF-8 byte length of controlCanonical(value), computed without building
 * the text. Lengths above `limit` saturate at `limit + 1`: they are only known to be
 * too large. `undefined` when controlCanonical(value) is undefined.
 *
 * Exact for data a guard has already proven inert, while neither Object.prototype nor
 * Array.prototype has an own toJSON. Then the canonical text of an object does not
 * depend on where it sits: the replacer ignores its key and there is no indentation.
 * So each object's length is computed once and reused, and the work is linear in
 * distinct objects and keys even when one child is shared by many parents. Key order
 * changes where members sit, not the length. The rules match JSON.stringify:
 * - string, number, boolean, null: the length of JSON.stringify(value), which covers
 *   escaping, "-0" as "0", and NaN or Infinity as "null";
 * - object: braces, then for each member whose value is not undefined (or a function
 *   or symbol) the quoted key, a colon and the value, with commas between members;
 * - array: brackets, each element with undefined (or a function or symbol) as "null",
 *   and commas between elements.
 * JSON.stringify output is well-formed (lone surrogates are escaped), so its UTF-8
 * byte length is exact.
 */
export function canonicalByteLength(value: unknown, limit = MAX_CANONICAL_BYTES, sizes = new Map<object, number>()): number | undefined {
  if (value === undefined || typeof value === "function" || typeof value === "symbol") return undefined;
  // A bigint throws here exactly as it does in controlCanonical.
  if (value === null || typeof value !== "object") return utf8Bytes(JSON.stringify(value));
  const known = sizes.get(value);
  if (known !== undefined) return known;
  let total = 2;
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length && total <= limit; index += 1) {
      total += (index > 0 ? 1 : 0) + (canonicalByteLength(value[index], limit, sizes) ?? 4);
    }
  } else {
    const record = value as Record<string, unknown>;
    let members = 0;
    for (const key of Object.keys(record)) {
      if (total > limit) break;
      const member = canonicalByteLength(record[key], limit, sizes);
      if (member === undefined) continue;
      total += (members > 0 ? 1 : 0) + utf8Bytes(JSON.stringify(key)) + 1 + member;
      members += 1;
    }
  }
  const length = Math.min(total, limit + 1);
  sizes.set(value, length);
  return length;
}

/**
 * A size budget for one guard call. Each digest the call computes first passes its
 * value here; the answer is undefined when hashing it keeps the call's running total
 * within `limit`, or a refusal reason otherwise. Lengths are cached across the call's
 * digests, so data digested repeatedly costs its length once to measure but counts
 * against the total every time it is hashed.
 */
export function canonicalBudget(limit = MAX_CANONICAL_BYTES): (value: unknown) => string | undefined {
  const sizes = new Map<object, number>();
  let spent = 0;
  return (value) => {
    if (Object.hasOwn(Object.prototype, "toJSON") || Object.hasOwn(Array.prototype, "toJSON"))
      return "Control data size cannot be established while a prototype defines toJSON";
    spent += canonicalByteLength(value, limit, sizes) ?? 0;
    return spent > limit ? "Control data exceeds the canonical size limit" : undefined;
  };
}
