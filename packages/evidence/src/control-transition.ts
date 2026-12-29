import { isCanonicalTimestamp, isDigest, isNonBlankText } from "@getsimpledirect/vinci-contracts";
import { controlDigest, ControlAssessmentError, type ControlActor } from "./control-assessment.ts";
import { arrayEvery, isPlainDataTree, ownField as own } from "./control-plain.ts";
import { canonicalBudget } from "./control-canonical-size.ts";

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
  // Decide on the caller's own object once it is proven inert, never on a copy. The
  // inertness check runs first: it is the only one safe on a revoked Proxy. It also
  // applies the snapshot's limits, its 1,000,000-byte size limit among them.
  if (!isPlainDataTree(value) || !isPlainObject(value)) {
    throw new ControlAssessmentError("TRANSITION_INVALID_REQUEST", "Expected transition request");
  }
  const record = value;
  const keys = Object.keys(record);
  // Read as own properties only: a missing field is absent, whatever a prototype defines.
  const proposalId = own(record, "proposalId"), idempotencyKey = own(record, "idempotencyKey");
  if (keys.length !== 2 || !Object.hasOwn(record, "proposalId") || !Object.hasOwn(record, "idempotencyKey")
      || !isNonBlankText(proposalId) || !isNonBlankText(idempotencyKey)) {
    throw new ControlAssessmentError("TRANSITION_INVALID_REQUEST", "Only proposalId and idempotencyKey are accepted");
  }
}

export function assertControlReassessmentReceipt(record: ControlReassessmentReceipt): void {
  if (!isPlainDataTree(record) || !isPlainObject(record)) {
    throw new ControlAssessmentError("TRANSITION_RECEIPT_INTEGRITY", "Invalid native reassessment receipt");
  }
  const r: Record<string, unknown> = record;
  const keys = Object.keys(r);
  if (keys.length !== RECEIPT_KEYS.length || !arrayEvery(RECEIPT_KEYS, (k) => Object.hasOwn(r, k))) {
    throw new ControlAssessmentError("TRANSITION_RECEIPT_INTEGRITY", "Invalid native reassessment receipt");
  }
  // Every receipt key is an own data property (checked just above); the approver's
  // fields are read as own properties only.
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
      || !isNonBlankText(own(approver, "kind"))
      || !isNonBlankText(own(approver, "id"))
      || !isCanonicalTimestamp(recordedAt)
      || !isDigest(digest)) {
    throw new ControlAssessmentError("TRANSITION_RECEIPT_INTEGRITY", "Invalid native reassessment receipt");
  }
  // Measured before building or hashing the canonical text. The walk's record limit
  // already bounds the body; this budget still refuses while a prototype defines toJSON.
  const refusal = canonicalBudget()(body);
  if (refusal !== undefined) throw new ControlAssessmentError("CONTROL_INPUT_TOO_LARGE", refusal, 413);
  if (controlDigest(body) !== digest) {
    throw new ControlAssessmentError("TRANSITION_RECEIPT_INTEGRITY", "Invalid native reassessment receipt");
  }
}
