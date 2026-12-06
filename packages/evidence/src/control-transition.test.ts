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
});
