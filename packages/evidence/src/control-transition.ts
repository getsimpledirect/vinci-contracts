import { isCanonicalTimestamp, isDigest, isNonBlankText, toPlainRecord } from "@getsimpledirect/vinci-contracts";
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

const RECEIPT_KEYS = [
  "schemaVersion",
  "transitionId",
  "caseId",
  "jobId",
  "fromPolicyVersion",
  "policyVersion",
  "priorAssessmentVersion",
  "assessmentVersion",
  "priorAssessmentDigest",
  "assessmentDigest",
  "planDigest",
  "approvalId",
  "approvalDigest",
  "approver",
  "recordedAt",
  "digest",
] as const;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function assertControlTransitionApplyRequest(value: unknown): asserts value is ControlTransitionApplyRequest {
  const plain = toPlainRecord(value);
  if (!plain.ok) {
    throw new ControlAssessmentError("TRANSITION_INVALID_REQUEST", "Expected transition request");
  }
  const record = plain.value;
  const keys = Object.keys(record);
  const { proposalId, idempotencyKey } = record;
  if (keys.length !== 2 || !Object.hasOwn(record, "proposalId") || !Object.hasOwn(record, "idempotencyKey")
      || !isNonBlankText(proposalId) || !isNonBlankText(idempotencyKey)) {
    throw new ControlAssessmentError("TRANSITION_INVALID_REQUEST", "Only proposalId and idempotencyKey are accepted");
  }
}

export function assertControlReassessmentReceipt(record: ControlReassessmentReceipt): void {
  const plain = toPlainRecord(record);
  if (!plain.ok) {
    throw new ControlAssessmentError("TRANSITION_RECEIPT_INTEGRITY", "Invalid native reassessment receipt");
  }
  const r = plain.value;
  const keys = Object.keys(r);
  if (keys.length !== RECEIPT_KEYS.length || !RECEIPT_KEYS.every((k) => Object.hasOwn(r, k))) {
    throw new ControlAssessmentError("TRANSITION_RECEIPT_INTEGRITY", "Invalid native reassessment receipt");
  }
  const { digest, ...body } = r;
  const {
    schemaVersion,
    transitionId,
    caseId,
    jobId,
    fromPolicyVersion,
    policyVersion,
    priorAssessmentVersion,
    assessmentVersion,
    priorAssessmentDigest,
    assessmentDigest,
    planDigest,
    approvalId,
    approvalDigest,
    approver,
    recordedAt,
  } = r;
  if (schemaVersion !== "1.0.0"
      || !isNonBlankText(transitionId)
      || !isNonBlankText(caseId)
      || !isNonBlankText(jobId)
      || !Number.isInteger(fromPolicyVersion) || (fromPolicyVersion as number) < 0
      || !Number.isInteger(priorAssessmentVersion) || (priorAssessmentVersion as number) < 0
      || assessmentVersion !== (priorAssessmentVersion as number) + 1
      || policyVersion !== (fromPolicyVersion as number) + 1
      || !isDigest(priorAssessmentDigest)
      || !isDigest(assessmentDigest)
      || !isDigest(planDigest)
      || !isNonBlankText(approvalId)
      || !isDigest(approvalDigest)
      || !isPlainObject(approver)
      || Object.keys(approver).length !== 2
      || !isNonBlankText(approver.kind)
      || !isNonBlankText(approver.id)
      || !isCanonicalTimestamp(recordedAt)
      || !isDigest(digest)
      || controlDigest(body) !== digest) {
    throw new ControlAssessmentError("TRANSITION_RECEIPT_INTEGRITY", "Invalid native reassessment receipt");
  }
}
