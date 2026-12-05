import { describe, expect, it } from "vitest";
import {
  assertControlReassessmentReceipt,
  assertControlTransitionApplyRequest,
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
    ["empty proposal ID", { ...request, proposalId: "" }],
    ["empty idempotency key", { ...request, idempotencyKey: "" }],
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
    ["recorded time is tampered with", value => ({ ...value, recordedAt: "2026-12-03T12:00:01.000Z" })],
  ];

  it.each(invalid)("refuses when %s", (_name, alter) => {
    const value = receipt();
    expect(() => assertControlReassessmentReceipt(value)).not.toThrow();
    expectRefusal(() => assertControlReassessmentReceipt(alter(value)), "TRANSITION_RECEIPT_INTEGRITY");
  });
});
