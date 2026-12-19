import { describe, expect, it } from "vitest";
import { assertSchemaMetaComplete } from "@getsimpledirect/vinci-contracts";
import {
  assertControlReassessmentReceipt,
  assertControlTransitionApplyRequest,
  CONTROL_REASSESSMENT_RECEIPT_SCHEMA_META,
  CONTROL_TRANSITION_APPLY_REQUEST_SCHEMA_META,
  ControlAssessmentError,
  controlDigest,
  type ControlReassessmentReceipt,
} from "./index.ts";
import { Buffer } from "node:buffer";
import { MAX_RECORD_BYTES } from "./control-plain.ts";

function failureOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

function expectRefusedWith(failure: unknown, code: string) {
  expect(failure).toBeInstanceOf(ControlAssessmentError);
  expect(failure instanceof ControlAssessmentError && failure.code).toBe(code);
}

function expectRefusal(run: () => unknown, code: string) {
  expectRefusedWith(failureOf(run), code);
}

function expectTooLarge(failure: unknown) {
  expectRefusedWith(failure, "CONTROL_INPUT_TOO_LARGE");
  expect(failure instanceof ControlAssessmentError && failure.statusCode).toBe(413);
}

// Wraps `target[key]` for the duration of `run`, counting the calls `counts` selects.
function countingCalls(target: object, key: string, run: () => unknown,
  counts: (args: unknown[]) => boolean = () => true): { calls: number; failure: unknown } {
  const original = Object.getOwnPropertyDescriptor(target, key);
  const fn = original?.value as (...args: unknown[]) => unknown;
  let calls = 0;
  const wrapper = function (this: unknown, ...args: unknown[]): unknown {
    if (counts(args)) calls += 1;
    return Reflect.apply(fn, this, args);
  };
  Object.defineProperty(target, key, { value: wrapper, configurable: true, writable: true });
  let failure: unknown;
  try {
    failure = failureOf(run);
  } finally {
    if (original) Object.defineProperty(target, key, original);
  }
  return { calls, failure };
}

// controlDigest is the only caller that passes JSON.stringify a replacer function.
// (snapshotMeasure below passes one too, but only outside any counting window.)
const isCanonicalText = (args: unknown[]): boolean => typeof args[1] === "function";

const request = { proposalId: "proposal-synthetic", idempotencyKey: "transition-synthetic" };

function receipt(): ControlReassessmentReceipt {
  const body: Omit<ControlReassessmentReceipt, "digest"> = {
    schemaVersion: "1.0.0", transitionId: "transition-synthetic", caseId: "case-synthetic", jobId: "job-synthetic",
    fromPolicyVersion: 1, policyVersion: 2, priorAssessmentVersion: 1, assessmentVersion: 2,
    priorAssessmentDigest: "a".repeat(64), assessmentDigest: "b".repeat(64), planDigest: "c".repeat(64),
    approvalId: "approval-synthetic", approvalDigest: "d".repeat(64), approver: { kind: "user", id: "reviewer-synthetic" },
    recordedAt: "2026-12-03T12:00:00.000Z",
  };
  return { ...body, digest: controlDigest(body) };
}

function reseal({ digest: _digest, ...body }: ControlReassessmentReceipt): ControlReassessmentReceipt {
  return { ...body, digest: controlDigest(body) };
}

// The larger of the two sizes the snapshot measured while serializing `value`: a running
// count charging each string its length plus 2, every other value 1 and each non-empty
// key its length plus 3, and the UTF-8 length of the JSON text. It refused either one
// above MAX_RECORD_BYTES.
function recordSize(value: unknown): number {
  let lower = 0;
  const text = JSON.stringify(value, (key: string, entry: unknown) => {
    lower += typeof entry === "string" ? entry.length + 2 : 1;
    if (key.length > 0) lower += key.length + 3;
    return entry;
  }) as string | undefined;
  return Math.max(lower, text === undefined ? 0 : Buffer.byteLength(text, "utf8"));
}

// `make(n)` grows one ASCII string by n characters, which adds n to both measures; the
// result measures exactly `size`.
function grownTo<T>(size: number, make: (n: number) => T): T {
  const grown = make(size - recordSize(make(0)));
  expect(recordSize(grown)).toBe(size);
  return grown;
}

describe("control transition apply request", () => {
  const invalid: Array<[string, unknown]> = [
    ["null", null],
    ["array", [request.proposalId, request.idempotencyKey]],
    ["extra key", { ...request, extra: true }],
    ["missing own proposal ID", Object.assign(Object.create({ proposalId: request.proposalId }), { idempotencyKey: request.idempotencyKey, extra: true })],
    ["inherited fields only", Object.create(request)],
    ["__proto__ key", JSON.parse('{"__proto__":{"polluted":true},"proposalId":"proposal-synthetic","idempotencyKey":"transition-synthetic"}')],
    ["throwing proxy", new Proxy({}, { get() { throw new Error("trap"); } })],
    ["empty proposal ID", { ...request, proposalId: "" }],
    ["whitespace proposal ID", { ...request, proposalId: "   " }],
    ["empty idempotency key", { ...request, idempotencyKey: "" }],
    ["whitespace idempotency key", { ...request, idempotencyKey: "   " }],
    ["wrong-type proposal ID", { ...request, proposalId: 27 }],
  ];

  it.each(invalid)("refuses %s", (_name, value) => {
    expect(() => assertControlTransitionApplyRequest(request)).not.toThrow();
    expectRefusal(() => assertControlTransitionApplyRequest(value), "TRANSITION_INVALID_REQUEST");
  });
});

describe("control reassessment receipt", () => {
  const invalid: Array<[string, (value: ControlReassessmentReceipt) => ControlReassessmentReceipt]> = [
    ["assessment version skips a step", value => reseal({ ...value, assessmentVersion: value.priorAssessmentVersion + 2 })],
    ["policy version skips a step", value => reseal({ ...value, policyVersion: value.fromPolicyVersion + 2 })],
    ["stringified version coercion", value => reseal({ ...value, priorAssessmentVersion: "1" as unknown as number, assessmentVersion: "11" as unknown as number })],
    ["missing required fields on resealed partial receipt", () => reseal({ schemaVersion: "1.0.0", fromPolicyVersion: 0, policyVersion: 1, priorAssessmentVersion: 0, assessmentVersion: 1 } as unknown as ControlReassessmentReceipt)],
    ["extra unknown field on resealed receipt", value => reseal({ ...value, extra: true } as unknown as ControlReassessmentReceipt)],
    ["non-canonical recordedAt on resealed receipt", value => reseal({ ...value, recordedAt: "2026-12-03" })],
    ["non-digest assessmentDigest on resealed receipt", value => reseal({ ...value, assessmentDigest: "not-a-digest" })],
    ["null receipt", () => null as unknown as ControlReassessmentReceipt],
    ["throwing proxy receipt", () => new Proxy({}, { get() { throw new Error("trap"); } }) as ControlReassessmentReceipt],
    ["recorded time is tampered with", value => ({ ...value, recordedAt: "2026-12-03T12:00:01.000Z" })],
  ];

  it.each(invalid)("refuses when %s", (_name, alter) => {
    const value = receipt();
    expect(() => assertControlReassessmentReceipt(value)).not.toThrow();
    expectRefusal(() => assertControlReassessmentReceipt(alter(value)), "TRANSITION_RECEIPT_INTEGRITY");
  });

  it("exports complete closed SchemaMeta contracts", () => {
    for (const meta of [CONTROL_TRANSITION_APPLY_REQUEST_SCHEMA_META, CONTROL_REASSESSMENT_RECEIPT_SCHEMA_META]) {
      expect(() => assertSchemaMetaComplete(meta)).not.toThrow();
      expect(meta.unknownFields).toBe("reject");
      expect(meta.malformedData).toBe("fail-closed");
    }
  });

  it("refuses missing and re-sealed wrong-type receipt fields", () => {
    const valid = receipt();
    expect(() => assertControlReassessmentReceipt(valid)).not.toThrow();
    expectRefusal(() => assertControlReassessmentReceipt(null as unknown as ControlReassessmentReceipt), "TRANSITION_RECEIPT_INTEGRITY");
    const invalidTime = reseal({ ...valid, recordedAt: 1 } as unknown as ControlReassessmentReceipt);
    expectRefusal(() => assertControlReassessmentReceipt(invalidTime), "TRANSITION_RECEIPT_INTEGRITY");
  });
});

describe("control transition guards decide on the caller's own data", () => {
  it("refuses a request whose toJSON or getter would present a valid request", () => {
    expect(() => assertControlTransitionApplyRequest({ ...request })).not.toThrow();
    const spoof = { proposalId: 7, idempotencyKey: "k", toJSON: () => request };
    expectRefusal(() => assertControlTransitionApplyRequest(spoof), "TRANSITION_INVALID_REQUEST");
    const getter = { get proposalId() { return request.proposalId; }, idempotencyKey: request.idempotencyKey };
    expectRefusal(() => assertControlTransitionApplyRequest(getter), "TRANSITION_INVALID_REQUEST");
    expectRefusal(() => assertControlTransitionApplyRequest(new Proxy({ ...request }, {})), "TRANSITION_INVALID_REQUEST");
  });

  it("refuses a receipt whose toJSON presents a complete sealed receipt, without running it", () => {
    const valid = receipt();
    const other = reseal({ ...valid, transitionId: "transition-other" });
    expect(() => assertControlReassessmentReceipt(valid)).not.toThrow();
    expect(() => assertControlReassessmentReceipt(other)).not.toThrow();
    for (const view of [valid, other]) {
      let ran = false;
      const spoof = { ...valid, recordedAt: "2026-12-04T12:00:00.000Z", toJSON: () => { ran = true; return view; } };
      expectRefusal(() => assertControlReassessmentReceipt(spoof), "TRANSITION_RECEIPT_INTEGRITY");
      expect(ran).toBe(false);
    }
    const getter = { ...valid };
    Object.defineProperty(getter, "recordedAt", { get: () => valid.recordedAt, enumerable: true });
    expectRefusal(() => assertControlReassessmentReceipt(getter), "TRANSITION_RECEIPT_INTEGRITY");
  });

  it("refuses a re-sealed receipt whose nested approver is not inert data", () => {
    const valid = receipt();
    const getterApprover = { kind: valid.approver.kind, get id() { return valid.approver.id; } };
    const approvers: unknown[] = [
      { ...valid.approver, toJSON: "inert" },
      getterApprover,
      new Proxy({ ...valid.approver }, {}),
      Object.assign(Object.create({ inherited: true }) as object, valid.approver),
    ];
    for (const approver of approvers) {
      expectRefusal(() => assertControlReassessmentReceipt(reseal({ ...valid, approver } as ControlReassessmentReceipt)),
        "TRANSITION_RECEIPT_INTEGRITY");
    }
  });
});

describe("control transition guards refuse with their own code, never a native error", () => {
  function revoked(): object {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    return proxy;
  }

  it("refuses a revoked proxy at the top level and nested", () => {
    expectRefusal(() => assertControlTransitionApplyRequest(revoked()), "TRANSITION_INVALID_REQUEST");
    expectRefusal(() => assertControlReassessmentReceipt(revoked() as ControlReassessmentReceipt), "TRANSITION_RECEIPT_INTEGRITY");
    const valid = receipt();
    expectRefusal(() => assertControlReassessmentReceipt({ ...valid, approver: revoked() } as ControlReassessmentReceipt),
      "TRANSITION_RECEIPT_INTEGRITY");
  });

  it("refuses a re-sealed receipt carrying a sparse array", () => {
    // The receipt's key set is closed, so this extra field is refused even when dense;
    // the test pins that a sparse one is refused with the receipt's own code, not a native error.
    const valid = receipt();
    const sparse = new Array<string>(2);
    sparse[1] = "note";
    const sealed = reseal({ ...valid, notes: sparse } as ControlReassessmentReceipt);
    // The walk refuses it: the key-set check, the first to call Object.keys, is never reached.
    const walked = countingCalls(Object, "keys", () => assertControlReassessmentReceipt(sealed));
    expectRefusedWith(walked.failure, "TRANSITION_RECEIPT_INTEGRITY");
    expect(walked.calls).toBe(0);
    // Control: a dense array in the same place passes the walk and reaches the key-set check.
    const dense = reseal({ ...valid, notes: ["note"] } as unknown as ControlReassessmentReceipt);
    const keyed = countingCalls(Object, "keys", () => assertControlReassessmentReceipt(dense));
    expectRefusedWith(keyed.failure, "TRANSITION_RECEIPT_INTEGRITY");
    expect(keyed.calls).toBeGreaterThan(0);
  });

  it("refuses a valid request that also carries an own toJSON", () => {
    expectRefusal(() => assertControlTransitionApplyRequest({ ...request, toJSON() { return { ...request }; } }), "TRANSITION_INVALID_REQUEST");
    expectRefusal(() => assertControlTransitionApplyRequest({ ...request, toJSON: "inert" }), "TRANSITION_INVALID_REQUEST");
  });
});

describe("control transition guards walk shared data once", () => {
  it("refuses a request carrying a 60-level shared DAG in linear work", () => {
    let shared: Record<string, unknown> = {};
    for (let i = 0; i < 60; i += 1) shared = { a: shared, b: shared };
    const original = Reflect.ownKeys;
    let calls = 0;
    let failure: unknown;
    const counting = (target: object) => {
      calls += 1;
      if (calls > 1000) throw new Error("walked more than 1000 objects");
      return original(target);
    };
    Object.defineProperty(Reflect, "ownKeys", { value: counting, configurable: true, writable: true });
    try {
      assertControlTransitionApplyRequest({ ...request, extra: shared });
    } catch (error) {
      failure = error;
    } finally {
      Object.defineProperty(Reflect, "ownKeys", { value: original, configurable: true, writable: true });
    }
    expect(calls).toBeLessThan(1000);
    expect(failure).toBeInstanceOf(ControlAssessmentError);
    expect(failure instanceof ControlAssessmentError && failure.code).toBe("TRANSITION_INVALID_REQUEST");
  });
});

describe("control reassessment receipt size", () => {
  // A sealed receipt measuring exactly `size`, grown through one long caseId (ASCII, so
  // one byte per character).
  function receiptOfSize(size: number): ControlReassessmentReceipt {
    return grownTo(size, (n) => reseal({ ...receipt(), caseId: "c".repeat(n) }));
  }

  it("accepts a receipt at the record limit and refuses one byte over it, with the receipt code", () => {
    expect(() => assertControlReassessmentReceipt(receiptOfSize(MAX_RECORD_BYTES - 1))).not.toThrow();
    expect(() => assertControlReassessmentReceipt(receiptOfSize(MAX_RECORD_BYTES))).not.toThrow();
    const failure = failureOf(() => assertControlReassessmentReceipt(receiptOfSize(MAX_RECORD_BYTES + 1)));
    expectRefusedWith(failure, "TRANSITION_RECEIPT_INTEGRITY");
    expect(failure instanceof ControlAssessmentError && failure.statusCode).toBe(400);
  });

  it("computes no digest over a receipt past the limit, and one within it", () => {
    // Both fixtures are built (and so digested) before the count starts.
    const over = receiptOfSize(MAX_RECORD_BYTES + 1);
    const ok = receipt();
    const refused = countingCalls(JSON, "stringify", () => assertControlReassessmentReceipt(over), isCanonicalText);
    expectRefusedWith(refused.failure, "TRANSITION_RECEIPT_INTEGRITY");
    expect(refused.calls).toBe(0);
    // Control: a receipt within the limit is digested once, so the count does observe a digest.
    const accepted = countingCalls(JSON, "stringify", () => assertControlReassessmentReceipt(ok), isCanonicalText);
    expect(accepted.failure).toBeUndefined();
    expect(accepted.calls).toBe(1);
  });

  it("refuses a receipt whose one string escapes past the limit, and accepts it unescaped", () => {
    const { digest: _digest, ...body } = receipt();
    // Each quote escapes to two bytes, so this caseId alone is over the limit only once escaped.
    // Re-sealed, so a digest mismatch cannot mask removing the escaped-string byte charge.
    const escaped = reseal({ ...body, caseId: '"'.repeat(MAX_RECORD_BYTES / 2 + 1), digest: "0".repeat(64) });
    expectRefusal(() => assertControlReassessmentReceipt(escaped), "TRANSITION_RECEIPT_INTEGRITY");
    const plain = reseal({ ...body, caseId: "c".repeat(MAX_RECORD_BYTES / 2 + 1), digest: "0".repeat(64) });
    expect(() => assertControlReassessmentReceipt(plain)).not.toThrow();
  });

  it("still refuses a wrong digest on a receipt within the limit with the receipt code", () => {
    const { digest: _digest, ...body } = receipt();
    expectRefusal(() => assertControlReassessmentReceipt({ ...body, digest: "e".repeat(64) }), "TRANSITION_RECEIPT_INTEGRITY");
  });

  it("refuses when a shared prototype defines toJSON, since sizes could not be exact", () => {
    for (const prototype of [Object.prototype, Array.prototype]) {
      const valid = receipt();
      let refused: { calls: number; failure: unknown } = { calls: -1, failure: undefined };
      Object.defineProperty(prototype, "toJSON", { value: () => "spoof", configurable: true, writable: true });
      try {
        refused = countingCalls(JSON, "stringify", () => assertControlReassessmentReceipt(valid), isCanonicalText);
      } finally {
        Reflect.deleteProperty(prototype, "toJSON");
      }
      // Refused by the size budget, with its 413, before any digest is computed.
      expectTooLarge(refused.failure);
      expect(refused.calls).toBe(0);
      expect(() => assertControlReassessmentReceipt(valid)).not.toThrow();
    }
  });

  it("walks shared data in a receipt once, then refuses it by its closed key set before any digest", () => {
    let root: Record<string, unknown> = {};
    for (let i = 0; i < 10; i += 1) root = { a: root, b: root };
    const value = { ...receipt(), extra: root } as unknown as ControlReassessmentReceipt;
    // The walk reflects once on each of the 13 distinct objects (the receipt, its approver
    // and the 11 of the DAG), not once per each of the 2^10 paths; written out, the DAG is
    // within the record limits, so the walk passes it.
    const walked = countingCalls(Reflect, "ownKeys", () => assertControlReassessmentReceipt(value));
    expectRefusedWith(walked.failure, "TRANSITION_RECEIPT_INTEGRITY");
    expect(walked.calls).toBe(13);
    const digested = countingCalls(JSON, "stringify", () => assertControlReassessmentReceipt(value), isCanonicalText);
    expectRefusedWith(digested.failure, "TRANSITION_RECEIPT_INTEGRITY");
    expect(digested.calls).toBe(0);
  });
});

describe("control transition guards refuse boxed primitives, extra approver keys and inherited fields", () => {
  it("refuses a boxed false re-parented to Object.prototype that carries both request fields", () => {
    const boxed = Object.assign(Object.setPrototypeOf(new Boolean(false), Object.prototype) as object, request);
    expect(Object.keys(boxed)).toEqual(["proposalId", "idempotencyKey"]);
    expectRefusal(() => assertControlTransitionApplyRequest(boxed), "TRANSITION_INVALID_REQUEST");
    // Control: a plain record with the same two fields is accepted.
    expect(() => assertControlTransitionApplyRequest(Object.assign({}, request))).not.toThrow();
  });

  it("refuses a re-sealed receipt whose approver carries a third key", () => {
    const valid = receipt();
    const widened = reseal({ ...valid, approver: { ...valid.approver, team: "team-synthetic" } } as ControlReassessmentReceipt);
    expectRefusal(() => assertControlReassessmentReceipt(widened), "TRANSITION_RECEIPT_INTEGRITY");
    expect(() => assertControlReassessmentReceipt(reseal({ ...valid, approver: { ...valid.approver } }))).not.toThrow();
  });

  it("refuses a receipt approver whose id only an Object.prototype getter supplies", () => {
    const valid = receipt();
    const spoof = reseal({ ...valid, approver: { kind: valid.approver.kind, team: "team-synthetic" } } as unknown as ControlReassessmentReceipt);
    Object.defineProperty(Object.prototype, "id", { get: () => valid.approver.id, configurable: true });
    let failure: unknown;
    try {
      failure = failureOf(() => assertControlReassessmentReceipt(spoof));
    } finally {
      Reflect.deleteProperty(Object.prototype, "id");
    }
    expectRefusedWith(failure, "TRANSITION_RECEIPT_INTEGRITY");
    // Control: the same receipt with the approver's own id, no pollution, is accepted.
    expect(() => assertControlReassessmentReceipt(reseal({ ...valid, approver: { kind: valid.approver.kind, id: valid.approver.id } })))
      .not.toThrow();
  });

  it.each([
    ["Reflect.ownKeys", Reflect, "ownKeys"],
    ["Object.getOwnPropertyDescriptor", Object, "getOwnPropertyDescriptor"],
    ["Object.getPrototypeOf", Object, "getPrototypeOf"],
  ] as Array<[string, object, string]>)("refuses with the guard's code when %s throws", (_name, target, key) => {
    const valid = receipt();
    const runs: Array<[() => unknown, string]> = [
      [() => assertControlTransitionApplyRequest({ ...request }), "TRANSITION_INVALID_REQUEST"],
      [() => assertControlReassessmentReceipt(valid), "TRANSITION_RECEIPT_INTEGRITY"],
    ];
    for (const [run, code] of runs) {
      const original = Object.getOwnPropertyDescriptor(target, key);
      Object.defineProperty(target, key, { value: () => { throw new TypeError(`${key} is unavailable`); }, configurable: true, writable: true });
      let failure: unknown;
      try {
        failure = failureOf(run);
      } finally {
        if (original) Object.defineProperty(target, key, original);
      }
      expectRefusedWith(failure, code);
      // Control: with reflection restored, the same call is accepted.
      expect(failureOf(run)).toBeUndefined();
    }
  });
});

describe("control transition apply request size and own fields", () => {
  it("accepts a request at the record limit and refuses one byte over it, as the snapshot did", () => {
    const sized = (size: number) => grownTo(size, (n) => ({ proposalId: `p${"x".repeat(n)}`, idempotencyKey: "k" }));
    expect(() => assertControlTransitionApplyRequest(sized(MAX_RECORD_BYTES))).not.toThrow();
    expectRefusal(() => assertControlTransitionApplyRequest(sized(MAX_RECORD_BYTES + 1)), "TRANSITION_INVALID_REQUEST");
    expectRefusal(() => assertControlTransitionApplyRequest({ proposalId: "x".repeat(1_000_001), idempotencyKey: "k" }),
      "TRANSITION_INVALID_REQUEST");
  });

  it.each(["proposalId", "idempotencyKey"] as const)("refuses a request whose %s only a prototype getter supplies", (key) => {
    const partial: Record<string, unknown> = { ...request };
    const value = partial[key];
    delete partial[key];
    Object.defineProperty(Object.prototype, key, { get: () => value, configurable: true });
    let failure: unknown;
    try {
      failure = failureOf(() => assertControlTransitionApplyRequest(partial));
    } finally {
      Reflect.deleteProperty(Object.prototype, key);
    }
    expectRefusedWith(failure, "TRANSITION_INVALID_REQUEST");
    // Control: the same request with its own field, no pollution, is accepted.
    expect(failureOf(() => assertControlTransitionApplyRequest({ ...request }))).toBeUndefined();
  });
});
