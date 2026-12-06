import { createHash } from "node:crypto";
import { isCanonicalTimestamp, isDigest, isNonBlankText, isStrictlyAfter } from "@getsimpledirect/vinci-contracts";
import { isPlainDataTree } from "./control-plain.ts";
import { canonicalBudget } from "./control-canonical-size.ts";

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
  return controlDigest(bindingBody(control));
}
function bindingBody(control: ControlInput): Record<string, unknown> {
  return {criterionId: control.criterionId, ruleset: control.ruleset, scope: control.scope,
    proposedDisposition: "not_applicable", reason: control.applicabilityReason};
}
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;
const isActor = (value: unknown): value is ControlActor =>
  isPlainObject(value) && isNonBlankText(value.kind) && isNonBlankText(value.id);
function fail(code: string, message: string, status = 400): never { throw new ControlAssessmentError(code, message, status); }
// Proves the caller's own object is inert data and returns that same object, never a
// serialized copy, so the guard decides on what the caller keeps and uses. The
// inertness check runs first: it is the only one safe on a revoked Proxy.
function ownDataOrFail(value: unknown, code: string, message: string, status = 400): Record<string, unknown> {
  if (!isPlainDataTree(value) || !isPlainObject(value)) fail(code, message, status);
  return value;
}
// A digest for one guard call: refuses before building or hashing any canonical text
// once the call's total canonical size would pass the limit, so shared or repeated
// data cannot make the hashing grow past it. Digests within the limit are unchanged.
function boundedDigest(): (value: unknown) => string {
  const budget = canonicalBudget();
  return (value) => {
    const refusal = budget(value);
    if (refusal !== undefined) fail("CONTROL_INPUT_TOO_LARGE", refusal, 413);
    return controlDigest(value);
  };
}
// A deep, frozen copy of data the walk has proven inert, so a result never aliases
// the caller's input. A child shared in the input stays shared in the copy, so
// copying is linear in distinct objects and keys.
function frozenCopy<T>(value: T, copies: Map<object, unknown>): T {
  if (value === null || typeof value !== "object") return value;
  const known = copies.get(value);
  if (known !== undefined) return known as T;
  const copy: unknown = Object.freeze(Array.isArray(value)
    ? value.map((item: unknown) => frozenCopy(item, copies))
    : Object.fromEntries(Object.keys(value).map(key => [key, frozenCopy((value as Record<string, unknown>)[key], copies)])));
  copies.set(value, copy);
  return copy as T;
}
function resolveExpiryMillis(value: unknown): number {
  if (typeof value !== "string") return NaN;
  // Native approval resolution retains the RFC 3339 timestamp it received, including numeric offsets.
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(?:Z|[+-]\d{2}:\d{2})$/i.exec(value);
  if (!match?.[1]) return NaN;
  const millis = (match[2] ?? "").padEnd(3, "0").slice(0, 3);
  return isCanonicalTimestamp(`${match[1].toUpperCase()}.${millis}Z`) ? Date.parse(value) : NaN;
}
export function assertControlWriter(policy: ControlAuthorityPolicy, organizationId: string, actor: ControlActor): void {
  const plainPolicy = ownDataOrFail(policy, "CONTROL_REVIEWER_UNAUTHORIZED", "No effective control reviewer grant for this principal", 403);
  const plainActor = ownDataOrFail(actor, "CONTROL_REVIEWER_UNAUTHORIZED", "No effective control reviewer grant for this principal", 403);
  decideWriter(plainPolicy, organizationId, plainActor);
}
// The writer decision alone, for data its caller has already proven inert with the
// walk: the same checks, code and message as assertControlWriter, without walking
// the policy again. evaluateControls uses it once per out-of-scope control, so the
// policy is walked once per evaluation rather than once per control.
function decideWriter(policy: unknown, organizationId: unknown, actor: unknown): void {
  if (!isPlainObject(policy) || !isActor(actor))
    fail("CONTROL_REVIEWER_UNAUTHORIZED", "No effective control reviewer grant for this principal", 403);
  const { kind, id } = actor;
  if (!isNonBlankText(organizationId) || policy.organizationId !== organizationId || !Array.isArray(policy.reviewers)
    || !policy.reviewers.some((entry: unknown) => isActor(entry) && entry.kind === kind && entry.id === id))
    fail("CONTROL_REVIEWER_UNAUTHORIZED", "No effective control reviewer grant for this principal", 403);
}

// Pure deterministic domain evaluator; Acceptance supplies native evidence, approvals and trusted policy.
export function evaluateControls(input: {
  request: ControlAssessmentRequest; policy: ControlAuthorityPolicy; organizationId: string; jobId: string;
  snapshotDigest: string; criterionIds: string[]; evidence: ControlEvidence[]; approvals: ControlApproval[]; asOf: string;
}): { results: ControlResult[]; inputDigest: string } {
  const root = ownDataOrFail(input, "CONTROL_INVALID_INPUT", "Invalid control assessment input");
  const hash = boundedDigest();
  const copies = new Map<object, unknown>();
  const { organizationId, jobId, snapshotDigest, asOf } = root;
  if (!isPlainObject(root.policy) || !isNonBlankText(organizationId) || !isNonBlankText(jobId) || !isNonBlankText(snapshotDigest))
    fail("CONTROL_INVALID_INPUT", "Invalid control assessment input");
  const policy = root.policy as unknown as ControlAuthorityPolicy;
  if (policy.organizationId !== organizationId) fail("CONTROL_POLICY_ORG_MISMATCH", "Policy belongs to another organization", 403);
  if (!isCanonicalTimestamp(asOf)) fail("CONTROL_APPROVAL_NOT_EFFECTIVE", "Expected a canonical assessment timestamp", 403);
  if (!isNonBlankText(policy.id) || !Number.isInteger(policy.version) || policy.version < 1
    || !isPlainObject(root.request) || !Array.isArray(root.request.controls) || !root.request.controls.length
    || !Array.isArray(policy.rulesets) || !Array.isArray(policy.reviewers)
    || !Array.isArray(root.criterionIds) || !root.criterionIds.every(isNonBlankText)
    || !Array.isArray(root.evidence) || !Array.isArray(root.approvals))
    fail("CONTROL_INVALID_INPUT", "Invalid control assessment input");
  const request = root.request as unknown as ControlAssessmentRequest;
  const criterionIds = root.criterionIds as string[];
  const evidence = root.evidence as unknown as ControlEvidence[];
  const approvals = root.approvals as unknown as ControlApproval[];
  for (const r of policy.rulesets as unknown[]) {
    if (!isPlainObject(r) || !isNonBlankText(r.id) || !Number.isInteger(r.version) || (r.version as number) < 1
      || !Array.isArray(r.appliesTo) || !r.appliesTo.every(isNonBlankText)
      || !Array.isArray(r.requiredChecks) || !r.requiredChecks.every(isNonBlankText))
      fail("CONTROL_INVALID_INPUT", "Invalid control ruleset entry");
  }
  for (const c of request.controls as unknown[]) {
    if (!isPlainObject(c) || !isNonBlankText(c.criterionId)
      || !isPlainObject(c.ruleset) || !isNonBlankText(c.ruleset.id)
      || !Number.isInteger(c.ruleset.version) || (c.ruleset.version as number) < 1 || !isNonBlankText(c.ruleset.digest)
      || !isPlainObject(c.scope) || !isNonBlankText(c.scope.systemId)
      || !isNonBlankText(c.scope.snapshotDigest) || !isNonBlankText(c.scope.workflowKind)
      || !Array.isArray(c.scope.evidenceIds) || !c.scope.evidenceIds.every(isNonBlankText)
      || new Set(c.scope.evidenceIds).size !== c.scope.evidenceIds.length
      || !isPlainObject(c.checkEvidence)
      || !Object.values(c.checkEvidence).every(v => v === null || isNonBlankText(v))
      || (c.applicabilityReason !== undefined && !isNonEmptyString(c.applicabilityReason))
      || (c.reviewerApprovalId !== undefined && !isNonBlankText(c.reviewerApprovalId)))
      fail("CONTROL_INVALID_INPUT", "Invalid control input entry");
  }
  for (const item of evidence as unknown[]) {
    if (!isPlainObject(item) || !isNonBlankText(item.id)
      || !Array.isArray(item.criterionIds) || !item.criterionIds.every(isNonBlankText)
      || typeof item.outcome !== "string" || typeof item.reliability !== "string"
      || !isPlainObject(item.observation)
      || (item.supersedesEvidenceId !== undefined && !isNonBlankText(item.supersedesEvidenceId)))
      fail("CONTROL_INVALID_INPUT", "Invalid control evidence entry");
  }
  for (const approval of approvals as unknown[]) {
    if (!isPlainObject(approval) || !isNonBlankText(approval.id))
      fail("CONTROL_INVALID_INPUT", "Invalid control approval entry");
  }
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
    if (!criterionIds.includes(c.criterionId)) fail("CONTROL_CRITERION_MISMATCH", "Criterion is not in the native contract");
    if (c.scope.snapshotDigest !== snapshotDigest) fail("CONTROL_SNAPSHOT_MISMATCH", "Scope does not bind the native job snapshot");
    const rule = policy.rulesets.find(r => r.id === c.ruleset.id && r.version === c.ruleset.version);
    if (!rule || hash(rule) !== c.ruleset.digest) fail("CONTROL_RULESET_MISMATCH", "Ruleset version/digest is not trusted");
    if (!rule.requiredChecks.length || new Set(rule.requiredChecks).size !== rule.requiredChecks.length) fail("CONTROL_RULESET_INVALID", "Invalid required check configuration");
    if (Object.keys(c.checkEvidence).some(k => !rule.requiredChecks.includes(k))) fail("CONTROL_UNSUPPORTED_CHECK", "Unknown check in control input");
    const scopeEvidence = c.scope.evidenceIds.map(id => active(id, c.criterionId));
    const scopeKnown = scopeEvidence.length > 0 && scopeEvidence.every(e => {
      const d = e && isPlainObject(e.observation.details) ? e.observation.details : undefined;
      return e?.outcome === "supports" && ["strong", "authoritative"].includes(e.reliability)
        && d?.systemId === c.scope.systemId && d?.snapshotDigest === c.scope.snapshotDigest && d?.workflowKind === c.scope.workflowKind;
    });
    const base = {criterionId: c.criterionId, ruleset: frozenCopy(c.ruleset, copies), scope: frozenCopy(c.scope, copies)};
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
      // The policy and the approval are both inside the input the root walk proved.
      decideWriter(policy, organizationId, a.approver);
      const action = isPlainObject(a.requestedAction) ? a.requestedAction : undefined;
      const scope = isPlainObject(a.scope) ? a.scope : undefined;
      const resolution = isPlainObject(a.resolution) ? a.resolution : undefined;
      const resolutionScope = resolution && isPlainObject(resolution.scope) ? resolution.scope : undefined;
      const bindingDigest = hash(bindingBody(c));
      if (!Number.isInteger(a.version) || a.version < 1
        || a.organizationId !== organizationId || a.jobId !== jobId
        || action?.action !== "control_not_applicable" || action.bindingDigest !== bindingDigest || scope?.bindingDigest !== bindingDigest
        || scope.environment !== "synthetic-control-assessment" || resolutionScope?.action !== "control_not_applicable"
        || resolutionScope.environment !== "synthetic-control-assessment")
        fail("CONTROL_APPROVAL_BINDING_MISMATCH", "Reviewer decision does not bind criterion/rule/scope/reason", 403);
      const resolutionExpiry = resolveExpiryMillis(resolutionScope.expires_at);
      if (!Number.isFinite(resolutionExpiry) || resolutionExpiry <= Date.parse(asOf))
        fail("CONTROL_APPROVAL_NOT_EFFECTIVE", "Reviewer decision scope has missing, invalid or expired validity", 403);
      if (resolutionExpiry > Date.parse(a.expiresAt))
        fail("CONTROL_APPROVAL_BINDING_MISMATCH", "Reviewer decision scope exceeds the approval expiry", 403);
      usedApprovals.set(a.id, a);
      const reviewerDecision = {approvalId: a.id, approvalVersion: a.version, decisionDigest: hash(a), reviewer: frozenCopy(a.approver, copies),
        authorityPolicy: {id: policy.id, version: policy.version, digest: hash(policy)}, bindingDigest};
      return {...base, disposition: "not_applicable", reason, checks: [], measure: null, missingEvidence: [],
        applicability: {kind: "outside_scope", reason, reviewerDecision}};
    }
    if (c.reviewerApprovalId || c.applicabilityReason) fail("CONTROL_EXEMPTION_UNSUPPORTED", "Rule applies to this scope; exemption cannot be requested");
    const checkIds = Object.values(c.checkEvidence).filter(Boolean);
    if (new Set(checkIds).size !== checkIds.length) fail("CONTROL_DUPLICATE_EVIDENCE", "A check observation cannot satisfy multiple checks");
    const checks = rule.requiredChecks.map<ControlResult["checks"][number]>(checkId => {
      const evidenceId = Object.hasOwn(c.checkEvidence, checkId) ? (c.checkEvidence[checkId] ?? null) : null;
      const e = evidenceId ? active(evidenceId, c.criterionId) : undefined;
      const d = e && isPlainObject(e.observation.details) ? e.observation.details : undefined;
      if (e && (!d || d.controlCheckId !== checkId || d.systemId !== c.scope.systemId || d.snapshotDigest !== c.scope.snapshotDigest || d.rulesetDigest !== c.ruleset.digest))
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
  return {results, inputDigest: hash({policy, request, evidence: [...usedEvidence.values()].sort((a,b)=>a.id.localeCompare(b.id)),
    approvals: [...usedApprovals.values()].sort((a,b)=>a.id.localeCompare(b.id))})};
}
function isValidReviewerDecision(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  return isNonBlankText(value.approvalId)
    && Number.isInteger(value.approvalVersion) && (value.approvalVersion as number) >= 1
    && isDigest(value.decisionDigest)
    && isActor(value.reviewer)
    && isPlainObject(value.authorityPolicy)
    && isNonBlankText(value.authorityPolicy.id)
    && Number.isInteger(value.authorityPolicy.version) && (value.authorityPolicy.version as number) >= 1
    && isDigest(value.authorityPolicy.digest)
    && isDigest(value.bindingDigest);
}
export function assertControlAssessmentIntegrity(record: ControlAssessment): void {
  const plain = ownDataOrFail(record, "CONTROL_ASSESSMENT_INTEGRITY", "Invalid control assessment record");
  const {digest, ...body} = plain;
  const hash = boundedDigest();
  if (plain.schemaVersion !== "1.0.0" || !isNonBlankText(plain.organizationId) || !isNonBlankText(plain.jobId)
    || !Number.isInteger(plain.version) || (plain.version as number) < 1
    || (plain.priorDigest !== null && !isDigest(plain.priorDigest))
    || !isDigest(digest) || !isDigest(plain.requestDigest) || !isDigest(plain.policyDigest) || !isDigest(plain.inputDigest)
    || !isCanonicalTimestamp(plain.evaluatedAt)
    || !isPlainObject(plain.request) || !Array.isArray(plain.request.controls) || !plain.request.controls.length
    || !Array.isArray(plain.results))
    fail("CONTROL_ASSESSMENT_INTEGRITY", "Invalid control assessment record");
  if (hash(body) !== digest || hash(plain.request) !== plain.requestDigest) fail("CONTROL_ASSESSMENT_INTEGRITY", "Assessment digest mismatch");
  const controls = plain.request.controls;
  if (plain.results.length !== controls.length || plain.results.some((r,i)=>{ const requested = controls[i]; return !isPlainObject(r) || !isPlainObject(requested) || r.criterionId !== requested.criterionId; }))
    fail("CONTROL_ASSESSMENT_INTEGRITY", "Assessment result/request binding mismatch");
  for (const r of plain.results as unknown as ControlResult[]) {
    if (!isPlainObject(r) || typeof r.disposition !== "string"
      || !(CONTROL_DISPOSITIONS as readonly string[]).includes(r.disposition)
      || !Array.isArray(r.checks) || !Array.isArray(r.missingEvidence)
      || !r.missingEvidence.every(isNonBlankText)
      || !isPlainObject(r.applicability) || !isNonBlankText(r.applicability.reason))
      fail("CONTROL_ASSESSMENT_INTEGRITY", "Invalid control assessment result entry");
    if (["met", "partially_met", "not_met"].includes(r.disposition)) {
      if (r.applicability.kind !== "applicable" || r.applicability.reviewerDecision !== undefined
        || !r.checks.every(c => isPlainObject(c) && typeof c.outcome === "string") || !isPlainObject(r.measure))
        fail("CONTROL_ASSESSMENT_INTEGRITY", "Known-evidence disposition/measure mismatch");
      const met = r.checks.filter(c=>c.outcome === "supports").length;
      const known = r.checks.filter(c=>c.outcome !== "unknown").length;
      const expected = met === r.checks.length ? "met" : met === 0 ? "not_met" : "partially_met";
      if (!r.checks.length || known !== r.checks.length || r.missingEvidence.length || r.disposition !== expected
        || r.measure.met !== met || r.measure.known !== known || r.measure.required !== r.checks.length)
        fail("CONTROL_ASSESSMENT_INTEGRITY", "Known-evidence disposition/measure mismatch");
    } else if (r.measure !== null
      || (r.disposition === "unable_to_determine" && (!r.missingEvidence.length
        || (r.applicability.kind !== "applicable" && r.applicability.kind !== "unknown")
        || r.applicability.reviewerDecision !== undefined))
      || (r.disposition === "not_applicable" && (!isValidReviewerDecision(r.applicability.reviewerDecision)
        || r.applicability.kind !== "outside_scope" || r.checks.length !== 0 || r.missingEvidence.length)))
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
