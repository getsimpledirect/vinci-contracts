import { types } from "node:util";
import { escapedStringBytes } from "./control-canonical-size.ts";

// Internal to the control guards; deliberately not re-exported from the package index.
//
// The control guards decide on the caller's own object, never on a serialized or
// copied view of it. A view built with JSON.stringify lets the input choose what is
// checked (an own toJSON, a getter, a Proxy trap) while the caller keeps and later
// uses its original object. So instead of snapshotting, each guard first proves the
// caller's object is inert data, reading every property exactly once from its own
// data descriptor so that no getter or trap runs. After this returns true, ordinary
// property reads on the same tree return those same values: nothing in the input can
// execute in between.
//
// The limits are those of the serialize-and-parse snapshot this walk replaced, so the
// walk never accepts data the snapshot refused; it refuses more (accessors, proxies,
// prototypes, symbol and non-enumerable keys, sparse arrays) rather than dropping or
// reshaping it.

/** Deepest allowed object nesting: the root is at depth 0, and an object deeper than this is refused. */
export const MAX_DEPTH = 32;
/** Most own keys one object may carry; an array's own keys include its length. */
export const MAX_ENTRIES = 10_000;
/** Most values the walk may visit, objects and leaves alike, counted at every occurrence. */
export const MAX_VALUES = 200_000;
/**
 * Most bytes of serialized data, under each of two measures the snapshot applied: the
 * UTF-8 length of the JSON text, and a running count that charges each string its
 * length plus 2, every other value 1, and each member or array element its key's
 * length plus 3 (an array element's key is its index; an empty key is charged nothing).
 */
export const MAX_RECORD_BYTES = 1_000_000;
const INDEX_KEY = /^(0|[1-9][0-9]*)$/u;
// JSON.isRawJSON (Node 21 and later) is not in this TypeScript lib. This is the same JSON
// object, so the walk reads the function from it at every check, never a copy taken at load.
const json = JSON as typeof JSON & { isRawJSON?: (value: unknown) => boolean };
// Module-load captures for internal helpers that no test spies on. Reflection methods
// (Reflect.ownKeys, Object.keys, Object.getOwnPropertyDescriptor, Object.getPrototypeOf)
// and JSON.stringify / JSON.isRawJSON remain live so the #67/#68 spy tests still observe them.
const reflectApply = Reflect.apply;
const objectCreate = Object.create;
const mapGet = Map.prototype.get;
const mapSet = Map.prototype.set;
const regexpExec = RegExp.prototype.exec;
const defineProperty = Object.defineProperty;
const setHas = Set.prototype.has;
const setAdd = Set.prototype.add;
const stringLocaleCompare = String.prototype.localeCompare;

/** Internal helper: defines an indexed array element without invoking Array.prototype setters or inherited Object.prototype descriptor accessors. */
export function defineArrayItem(target: unknown[], index: number, value: unknown): void {
  const descriptor = objectCreate(null) as PropertyDescriptor;
  descriptor.value = value;
  descriptor.writable = true;
  descriptor.enumerable = true;
  descriptor.configurable = true;
  defineProperty(target, index, descriptor);
}

/** Internal helper: checks uniqueness of string entries without calling Array.prototype iterators. */
export function hasDuplicateStrings(items: readonly string[]): boolean {
  const seen = new Set<string>();
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i] as string;
    if (reflectApply(setHas, seen, [item])) return true;
    reflectApply(setAdd, seen, [item]);
  }
  return false;
}

/** Internal helper: checks membership by strict equality without calling Array.prototype.includes. */
export function arrayHas(items: readonly unknown[], value: unknown): boolean {
  for (let i = 0; i < items.length; i += 1) {
    if (items[i] === value) return true;
  }
  return false;
}

/** Internal helper: index-loop replacement for Array.prototype.every. */
export function arrayEvery<T>(items: readonly T[], predicate: (item: T, index: number) => boolean): boolean {
  for (let i = 0; i < items.length; i += 1) {
    if (!predicate(items[i] as T, i)) return false;
  }
  return true;
}

/** Internal helper: index-loop replacement for Array.prototype.some. */
export function arraySome<T>(items: readonly T[], predicate: (item: T, index: number) => boolean): boolean {
  for (let i = 0; i < items.length; i += 1) {
    if (predicate(items[i] as T, i)) return true;
  }
  return false;
}

/** Internal helper: stable O(n log n) merge sort on a null-prototype indexed table. */
function mergeSortTable<T>(
  table: Record<number, T>,
  length: number,
  lessOrEqual: (left: T, right: T) => boolean,
): T[] {
  const scratch = objectCreate(null) as Record<number, T>;
  let src = table;
  let dst = scratch;
  for (let width = 1; width < length; width *= 2) {
    for (let start = 0; start < length; start += width * 2) {
      const mid = start + width < length ? start + width : length;
      const end = start + width * 2 < length ? start + width * 2 : length;
      let left = start;
      let right = mid;
      let outIndex = start;
      while (left < mid && right < end) {
        const leftItem = src[left] as T;
        const rightItem = src[right] as T;
        if (lessOrEqual(leftItem, rightItem)) {
          dst[outIndex] = leftItem;
          left += 1;
        } else {
          dst[outIndex] = rightItem;
          right += 1;
        }
        outIndex += 1;
      }
      while (left < mid) {
        dst[outIndex] = src[left] as T;
        left += 1;
        outIndex += 1;
      }
      while (right < end) {
        dst[outIndex] = src[right] as T;
        right += 1;
        outIndex += 1;
      }
    }
    const swap = src;
    src = dst;
    dst = swap;
  }
  const out: T[] = [];
  for (let i = 0; i < length; i += 1) defineArrayItem(out, i, src[i]);
  return out;
}

/** Internal helper: sorts a null-prototype indexed string table in UTF-16 code-unit order (O(n log n)). */
export function sortStrings(items: readonly string[]): string[] {
  const table = objectCreate(null) as Record<number, string>;
  const length = items.length;
  for (let i = 0; i < length; i += 1) table[i] = items[i] as string;
  return mergeSortTable(table, length, (left, right) => left <= right);
}

/** Internal helper: stably sorts a null-prototype indexed table of records by `id` via localeCompare (O(n log n)). */
export function sortById<T extends { id: string }>(table: Record<number, T>, length: number): T[] {
  return mergeSortTable(
    table,
    length,
    (left, right) => (reflectApply(stringLocaleCompare, left.id, [right.id]) as number) <= 0,
  );
}

/** Internal helper: reads an entry from a Map via captured Map.prototype.get. */
export function mapLookup<K, V>(map: Map<K, V>, key: K): V | undefined {
  return reflectApply(mapGet, map, [key]) as V | undefined;
}

/** Internal helper: writes an entry to a Map via captured Map.prototype.set. */
export function mapStore<K, V>(map: Map<K, V>, key: K, value: V): void {
  reflectApply(mapSet, map, [key, value]);
}

/**
 * True only for an inert data tree: strings, finite numbers, booleans, null, arrays
 * and plain objects, at every nesting level. Refused anywhere in the tree:
 * a Proxy, a typed array, DataView, ArrayBuffer or SharedArrayBuffer, a boxed
 * primitive, a module namespace object, a raw JSON object (each refused by its brand,
 * whatever its prototype), an own accessor property, an own "toJSON" or "__proto__"
 * property, a prototype other than Object.prototype or null (Array.prototype for
 * arrays), a symbol key, a non-enumerable key, a function, symbol, bigint or
 * undefined value (as an array element or an object member alike), NaN or an
 * infinity, a sparse array or an array with any key other than its length and a
 * canonical index below that length, a cycle, an object deeper than MAX_DEPTH, an
 * object with more than MAX_ENTRIES own keys, more than MAX_VALUES values in all,
 * and more than MAX_RECORD_BYTES under either serialized-size measure.
 * A Proxy, live or revoked, is refused before any operation that could trap or
 * throw on it, so guards call this before any other operation on their input. Any
 * other throw from the reflection the walk uses (a module namespace binding not yet
 * initialized, for one) is a refusal too, never an error passed to the caller.
 * Work is linear in distinct objects and keys: an acyclic object reached again
 * through another parent is not walked twice, but its values and sizes are counted
 * again at every occurrence, exactly as if the data were written out as a tree.
 * Caller-derived arrays are read by index, never through an iterator.
 */
export function isPlainDataTree(value: unknown): boolean {
  try {
    const ancestors = objectCreate(null) as Record<number, object>;
    const tally = objectCreate(null) as Tally;
    tally.values = 0;
    tally.lower = 0;
    tally.bytes = 0;
    return walk(value, 0, ancestors, 0, new Map(), tally) !== REFUSED;
  } catch {
    return false;
  }
}

/**
 * The value of `record`'s own property `key`, or undefined when it has none: never a
 * read through the prototype chain, so an accessor installed on a shared prototype
 * cannot supply a field the caller's data does not carry. Meant for data
 * isPlainDataTree has proven, whose own properties are all data properties.
 */
export function ownField(record: unknown, key: string): unknown {
  if (record === null || typeof record !== "object" || !Object.hasOwn(record, key)) return undefined;
  return (record as Record<string, unknown>)[key];
}

const REFUSED = -2;
const LEAF = -1;

// Running totals for one walk, each counted at every occurrence of a value.
interface Tally { values: number; lower: number; bytes: number }
// A subtree that passed: the height of its object tree, and what it adds to each total.
interface Proven extends Tally { height: number }

const over = (tally: Tally): boolean =>
  tally.values > MAX_VALUES || tally.lower > MAX_RECORD_BYTES || tally.bytes > MAX_RECORD_BYTES;

// Charges one leaf: `lower` and `bytes` are its two sizes.
function leaf(tally: Tally, lower: number, bytes: number): number {
  tally.values += 1;
  tally.lower += lower;
  tally.bytes += bytes;
  return over(tally) ? REFUSED : LEAF;
}

// The height of the object tree below `value` (0 for an object with no object
// children, LEAF for a non-object), or REFUSED. `proven` maps each object whose whole
// subtree already passed to its height and totals, so a shared child is checked once
// and charged at every occurrence.
function walk(
  value: unknown,
  depth: number,
  ancestors: Record<number, object>,
  ancestorCount: number,
  proven: Map<object, Proven>,
  tally: Tally,
): number {
  if (value === null) return leaf(tally, 1, 4);
  const type = typeof value;
  if (type === "boolean") return leaf(tally, 1, value ? 4 : 5);
  // NaN and the infinities serialize as null, so a digest could not tell them apart.
  if (type === "number") return Number.isFinite(value) ? leaf(tally, 1, JSON.stringify(value).length) : REFUSED;
  if (type === "string") {
    const text = value as string;
    // The cheap measure first, so a string that cannot fit is never read.
    if (leaf(tally, text.length + 2, 0) === REFUSED) return REFUSED;
    tally.bytes += escapedStringBytes(text, MAX_RECORD_BYTES - tally.bytes);
    return over(tally) ? REFUSED : LEAF;
  }
  // One refusal per non-data kind; after these, typeof can only be "object". An
  // undefined member is refused as the snapshot refused it, not dropped.
  if (type === "undefined") return REFUSED;
  if (type === "function") return REFUSED;
  if (type === "symbol") return REFUSED;
  if (type === "bigint") return REFUSED;
  const object = value as object;
  // First, before anything that can trap or throw: a revoked Proxy makes Array.isArray
  // and Object.getPrototypeOf throw, and a live one answers through its traps.
  if (types.isProxy(object)) return REFUSED;
  // Refused by brand, so a prototype changed to Object.prototype cannot pass one off as
  // a record: a view's elements can change under a concurrent writer between reads, a
  // boxed primitive serializes as its primitive, and a namespace binding can throw.
  if (types.isArrayBufferView(object) || types.isAnyArrayBuffer(object) || types.isBoxedPrimitive(object)
    || types.isModuleNamespaceObject(object)) return REFUSED;
  // A raw JSON object (JSON.rawJSON) is a frozen null-prototype record with one own string
  // field, but the serializer writes that string out verbatim: the snapshot read
  // rawJSON("1e400") back as Infinity and refused it. Refused by brand, asked at check time.
  if (typeof json.isRawJSON === "function" && json.isRawJSON(object)) return REFUSED;
  // A repeat on the current path is a cycle, refused at once; the depth cap alone
  // would walk every path of a branching cycle down to MAX_DEPTH.
  for (let i = 0; i < ancestorCount; i += 1) if (ancestors[i] === object) return REFUSED;
  // A repeat off the current path is a shared child already proven plain. Its deepest
  // object must still fit under the cap from here, and its totals are charged again,
  // exactly as a fresh walk would check and charge them.
  const known = mapLookup(proven, object);
  if (known !== undefined) {
    if (depth + known.height > MAX_DEPTH) return REFUSED;
    tally.values += known.values;
    tally.lower += known.lower;
    tally.bytes += known.bytes;
    return over(tally) ? REFUSED : known.height;
  }
  if (depth > MAX_DEPTH) return REFUSED;
  const array = Array.isArray(object);
  const prototype = Object.getPrototypeOf(object);
  if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) return REFUSED;
  const keys = Reflect.ownKeys(object);
  // Width is capped before any child is collected; an array's length key counts.
  if (keys.length > MAX_ENTRIES) return REFUSED;
  let length = 0;
  if (array) {
    const lengthDescriptor = Object.getOwnPropertyDescriptor(object, "length");
    if (lengthDescriptor === undefined || typeof lengthDescriptor.value !== "number") return REFUSED;
    length = lengthDescriptor.value;
  }
  const startValues = tally.values;
  const startLower = tally.lower;
  const startBytes = tally.bytes;
  const members = keys.length - (array ? 1 : 0);
  // The object itself: brackets and the commas between its members.
  tally.values += 1;
  tally.lower += 1;
  tally.bytes += 2 + (members > 0 ? members - 1 : 0);
  if (over(tally)) return REFUSED;
  let elements = 0;
  const children = objectCreate(null) as Record<number, unknown>;
  let childCount = 0;
  // By index, never by iterator: a patched Array.prototype[Symbol.iterator] cannot skip a key,
  // and null-prototype scratch tables ignore Array.prototype index setters.
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (key === undefined || typeof key === "symbol") return REFUSED;
    if (key === "toJSON") return REFUSED;
    // An own "__proto__" (as JSON.parse creates it) is never legitimate control data.
    if (key === "__proto__") return REFUSED;
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    if (descriptor === undefined || !Object.hasOwn(descriptor, "value")) return REFUSED;
    if (array && key === "length") continue;
    if (descriptor.enumerable !== true) return REFUSED;
    if (array) {
      // An element only at a canonical index below the length (so below 2^32 - 1). Any
      // other key, such as "4294967295", is not an element and could hide a hole.
      if (reflectApply(regexpExec, INDEX_KEY, [key]) === null || Number(key) >= length) return REFUSED;
      elements += 1;
    } else {
      // A member's quoted key and colon; an element is written without its index.
      tally.bytes += escapedStringBytes(key, MAX_RECORD_BYTES - tally.bytes) + 1;
    }
    // The snapshot charged every member and element its key's length plus 3, and an
    // empty key nothing.
    tally.lower += key.length > 0 ? key.length + 3 : 0;
    if (over(tally)) return REFUSED;
    children[childCount] = descriptor.value;
    childCount += 1;
  }
  // A real array never holds an index key at or above its length, so exactly
  // `length` distinct index keys means it is dense from 0; fewer means a hole.
  if (array && elements !== length) return REFUSED;
  let tallest = LEAF;
  ancestors[ancestorCount] = object;
  try {
    for (let i = 0; i < childCount; i += 1) {
      const below = walk(children[i], depth + 1, ancestors, ancestorCount + 1, proven, tally);
      if (below === REFUSED) return REFUSED;
      if (below > tallest) tallest = below;
    }
  } finally {
    delete ancestors[ancestorCount];
  }
  // Recorded only after the whole subtree passed.
  const height = tallest + 1;
  const entry = objectCreate(null) as Proven;
  entry.height = height;
  entry.values = tally.values - startValues;
  entry.lower = tally.lower - startLower;
  entry.bytes = tally.bytes - startBytes;
  mapStore(proven, object, entry);
  return height;
}
