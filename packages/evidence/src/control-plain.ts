import { types } from "node:util";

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

/** Deepest allowed object nesting: the root is at depth 0, and an object at this depth is refused. */
export const MAX_DEPTH = 64;
/** Most entries one object may carry: keys of a plain object, or elements of an array. */
export const MAX_ENTRIES = 10_000;
/**
 * Most values one walk may visit, objects and leaves alike. A shared object counts at
 * every reference to it, though its subtree is walked only once.
 */
export const MAX_VALUES = 200_000;
const INDEX_KEY = /^(0|[1-9][0-9]*)$/u;

/**
 * True only for an inert data tree: strings, finite numbers, booleans, null,
 * undefined, arrays and plain objects, at every nesting level. Refused anywhere in the tree:
 * a Proxy, a typed array, DataView, ArrayBuffer or SharedArrayBuffer, a boxed
 * primitive, a module namespace object (each refused by its brand, whatever its
 * prototype), an own accessor property, an own "toJSON" or "__proto__" property, a
 * prototype other than Object.prototype or null (Array.prototype for arrays), a symbol
 * key, a non-enumerable key, a function, symbol or bigint value, NaN or an infinity, an
 * undefined array element (an undefined object member is accepted), a sparse
 * array or an array with any key other than its length and a canonical index below
 * that length, a cycle, nesting deeper than MAX_DEPTH, an object with more than
 * MAX_ENTRIES entries, and more than MAX_VALUES values visited in all.
 * A Proxy, live or revoked, is refused before any operation that could trap or
 * throw on it, so guards call this before any other operation on their input. Any
 * other throw from the reflection the walk uses (a module namespace binding not yet
 * initialized, for one) is a refusal too, never an error passed to the caller.
 * Work is linear in distinct objects and keys: an acyclic object reached again
 * through another parent is not walked twice.
 */
export function isPlainDataTree(value: unknown): boolean {
  try {
    return height(value, 0, [], new Map(), { visited: 0 }) !== REFUSED;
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

// The height of the object tree below `value` (0 for an object with no object
// children, LEAF for a non-object), or REFUSED. `proven` maps each object whose whole
// subtree already passed to that height, so a shared child is checked once.
function height(value: unknown, depth: number, ancestors: object[], proven: Map<object, number>, budget: { visited: number }): number {
  budget.visited += 1;
  if (budget.visited > MAX_VALUES) return REFUSED;
  if (value === null || value === undefined) return LEAF;
  const type = typeof value;
  // NaN and the infinities serialize as null, so a digest could not tell them apart.
  if (type === "number") return Number.isFinite(value) ? LEAF : REFUSED;
  if (type === "string" || type === "boolean") return LEAF;
  // One refusal per non-data kind; after these, typeof can only be "object".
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
  // A repeat on the current path is a cycle, refused at once; the depth cap alone
  // would walk every path of a branching cycle down to MAX_DEPTH.
  if (ancestors.includes(object)) return REFUSED;
  // A repeat off the current path is a shared child already proven plain. Its deepest
  // object must still fit under the cap from here, exactly as a fresh walk would check.
  const known = proven.get(object);
  if (known !== undefined) return depth + known < MAX_DEPTH ? known : REFUSED;
  if (depth >= MAX_DEPTH) return REFUSED;
  const array = Array.isArray(object);
  const prototype = Object.getPrototypeOf(object);
  if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) return REFUSED;
  const keys = Reflect.ownKeys(object);
  // Width is capped before any child is collected; an array's own keys include length.
  if (keys.length - (array ? 1 : 0) > MAX_ENTRIES) return REFUSED;
  let length = 0;
  if (array) {
    const lengthDescriptor = Object.getOwnPropertyDescriptor(object, "length");
    if (lengthDescriptor === undefined || typeof lengthDescriptor.value !== "number") return REFUSED;
    length = lengthDescriptor.value;
  }
  let elements = 0;
  const children: unknown[] = [];
  for (const key of keys) {
    if (typeof key === "symbol") return REFUSED;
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
      if (!INDEX_KEY.test(key) || Number(key) >= length) return REFUSED;
      // An undefined element serializes as null, so a digest could not tell them apart.
      // (An undefined object member is accepted: it is dropped from the text instead.)
      if (descriptor.value === undefined) return REFUSED;
      elements += 1;
    }
    children.push(descriptor.value);
  }
  // A real array never holds an index key at or above its length, so exactly
  // `length` distinct index keys means it is dense from 0; fewer means a hole.
  if (array && elements !== length) return REFUSED;
  let tallest = LEAF;
  ancestors.push(object);
  try {
    for (const child of children) {
      const below = height(child, depth + 1, ancestors, proven, budget);
      if (below === REFUSED) return REFUSED;
      if (below > tallest) tallest = below;
    }
  } finally {
    ancestors.pop();
  }
  // Recorded only after the whole subtree passed.
  proven.set(object, tallest + 1);
  return tallest + 1;
}
