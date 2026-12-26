/**
 * Most canonical control text, in UTF-8 bytes (the unit the digest hashes), that one
 * guard call may hash in total, across every digest it computes.
 */
export const MAX_CANONICAL_BYTES = 8 * 1024 * 1024;
const objectPrototype = Object.prototype;
const arrayPrototype = Array.prototype;
const reflectApply = Reflect.apply;
const mapGet = Map.prototype.get;
const mapSet = Map.prototype.set;

/**
 * The UTF-8 byte length of JSON.stringify(text), counted without building that text:
 * the quotes, then per code unit 2 for `"`, `\\` and the short escapes \b \f \n \r \t,
 * 6 for any other control character below 0x20 and for a lone surrogate (both written
 * as \uXXXX), 4 for a surrogate pair, and otherwise the code point's UTF-8 length.
 * Exact while the result is at most `budget`; above it, the answer is only some number
 * greater than `budget`. A string that cannot fit (each code unit costs at least one
 * byte) is answered from its length alone, before any of its characters is read.
 */
export function escapedStringBytes(text: string, budget: number): number {
  if (text.length + 2 > budget) return budget + 1;
  let bytes = 2;
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit === 0x22 || unit === 0x5c || unit === 0x08 || unit === 0x0c || unit === 0x0a || unit === 0x0d || unit === 0x09) bytes += 2;
    else if (unit < 0x20) bytes += 6;
    else if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = index + 1 < text.length ? text.charCodeAt(index + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else bytes += 6;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) bytes += 6;
    else bytes += 3;
    if (bytes > budget) return bytes;
  }
  return bytes;
}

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
 * - string, and each object key: escapedStringBytes, never the escaped text itself, so
 *   a string whose escaped form would pass the engine's string length limit is still
 *   answered with a length rather than a RangeError;
 * - number, boolean, null: the length of JSON.stringify(value), which covers "-0" as
 *   "0", exponents such as "1e+21", and NaN or Infinity as "null";
 * - object: braces, then for each member whose value is not undefined (or a function
 *   or symbol) the quoted key, a colon and the value, with commas between members;
 * - array: brackets, each element with undefined (or a function or symbol) as "null",
 *   and commas between elements.
 * Strings inside an object or array are counted against the part of `limit` left at
 * that point, so counting stops as soon as the total is known to be over it.
 */
export function canonicalByteLength(value: unknown, limit = MAX_CANONICAL_BYTES, sizes = new Map<object, number>()): number | undefined {
  if (value === undefined || typeof value === "function" || typeof value === "symbol") return undefined;
  if (typeof value === "string") return Math.min(escapedStringBytes(value, limit), limit + 1);
  // A bigint throws here exactly as it does in controlCanonical. Other primitives are short.
  if (value === null || typeof value !== "object") return JSON.stringify(value).length;
  const known = reflectApply(mapGet, sizes, [value]) as number | undefined;
  if (known !== undefined) return known;
  let total = 2;
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length && total <= limit; index += 1) {
      total += (index > 0 ? 1 : 0) + (memberBytes(value[index], limit, limit - total, sizes) ?? 4);
    }
  } else {
    const record = value as Record<string, unknown>;
    let members = 0;
    const keys = Object.keys(record);
    // By index, never by iterator: a patched Array.prototype[Symbol.iterator] cannot skip a member.
    for (let index = 0; index < keys.length && total <= limit; index += 1) {
      const key = keys[index] as string;
      const member = memberBytes(record[key], limit, limit - total, sizes);
      if (member === undefined) continue;
      total += (members > 0 ? 1 : 0) + escapedStringBytes(key, limit - total) + 1 + member;
      members += 1;
    }
  }
  const length = Math.min(total, limit + 1);
  reflectApply(mapSet, sizes, [value, length]);
  return length;
}

// A member's length: a string is counted against what is left of the limit (it is not
// cached, so the answer need not hold anywhere else); anything else as a whole.
function memberBytes(value: unknown, limit: number, remaining: number, sizes: Map<object, number>): number | undefined {
  return typeof value === "string" ? escapedStringBytes(value, remaining) : canonicalByteLength(value, limit, sizes);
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
    if (Object.hasOwn(objectPrototype, "toJSON") || Object.hasOwn(arrayPrototype, "toJSON"))
      return "Control data size cannot be established while a prototype defines toJSON";
    // Measured against what is left of the limit, so a string that cannot fit in it is
    // answered from its length. A cached length is exact or already over what is left.
    spent += canonicalByteLength(value, Math.max(0, limit - spent), sizes) ?? 0;
    return spent > limit ? "Control data exceeds the canonical size limit" : undefined;
  };
}
