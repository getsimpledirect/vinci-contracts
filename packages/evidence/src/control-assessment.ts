import { createHash } from "node:crypto";
import { isCanonicalTimestamp, isStrictlyAfter } from "@getsimpledirect/vinci-contracts";

// Additive native governance domain. Legacy evidence/verdict vocabularies are unchanged.
export const CONTROL_DISPOSITIONS = ["met", "partially_met", "not_met", "not_applicable", "unable_to_determine"] as const;
export type ControlDisposition = typeof CONTROL_DISPOSITIONS[number];
export type ControlActor = { kind: string; id: string };
export interface ControlRuleset { id: string; version: number; appliesTo: string[]; requiredChecks: string[] }
export interface ControlAuthorityPolicy {
  id: string; version: number; organizationId: string;
  reviewers: ControlActor[]; rulesets: ControlRuleset[];
}
export interface ControlInput {
  criterionId: string; ruleset: { id: string; version: number; digest: string };
  scope: { systemId: string; snapshotDigest: string; workflowKind: string; evidenceIds: string[] };
  checkEvidence: Record<string, string | null>;
  applicabilityReason?: string; reviewerApprovalId?: string;
}
export interface ControlAssessmentRequest {
  schemaVersion: "1.0.0"; requestId: string; expectedVersion: number; controls: ControlInput[];
}
export interface ControlEvidence {
  id: string; criterionIds: string[]; outcome: string; reliability: string;
  observation: { details?: unknown }; supersedesEvidenceId?: string;
}
export interface ControlApproval {
  id: string; organizationId: string; jobId: string; status: string;
  approver?: ControlActor; requestedAction: unknown; scope: unknown;
  resolution?: unknown; expiresAt: string; resolvedAt?: string; version: number;
}
export interface ControlReviewerDecision {
  approvalId: string; approvalVersion: number; decisionDigest: string; reviewer: ControlActor;
  authorityPolicy: { id: string; version: number; digest: string };
  bindingDigest: string;
}
export interface ControlResult {
  criterionId: string; ruleset: ControlInput["ruleset"]; scope: ControlInput["scope"];
  disposition: ControlDisposition; reason: string;
  checks: Array<{ checkId: string; evidenceId: string | null; outcome: "supports" | "contradicts" | "unknown" }>;
  measure: { met: number; known: number; required: number } | null;
  missingEvidence: string[];
  applicability: { kind: "applicable" | "outside_scope" | "unknown"; reason: string; reviewerDecision?: ControlReviewerDecision };
}
export interface ControlAssessment {
  schemaVersion: "1.0.0"; organizationId: string; jobId: string; version: number;
  priorDigest: string | null; request: ControlAssessmentRequest; requestDigest: string;
  policyDigest: string; inputDigest: string; evaluatedAt: string;
  results: ControlResult[]; digest: string;
}
export class ControlAssessmentError extends Error {
  constructor(readonly code: string, message: string, readonly statusCode = 400) { super(message); this.name = "ControlAssessmentError"; }
}
export function controlCanonical(value: unknown): string {
  return JSON.stringify(value, (_k, v) => v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
}
export function controlDigest(value: unknown): string { return createHash("sha256").update(controlCanonical(value)).digest("hex"); }
export function controlBindingDigest(control: ControlInput): string {
  return controlDigest({criterionId: control.criterionId, ruleset: control.ruleset, scope: control.scope,
    proposedDisposition: "not_applicable", reason: control.applicabilityReason});
}
const sameActor = (a: ControlActor, b: ControlActor) => a.kind === b.kind && a.id === b.id;
function fail(code: string, message: string, status = 400): never { throw new ControlAssessmentError(code, message, status); }
function resolveExpiryMillis(value: unknown): number {
  if (typeof value !== "string") return NaN;
  // Native approval resolution retains the RFC 3339 timestamp it received, including numeric offsets.
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(?:Z|[+-]\d{2}:\d{2})$/i.exec(value);
  if (!match?.[1]) return NaN;
  const millis = (match[2] ?? "").padEnd(3, "0").slice(0, 3);
  return isCanonicalTimestamp(`${match[1].toUpperCase()}.${millis}Z`) ? Date.parse(value) : NaN;
}
export function assertControlWriter(policy: ControlAuthorityPolicy, organizationId: string, actor: ControlActor): void {
  if (policy.organizationId !== organizationId || !policy.reviewers.some(a => sameActor(a, actor)))
    fail("CONTROL_REVIEWER_UNAUTHORIZED", "No effective control reviewer grant for this principal", 403);
}

// Pure deterministic domain evaluator; Acceptance supplies native evidence, approvals and trusted policy.
export function evaluateControls(input: {
  request: ControlAssessmentRequest; policy: ControlAuthorityPolicy; organizationId: string; jobId: string;
  snapshotDigest: string; criterionIds: string[]; evidence: ControlEvidence[]; approvals: ControlApproval[]; asOf: string;
}): { results: ControlResult[]; inputDigest: string } {
  const { request, policy, organizationId, jobId, evidence, approvals, asOf } = input;
  if (policy.organizationId !== organizationId) fail("CONTROL_POLICY_ORG_MISMATCH", "Policy belongs to another organization", 403);
  if (!isCanonicalTimestamp(asOf)) fail("CONTROL_APPROVAL_NOT_EFFECTIVE", "Expected a canonical assessment timestamp", 403);
  const ids = request.controls.map(c => c.criterionId);
  if (new Set(ids).size !== ids.length) fail("CONTROL_DUPLICATE_CRITERION", "Duplicate control criterion");
  const evidenceById = new Map(evidence.map(item => [item.id, item] as const));
  if (evidenceById.size !== evidence.length) fail("CONTROL_DUPLICATE_EVIDENCE_ID", "Duplicate native evidence identifier");
  const approvalsById = new Map(approvals.map(approval => [approval.id, approval] as const));
  if (approvalsById.size !== approvals.length) fail("CONTROL_DUPLICATE_APPROVAL_ID", "Duplicate native approval identifier");
  const usedEvidence = new Map<string, ControlEvidence>(), usedApprovals = new Map<string, ControlApproval>();
  const active = (id: string, criterionId: string): ControlEvidence | undefined => {
    const e = evidenceById.get(id);
    if (!e) return undefined;
    if (!e.criterionIds.includes(criterionId)) fail("CONTROL_EVIDENCE_BINDING", "Evidence criterion mismatch");
    if (evidence.some(candidate => candidate.supersedesEvidenceId === id)) fail("CONTROL_EVIDENCE_SUPERSEDED", "Evidence is superseded");
    usedEvidence.set(id, e); return e;
  };
  const results = request.controls.map<ControlResult>(c => {
    if (!input.criterionIds.includes(c.criterionId)) fail("CONTROL_CRITERION_MISMATCH", "Criterion is not in the native contract");
    if (c.scope.snapshotDigest !== input.snapshotDigest) fail("CONTROL_SNAPSHOT_MISMATCH", "Scope does not bind the native job snapshot");
    const rule = policy.rulesets.find(r => r.id === c.ruleset.id && r.version === c.ruleset.version);
    if (!rule || controlDigest(rule) !== c.ruleset.digest) fail("CONTROL_RULESET_MISMATCH", "Ruleset version/digest is not trusted");
    if (!rule.requiredChecks.length || new Set(rule.requiredChecks).size !== rule.requiredChecks.length) fail("CONTROL_RULESET_INVALID", "Invalid required check configuration");
    if (Object.keys(c.checkEvidence).some(k => !rule.requiredChecks.includes(k))) fail("CONTROL_UNSUPPORTED_CHECK", "Unknown check in control input");
    const scopeEvidence = c.scope.evidenceIds.map(id => active(id, c.criterionId));
    const scopeKnown = scopeEvidence.length > 0 && scopeEvidence.every(e => {
      const d = e?.observation.details as Record<string, unknown> | undefined;
      return e?.outcome === "supports" && ["strong", "authoritative"].includes(e.reliability)
        && d?.systemId === c.scope.systemId && d?.snapshotDigest === c.scope.snapshotDigest && d?.workflowKind === c.scope.workflowKind;
    });
    const base = {criterionId: c.criterionId, ruleset: c.ruleset, scope: c.scope};
    if (!scopeKnown) {
      if (c.reviewerApprovalId || c.applicabilityReason) fail("CONTROL_SCOPE_EVIDENCE_MISSING", "An exemption cannot be established from missing scope evidence");
      return {...base, disposition: "unable_to_determine", reason: "Required scope evidence is absent or inconclusive", checks: [], measure: null,
        missingEvidence: ["scope"], applicability: {kind: "unknown", reason: "Applicability cannot be determined"}};
    }
    if (!rule.appliesTo.includes(c.scope.workflowKind)) {
      const reason = c.applicabilityReason?.trim();
      if (!reason || !c.reviewerApprovalId) fail("CONTROL_REVIEW_REQUIRED", "Out-of-scope disposition requires a reason and native reviewer approval");
      const a = approvalsById.get(c.reviewerApprovalId);
      if (!a || a.status !== "GRANTED" || !a.approver || !isCanonicalTimestamp(a.resolvedAt)
        || isStrictlyAfter(a.resolvedAt, asOf) || !isStrictlyAfter(a.expiresAt, asOf))
        fail("CONTROL_APPROVAL_NOT_EFFECTIVE", "Reviewer approval is missing, pending, denied or expired", 403);
      assertControlWriter(policy, organizationId, a.approver);
      const action = a.requestedAction as Record<string, unknown>, scope = a.scope as Record<string, unknown>;
      const resolution = a.resolution as {scope?: {action?: string; environment?: string; expires_at?: string}} | undefined;
      const bindingDigest = controlBindingDigest(c);
      if (a.organizationId !== organizationId || a.jobId !== jobId
        || action?.action !== "control_not_applicable" || action.bindingDigest !== bindingDigest || scope?.bindingDigest !== bindingDigest
        || scope.environment !== "synthetic-control-assessment" || resolution?.scope?.action !== "control_not_applicable"
        || resolution.scope.environment !== "synthetic-control-assessment")
        fail("CONTROL_APPROVAL_BINDING_MISMATCH", "Reviewer decision does not bind criterion/rule/scope/reason", 403);
      const resolutionExpiry = resolveExpiryMillis(resolution.scope.expires_at);
      if (!Number.isFinite(resolutionExpiry) || resolutionExpiry <= Date.parse(asOf))
        fail("CONTROL_APPROVAL_NOT_EFFECTIVE", "Reviewer decision scope has missing, invalid or expired validity", 403);
      if (resolutionExpiry > Date.parse(a.expiresAt))
        fail("CONTROL_APPROVAL_BINDING_MISMATCH", "Reviewer decision scope exceeds the approval expiry", 403);
      usedApprovals.set(a.id, a);
      const reviewerDecision = {approvalId: a.id, approvalVersion: a.version, decisionDigest: controlDigest(a), reviewer: a.approver,
        authorityPolicy: {id: policy.id, version: policy.version, digest: controlDigest(policy)}, bindingDigest};
      return {...base, disposition: "not_applicable", reason, checks: [], measure: null, missingEvidence: [],
        applicability: {kind: "outside_scope", reason, reviewerDecision}};
    }
    if (c.reviewerApprovalId || c.applicabilityReason) fail("CONTROL_EXEMPTION_UNSUPPORTED", "Rule applies to this scope; exemption cannot be requested");
    const checkIds = Object.values(c.checkEvidence).filter(Boolean);
    if (new Set(checkIds).size !== checkIds.length) fail("CONTROL_DUPLICATE_EVIDENCE", "A check observation cannot satisfy multiple checks");
    const checks = rule.requiredChecks.map<ControlResult["checks"][number]>(checkId => {
      const evidenceId = c.checkEvidence[checkId] ?? null;
      const e = evidenceId ? active(evidenceId, c.criterionId) : undefined;
      const d = e?.observation.details as Record<string, unknown> | undefined;
      if (e && (d?.controlCheckId !== checkId || d?.systemId !== c.scope.systemId || d?.snapshotDigest !== c.scope.snapshotDigest || d?.rulesetDigest !== c.ruleset.digest))
        fail("CONTROL_CHECK_BINDING", "Check evidence does not bind rule/check/system/snapshot");
      const outcome = e && ["strong", "authoritative"].includes(e.reliability)
        && (e.outcome === "supports" || e.outcome === "contradicts") ? e.outcome : "unknown";
      return {checkId, evidenceId, outcome};
    });
    const missingEvidence = checks.filter(c => c.outcome === "unknown").map(c => c.checkId);
    if (missingEvidence.length) return {...base, disposition: "unable_to_determine", reason: "Required check evidence is absent or inconclusive", checks, measure: null,
      missingEvidence, applicability: {kind: "applicable", reason: "Rule applies to evaluated workflow"}};
    const met = checks.filter(c => c.outcome === "supports").length;
    const disposition = met === checks.length ? "met" : met === 0 ? "not_met" : "partially_met";
    return {...base, disposition, reason: `${met}/${checks.length} required checks supported by complete known observations`, checks,
      measure: {met, known: checks.length, required: checks.length}, missingEvidence: [],
      applicability: {kind: "applicable", reason: "Rule applies to evaluated workflow"}};
  });
  return {results, inputDigest: controlDigest({policy, request, evidence: [...usedEvidence.values()].sort((a,b)=>a.id.localeCompare(b.id)),
    approvals: [...usedApprovals.values()].sort((a,b)=>a.id.localeCompare(b.id))})};
}
export function assertControlAssessmentIntegrity(record: ControlAssessment): void {
  const {digest, ...body} = record;
  if (controlDigest(body) !== digest || controlDigest(record.request) !== record.requestDigest) fail("CONTROL_ASSESSMENT_INTEGRITY", "Assessment digest mismatch");
  if (record.results.length !== record.request.controls.length || record.results.some((r,i)=>{ const requested = record.request.controls[i]; return !requested || r.criterionId !== requested.criterionId; }))
    fail("CONTROL_ASSESSMENT_INTEGRITY", "Assessment result/request binding mismatch");
  for (const r of record.results) {
    if (["met", "partially_met", "not_met"].includes(r.disposition)) {
      const met = r.checks.filter(c=>c.outcome === "supports").length;
      const known = r.checks.filter(c=>c.outcome !== "unknown").length;
      const expected = met === r.checks.length ? "met" : met === 0 ? "not_met" : "partially_met";
      if (!r.checks.length || known !== r.checks.length || r.missingEvidence.length || r.disposition !== expected
        || r.measure?.met !== met || r.measure.known !== known || r.measure.required !== r.checks.length)
        fail("CONTROL_ASSESSMENT_INTEGRITY", "Known-evidence disposition/measure mismatch");
    } else if (r.measure !== null || (r.disposition === "unable_to_determine" && !r.missingEvidence.length)
      || (r.disposition === "not_applicable" && (!r.applicability.reviewerDecision || r.applicability.kind !== "outside_scope" || r.missingEvidence.length)))
      fail("CONTROL_ASSESSMENT_INTEGRITY", "Unknown/non-applicable result invariant failed");
  }
}

// Closed additive schemas. These canonical records are not inserted into legacy verdict v1 fields.
const str = {type: "string", minLength: 1}, hash = {type: "string", pattern: "^[a-f0-9]{64}$"};
const arr = (items: unknown) => ({type: "array", items, uniqueItems: true});
const obj = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({type: "object", additionalProperties: false, properties, required});
const actor = obj({kind: str, id: str});
const ruleRef = obj({id: str, version: {type: "integer", minimum: 1}, digest: hash});
const scope = obj({systemId: str, snapshotDigest: hash, workflowKind: str, evidenceIds: arr(str)});
const control = obj({criterionId: str, ruleset: ruleRef, scope,
  checkEvidence: {type: "object", additionalProperties: {anyOf: [str, {type: "null"}]}}, applicabilityReason: str, reviewerApprovalId: str},
  ["criterionId", "ruleset", "scope", "checkEvidence"]);
export const controlAssessmentRequestSchema = {$id: "https://vinci.local/schema/control-assessment-request/1.0.0", ...obj({
  schemaVersion: {const: "1.0.0"}, requestId: str, expectedVersion: {type: "integer", minimum: 0}, controls: {type: "array", minItems: 1, items: control}
})};
const decision = obj({approvalId: str, approvalVersion: {type: "integer", minimum: 1}, decisionDigest: hash, reviewer: actor,
  authorityPolicy: ruleRef, bindingDigest: hash});
const commonResult = {criterionId: str, ruleset: ruleRef, scope, reason: str,
  checks: arr(obj({checkId: str, evidenceId: {anyOf: [str, {type: "null"}]}, outcome: {enum: ["supports", "contradicts", "unknown"]}})),
  missingEvidence: arr(str)};
const resultVariants = CONTROL_DISPOSITIONS.map(disposition => obj({...commonResult, disposition: {const: disposition},
  measure: ["met", "partially_met", "not_met"].includes(disposition)
    ? obj({met: {type: "integer", minimum: 0}, known: {type: "integer", minimum: 1}, required: {type: "integer", minimum: 1}}) : {type: "null"},
  applicability: disposition === "not_applicable" ? obj({kind: {const: "outside_scope"}, reason: str, reviewerDecision: decision})
    : obj({kind: {enum: disposition === "unable_to_determine" ? ["applicable", "unknown"] : ["applicable"]}, reason: str})
}));
export const controlAssessmentSchema = {$id: "https://vinci.local/schema/control-assessment/1.0.0", ...obj({
  schemaVersion: {const: "1.0.0"}, organizationId: str, jobId: str, version: {type: "integer", minimum: 1},
  priorDigest: {anyOf: [hash, {type: "null"}]}, request: controlAssessmentRequestSchema,
  requestDigest: hash, policyDigest: hash, inputDigest: hash, evaluatedAt: {type: "string", format: "date-time"},
  results: {type: "array", minItems: 1, items: {oneOf: resultVariants}}, digest: hash
})};
