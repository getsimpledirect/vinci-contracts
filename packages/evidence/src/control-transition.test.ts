import { describe, expect, it } from "vitest";
import { assertSchemaMetaComplete } from "@getsimpledirect/vinci-contracts";
import {
  assertControlReassessmentReceipt,
  assertControlTransitionApplyRequest,
  CONTROL_REASSESSMENT_RECEIPT_SCHEMA_META,
  CONTROL_TRANSITION_APPLY_REQUEST_SCHEMA_META,
  ControlAssessmentError,
  controlCanonical,
  controlDigest,
  type ControlReassessmentReceipt,
} from "./index.ts";
import { Buffer } from "node:buffer";
import { canonicalByteLength, MAX_CANONICAL_BYTES } from "./control-canonical-size.ts";

function expectRefusal(run: () => unknown, code: string) {
  let failure: unknown;
  try {
    run();
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(ControlAssessmentError);
  expect(failure instanceof ControlAssessmentError && failure.code).toBe(code);
}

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

  it("refuses a receipt whose toJSON presents a valid sealed receipt or body", () => {
    const valid = receipt();
    const { digest: _digest, ...body } = valid;
    expect(() => assertControlReassessmentReceipt(valid)).not.toThrow();
    for (const view of [valid, body]) {
      const spoof = { ...valid, recordedAt: "2026-12-04T12:00:00.000Z", toJSON: () => view };
      expectRefusal(() => assertControlReassessmentReceipt(spoof), "TRANSITION_RECEIPT_INTEGRITY");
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
    expectRefusal(() => assertControlReassessmentReceipt(reseal({ ...valid, notes: sparse } as ControlReassessmentReceipt)),
      "TRANSITION_RECEIPT_INTEGRITY");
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

describe("control reassessment receipt canonical size", () => {
  // A sealed receipt whose body's canonical text is exactly `bytes` UTF-8 bytes,
  // grown through one long caseId (ASCII, so one byte per character).
  function receiptOfSize(bytes: number): ControlReassessmentReceipt {
    const { digest: _digest, ...body } = receipt();
    const base = Buffer.byteLength(controlCanonical({ ...body, caseId: "" }), "utf8");
    const sized = { ...body, caseId: "c".repeat(bytes - base) };
    expect(Buffer.byteLength(controlCanonical(sized), "utf8")).toBe(bytes);
    expect(canonicalByteLength(sized)).toBe(bytes);
    return reseal({ ...sized, digest: "0".repeat(64) });
  }

  it("accepts a receipt at the size limit and refuses one byte over it", () => {
    expect(() => assertControlReassessmentReceipt(receiptOfSize(MAX_CANONICAL_BYTES - 1))).not.toThrow();
    expect(() => assertControlReassessmentReceipt(receiptOfSize(MAX_CANONICAL_BYTES))).not.toThrow();
    expectRefusal(() => assertControlReassessmentReceipt(receiptOfSize(MAX_CANONICAL_BYTES + 1)), "CONTROL_INPUT_TOO_LARGE");
  });

  it("still refuses a wrong digest on a receipt within the limit with the receipt code", () => {
    const { digest: _digest, ...body } = receipt();
    expectRefusal(() => assertControlReassessmentReceipt({ ...body, digest: "e".repeat(64) }), "TRANSITION_RECEIPT_INTEGRITY");
  });

  it("refuses when a shared prototype defines toJSON, since sizes could not be exact", () => {
    for (const prototype of [Object.prototype, Array.prototype]) {
      const valid = receipt();
      let failure: unknown;
      Object.defineProperty(prototype, "toJSON", { value: () => "spoof", configurable: true, writable: true });
      try {
        assertControlReassessmentReceipt(valid);
      } catch (error) {
        failure = error;
      } finally {
        Reflect.deleteProperty(prototype, "toJSON");
      }
      expect(failure).toBeInstanceOf(ControlAssessmentError);
      expect(failure instanceof ControlAssessmentError && failure.code).toBe("CONTROL_INPUT_TOO_LARGE");
    }
  });

  it("refuses shared data in a receipt by its closed key set before any digest", () => {
    let root: Record<string, unknown> = {};
    for (let i = 0; i < 60; i += 1) root = { a: root, b: root };
    expectRefusal(() => assertControlReassessmentReceipt({ ...receipt(), extra: root } as unknown as ControlReassessmentReceipt),
      "TRANSITION_RECEIPT_INTEGRITY");
  });
});
