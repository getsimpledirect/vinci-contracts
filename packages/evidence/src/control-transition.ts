import { controlDigest, ControlAssessmentError, type ControlActor } from "./control-assessment.ts";

export interface ControlTransitionApplyRequest {
  proposalId: string;
  idempotencyKey: string;
}

export interface ControlReassessmentReceipt {
  schemaVersion: "1.0.0";
  transitionId: string;
  caseId: string;
  jobId: string;
  fromPolicyVersion: number;
  policyVersion: number;
  priorAssessmentVersion: number;
  assessmentVersion: number;
  priorAssessmentDigest: string;
  assessmentDigest: string;
  planDigest: string;
  approvalId: string;
  approvalDigest: string;
  approver: ControlActor;
  recordedAt: string;
  digest: string;
}

export function assertControlTransitionApplyRequest(value: unknown): asserts value is ControlTransitionApplyRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ControlAssessmentError("TRANSITION_INVALID_REQUEST", "Expected transition request");
  }
  const { proposalId, idempotencyKey } = value as Record<string, unknown>;
  const keys = Object.keys(value);
  if (keys.length !== 2 || !keys.includes("proposalId") || !keys.includes("idempotencyKey")
      || typeof proposalId !== "string" || !proposalId || typeof idempotencyKey !== "string" || !idempotencyKey) {
    throw new ControlAssessmentError("TRANSITION_INVALID_REQUEST", "Only proposalId and idempotencyKey are accepted");
  }
}

export function assertControlReassessmentReceipt(record: ControlReassessmentReceipt): void {
  const { digest, ...body } = record;
  if (record.schemaVersion !== "1.0.0"
      || record.assessmentVersion !== record.priorAssessmentVersion + 1
      || record.policyVersion !== record.fromPolicyVersion + 1
      || controlDigest(body) !== digest) {
    throw new ControlAssessmentError("TRANSITION_RECEIPT_INTEGRITY", "Invalid native reassessment receipt");
  }
}
