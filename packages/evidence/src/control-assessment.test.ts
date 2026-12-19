import { describe, expect, it } from "vitest";
import { assertSchemaMetaComplete } from "@getsimpledirect/vinci-contracts";
import {
  assertControlAssessmentIntegrity,
  assertControlWriter,
  CONTROL_ASSESSMENT_REQUEST_SCHEMA_META,
  CONTROL_ASSESSMENT_SCHEMA_META,
  ControlAssessmentError,
  controlBindingDigest,
  controlCanonical,
  controlDigest,
  evaluateControls,
  type ControlActor,
  type ControlApproval,
  type ControlAssessment,
  type ControlEvidence,
  type ControlInput,
  type ControlRuleset,
} from "./index.ts";
import { isPlainDataTree, MAX_DEPTH, MAX_ENTRIES, MAX_RECORD_BYTES, MAX_VALUES } from "./control-plain.ts";
import { Buffer } from "node:buffer";
import { types } from "node:util";
import { constants, runInThisContext } from "node:vm";
import { canonicalBudget, canonicalByteLength, escapedStringBytes, MAX_CANONICAL_BYTES } from "./control-canonical-size.ts";

const asOf = "2026-12-03T12:00:00.000Z";
const resolvedAt = "2026-12-03T11:00:00.000Z";
const expiresAt = "2026-12-03T13:00:00.000Z";
const shorterExpiry = "2026-12-03T12:30:00.000Z";
const approvalAction = "control_not_applicable";
const approvalEnvironment = "synthetic-control-assessment";

// The synthetic replay has five outcomes, one scope observation per control,
// and two required checks per applicable control. The tests use that layout with local IDs.
function fixture() {
  const organizationId = "org-synthetic";
  const jobId = "job-synthetic";
  const systemId = "system-synthetic";
  const snapshotDigest = "a".repeat(64);
  const reviewer = { kind: "user", id: "reviewer-synthetic" };
  const rule: ControlRuleset = { id: "rule-synthetic", version: 1, appliesTo: ["primary-workflow"], requiredChecks: ["primary", "secondary"] };
  const ruleset = { id: rule.id, version: rule.version, digest: controlDigest(rule) };
  const evidence: ControlEvidence[] = [];

  function control(criterionId: string, outcomes: readonly [string | null, string | null], workflowKind = "primary-workflow"): ControlInput {
    const scopeEvidenceId = `${criterionId}-scope`;
    evidence.push({ id: scopeEvidenceId, criterionIds: [criterionId], outcome: "supports", reliability: "strong",
      observation: { details: { systemId, snapshotDigest, workflowKind } } });
    const checkEvidence: ControlInput["checkEvidence"] = {};
    if (workflowKind === "primary-workflow") {
      for (const [i, checkId] of rule.requiredChecks.entries()) {
        const outcome = outcomes[i];
        const id = `${criterionId}-${checkId}`;
        checkEvidence[checkId] = outcome ? id : null;
        if (outcome) evidence.push({ id, criterionIds: [criterionId], outcome, reliability: "strong",
          observation: { details: { controlCheckId: checkId, systemId, snapshotDigest, rulesetDigest: ruleset.digest } } });
      }
    }
    return { criterionId, ruleset: { ...ruleset }, scope: { systemId, snapshotDigest, workflowKind, evidenceIds: [scopeEvidenceId] }, checkEvidence };
  }

  const controls = {
    met: control("met", ["supports", "supports"]),
    partial: control("partial", ["supports", "contradicts"]),
    failed: control("failed", ["contradicts", "contradicts"]),
    outside: control("outside", [null, null], "adjacent-workflow"),
    uncertain: control("uncertain", ["supports", null]),
  };
  controls.outside.applicabilityReason = " Outside the configured workflow. ";
  controls.outside.reviewerApprovalId = "approval-synthetic";
  const bindingDigest = controlBindingDigest(controls.outside);
  const requestedAction = { action: approvalAction, bindingDigest };
  const requestedScope = { environment: approvalEnvironment, bindingDigest };
  const resolutionScope: { action: string; environment: string; expires_at?: string } =
    { action: approvalAction, environment: approvalEnvironment, expires_at: shorterExpiry };
  const approval: ControlApproval = { id: "approval-synthetic", organizationId, jobId, status: "GRANTED", approver: { ...reviewer },
    requestedAction, scope: requestedScope, resolution: { scope: resolutionScope }, expiresAt, resolvedAt, version: 2 };
  const input: Parameters<typeof evaluateControls>[0] = {
    organizationId, jobId, snapshotDigest, asOf,
    request: { schemaVersion: "1.0.0", requestId: "request-synthetic", expectedVersion: 0, controls: Object.values(controls) },
    policy: { id: "policy-synthetic", version: 1, organizationId, reviewers: [reviewer], rulesets: [rule] },
    criterionIds: Object.keys(controls), evidence, approvals: [approval],
  };

  function observation(id: string) {
    const item = evidence.find(candidate => candidate.id === id);
    if (!item) throw new Error(`Missing test observation ${id}`);
    return item;
  }

  function setRequiredChecks(checks: string[]) {
    rule.requiredChecks = checks;
    for (const item of input.request.controls) item.ruleset.digest = controlDigest(rule);
  }

  return { controls, input, approval, requestedAction, requestedScope, resolutionScope, observation, setRequiredChecks };
}

// Narrows a fixture value without a non-null assertion; a missing value is a broken fixture.
function defined<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`fixture: missing ${what}`);
  return value;
}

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

function assess(input = fixture().input): ControlAssessment {
  const { results, inputDigest } = evaluateControls(input);
  const body: Omit<ControlAssessment, "digest"> = {
    schemaVersion: "1.0.0", organizationId: input.organizationId, jobId: input.jobId, version: 1, priorDigest: null,
    request: input.request, requestDigest: controlDigest(input.request), policyDigest: controlDigest(input.policy),
    inputDigest, evaluatedAt: input.asOf, results,
  };
  return { ...body, digest: controlDigest(body) };
}

function reseal({ digest: _digest, ...body }: ControlAssessment): ControlAssessment {
  return { ...body, digest: controlDigest(body) };
}

describe("native control assessment", () => {
  it("preserves the synthetic replay's known, exempt and uncertain dispositions", () => {
    const { results } = assess();
    expect(results.map(result => [result.disposition, result.measure, result.missingEvidence])).toEqual([
      ["met", { met: 2, known: 2, required: 2 }, []],
      ["partially_met", { met: 1, known: 2, required: 2 }, []],
      ["not_met", { met: 0, known: 2, required: 2 }, []],
      ["not_applicable", null, []],
      ["unable_to_determine", null, ["secondary"]],
    ]);
    expect(results[3]).toMatchObject({ reason: "Outside the configured workflow.", applicability: {
      kind: "outside_scope", reason: "Outside the configured workflow.", reviewerDecision: { approvalId: "approval-synthetic" },
    } });
  });

  it("preserves uncertainty when scope evidence is absent without an exemption", () => {
    const s = fixture();
    s.controls.uncertain.scope.evidenceIds = [];
    expect(evaluateControls(s.input).results[4]).toMatchObject({ disposition: "unable_to_determine", measure: null,
      missingEvidence: ["scope"], applicability: { kind: "unknown" } });
  });

  it("preserves uncertainty when scope evidence contradicts the claimed scope", () => {
    const s = fixture();
    expect(evaluateControls(s.input).results[0]?.disposition).toBe("met");
    s.observation("met-scope").outcome = "contradicts";
    expect(evaluateControls(s.input).results[0]).toMatchObject({ disposition: "unable_to_determine", measure: null,
      missingEvidence: ["scope"], applicability: { kind: "unknown" } });
  });

  it("preserves uncertainty when scope evidence is for another workflow", () => {
    const s = fixture();
    expect(evaluateControls(s.input).results[0]?.disposition).toBe("met");
    const { systemId, snapshotDigest } = s.controls.met.scope;
    s.observation("met-scope").observation.details = { systemId, snapshotDigest, workflowKind: "adjacent-workflow" };
    expect(evaluateControls(s.input).results[0]).toMatchObject({ disposition: "unable_to_determine", measure: null,
      missingEvidence: ["scope"], applicability: { kind: "unknown" } });
  });

  it("refuses check evidence for another ruleset digest", () => {
    const s = fixture();
    expect(evaluateControls(s.input).results[0]?.disposition).toBe("met");
    const { systemId, snapshotDigest } = s.controls.met.scope;
    s.observation("met-primary").observation.details = {
      controlCheckId: "primary", systemId, snapshotDigest, rulesetDigest: "b".repeat(64),
    };
    expectRefusal(() => evaluateControls(s.input), "CONTROL_CHECK_BINDING");
  });

  it("keeps weak check evidence unknown even when it supports the control", () => {
    const s = fixture();
    expect(evaluateControls(s.input).results[0]?.disposition).toBe("met");
    s.observation("met-primary").reliability = "weak";
    const result = evaluateControls(s.input).results[0];
    expect(result).toMatchObject({ disposition: "unable_to_determine", measure: null,
      missingEvidence: ["primary"], applicability: { kind: "applicable" } });
    expect(result?.checks[0]).toMatchObject({ checkId: "primary", evidenceId: "met-primary", outcome: "unknown" });
  });

  it("accepts an equivalent scoped expiry with an offset or without milliseconds", () => {
    for (const expiry of ["2026-12-03T13:30:00+01:00", "2026-12-03T12:30:00Z", expiresAt]) {
      const s = fixture();
      s.resolutionScope.expires_at = expiry;
      expect(evaluateControls(s.input).results[3]?.disposition).toBe("not_applicable");
    }
  });

  it("rejects malformed assessment time before evaluating controls", () => {
    const s = fixture();
    s.input.request.controls = [s.controls.met];
    expect(evaluateControls(s.input).results[0]?.disposition).toBe("met");
    s.input.asOf = "2026-12-03";
    expectRefusal(() => evaluateControls(s.input), "CONTROL_APPROVAL_NOT_EFFECTIVE");
  });

  type Refusal = [string, string, (s: ReturnType<typeof fixture>) => void];
  const refusals: Refusal[] = [
    ["policy organization", "CONTROL_POLICY_ORG_MISMATCH", s => { s.input.policy.organizationId = "org-other"; }],
    ["duplicate criterion", "CONTROL_DUPLICATE_CRITERION", s => { s.input.request.controls.push(s.controls.met); }],
    ["criterion outside the native contract", "CONTROL_CRITERION_MISMATCH", s => { s.input.criterionIds = ["partial", "failed", "outside", "uncertain"]; }],
    ["snapshot mismatch", "CONTROL_SNAPSHOT_MISMATCH", s => { s.controls.met.scope.snapshotDigest = "b".repeat(64); }],
    ["unknown ruleset version", "CONTROL_RULESET_MISMATCH", s => { s.controls.met.ruleset.version++; }],
    ["ruleset digest mismatch", "CONTROL_RULESET_MISMATCH", s => { s.controls.met.ruleset.digest = "b".repeat(64); }],
    ["empty required checks", "CONTROL_RULESET_INVALID", s => { s.setRequiredChecks([]); }],
    ["duplicate required checks", "CONTROL_RULESET_INVALID", s => { s.setRequiredChecks(["primary", "primary"]); }],
    ["unknown check key", "CONTROL_UNSUPPORTED_CHECK", s => { s.controls.met.checkEvidence.extra = null; }],
    ["evidence criterion mismatch", "CONTROL_EVIDENCE_BINDING", s => { s.observation("met-scope").criterionIds = ["partial"]; }],
    ["superseded evidence", "CONTROL_EVIDENCE_SUPERSEDED", s => { s.observation("partial-scope").supersedesEvidenceId = "met-scope"; }],
    ["duplicate evidence ID", "CONTROL_DUPLICATE_EVIDENCE_ID", s => { s.input.evidence.push({ ...s.observation("met-scope") }); }],
    ["duplicate approval ID", "CONTROL_DUPLICATE_APPROVAL_ID", s => { s.input.approvals.push({ ...s.approval }); }],
    ["missing scope for an exemption", "CONTROL_SCOPE_EVIDENCE_MISSING", s => { s.controls.outside.scope.evidenceIds = []; }],
    ["missing reviewer approval reference", "CONTROL_REVIEW_REQUIRED", s => { delete s.controls.outside.reviewerApprovalId; }],
    ["blank exemption reason", "CONTROL_REVIEW_REQUIRED", s => { s.controls.outside.applicabilityReason = "  "; }],
    ["missing approval record", "CONTROL_APPROVAL_NOT_EFFECTIVE", s => { s.input.approvals = []; }],
    ["pending approval", "CONTROL_APPROVAL_NOT_EFFECTIVE", s => { s.approval.status = "PENDING"; }],
    ["denied approval", "CONTROL_APPROVAL_NOT_EFFECTIVE", s => { s.approval.status = "DENIED"; }],
    ["missing approver", "CONTROL_APPROVAL_NOT_EFFECTIVE", s => { delete s.approval.approver; }],
    ["missing decision time", "CONTROL_APPROVAL_NOT_EFFECTIVE", s => { delete s.approval.resolvedAt; }],
    ["invalid decision time", "CONTROL_APPROVAL_NOT_EFFECTIVE", s => { s.approval.resolvedAt = "unknown"; }],
    ["future decision time", "CONTROL_APPROVAL_NOT_EFFECTIVE", s => { s.approval.resolvedAt = shorterExpiry; }],
    ["approval expires at assessment time", "CONTROL_APPROVAL_NOT_EFFECTIVE", s => { s.approval.expiresAt = asOf; }],
    ["malformed approval expiry", "CONTROL_APPROVAL_NOT_EFFECTIVE", s => { s.approval.expiresAt = "unknown"; }],
    ["noncanonical approval expiry", "CONTROL_APPROVAL_NOT_EFFECTIVE", s => { s.approval.expiresAt = "2026-12-04"; }],
    ["expired resolution scope", "CONTROL_APPROVAL_NOT_EFFECTIVE", s => { s.resolutionScope.expires_at = asOf; }],
    ["missing resolution expiry", "CONTROL_APPROVAL_NOT_EFFECTIVE", s => { delete s.resolutionScope.expires_at; }],
    ["invalid resolution expiry", "CONTROL_APPROVAL_NOT_EFFECTIVE", s => { s.resolutionScope.expires_at = "unknown"; }],
    ["nonexistent date in resolution expiry", "CONTROL_APPROVAL_NOT_EFFECTIVE", s => { s.resolutionScope.expires_at = "2027-02-29T12:30:00Z"; }],
    ["unauthorized reviewer", "CONTROL_REVIEWER_UNAUTHORIZED", s => { s.approval.approver = { kind: "user", id: "outsider" }; }],
    ["another approval organization", "CONTROL_APPROVAL_BINDING_MISMATCH", s => { s.approval.organizationId = "org-other"; }],
    ["another approval job", "CONTROL_APPROVAL_BINDING_MISMATCH", s => { s.approval.jobId = "job-other"; }],
    ["other requested action", "CONTROL_APPROVAL_BINDING_MISMATCH", s => { s.requestedAction.action = "other-action"; }],
    ["other requested action digest", "CONTROL_APPROVAL_BINDING_MISMATCH", s => { s.requestedAction.bindingDigest = "b".repeat(64); }],
    ["other requested scope digest", "CONTROL_APPROVAL_BINDING_MISMATCH", s => { s.requestedScope.bindingDigest = "b".repeat(64); }],
    ["other requested environment", "CONTROL_APPROVAL_BINDING_MISMATCH", s => { s.requestedScope.environment = "other-environment"; }],
    ["other resolution action", "CONTROL_APPROVAL_BINDING_MISMATCH", s => { s.resolutionScope.action = "other-action"; }],
    ["other resolution environment", "CONTROL_APPROVAL_BINDING_MISMATCH", s => { s.resolutionScope.environment = "other-environment"; }],
    ["resolution outlives approval", "CONTROL_APPROVAL_BINDING_MISMATCH", s => {
      s.approval.expiresAt = "2026-12-03T12:15:00.000Z";
    }],
    ["exemption on an applicable rule", "CONTROL_EXEMPTION_UNSUPPORTED", s => { s.controls.met.reviewerApprovalId = s.approval.id; }],
    ["empty check evidence string", "CONTROL_INVALID_INPUT", s => { s.controls.met.checkEvidence.primary = ""; }],
    ["empty applicability reason on applicable rule", "CONTROL_INVALID_INPUT", s => { s.controls.met.applicabilityReason = ""; }],
    ["empty reviewer approval ID on applicable rule", "CONTROL_INVALID_INPUT", s => { s.controls.met.reviewerApprovalId = ""; }],
    ["empty control list", "CONTROL_INVALID_INPUT", s => { s.input.request.controls = []; }],
    ["invalid policy version", "CONTROL_INVALID_INPUT", s => { s.input.policy.version = 0; }],
    ["duplicate scope evidence ID", "CONTROL_INVALID_INPUT", s => { s.controls.met.scope.evidenceIds.push("met-scope"); }],
    ["same observation reused across checks", "CONTROL_DUPLICATE_EVIDENCE", s => { s.controls.met.checkEvidence.secondary = "met-primary"; }],
    ["check observation not bound to the check", "CONTROL_CHECK_BINDING", s => { s.controls.met.checkEvidence.secondary = "met-scope"; }],
  ];

  it.each(refusals)("refuses %s", (_name, code, mutate) => {
    const s = fixture();
    expect(evaluateControls(s.input).results).toHaveLength(5);
    mutate(s);
    expectRefusal(() => evaluateControls(s.input), code);
  });

  it("requires the writer to hold a grant for the organization", () => {
    const { input } = fixture();
    const reviewer = { kind: "user", id: "reviewer-synthetic" };
    expect(() => assertControlWriter(input.policy, input.organizationId, reviewer)).not.toThrow();
    expectRefusal(() => assertControlWriter(input.policy, "org-other", reviewer), "CONTROL_REVIEWER_UNAUTHORIZED");
  });

  it("refuses hostile prototype, proxy, and sparse-array inputs cleanly", () => {
    const { input } = fixture();
    const reviewer = { kind: "user", id: "reviewer-synthetic" };
    const inheritedActor = Object.create(reviewer) as typeof reviewer;
    expectRefusal(() => assertControlWriter(input.policy, input.organizationId, inheritedActor), "CONTROL_REVIEWER_UNAUTHORIZED");
    const inheritedPolicy = Object.create(input.policy) as typeof input.policy;
    expectRefusal(() => assertControlWriter(inheritedPolicy, input.organizationId, reviewer), "CONTROL_REVIEWER_UNAUTHORIZED");
    const proxyInput = new Proxy({}, { get() { throw new Error("trap"); } }) as Parameters<typeof evaluateControls>[0];
    expectRefusal(() => evaluateControls(proxyInput), "CONTROL_INVALID_INPUT");

    const s = fixture();
    s.controls.met.scope.evidenceIds = new Array(1) as unknown as string[];
    expectRefusal(() => evaluateControls(s.input), "CONTROL_INVALID_INPUT");
  });

  it("uses a domain refusal for missing or malformed writer data", () => {
    const { input } = fixture();
    const reviewer = defined(input.policy.reviewers[0], "policy reviewer");
    const plainReviewer = Object.assign(Object.create(null) as object, reviewer);
    expect(() => assertControlWriter(input.policy, input.organizationId, plainReviewer)).not.toThrow();
    expectRefusal(() => assertControlWriter(input.policy, input.organizationId,
      null as unknown as typeof reviewer), "CONTROL_REVIEWER_UNAUTHORIZED");
    expectRefusal(() => assertControlWriter({ ...input.policy, reviewers: null } as unknown as typeof input.policy,
      input.organizationId, reviewer), "CONTROL_REVIEWER_UNAUTHORIZED");
  });

  it("rejects absent and wrong-type assessment inputs with the domain error", () => {
    const { input } = fixture();
    expect(evaluateControls(input).results[0]?.disposition).toBe("met");
    expectRefusal(() => evaluateControls(null as unknown as typeof input), "CONTROL_INVALID_INPUT");
    const wrongEvidence = { ...input, evidence: null } as unknown as typeof input;
    expectRefusal(() => evaluateControls(wrongEvidence), "CONTROL_INVALID_INPUT");
  });
});

describe("control assessment integrity", () => {
  type IntegrityCase = [string, (record: ControlAssessment) => ControlAssessment];
  const cases: IntegrityCase[] = [
    ["digest tamper", record => ({ ...record, version: 2 })],
    ["independent request digest mismatch", record => reseal({ ...record, requestDigest: "b".repeat(64) })],
    ["result count mismatch", record => reseal({ ...record, results: record.results.slice(1) })],
    ["result order mismatch", record => reseal({ ...record, results: [...record.results].reverse() })],
    ["recomputed digest over an inconsistent measure", record => reseal({ ...record, results: record.results.map(result =>
      result.criterionId === "met" ? { ...result, measure: { met: 1, known: 2, required: 2 } } : result) })],
    ["recomputed digest over an inconsistent disposition", record => reseal({ ...record, results: record.results.map(result =>
      result.criterionId === "met" ? { ...result, disposition: "partially_met" } : result) })],
    ["recomputed digest over an unknown disposition", record => reseal({ ...record, results: record.results.map(result =>
      result.criterionId === "uncertain" ? { ...result, disposition: "invented" as ControlAssessment["results"][number]["disposition"] } : result) })],
    ["unknown result with no missing evidence", record => reseal({ ...record, results: record.results.map(result =>
      result.criterionId === "uncertain" ? { ...result, missingEvidence: [] } : result) })],
    ["exemption without its reviewer decision", record => reseal({ ...record, results: record.results.map(result =>
      result.criterionId === "outside" ? { ...result, applicability: { kind: "outside_scope", reason: result.reason } } : result) })],
    ["empty controls and results", record => reseal({ ...record, request: { ...record.request, controls: [] }, requestDigest: controlDigest({ ...record.request, controls: [] }), results: [] })],
    ["met result with outside_scope applicability", record => reseal({ ...record, results: record.results.map(result =>
      result.criterionId === "met" ? { ...result, applicability: { kind: "outside_scope", reason: "wrong" } } : result) })],
    ["not_applicable result with incomplete reviewer decision", record => reseal({ ...record, results: record.results.map(result =>
      result.criterionId === "outside" ? { ...result, applicability: { kind: "outside_scope", reason: result.reason, reviewerDecision: { approvalId: "a" } as unknown as NonNullable<typeof result.applicability.reviewerDecision> } } : result) })],
  ];

  it.each(cases)("refuses %s", (_name, alter) => {
    const record = assess();
    expect(() => assertControlAssessmentIntegrity(record)).not.toThrow();
    expectRefusal(() => assertControlAssessmentIntegrity(alter(record)), "CONTROL_ASSESSMENT_INTEGRITY");
  });

  it("refuses hostile null and proxy assessment records cleanly", () => {
    expectRefusal(() => assertControlAssessmentIntegrity(null as unknown as ControlAssessment), "CONTROL_ASSESSMENT_INTEGRITY");
    const proxy = new Proxy({}, { get() { throw new Error("trap"); } }) as ControlAssessment;
    expectRefusal(() => assertControlAssessmentIntegrity(proxy), "CONTROL_ASSESSMENT_INTEGRITY");
  });

  it("exports complete closed SchemaMeta contracts", () => {
    for (const meta of [CONTROL_ASSESSMENT_REQUEST_SCHEMA_META, CONTROL_ASSESSMENT_SCHEMA_META]) {
      expect(() => assertSchemaMetaComplete(meta)).not.toThrow();
      expect(meta.unknownFields).toBe("reject");
      expect(meta.malformedData).toBe("fail-closed");
    }
  });

  it("refuses missing and re-sealed wrong-type assessment fields", () => {
    const record = assess();
    expect(() => assertControlAssessmentIntegrity(record)).not.toThrow();
    expectRefusal(() => assertControlAssessmentIntegrity(null as unknown as ControlAssessment), "CONTROL_ASSESSMENT_INTEGRITY");
    const nonNumericVersion = reseal({ ...record, version: "1" } as unknown as ControlAssessment);
    expectRefusal(() => assertControlAssessmentIntegrity(nonNumericVersion), "CONTROL_ASSESSMENT_INTEGRITY");
  });
});

// A guard must decide on the caller's own object. An own toJSON, a getter or a Proxy
// would let the input choose a different view from the one the caller keeps and uses.
function hostileShapes(make: () => Record<string, unknown>): Array<[string, unknown]> {
  const withToJSON = make();
  withToJSON.toJSON = "inert";
  const withGetter = make();
  const firstKey = defined(Object.keys(withGetter)[0], "first fixture key");
  const firstValue = withGetter[firstKey];
  Object.defineProperty(withGetter, firstKey, { get: () => firstValue, enumerable: true });
  const withSymbol = make();
  (withSymbol as Record<symbol, unknown>)[Symbol("extra")] = true;
  const hidden = make();
  Object.defineProperty(hidden, "hidden", { value: true, enumerable: false });
  class Shaped {}
  return [
    ["an own toJSON data property", withToJSON],
    ["an own accessor", withGetter],
    ["a proxy", new Proxy(make(), {})],
    ["a class prototype", Object.assign(new Shaped(), make())],
    ["a symbol key", withSymbol],
    ["a non-enumerable key", hidden],
    ["a function value", { ...make(), extra: () => true }],
  ];
}

describe("control guards decide on the caller's own data", () => {
  it("refuses a writer whose toJSON or getter would present the granted reviewer", () => {
    const { input } = fixture();
    const granted = defined(input.policy.reviewers[0], "policy reviewer");
    const spoof = { kind: granted.kind, id: "attacker", toJSON: () => granted };
    expectRefusal(() => assertControlWriter(input.policy, input.organizationId, spoof), "CONTROL_REVIEWER_UNAUTHORIZED");
    const getter = { kind: granted.kind, get id() { return granted.id; } };
    expectRefusal(() => assertControlWriter(input.policy, input.organizationId, getter), "CONTROL_REVIEWER_UNAUTHORIZED");
    expect(() => assertControlWriter(input.policy, input.organizationId, { ...granted })).not.toThrow();
  });

  it.each(hostileShapes(() => ({ kind: "user", id: "reviewer-synthetic" })))("refuses a writer actor with %s", (_name, actor) => {
    const { input } = fixture();
    expectRefusal(() => assertControlWriter(input.policy, input.organizationId, actor as ControlActor), "CONTROL_REVIEWER_UNAUTHORIZED");
  });

  it.each(hostileShapes(() => ({ kind: "user", id: "reviewer-synthetic" })))("refuses a nested policy reviewer with %s", (_name, reviewer) => {
    const { input } = fixture();
    const policy = { ...input.policy, reviewers: [reviewer as ControlActor] };
    expectRefusal(() => assertControlWriter(policy, input.organizationId, { kind: "user", id: "reviewer-synthetic" }), "CONTROL_REVIEWER_UNAUTHORIZED");
  });

  it("refuses an assessment input whose toJSON or getter would present valid input", () => {
    const { input } = fixture();
    expect(evaluateControls(input).results).toHaveLength(5);
    const spoof = { ...input, organizationId: "org-other", toJSON: () => input };
    expectRefusal(() => evaluateControls(spoof), "CONTROL_INVALID_INPUT");
    const getter = { ...input };
    Object.defineProperty(getter, "organizationId", { get: () => input.organizationId, enumerable: true });
    expectRefusal(() => evaluateControls(getter), "CONTROL_INVALID_INPUT");
  });

  it.each(hostileShapes(() => ({ systemId: "system-synthetic" })))("refuses assessment evidence details with %s", (_name, details) => {
    const s = fixture();
    s.observation("met-scope").observation.details = details;
    expectRefusal(() => evaluateControls(s.input), "CONTROL_INVALID_INPUT");
  });

  it("refuses an array carrying more than its elements", () => {
    const s = fixture();
    const evidenceIds = [...s.controls.met.scope.evidenceIds];
    Object.assign(evidenceIds, { every: () => true });
    s.controls.met.scope.evidenceIds = evidenceIds;
    expectRefusal(() => evaluateControls(s.input), "CONTROL_INVALID_INPUT");
    // A hole plus an extra key keeps the key count equal to length; the index-key check alone refuses it.
    const { input } = fixture();
    const reviewers = Object.assign(new Array<ControlActor>(2), { extra: "x" });
    reviewers[0] = defined(input.policy.reviewers[0], "policy reviewer");
    expectRefusal(() => assertControlWriter({ ...input.policy, reviewers }, input.organizationId, reviewers[0]),
      "CONTROL_REVIEWER_UNAUTHORIZED");
  });

  it("refuses an assessment record whose toJSON presents a valid sealed record or body", () => {
    const record = assess();
    const { digest: _digest, ...body } = record;
    expect(() => assertControlAssessmentIntegrity(record)).not.toThrow();
    for (const view of [record, body]) {
      const spoof = { ...record, evaluatedAt: "2026-12-04T12:00:00.000Z", toJSON: () => view };
      expectRefusal(() => assertControlAssessmentIntegrity(spoof), "CONTROL_ASSESSMENT_INTEGRITY");
    }
    const getter = { ...record };
    Object.defineProperty(getter, "evaluatedAt", { get: () => record.evaluatedAt, enumerable: true });
    expectRefusal(() => assertControlAssessmentIntegrity(getter), "CONTROL_ASSESSMENT_INTEGRITY");
  });

  it.each(hostileShapes(() => ({ kind: "applicable", reason: "Rule applies to evaluated workflow" })))("refuses a nested assessment result with %s", (_name, applicability) => {
    const record = assess();
    const results = record.results.map((result, index) => index === 0 ? { ...result, applicability } : result);
    // Re-sealed, so a stale digest cannot be what refuses it.
    expectRefusal(() => assertControlAssessmentIntegrity(reseal({ ...record, results } as ControlAssessment)), "CONTROL_ASSESSMENT_INTEGRITY");
  });

  it("refuses fields given as explicit undefined, as the snapshot did", () => {
    expect(evaluateControls(fixture().input).results).toHaveLength(5);
    const placements: Array<(s: ReturnType<typeof fixture>) => void> = [
      s => { (s.controls.met as unknown as Record<string, unknown>).applicabilityReason = undefined; },
      s => { (s.controls.met as unknown as Record<string, unknown>).reviewerApprovalId = undefined; },
      s => { (s.observation("met-scope") as unknown as Record<string, unknown>).supersedesEvidenceId = undefined; },
      s => { (s.resolutionScope as Record<string, unknown>).unused = undefined; },
    ];
    for (const place of placements) {
      const s = fixture();
      place(s);
      expectRefusal(() => evaluateControls(s.input), "CONTROL_INVALID_INPUT");
    }
    const record = assess();
    expect(() => assertControlAssessmentIntegrity(record)).not.toThrow();
    const results = record.results.map(item => item.disposition === "met"
      ? { ...item, applicability: { ...item.applicability, reviewerDecision: undefined } } : item);
    const loose = { ...record, results } as unknown as ControlAssessment;
    // The digest drops an undefined member, so the sealed digest still matches: only the walk refuses it.
    expect(reseal(loose).digest).toBe(record.digest);
    expectRefusal(() => assertControlAssessmentIntegrity(loose), "CONTROL_ASSESSMENT_INTEGRITY");
    const { input } = fixture();
    const granted = defined(input.policy.reviewers[0], "policy reviewer");
    expectRefusal(() => assertControlWriter(input.policy, input.organizationId, { ...granted, note: undefined } as ControlActor),
      "CONTROL_REVIEWER_UNAUTHORIZED");
    expect(() => assertControlWriter(input.policy, input.organizationId, { ...granted })).not.toThrow();
  });
});

function revoked(): object {
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  return proxy;
}

function nested(depth: number): Record<string, unknown> {
  let value: Record<string, unknown> = { leaf: true };
  for (let i = 0; i < depth; i += 1) value = { next: value };
  return value;
}

// The snapshot's three measures of `value`, as it took them while serializing: every
// value seen, a running count charging each string its length plus 2, every other value
// 1 and each non-empty key its length plus 3, and the UTF-8 length of the JSON text.
// It refused more than MAX_VALUES values, or either size above MAX_RECORD_BYTES.
function snapshotMeasure(value: unknown): { values: number; lower: number; bytes: number } {
  let values = 0;
  let lower = 0;
  const text = JSON.stringify(value, (key: string, entry: unknown) => {
    values += 1;
    lower += typeof entry === "string" ? entry.length + 2 : 1;
    if (key.length > 0) lower += key.length + 3;
    return entry;
  }) as string | undefined;
  return { values, lower, bytes: text === undefined ? 0 : Buffer.byteLength(text, "utf8") };
}

// The larger of the snapshot's two size measures.
function recordSize(value: unknown): number {
  const { lower, bytes } = snapshotMeasure(value);
  return Math.max(lower, bytes);
}

// `make(n)` grows one ASCII string by n characters, which adds n to both size measures;
// the result measures exactly `size`.
function grownTo<T>(size: number, make: (n: number) => T): T {
  const grown = make(size - recordSize(make(0)));
  expect(recordSize(grown)).toBe(size);
  return grown;
}

describe("control guards refuse with their own code, never a native error", () => {
  it("refuses a revoked proxy at the top level of each assessment guard", () => {
    const { input } = fixture();
    const actor = defined(input.policy.reviewers[0], "policy reviewer");
    expectRefusal(() => assertControlWriter(input.policy, input.organizationId, revoked() as ControlActor), "CONTROL_REVIEWER_UNAUTHORIZED");
    expectRefusal(() => assertControlWriter(revoked() as typeof input.policy, input.organizationId, actor), "CONTROL_REVIEWER_UNAUTHORIZED");
    expectRefusal(() => evaluateControls(revoked() as typeof input), "CONTROL_INVALID_INPUT");
    expectRefusal(() => assertControlAssessmentIntegrity(revoked() as ControlAssessment), "CONTROL_ASSESSMENT_INTEGRITY");
    const record = assess();
    const results = record.results.map((result, index) => index === 0 ? { ...result, applicability: revoked() } : result);
    expectRefusal(() => assertControlAssessmentIntegrity({ ...record, results } as unknown as ControlAssessment), "CONTROL_ASSESSMENT_INTEGRITY");
  });

  it("refuses a sparse array on each path a guard reads", () => {
    const { input } = fixture();
    const actor = defined(input.policy.reviewers[0], "policy reviewer");
    const reviewers = new Array<ControlActor>(2);
    reviewers[1] = actor;
    expectRefusal(() => assertControlWriter({ ...input.policy, reviewers }, input.organizationId, actor), "CONTROL_REVIEWER_UNAUTHORIZED");

    const s = fixture();
    const evidenceIds = new Array<string>(2);
    evidenceIds[1] = defined(s.controls.met.scope.evidenceIds[0], "scope evidence id");
    s.controls.met.scope.evidenceIds = evidenceIds;
    expectRefusal(() => evaluateControls(s.input), "CONTROL_INVALID_INPUT");

    const record = assess();
    const [head, ...rest] = record.request.controls;
    const first = defined(head, "first control");
    const sparseIds = new Array<string>(2);
    sparseIds[1] = defined(first.scope.evidenceIds[0], "scope evidence id");
    const request = { ...record.request, controls: [{ ...first, scope: { ...first.scope, evidenceIds: sparseIds } }, ...rest] };
    expectRefusal(() => assertControlAssessmentIntegrity(reseal({ ...record, request, requestDigest: controlDigest(request) })),
      "CONTROL_ASSESSMENT_INTEGRITY");
  });

  it("refuses cycles, deep nesting, bigint and symbol values with the guard's code", () => {
    const { input } = fixture();
    const granted = defined(input.policy.reviewers[0], "policy reviewer");
    const linear: Record<string, unknown> = { ...granted };
    linear.self = linear;
    const branching: Record<string, unknown> = { ...granted };
    for (const key of ["a", "b", "c", "d"]) branching[key] = branching;
    const values: Array<[string, unknown]> = [
      ["a cycle", linear],
      ["a branching cycle", branching],
      ["nesting deeper than the cap", { ...granted, extra: nested(70) }],
      ["a bigint value", { ...granted, extra: 1n }],
      ["a symbol value", { ...granted, extra: Symbol("extra") }],
    ];
    for (const [, actor] of values) {
      expectRefusal(() => assertControlWriter(input.policy, input.organizationId, actor as ControlActor), "CONTROL_REVIEWER_UNAUTHORIZED");
    }
    expect(() => assertControlWriter(input.policy, input.organizationId, { ...granted, extra: nested(MAX_DEPTH - 1) } as ControlActor)).not.toThrow();
    const s = fixture();
    const details: Record<string, unknown> = {};
    details.self = details;
    s.observation("met-scope").observation.details = details;
    expectRefusal(() => evaluateControls(s.input), "CONTROL_INVALID_INPUT");
  });

  it("refuses a valid writer actor that also carries an own toJSON", () => {
    const { input } = fixture();
    const granted = defined(input.policy.reviewers[0], "policy reviewer");
    expect(() => assertControlWriter(input.policy, input.organizationId, { ...granted })).not.toThrow();
    const withFunction = { ...granted, toJSON() { return { kind: granted.kind, id: granted.id }; } };
    expectRefusal(() => assertControlWriter(input.policy, input.organizationId, withFunction), "CONTROL_REVIEWER_UNAUTHORIZED");
    const withInert = { ...granted, toJSON: "inert" } as ControlActor;
    expectRefusal(() => assertControlWriter(input.policy, input.organizationId, withInert), "CONTROL_REVIEWER_UNAUTHORIZED");
  });
});

// Counts objects walked (Reflect.ownKeys calls) and throws past `limit`, so a walk
// that is not linear fails quickly instead of hanging the run.
function boundedWalk(run: () => unknown, limit: number): { calls: number; error: unknown } {
  const original = Reflect.ownKeys;
  let calls = 0;
  let error: unknown;
  const counting = (target: object) => {
    calls += 1;
    if (calls > limit) throw new Error(`walked more than ${limit} objects`);
    return original(target);
  };
  Object.defineProperty(Reflect, "ownKeys", { value: counting, configurable: true, writable: true });
  try {
    run();
  } catch (caught) {
    error = caught;
  } finally {
    Object.defineProperty(Reflect, "ownKeys", { value: original, configurable: true, writable: true });
  }
  return { calls, error };
}

function expectRefusedWith(error: unknown, code: string) {
  expect(error).toBeInstanceOf(ControlAssessmentError);
  expect(error instanceof ControlAssessmentError && error.code).toBe(code);
}

// Acyclic, but every level is reachable twice: 2^levels paths over levels + 1 objects.
// Written out, a DAG of L levels is 2^(L+1) - 1 values and 13 * 2^L - 11 bytes: within
// every limit up to 16 levels, over the value and byte limits from 17.
const OVERSIZED_DAG_LEVELS = 20;

function sharedDag(levels: number): { root: Record<string, unknown>; bottom: Record<string, unknown> } {
  const bottom: Record<string, unknown> = {};
  let root = bottom;
  for (let i = 0; i < levels; i += 1) root = { a: root, b: root };
  return { root, bottom };
}

describe("control guards walk shared data once, and charge it at every occurrence", () => {
  it("accepts a 16-level shared DAG in a writer actor or policy in linear work", () => {
    const { input } = fixture();
    const granted = defined(input.policy.reviewers[0], "policy reviewer");
    const actor = { ...granted, extra: sharedDag(16).root } as ControlActor;
    const measured = snapshotMeasure(actor);
    expect(measured.values).toBeLessThanOrEqual(MAX_VALUES);
    expect(Math.max(measured.lower, measured.bytes)).toBeLessThanOrEqual(MAX_RECORD_BYTES);
    const byActor = boundedWalk(() => assertControlWriter(input.policy, input.organizationId, actor), 1000);
    expect(byActor.error).toBeUndefined();
    expect(byActor.calls).toBeLessThan(100);
    const policy = { ...input.policy, extra: sharedDag(16).root };
    const byPolicy = boundedWalk(() => assertControlWriter(policy, input.organizationId, granted), 1000);
    expect(byPolicy.error).toBeUndefined();
    expect(byPolicy.calls).toBeLessThan(100);
  });

  it("refuses a 17-level shared DAG, over the limits only when written out, in linear work", () => {
    const { input } = fixture();
    const granted = defined(input.policy.reviewers[0], "policy reviewer");
    const actor = { ...granted, extra: sharedDag(17).root } as ControlActor;
    // 18 distinct objects, but written out 2^18 - 1 of them: the snapshot counted them all.
    expect(snapshotMeasure(actor).values).toBeGreaterThan(MAX_VALUES);
    const byActor = boundedWalk(() => assertControlWriter(input.policy, input.organizationId, actor), 1000);
    expectRefusedWith(byActor.error, "CONTROL_REVIEWER_UNAUTHORIZED");
    expect(byActor.calls).toBeLessThan(100);
    const policy = { ...input.policy, extra: sharedDag(17).root };
    const byPolicy = boundedWalk(() => assertControlWriter(policy, input.organizationId, granted), 1000);
    expectRefusedWith(byPolicy.error, "CONTROL_REVIEWER_UNAUTHORIZED");
    expect(byPolicy.calls).toBeLessThan(100);
    // The same data written out as a tree is refused alike.
    expect(isPlainDataTree(JSON.parse(JSON.stringify(actor)))).toBe(false);
    expect(isPlainDataTree(JSON.parse(JSON.stringify({ ...granted, extra: sharedDag(16).root })))).toBe(true);
  });

  it("accepts a shared DAG in unused evidence details with the same results", () => {
    const baseline = evaluateControls(fixture().input);
    const s = fixture();
    s.input.evidence.push({ id: "unused-shared", criterionIds: [], outcome: "supports", reliability: "strong",
      observation: { details: sharedDag(12).root } });
    let result: ReturnType<typeof evaluateControls> | undefined;
    const walk = boundedWalk(() => { result = evaluateControls(s.input); }, 1000);
    expect(walk.error).toBeUndefined();
    expect(walk.calls).toBeLessThan(1000);
    expect(result?.inputDigest).toBe(baseline.inputDigest);
    expect(result?.results).toEqual(baseline.results);
  });

  it("still refuses a cycle deep inside a shared DAG with the guard's code", () => {
    const { input } = fixture();
    const granted = defined(input.policy.reviewers[0], "policy reviewer");
    const { root, bottom } = sharedDag(20);
    bottom.back = root;
    const walk = boundedWalk(() => assertControlWriter(input.policy, input.organizationId, { ...granted, extra: root } as ControlActor), 1000);
    expect(walk.calls).toBeLessThan(1000);
    expectRefusedWith(walk.error, "CONTROL_REVIEWER_UNAUTHORIZED");
    // The cycle closes at depth 22. Refused there, the walk reflects on 22 objects (the actor
    // and 21 of the DAG); left to the depth cap, it would go on down to depth MAX_DEPTH.
    let plain: boolean | undefined;
    const alone = boundedWalk(() => { plain = isPlainDataTree({ ...granted, extra: root }); }, 1000);
    expect(plain).toBe(false);
    expect(alone.calls).toBe(22);
    expect(alone.calls).toBeLessThan(MAX_DEPTH);
  });

  it("accepts the deepest allowed object and refuses one level deeper", () => {
    const { input } = fixture();
    const granted = defined(input.policy.reviewers[0], "policy reviewer");
    // The actor is at depth 0, so nested(k) under it puts its innermost object at depth k + 1.
    const deepest = { ...granted, extra: nested(MAX_DEPTH - 1) } as ControlActor;
    expect(() => assertControlWriter(input.policy, input.organizationId, deepest)).not.toThrow();
    const tooDeep = { ...granted, extra: nested(MAX_DEPTH) } as ControlActor;
    expectRefusal(() => assertControlWriter(input.policy, input.organizationId, tooDeep), "CONTROL_REVIEWER_UNAUTHORIZED");
  });

  it("rechecks the depth cap when a proven shared child is reached deeper", () => {
    const { input } = fixture();
    const granted = defined(input.policy.reviewers[0], "policy reviewer");
    const shared = nested(MAX_DEPTH - 1);
    expect(() => assertControlWriter(input.policy, input.organizationId, { ...granted, a: shared } as ControlActor)).not.toThrow();
    // Proven first at depth 1 through `a`, then reached deeper through `b.x` at exact MAX_DEPTH: accepted.
    const sub = nested(MAX_DEPTH - 2);
    const atLimit = { ...granted, a: sub, b: { x: sub } } as ControlActor;
    expect(() => assertControlWriter(input.policy, input.organizationId, atLimit)).not.toThrow();
    // Proven first at depth 1 through `a`, then reached at depth 2 through `b.x`, one level too deep.
    const twice = { ...granted, a: shared, b: { x: shared } } as ControlActor;
    expectRefusal(() => assertControlWriter(input.policy, input.organizationId, twice), "CONTROL_REVIEWER_UNAUTHORIZED");
  });

  it("charges a shared subtree's values at every occurrence, exactly at the value limit and one more", () => {
    const { input } = fixture();
    const granted = defined(input.policy.reviewers[0], "policy reviewer");
    // Ten-way arrays over one shared unit: seven distinct objects, about 200,000 values written out.
    const unit = { "": new Array<number>(10).fill(0) };
    const t1 = new Array<unknown>(10).fill(unit);
    const t2 = new Array<unknown>(10).fill(t1);
    const t3 = new Array<unknown>(10).fill(t2);
    const t4 = new Array<unknown>(10).fill(t3);
    const base: Record<string, unknown> = { ...granted, a: t4, m: t1 };
    for (const key of ["b", "c", "d", "e", "f", "g"]) base[key] = t3;
    for (const key of ["h", "i", "j", "k", "l"]) base[key] = t2;
    for (const key of ["n", "o", "p"]) base[key] = unit;
    const padded = (count: number): ControlActor => {
      const actor: Record<string, unknown> = { ...base };
      for (let i = 0; i < count; i += 1) actor[`z${i}`] = 0;
      return actor as ControlActor;
    };
    const fill = MAX_VALUES - snapshotMeasure(padded(0)).values;
    expect(fill).toBeGreaterThan(0);
    const atLimit = padded(fill);
    const over = padded(fill + 1);
    expect(snapshotMeasure(atLimit).values).toBe(MAX_VALUES);
    expect(snapshotMeasure(over).values).toBe(MAX_VALUES + 1);
    // Both sizes stay under their limit, so only the value count can refuse.
    expect(recordSize(over)).toBeLessThan(MAX_RECORD_BYTES);
    const accepted = boundedWalk(() => assertControlWriter(input.policy, input.organizationId, atLimit), 1000);
    expect(accepted.error).toBeUndefined();
    expect(accepted.calls).toBeLessThan(100);
    const refused = boundedWalk(() => assertControlWriter(input.policy, input.organizationId, over), 1000);
    expectRefusedWith(refused.error, "CONTROL_REVIEWER_UNAUTHORIZED");
    // The same data written out as a tree gets the same answers.
    expect(isPlainDataTree(JSON.parse(JSON.stringify(atLimit)))).toBe(true);
    expect(isPlainDataTree(JSON.parse(JSON.stringify(over)))).toBe(false);
  });

  it("charges array elements their index as the snapshot did, at every occurrence, exactly at the limit", () => {
    const { input } = fixture();
    const granted = defined(input.policy.reviewers[0], "policy reviewer");
    // Twelve references to one array of 9,999 zeros: under 300 KB written out, but the
    // snapshot's running count charges each element its index's length plus 3. The pad
    // sits under an empty key, which that count charges nothing.
    const shared = new Array<number>(9_999).fill(0);
    const actorWith = (pad: number) => ({ ...granted, rows: new Array<unknown>(12).fill(shared), "": "x".repeat(pad) }) as ControlActor;
    const atLimit = grownTo(MAX_RECORD_BYTES, actorWith);
    const measured = snapshotMeasure(atLimit);
    expect(measured.lower).toBe(MAX_RECORD_BYTES);
    expect(measured.bytes).toBeLessThan(MAX_RECORD_BYTES / 2);
    expect(measured.values).toBeLessThan(MAX_VALUES);
    expect(() => assertControlWriter(input.policy, input.organizationId, atLimit)).not.toThrow();
    const over = { ...atLimit, "": `${(atLimit as unknown as Record<string, string>)[""] ?? ""}x` } as ControlActor;
    expect(snapshotMeasure(over).lower).toBe(MAX_RECORD_BYTES + 1);
    expectRefusal(() => assertControlWriter(input.policy, input.organizationId, over), "CONTROL_REVIEWER_UNAUTHORIZED");
    expect(isPlainDataTree(JSON.parse(JSON.stringify(atLimit)))).toBe(true);
    expect(isPlainDataTree(JSON.parse(JSON.stringify(over)))).toBe(false);
  });

  it("charges a shared subtree's escaped bytes at every occurrence", () => {
    const { input } = fixture();
    const granted = defined(input.policy.reviewers[0], "policy reviewer");
    // Each quote escapes to two bytes: one reference is about 500 KB written out, two pass
    // the byte limit, while the running count (one per character) stays near half of it.
    const shared = { t: '"'.repeat(250_001) };
    const once = { ...granted, a: shared } as ControlActor;
    const twice = { ...granted, a: shared, b: shared } as ControlActor;
    expect(snapshotMeasure(twice).bytes).toBeGreaterThan(MAX_RECORD_BYTES);
    expect(snapshotMeasure(twice).lower).toBeLessThan(MAX_RECORD_BYTES);
    expect(() => assertControlWriter(input.policy, input.organizationId, once)).not.toThrow();
    expectRefusal(() => assertControlWriter(input.policy, input.organizationId, twice), "CONTROL_REVIEWER_UNAUTHORIZED");
    expect(isPlainDataTree(JSON.parse(JSON.stringify(twice)))).toBe(false);
  });
});

// Counts objects walked or serialized (Reflect.ownKeys and Object.keys calls) and throws
// past `limit`. The canonical replacer calls Object.keys once per object it serializes,
// so serializing shared data path by path fails this bound quickly instead of hanging.
function boundedWork(run: () => unknown, limit = 5000): { calls: number; error: unknown } {
  const ownKeys = Reflect.ownKeys;
  const keys = Object.keys;
  let calls = 0;
  let error: unknown;
  const count = () => {
    calls += 1;
    if (calls > limit) throw new Error(`visited more than ${limit} objects`);
  };
  Object.defineProperty(Reflect, "ownKeys", { value: (target: object) => { count(); return ownKeys(target); }, configurable: true, writable: true });
  Object.defineProperty(Object, "keys", { value: (target: object) => { count(); return keys(target); }, configurable: true, writable: true });
  try {
    run();
  } catch (caught) {
    error = caught;
  } finally {
    Object.defineProperty(Reflect, "ownKeys", { value: ownKeys, configurable: true, writable: true });
    Object.defineProperty(Object, "keys", { value: keys, configurable: true, writable: true });
  }
  return { calls, error };
}

const canonicalBytes = (value: unknown): number | undefined => {
  const text = controlCanonical(value) as string | undefined;
  return text === undefined ? undefined : Buffer.byteLength(text, "utf8");
};

// `count` extra out-of-scope controls, each with its own scope evidence and approval;
// each one digests the policy once more.
function exemptFixture(count: number, policyNoteBytes: number) {
  const s = fixture();
  Object.assign(s.input.policy, { notes: "p".repeat(policyNoteBytes) });
  const outsideScope = s.observation("outside-scope");
  for (let i = 0; i < count; i += 1) {
    const criterionId = `outside-${i}`;
    const scopeId = `${criterionId}-scope`;
    s.input.evidence.push({ ...outsideScope, id: scopeId, criterionIds: [criterionId] });
    const control: ControlInput = { ...s.controls.outside, criterionId, reviewerApprovalId: `approval-${i}`,
      scope: { ...s.controls.outside.scope, evidenceIds: [scopeId] } };
    const bindingDigest = controlBindingDigest(control);
    s.input.approvals.push({ ...s.approval, id: `approval-${i}`, requestedAction: { ...s.requestedAction, bindingDigest },
      scope: { ...s.requestedScope, bindingDigest } });
    s.input.request.controls.push(control);
    s.input.criterionIds.push(criterionId);
  }
  return s;
}

// The bytes evaluateControls charges its digest budget for `input`, as it digests: per
// control its rule, and per out-of-scope control its binding body, its approval and the
// policy; then the input digest. `bindings` is the part charged for binding bodies.
function digestedBytes(input: Parameters<typeof evaluateControls>[0]): { total: number; bindings: number } {
  const bytes = (value: unknown): number => defined(canonicalBytes(value), "canonical bytes");
  let total = 0;
  let bindings = 0;
  for (const c of input.request.controls) {
    const rule = defined(input.policy.rulesets.find(r => r.id === c.ruleset.id && r.version === c.ruleset.version), "control rule");
    total += bytes(rule);
    if (!rule.appliesTo.includes(c.scope.workflowKind)) {
      const binding = bytes({ criterionId: c.criterionId, ruleset: c.ruleset, scope: c.scope,
        proposedDisposition: "not_applicable", reason: c.applicabilityReason });
      const approval = defined(input.approvals.find(a => a.id === c.reviewerApprovalId), "control approval");
      bindings += binding;
      total += binding + bytes(approval) + bytes(input.policy);
    }
  }
  // Every observation and approval of these fixtures is used, and order does not change a length.
  total += bytes({ policy: input.policy, request: input.request, evidence: input.evidence, approvals: input.approvals });
  return { total, bindings };
}

// 80 extra out-of-scope controls over a 95 KB policy note, so the policy is digested 82
// times; `noteBytes` on one used observation, digested once, tunes the total byte by byte
// while the input stays well within the record limits.
function digestSized(noteBytes: number) {
  const s = exemptFixture(80, 95_000);
  Object.assign(s.observation("met-scope").observation, { notes: "n".repeat(noteBytes) });
  return { input: s.input, ...digestedBytes(s.input) };
}

describe("control guards bound the canonical size of digested data", () => {
  it("computes the exact canonical byte length on fixtures and edge-case data", () => {
    const s = fixture();
    const nullPrototype = Object.assign(Object.create(null) as Record<string, unknown>, { b: 1, a: [undefined, "x"] });
    const corpus: unknown[] = [
      s.input, s.input.policy, s.input.request, s.approval, ...s.input.evidence, assess(), evaluateControls(fixture().input),
      { criterionId: "c", ruleset: s.controls.outside.ruleset, scope: s.controls.outside.scope, proposedDisposition: "not_applicable",
        reason: s.controls.outside.applicabilityReason },
      "plain", "", "é", "\u{1F600}", "\u2028\u2029", "\ud800", "x\udc00y", "\"\\\n\r\t\b\f\u0001\u001f\u007f",
      0, -0, 1, -1.5, 0.1, 1e21, 1e-7, 5e-324, Number.MAX_VALUE, NaN, Infinity, -Infinity, true, false, null,
      [], {}, [[[]], [1, [2, [3]]]], [undefined, null, undefined], { a: undefined, b: 1, c: undefined }, { a: undefined },
      { "10": 1, "2": 2, "01": 3, "4294967295": 4, "4294967294": 5, b: 6, a: 7 },
      JSON.parse('{"__proto__": {"x": 1}, "y": "\\u00e9"}') as unknown,
      { "é": "ü", "\u{1F600}": ["\ud83d"], "\"quoted\"": "\\" }, nullPrototype, sharedDag(10).root,
    ];
    for (const value of corpus) expect(canonicalByteLength(value)).toBe(canonicalBytes(value));
    expect(canonicalByteLength(undefined)).toBeUndefined();
    expect(canonicalBytes(undefined)).toBeUndefined();
  });

  it("saturates the length of exponentially large data in linear work", () => {
    const walk = boundedWork(() => expect(canonicalByteLength(sharedDag(60).root)).toBe(MAX_CANONICAL_BYTES + 1));
    expect(walk.error).toBeUndefined();
  });

  it("refuses shared data whose written-out size passes the record limits in each guarded input, quickly", () => {
    // 20 levels: 2^21 - 1 values written out, far over the value limit, while the nesting stays
    // under the 32-level depth cap, so the walk's per-occurrence count (not the depth cap) answers.
    type Place = (s: ReturnType<typeof fixture>, dag: Record<string, unknown>) => void;
    const evaluateWith = (place: Place, levels = OVERSIZED_DAG_LEVELS) => {
      const s = fixture();
      place(s, sharedDag(levels).root);
      return () => evaluateControls(s.input);
    };
    const places: Place[] = [
      (s, dag) => Object.assign(s.input.policy, { extra: dag }),
      (s, dag) => Object.assign(s.input.request, { extra: dag }),
      (s, dag) => Object.assign(s.observation("met-scope").observation, { extra: dag }),
      (s, dag) => Object.assign(s.approval, { extra: dag }),
    ];
    // Control: the same placements with a small shared DAG are accepted, so the refusals below
    // come from the size of the data, not from where it sits.
    for (const place of places) {
      const walk = boundedWork(evaluateWith(place, 10), 100000);
      expect(walk.error).toBeUndefined();
    }
    const record = assess();
    const request = { ...record.request, extra: sharedDag(OVERSIZED_DAG_LEVELS).root };
    const results = [...record.results, sharedDag(OVERSIZED_DAG_LEVELS).root];
    const runs: Array<[() => unknown, string]> = [
      ...places.map((place): [() => unknown, string] => [evaluateWith(place), "CONTROL_INVALID_INPUT"]),
      // The record keeps a well-formed digest field: size is refused before any digest is compared.
      [() => assertControlAssessmentIntegrity({ ...record, request } as unknown as ControlAssessment), "CONTROL_ASSESSMENT_INTEGRITY"],
      [() => assertControlAssessmentIntegrity({ ...record, results } as unknown as ControlAssessment), "CONTROL_ASSESSMENT_INTEGRITY"],
    ];
    for (const [run, code] of runs) {
      const walk = boundedWork(run);
      expect(walk.calls).toBeLessThan(5000);
      expectRefusedWith(walk.error, code);
    }
  });

  it("accepts small shared data and its JSON round trip alike, with the same digest", () => {
    const withShared = fixture();
    Object.assign(withShared.observation("met-scope").observation, { extra: sharedDag(10).root });
    const withTree = fixture();
    const tree = JSON.parse(JSON.stringify(sharedDag(10).root)) as Record<string, unknown>;
    Object.assign(withTree.observation("met-scope").observation, { extra: tree });
    let shared: ReturnType<typeof evaluateControls> | undefined;
    const walk = boundedWork(() => { shared = evaluateControls(withShared.input); }, 100000);
    expect(walk.error).toBeUndefined();
    const fromTree = evaluateControls(withTree.input);
    expect(shared?.inputDigest).toBe(fromTree.inputDigest);
    expect(shared?.results).toEqual(fromTree.results);
    expect(fromTree.inputDigest).not.toBe(evaluateControls(fixture().input).inputDigest);
    // The sealed digests, computed without any size check, are accepted unchanged.
    expect(() => assertControlAssessmentIntegrity(assess(withTree.input))).not.toThrow();
    expect(() => assertControlAssessmentIntegrity(assess(withShared.input))).not.toThrow();
  });

  it("bounds the total hashed across one call, not only each digest", () => {
    // About 120 KB of policy, digested once per out-of-scope control: the input and each
    // digest are far under their limits, but 82 policy digests together pass 8 MiB.
    const over = exemptFixture(80, 120_000);
    expect(canonicalByteLength(over.input.policy)).toBeLessThan(MAX_RECORD_BYTES / 4);
    expect(recordSize(over.input)).toBeLessThan(MAX_RECORD_BYTES);
    expectTooLarge(failureOf(() => evaluateControls(over.input)));
    const under = exemptFixture(80, 60_000);
    const results = evaluateControls(under.input).results;
    expect(results.filter(r => r.disposition === "not_applicable")).toHaveLength(81);
  });

  it("refuses when a shared prototype defines toJSON, since sizes could not be exact", () => {
    for (const prototype of [Object.prototype, Array.prototype]) {
      const input = fixture().input;
      const record = assess();
      const runs: Array<() => unknown> = [() => evaluateControls(input), () => assertControlAssessmentIntegrity(record)];
      for (const run of runs) {
        let failure: unknown;
        Object.defineProperty(prototype, "toJSON", { value: () => "spoof", configurable: true, writable: true });
        try {
          run();
        } catch (error) {
          failure = error;
        } finally {
          Reflect.deleteProperty(prototype, "toJSON");
        }
        expectRefusedWith(failure, "CONTROL_INPUT_TOO_LARGE");
      }
    }
  });

  it("accepts exactly the limit summed over every digest of an evaluation and refuses one byte more", () => {
    const base = digestSized(0).total;
    const atLimit = digestSized(MAX_CANONICAL_BYTES - base);
    expect(atLimit.total).toBe(MAX_CANONICAL_BYTES);
    // The input itself is within the record limits, so only the digest budget can refuse it.
    const overLimit = digestSized(MAX_CANONICAL_BYTES - base + 1);
    expect(overLimit.total).toBe(MAX_CANONICAL_BYTES + 1);
    expect(recordSize(overLimit.input)).toBeLessThan(MAX_RECORD_BYTES);
    expect(snapshotMeasure(overLimit.input).values).toBeLessThan(MAX_VALUES);
    expect(evaluateControls(atLimit.input).results.filter(r => r.disposition === "not_applicable")).toHaveLength(81);
    expectTooLarge(failureOf(() => evaluateControls(overLimit.input)));
  });

  it("accepts an assessment record at the record limit and refuses one byte more", () => {
    const sized = (size: number): ControlAssessment => grownTo(size, (n) => {
      const { digest: _digest, ...body } = assess();
      const grown = { ...body, notes: "n".repeat(n) };
      return { ...grown, digest: controlDigest(grown) } as ControlAssessment;
    });
    expect(() => assertControlAssessmentIntegrity(sized(MAX_RECORD_BYTES))).not.toThrow();
    expectRefusal(() => assertControlAssessmentIntegrity(sized(MAX_RECORD_BYTES + 1)), "CONTROL_ASSESSMENT_INTEGRITY");
  });

  it("returns results that do not alias the caller's input", () => {
    const s = fixture();
    const { results } = evaluateControls(s.input);
    const before = JSON.stringify(results);
    s.controls.met.ruleset.id = "changed";
    s.controls.met.scope.systemId = "changed";
    s.controls.met.scope.evidenceIds.push("changed");
    s.controls.outside.scope.workflowKind = "changed";
    Object.assign(s.approval.approver as object, { id: "changed" });
    expect(JSON.stringify(results)).toBe(before);
    const met = defined(results.find(r => r.criterionId === "met"), "met result");
    expect(Object.isFrozen(met.ruleset)).toBe(true);
    expect(Object.isFrozen(met.scope)).toBe(true);
    expect(Object.isFrozen(met.scope.evidenceIds)).toBe(true);
    const outside = defined(results.find(r => r.criterionId === "outside"), "outside result");
    const decision = (outside.applicability as { reviewerDecision?: { reviewer?: object } }).reviewerDecision;
    expect(decision?.reviewer).toBeDefined();
    expect(Object.isFrozen(decision?.reviewer)).toBe(true);
  });

  it("returns result records on a null prototype, as the snapshot did, and arrays as arrays", () => {
    const { results } = evaluateControls(fixture().input);
    const met = defined(results.find(r => r.criterionId === "met"), "met result");
    expect(Object.getPrototypeOf(met.scope)).toBeNull();
    expect(Object.getPrototypeOf(met.ruleset)).toBeNull();
    expect(Object.getPrototypeOf(met.scope.evidenceIds)).toBe(Array.prototype);
    const outside = defined(results.find(r => r.criterionId === "outside"), "outside result");
    expect(Object.getPrototypeOf(outside.applicability.reviewerDecision?.reviewer)).toBeNull();
    expect({ ...met.scope }).toEqual(fixture().controls.met.scope);
  });

  it("bounds the writer's policy and actor at the record limit, as the snapshot did", () => {
    const { input } = fixture();
    const granted = defined(input.policy.reviewers[0], "policy reviewer");
    const policyOf = (size: number) => grownTo(size, (n) => ({ ...input.policy, notes: "p".repeat(n) }));
    const actorOf = (size: number) => grownTo(size, (n) => ({ ...granted, notes: "a".repeat(n) }) as ControlActor);
    expect(() => assertControlWriter(policyOf(MAX_RECORD_BYTES), input.organizationId, granted)).not.toThrow();
    expectRefusal(() => assertControlWriter(policyOf(MAX_RECORD_BYTES + 1), input.organizationId, granted), "CONTROL_REVIEWER_UNAUTHORIZED");
    expect(() => assertControlWriter(input.policy, input.organizationId, actorOf(MAX_RECORD_BYTES))).not.toThrow();
    expectRefusal(() => assertControlWriter(input.policy, input.organizationId, actorOf(MAX_RECORD_BYTES + 1)), "CONTROL_REVIEWER_UNAUTHORIZED");
    // The refusal carries the writer's own status, not the digest budget's 413.
    const failure = failureOf(() => assertControlWriter(input.policy, input.organizationId, actorOf(MAX_RECORD_BYTES + 1)));
    expect(failure instanceof ControlAssessmentError && failure.statusCode).toBe(403);
  });

  it("bounds the evaluation input at the record limit, as the snapshot did", () => {
    const inputOf = (size: number) => grownTo(size, (n) => {
      const s = fixture();
      Object.assign(s.observation("met-scope").observation, { notes: "n".repeat(n) });
      return s.input;
    });
    expect(evaluateControls(inputOf(MAX_RECORD_BYTES)).results).toHaveLength(5);
    expectRefusal(() => evaluateControls(inputOf(MAX_RECORD_BYTES + 1)), "CONTROL_INVALID_INPUT");
  });
});

describe("control guards bound the walk and refuse values a digest cannot tell apart", () => {
  const writerRefuses = (extra: unknown) => {
    const { input } = fixture();
    const granted = defined(input.policy.reviewers[0], "policy reviewer");
    const actor = { ...granted, extra } as ControlActor;
    return () => assertControlWriter(input.policy, input.organizationId, actor);
  };
  const entries = (count: number): Record<string, number> => {
    const record: Record<string, number> = {};
    for (let i = 0; i < count; i += 1) record[`k${i}`] = i;
    return record;
  };

  it("refuses an array whose index-like key past the last index hides a hole", () => {
    const holed: unknown[] = ["x"];
    holed.length = 2;
    Object.assign(holed, { "4294967295": "y" });
    expect(isPlainDataTree(holed)).toBe(false);
    expectRefusal(writerRefuses(holed), "CONTROL_REVIEWER_UNAUTHORIZED");
    const atLength: unknown[] = [];
    atLength.length = 4294967295;
    Object.assign(atLength, { "4294967295": "y" });
    expect(isPlainDataTree(atLength)).toBe(false);
    expect(isPlainDataTree(["x", "y"])).toBe(true);
  });

  it("accepts an object or array at the entry limit and refuses one entry more", () => {
    // Own keys are counted as the snapshot counted them: an array's length key is one of them.
    expect(isPlainDataTree(entries(MAX_ENTRIES))).toBe(true);
    expect(isPlainDataTree(entries(MAX_ENTRIES + 1))).toBe(false);
    expect(isPlainDataTree(new Array<number>(MAX_ENTRIES - 1).fill(0))).toBe(true);
    expect(isPlainDataTree(new Array<number>(MAX_ENTRIES).fill(0))).toBe(false);
    expect(writerRefuses(entries(MAX_ENTRIES))).not.toThrow();
    expectRefusal(writerRefuses(entries(MAX_ENTRIES + 1)), "CONTROL_REVIEWER_UNAUTHORIZED");
    expect(writerRefuses(new Array<number>(MAX_ENTRIES - 1).fill(0))).not.toThrow();
    expectRefusal(writerRefuses(new Array<number>(MAX_ENTRIES).fill(0)), "CONTROL_REVIEWER_UNAUTHORIZED");
  });

  it("refuses NaN and the infinities, which digest as null, and explicit undefined", () => {
    for (const number of [NaN, Infinity, -Infinity]) {
      expect(isPlainDataTree({ value: number })).toBe(false);
      expectRefusal(writerRefuses(number), "CONTROL_REVIEWER_UNAUTHORIZED");
      const s = fixture();
      Object.assign(s.observation("met-scope").observation, { score: number });
      expectRefusal(() => evaluateControls(s.input), "CONTROL_INVALID_INPUT");
    }
    expect(isPlainDataTree({ value: undefined })).toBe(false);
    expect(isPlainDataTree({ value: -0, small: 5e-324, large: Number.MAX_VALUE })).toBe(true);
  });
});

describe("control guards refuse undefined array elements and walk the policy once", () => {
  it("refuses undefined array elements and undefined members alike, as the snapshot did", () => {
    for (const list of [[undefined], [1, undefined]]) {
      expect(isPlainDataTree(list)).toBe(false);
      const { input } = fixture();
      const granted = defined(input.policy.reviewers[0], "policy reviewer");
      const actor = { ...granted, list } as ControlActor;
      expectRefusal(() => assertControlWriter(input.policy, input.organizationId, actor), "CONTROL_REVIEWER_UNAUTHORIZED");
      const s = fixture();
      Object.assign(s.observation("met-scope").observation, { list });
      expectRefusal(() => evaluateControls(s.input), "CONTROL_INVALID_INPUT");
      // Both digests are recomputed, so only the walk's element check can refuse it.
      const record = assess();
      const request = { ...record.request, list } as ControlAssessment["request"];
      expectRefusal(() => assertControlAssessmentIntegrity(reseal({ ...record, request, requestDigest: controlDigest(request) })),
        "CONTROL_ASSESSMENT_INTEGRITY");
    }
    expect(isPlainDataTree({ a: undefined })).toBe(false);
    expect(isPlainDataTree({ a: null })).toBe(true);
    const s = fixture();
    Object.assign(s.observation("met-scope").observation, { note: undefined });
    expectRefusal(() => evaluateControls(s.input), "CONTROL_INVALID_INPUT");
    const control = fixture();
    Object.assign(control.observation("met-scope").observation, { note: null });
    expect(evaluateControls(control.input).results).toHaveLength(5);
  });

  it("walks the policy once per evaluation, not once per out-of-scope control", () => {
    // 200 out-of-scope controls, each approved, and a policy carrying 2,000 objects.
    // (The policy is digested once per such control, so it stays small enough for the
    // canonical budget.) A walk per control would make 200 * 2,000 Reflect.ownKeys calls.
    const controls = 200;
    const objects = 2_000;
    const s = exemptFixture(controls, 0);
    const extra: Record<string, object> = {};
    for (let i = 0; i < objects; i += 1) extra[`k${i}`] = {};
    Object.assign(s.input.policy, { extra });
    const limit = objects + 50 * controls;
    let results: ReturnType<typeof evaluateControls>["results"] = [];
    const walk = boundedWalk(() => { results = evaluateControls(s.input).results; }, limit);
    expect(walk.error).toBeUndefined();
    expect(walk.calls).toBeLessThan(limit);
    expect(results.filter(r => r.disposition === "not_applicable")).toHaveLength(controls + 1);
  });
});

function failureOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

function expectTooLarge(failure: unknown) {
  expectRefusedWith(failure, "CONTROL_INPUT_TOO_LARGE");
  expect(failure instanceof ControlAssessmentError && failure.statusCode).toBe(413);
}

// Replaces `target[key]` with a function that throws for the duration of `run`, then restores it.
function failureWhileThrowing(target: object, key: string, run: () => unknown): unknown {
  const original = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { value: () => { throw new TypeError(`${key} is unavailable`); }, configurable: true, writable: true });
  try {
    return failureOf(run);
  } finally {
    if (original) Object.defineProperty(target, key, original);
  }
}

describe("control guards refuse binary, boxed and namespace objects by brand", () => {
  const writerWith = (extra: unknown) => {
    const { input } = fixture();
    const granted = defined(input.policy.reviewers[0], "policy reviewer");
    return () => assertControlWriter(input.policy, input.organizationId, { ...granted, extra } as ControlActor);
  };

  it("refuses typed arrays and DataViews re-parented to Object.prototype", () => {
    const views: object[] = [new Uint8Array([1, 2]), new Float64Array(new SharedArrayBuffer(16)), new DataView(new ArrayBuffer(4))];
    for (const view of views) {
      Object.setPrototypeOf(view, Object.prototype);
      expect(isPlainDataTree(view)).toBe(false);
      expectRefusal(writerWith(view), "CONTROL_REVIEWER_UNAUTHORIZED");
    }
    // Control: a plain record with the same index keys is data.
    expect(isPlainDataTree({ "0": 1, "1": 2 })).toBe(true);
    expect(writerWith({ "0": 1, "1": 2 })).not.toThrow();
  });

  it("refuses an ArrayBuffer or SharedArrayBuffer re-parented to Object.prototype", () => {
    for (const buffer of [new ArrayBuffer(8), new SharedArrayBuffer(8)]) {
      Object.setPrototypeOf(buffer, Object.prototype);
      expect(isPlainDataTree(buffer)).toBe(false);
      expectRefusal(writerWith(buffer), "CONTROL_REVIEWER_UNAUTHORIZED");
    }
    expect(isPlainDataTree({})).toBe(true);
  });

  it("refuses a boxed primitive re-parented to Object.prototype that carries the granted fields", () => {
    const { input } = fixture();
    const granted = defined(input.policy.reviewers[0], "policy reviewer");
    for (const boxed of [new Boolean(false), new Number(0), Object(1n) as object, Object(Symbol("boxed")) as object]) {
      const actor = Object.assign(Object.setPrototypeOf(boxed, Object.prototype) as object, granted) as ControlActor;
      expect(isPlainDataTree(actor)).toBe(false);
      expectRefusal(() => assertControlWriter(input.policy, input.organizationId, actor), "CONTROL_REVIEWER_UNAUTHORIZED");
    }
    expect(() => assertControlWriter(input.policy, input.organizationId, Object.assign({}, granted))).not.toThrow();
  });

  it("refuses a module namespace object before any reflection on it", async () => {
    // Node's own import, so the namespace is the engine's object rather than a test-runner wrapper.
    // The loader is named explicitly: without it, Node 20 and 22 refuse an import inside evaluated code.
    const namespace = await (runInThisContext('import("node:path")', {
      importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
    }) as Promise<object>);
    expect(types.isModuleNamespaceObject(namespace)).toBe(true);
    let plain: boolean | undefined;
    const walk = boundedWalk(() => { plain = isPlainDataTree(namespace); }, 1000);
    expect(plain).toBe(false);
    expect(walk.calls).toBe(0);
    // Control: a plain record is reflected on, so the count above does observe the walk.
    const control = boundedWalk(() => { plain = isPlainDataTree({ sep: "/" }); }, 1000);
    expect(plain).toBe(true);
    expect(control.calls).toBe(1);
  });

  // JSON.rawJSON exists from Node 21. Where it is absent the test is skipped, so it never
  // passes vacuously where it is present.
  const rawJSON = (JSON as typeof JSON & { rawJSON?: (text: string) => object }).rawJSON;

  it.skipIf(typeof rawJSON !== "function")("refuses a raw JSON object as a member or as the actor", () => {
    const make = defined(rawJSON, "JSON.rawJSON");
    const { input } = fixture();
    // "1e400" is written out verbatim and read back as Infinity; "1" would read back as 1.
    for (const text of ["1e400", "1"]) {
      const raw = make(text);
      // In shape it is plain data: a frozen null-prototype record with one own string field.
      expect(Object.getPrototypeOf(raw)).toBeNull();
      expect(Object.isFrozen(raw)).toBe(true);
      expect(Object.keys(raw)).toEqual(["rawJSON"]);
      expect(isPlainDataTree(raw)).toBe(false);
      expect(isPlainDataTree({ extra: raw })).toBe(false);
      expectRefusal(writerWith(raw), "CONTROL_REVIEWER_UNAUTHORIZED");
      expectRefusal(() => assertControlWriter(input.policy, input.organizationId, raw as unknown as ControlActor),
        "CONTROL_REVIEWER_UNAUTHORIZED");
      const s = fixture();
      Object.assign(s.observation("met-scope").observation, { score: raw });
      expectRefusal(() => evaluateControls(s.input), "CONTROL_INVALID_INPUT");
    }
  });

  it("accepts a plain look-alike of a raw JSON object, on either prototype", () => {
    const lookAlikes: object[] = [
      { rawJSON: "1" },
      Object.freeze(Object.assign(Object.create(null) as Record<string, unknown>, { rawJSON: "1" })),
    ];
    for (const lookAlike of lookAlikes) {
      expect(isPlainDataTree(lookAlike)).toBe(true);
      expect(isPlainDataTree({ extra: lookAlike })).toBe(true);
      expect(writerWith(lookAlike)).not.toThrow();
      const s = fixture();
      Object.assign(s.observation("met-scope").observation, { score: lookAlike });
      expect(evaluateControls(s.input).results).toHaveLength(5);
    }
  });
});

describe("control guards turn a throw from reflection into their own refusal", () => {
  it.each([
    ["Reflect.ownKeys", Reflect, "ownKeys"],
    ["Object.getOwnPropertyDescriptor", Object, "getOwnPropertyDescriptor"],
    ["Object.getPrototypeOf", Object, "getPrototypeOf"],
  ] as Array<[string, object, string]>)("refuses with the guard's code when %s throws", (_name, target, key) => {
    const { input } = fixture();
    const granted = defined(input.policy.reviewers[0], "policy reviewer");
    const record = assess();
    const runs: Array<[() => unknown, string]> = [
      [() => assertControlWriter(input.policy, input.organizationId, granted), "CONTROL_REVIEWER_UNAUTHORIZED"],
      [() => evaluateControls(input), "CONTROL_INVALID_INPUT"],
      [() => assertControlAssessmentIntegrity(record), "CONTROL_ASSESSMENT_INTEGRITY"],
    ];
    for (const [run, code] of runs) {
      expectRefusedWith(failureWhileThrowing(target, key, run), code);
      // Control: with reflection restored, the same call is accepted.
      expect(failureOf(run)).toBeUndefined();
    }
  });
});

describe("control guards refuse an own __proto__ key as the snapshot did", () => {
  it("refuses a JSON-parsed __proto__ key in the writer's actor and in assessment input", () => {
    const { input } = fixture();
    const actor = JSON.parse('{"__proto__":{"x":1},"kind":"user","id":"reviewer-synthetic"}') as ControlActor;
    expect(Object.hasOwn(actor, "__proto__")).toBe(true);
    expectRefusal(() => assertControlWriter(input.policy, input.organizationId, actor), "CONTROL_REVIEWER_UNAUTHORIZED");
    const parsed = JSON.parse('{"kind":"user","id":"reviewer-synthetic"}') as ControlActor;
    expect(() => assertControlWriter(input.policy, input.organizationId, parsed)).not.toThrow();
    const s = fixture();
    Object.assign(s.observation("met-scope").observation, { extra: JSON.parse('{"__proto__":{"x":1}}') as unknown });
    expectRefusal(() => evaluateControls(s.input), "CONTROL_INVALID_INPUT");
    const control = fixture();
    Object.assign(control.observation("met-scope").observation, { extra: JSON.parse('{"x":1}') as unknown });
    expect(evaluateControls(control.input).results).toHaveLength(5);
  });
});

describe("control guards read decision fields as own properties", () => {
  // Installs a getter on Object.prototype for the duration of `run`, then removes it.
  function whilePolluted(key: string, value: unknown, run: () => unknown): unknown {
    Object.defineProperty(Object.prototype, key, { get: () => value, configurable: true });
    try {
      return failureOf(run);
    } finally {
      Reflect.deleteProperty(Object.prototype, key);
    }
  }

  it("refuses a writer actor whose id only an Object.prototype getter supplies", () => {
    const { input } = fixture();
    const granted = defined(input.policy.reviewers[0], "policy reviewer");
    const failure = whilePolluted("id", granted.id,
      () => assertControlWriter(input.policy, input.organizationId, { kind: granted.kind } as ControlActor));
    expectRefusedWith(failure, "CONTROL_REVIEWER_UNAUTHORIZED");
    // Control: the same actor with its own id of the granted reviewer, no pollution.
    expect(() => assertControlWriter(input.policy, input.organizationId, { kind: granted.kind, id: granted.id })).not.toThrow();
  });

  it("refuses a policy reviewer entry whose id only an Object.prototype getter supplies", () => {
    const { input } = fixture();
    const granted = defined(input.policy.reviewers[0], "policy reviewer");
    const policy = { ...input.policy, reviewers: [{ kind: granted.kind } as ControlActor] };
    const failure = whilePolluted("id", granted.id,
      () => assertControlWriter(policy, input.organizationId, { kind: granted.kind, id: granted.id }));
    expectRefusedWith(failure, "CONTROL_REVIEWER_UNAUTHORIZED");
    // Control: the same policy with the reviewer's own id, no pollution.
    expect(() => assertControlWriter(input.policy, input.organizationId, { kind: granted.kind, id: granted.id })).not.toThrow();
  });

  it("refuses an approval whose approver only an Object.prototype getter supplies", () => {
    const s = fixture();
    const granted = defined(s.input.policy.reviewers[0], "policy reviewer");
    expect(evaluateControls(s.input).results[3]?.disposition).toBe("not_applicable");
    delete s.approval.approver;
    const failure = whilePolluted("approver", { ...granted }, () => evaluateControls(s.input));
    expectRefusedWith(failure, "CONTROL_APPROVAL_NOT_EFFECTIVE");
  });
});

describe("control canonical size counts escaped bytes without building text", () => {
  it("counts every code unit, surrogate pairs, lone surrogates and numbers exactly", () => {
    const mismatches: unknown[] = [];
    for (let unit = 0; unit <= 0xffff; unit += 1) {
      const text = String.fromCharCode(unit);
      const expected = Buffer.byteLength(JSON.stringify(text), "utf8");
      if (canonicalByteLength(text) !== expected) mismatches.push(["value", unit, canonicalByteLength(text), expected]);
      const keyed = { [text]: 1 };
      if (canonicalByteLength(keyed) !== canonicalBytes(keyed)) mismatches.push(["key", unit, canonicalByteLength(keyed), canonicalBytes(keyed)]);
    }
    const strings = ["😀", "\ud800\ud800", "\udc00\ud800", "a\ud800", "\ud800a", "\udfff", "\ud83d", "x  \u007f\u0000"];
    const numbers = [0, -0, 1e21, -1e21, 1e-7, 5e-324, 123.456, Number.MAX_VALUE];
    for (const value of [...strings, ...numbers]) {
      const expected = Buffer.byteLength(JSON.stringify(value), "utf8");
      if (canonicalByteLength(value) !== expected) mismatches.push([value, canonicalByteLength(value), expected]);
    }
    expect(mismatches).toEqual([]);
  });

  it("is exact at the limit and saturates one byte under it, for strings, keys and members", () => {
    const text = "\"\\\n\u0001é\ud800\u{1F600}x";
    const exact = Buffer.byteLength(JSON.stringify(text), "utf8");
    expect(escapedStringBytes(text, exact)).toBe(exact);
    expect(escapedStringBytes(text, exact - 1)).toBeGreaterThan(exact - 1);
    expect(canonicalByteLength(text, exact)).toBe(exact);
    expect(canonicalByteLength(text, exact - 1)).toBe(exact);
    const record = { [text]: [text, { [text]: text }] };
    const recordBytes = defined(canonicalBytes(record), "record bytes");
    expect(canonicalByteLength(record, recordBytes)).toBe(recordBytes);
    expect(canonicalByteLength(record, recordBytes - 1)).toBe(recordBytes);
  });

  it("never builds the JSON text of a string or key to count it", () => {
    const value = { "k\"ey": ["v\n", "é", { inner: "\ud800" }], n: -0, b: true, z: null };
    const topString = "v\n\"é\ud800";
    const expected = canonicalBytes(value);
    const expectedTopString = canonicalBytes(topString);
    const stringify = JSON.stringify;
    let stringCalls = 0;
    let measured: number | undefined;
    let measuredTopString: number | undefined;
    const counting = (input: unknown, ...rest: unknown[]): unknown => {
      if (typeof input === "string") stringCalls += 1;
      return Reflect.apply(stringify, JSON, [input, ...rest]);
    };
    Object.defineProperty(JSON, "stringify", { value: counting, configurable: true, writable: true });
    try {
      measured = canonicalByteLength(value);
      measuredTopString = canonicalByteLength(topString);
    } finally {
      Object.defineProperty(JSON, "stringify", { value: stringify, configurable: true, writable: true });
    }
    expect(stringCalls).toBe(0);
    expect(measured).toBe(expected);
    expect(measuredTopString).toBe(expectedTopString);
  });

  it("answers a string longer than the budget from its length, before reading a character", () => {
    const charCodeAt = String.prototype.charCodeAt;
    let reads = 0;
    let readsWhenTooLong = -1;
    let tooLong: number | undefined;
    let fitting: number | undefined;
    const counting = function (this: string, index: number): number {
      reads += 1;
      return charCodeAt.call(this, index);
    };
    Object.defineProperty(String.prototype, "charCodeAt", { value: counting, configurable: true, writable: true });
    try {
      tooLong = canonicalByteLength("x".repeat(1000), 100);
      readsWhenTooLong = reads;
      fitting = canonicalByteLength("x".repeat(50), 100);
    } finally {
      Object.defineProperty(String.prototype, "charCodeAt", { value: charCodeAt, configurable: true, writable: true });
    }
    expect(tooLong).toBe(101);
    expect(readsWhenTooLong).toBe(0);
    // Control: a string that may fit is read, so the count does observe the reads.
    expect(fitting).toBe(52);
    expect(reads).toBeGreaterThan(0);
  });

  it("stops counting once over, and counts each string only against what is left of the limit", () => {
    const charCodeAt = String.prototype.charCodeAt;
    let reads = 0;
    const counting = function (this: string, index: number): number {
      reads += 1;
      return charCodeAt.call(this, index);
    };
    const readsFor = (run: () => unknown): { reads: number; answer: unknown } => {
      reads = 0;
      Object.defineProperty(String.prototype, "charCodeAt", { value: counting, configurable: true, writable: true });
      try {
        return { answer: run(), reads };
      } finally {
        Object.defineProperty(String.prototype, "charCodeAt", { value: charCodeAt, configurable: true, writable: true });
      }
    };
    // 60 quotes fit by length (62 <= 100), but the 50th takes the escaped count to 102.
    const quotes = readsFor(() => escapedStringBytes('"'.repeat(60), 100));
    expect(quotes.answer).toBeGreaterThan(100);
    expect(quotes.reads).toBe(50);
    // {"a":<50 x>,...}: "a" and its value take 58 of 60, so "b"'s value is over by its length alone.
    const members = readsFor(() => canonicalByteLength({ a: "x".repeat(50), b: "x".repeat(50) }, 60));
    expect(members.answer).toBe(61);
    expect(members.reads).toBeLessThan(100);
    // Across digests of one call: after 50 of 100 bytes, a 62-byte string is over by its length alone.
    const budget = canonicalBudget(100);
    expect(budget("x".repeat(48))).toBeUndefined();
    const second = readsFor(() => budget("x".repeat(60)));
    expect(second.answer).toBe("Control data exceeds the canonical size limit");
    expect(second.reads).toBe(0);
  });

  it("refuses a string whose escaped form passes a reduced limit, and accepts one that fits", () => {
    // 49 quote characters escape to 98 bytes, plus the two quotes: exactly 100.
    expect(canonicalBudget(100)('"'.repeat(49))).toBeUndefined();
    expect(canonicalBudget(100)('"'.repeat(50))).toBe("Control data exceeds the canonical size limit");
    expect(canonicalBudget(100)({ note: '"'.repeat(1_000_000) })).toBe("Control data exceeds the canonical size limit");
    // Across digests of one call: 50 bytes, then 51 more, is one over 100.
    const shared = canonicalBudget(100);
    expect(shared("x".repeat(48))).toBeUndefined();
    expect(shared("x".repeat(49))).toBe("Control data exceeds the canonical size limit");
  });

  it("refuses an evaluation whose one string escapes past the record limit, and accepts it unescaped", () => {
    const s = fixture();
    // Each quote escapes to two bytes, so this string alone is over the record limit only once escaped.
    Object.assign(s.observation("met-scope").observation, { note: '"'.repeat(MAX_RECORD_BYTES / 2 + 1) });
    expectRefusal(() => evaluateControls(s.input), "CONTROL_INVALID_INPUT");
    const control = fixture();
    Object.assign(control.observation("met-scope").observation, { note: "n".repeat(MAX_RECORD_BYTES / 2 + 1) });
    expect(evaluateControls(control.input).results).toHaveLength(5);
  });
});

describe("control guard limits and checks, each isolated", () => {
  it("pins the walk and size limits as literals", () => {
    expect(MAX_DEPTH).toBe(32);
    expect(MAX_CANONICAL_BYTES).toBe(8 * 1024 * 1024);
    expect(MAX_ENTRIES).toBe(10_000);
    expect(MAX_VALUES).toBe(200_000);
    expect(MAX_RECORD_BYTES).toBe(1_000_000);
    // The root is at depth 0, so nested(31) under it puts its innermost object at depth 32.
    expect(isPlainDataTree({ extra: nested(31) })).toBe(true);
    expect(isPlainDataTree({ extra: nested(32) })).toBe(false);
    // {"":"..."}: braces, the empty key, its colon and the string's quotes are 7 of the bytes.
    expect(isPlainDataTree({ "": "x".repeat(1_000_000 - 2 - 5) })).toBe(true);
    expect(isPlainDataTree({ "": "x".repeat(1_000_000 - 2 - 4) })).toBe(false);
    // 10 arrays of 9,999 references to {"":0}: 1 + 10 * (1 + 9,999 * 2) = 199,991 values,
    // under 900 KB under both size measures, so 9 scalar keys fit at 200,000 and 10 pass it.
    const row = new Array<unknown>(9_999).fill({ "": 0 });
    const ten: Record<string, unknown> = {};
    for (let i = 0; i < 10; i += 1) ten[`a${i}`] = row;
    const atValues: Record<string, unknown> = { ...ten };
    for (let i = 0; i < 9; i += 1) atValues[`n${i}`] = 0;
    expect(isPlainDataTree(atValues)).toBe(true);
    expect(isPlainDataTree({ ...atValues, n9: 0 })).toBe(false);
    expect(canonicalBudget()("x".repeat(8 * 1024 * 1024 - 2))).toBeUndefined();
    expect(canonicalBudget()("x".repeat(8 * 1024 * 1024 - 1))).toBe("Control data exceeds the canonical size limit");
  });

  it("charges commas between object members and array elements at the record byte limit", () => {
    // {"":"x…","a":0}: 13 bytes plus n, lower is n + 8, so only the comma pushes bytes past MAX_RECORD_BYTES.
    expect(isPlainDataTree({ "": "x".repeat(MAX_RECORD_BYTES - 13), a: 0 })).toBe(true);
    expect(isPlainDataTree({ "": "x".repeat(MAX_RECORD_BYTES - 12), a: 0 })).toBe(false);
    // ["\"\"…","x…"]: 10 quotes escape to 20 bytes, so bytes = n + 27 while lower = n + 23.
    expect(isPlainDataTree(['"'.repeat(10), "x".repeat(MAX_RECORD_BYTES - 27)])).toBe(true);
    expect(isPlainDataTree(['"'.repeat(10), "x".repeat(MAX_RECORD_BYTES - 26)])).toBe(false);
  });

  it("refuses a cycle at once, before the depth cap could answer", () => {
    const { input } = fixture();
    const granted = defined(input.policy.reviewers[0], "policy reviewer");
    const actor: Record<string, unknown> = { ...granted };
    actor.self = actor;
    let plain: boolean | undefined;
    const walk = boundedWalk(() => { plain = isPlainDataTree(actor); }, 1000);
    expect(plain).toBe(false);
    // One object reflected on; the depth cap alone would reflect on MAX_DEPTH of them.
    expect(walk.calls).toBe(1);
    expectRefusal(() => assertControlWriter(input.policy, input.organizationId, actor as ControlActor), "CONTROL_REVIEWER_UNAUTHORIZED");
  });

  it("refuses an array whose prototype was changed", () => {
    const { input } = fixture();
    const granted = defined(input.policy.reviewers[0], "policy reviewer");
    class Items extends Array<string> {}
    const lists: unknown[] = [
      Object.setPrototypeOf(["x"], Object.prototype) as unknown,
      Object.setPrototypeOf(["x"], null) as unknown,
      Object.setPrototypeOf(["x"], Items.prototype) as unknown,
    ];
    for (const list of lists) {
      expect(Array.isArray(list)).toBe(true);
      expect(isPlainDataTree({ list })).toBe(false);
      expectRefusal(() => assertControlWriter(input.policy, input.organizationId, { ...granted, list } as ControlActor),
        "CONTROL_REVIEWER_UNAUTHORIZED");
    }
    expect(isPlainDataTree({ list: ["x"] })).toBe(true);
  });

  it("measures data once per call however many digests charge it, and charges it every time", () => {
    const value = sharedDag(10).root;
    const budget = canonicalBudget();
    const answers: unknown[] = [];
    const first = boundedWork(() => answers.push(budget(value)), 100000);
    const second = boundedWork(() => answers.push(budget(value)), 100000);
    expect(first.error).toBeUndefined();
    expect(second.error).toBeUndefined();
    expect(answers).toEqual([undefined, undefined]);
    expect(first.calls).toBeGreaterThan(0);
    expect(second.calls).toBe(0);
    // {"a":"xxxxxxxxxx"} is 18 bytes: once fits in 30, twice does not.
    const small = canonicalBudget(30);
    const record = { a: "x".repeat(10) };
    expect(small(record)).toBeUndefined();
    expect(small(record)).toBe("Control data exceeds the canonical size limit");
  });

  it("charges the exemption binding digest, exactly at the limit and one byte over", () => {
    // 81 out-of-scope controls: each digests its rule, its binding body, its approval and the
    // policy, then the input is digested once.
    const base = digestSized(0).total;
    const atLimit = digestSized(MAX_CANONICAL_BYTES - base);
    expect(atLimit.total).toBe(MAX_CANONICAL_BYTES);
    expect(evaluateControls(atLimit.input).results.filter(r => r.disposition === "not_applicable")).toHaveLength(81);
    const overLimit = digestSized(MAX_CANONICAL_BYTES - base + 1);
    expect(overLimit.total).toBe(MAX_CANONICAL_BYTES + 1);
    // Without the binding bodies' charge the total would fit, so only that charge can refuse it.
    expect(overLimit.total - overLimit.bindings).toBeLessThan(MAX_CANONICAL_BYTES);
    expectTooLarge(failureOf(() => evaluateControls(overLimit.input)));
  });
});

describe("control guards hold without the realm's iterators and refuse functions anywhere", () => {
  // Replaces Array.prototype[Symbol.iterator] with an empty iterator for the duration of `run`.
  function withEmptyIterator(run: () => unknown): unknown {
    const original = Object.getOwnPropertyDescriptor(Array.prototype, Symbol.iterator);
    Object.defineProperty(Array.prototype, Symbol.iterator, {
      value: () => ({ next: () => ({ done: true, value: undefined }) }), configurable: true, writable: true });
    try {
      return failureOf(run);
    } finally {
      if (original) Object.defineProperty(Array.prototype, Symbol.iterator, original);
    }
  }

  it("still refuses an actor carrying a bigint or symbol when array iteration yields nothing", () => {
    const { input } = fixture();
    const granted = defined(input.policy.reviewers[0], "policy reviewer");
    for (const extra of [1n, Symbol("extra")] as unknown[]) {
      const actor = { ...granted, extra } as ControlActor;
      expectRefusedWith(withEmptyIterator(() => assertControlWriter(input.policy, input.organizationId, actor)),
        "CONTROL_REVIEWER_UNAUTHORIZED");
    }
    // Control: unpatched, the sibling without the extra member is accepted.
    expect(failureOf(() => assertControlWriter(input.policy, input.organizationId, { ...granted }))).toBeUndefined();
  });

  it("refuses a function with no own keys and a plain prototype, as a member or as the actor", () => {
    const { input } = fixture();
    const granted = defined(input.policy.reviewers[0], "policy reviewer");
    const bare = (): boolean => true;
    Reflect.deleteProperty(bare, "name");
    Reflect.deleteProperty(bare, "length");
    Object.setPrototypeOf(bare, Object.prototype);
    expect(Reflect.ownKeys(bare)).toEqual([]);
    expect(isPlainDataTree({ extra: bare })).toBe(false);
    expectRefusal(() => assertControlWriter(input.policy, input.organizationId, { ...granted, extra: bare } as ControlActor),
      "CONTROL_REVIEWER_UNAUTHORIZED");
    expectRefusal(() => assertControlWriter(input.policy, input.organizationId, bare as unknown as ControlActor),
      "CONTROL_REVIEWER_UNAUTHORIZED");
    // Control: a plain record with no own keys in the same place is accepted.
    expect(() => assertControlWriter(input.policy, input.organizationId, { ...granted, extra: {} } as ControlActor)).not.toThrow();
  });
});

describe("control guards read each decision field as an own property, whatever a prototype supplies", () => {
  function whilePolluted(key: string, value: unknown, run: () => unknown): { failure: unknown; result: unknown } {
    Object.defineProperty(Object.prototype, key, { get: () => value, configurable: true });
    let result: unknown;
    try {
      const failure = failureOf(() => { result = run(); });
      return { failure, result };
    } finally {
      Reflect.deleteProperty(Object.prototype, key);
    }
  }

  it("refuses a sealed reviewer decision whose reviewer id only a prototype getter supplies", () => {
    const record = assess();
    expect(() => assertControlAssessmentIntegrity(record)).not.toThrow();
    const results = record.results.map(result => {
      const decision = result.applicability.reviewerDecision;
      return decision === undefined ? result
        : { ...result, applicability: { ...result.applicability, reviewerDecision: { ...decision, reviewer: { kind: decision.reviewer.kind } } } };
    });
    const spoof = reseal({ ...record, results } as unknown as ControlAssessment);
    const { failure } = whilePolluted("id", "reviewer-synthetic", () => assertControlAssessmentIntegrity(spoof));
    expectRefusedWith(failure, "CONTROL_ASSESSMENT_INTEGRITY");
  });

  it("does not take scope evidence details from a prototype getter", () => {
    const s = fixture();
    const details = s.observation("met-scope").observation.details as Record<string, unknown>;
    const systemId = details.systemId;
    delete details.systemId;
    const { failure, result } = whilePolluted("systemId", systemId, () => evaluateControls(s.input));
    expect(failure).toBeUndefined();
    expect((result as ReturnType<typeof evaluateControls>).results[0]?.disposition).toBe("unable_to_determine");
    // Control: the same details with their own systemId, no pollution.
    details.systemId = systemId;
    expect(evaluateControls(s.input).results[0]?.disposition).toBe("met");
  });

  it.each(["expiresAt", "resolvedAt"] as const)("refuses an approval whose %s only a prototype getter supplies", (key) => {
    const s = fixture();
    expect(evaluateControls(s.input).results[3]?.disposition).toBe("not_applicable");
    const value = s.approval[key];
    delete (s.approval as Partial<ControlApproval>)[key];
    const { failure } = whilePolluted(key, value, () => evaluateControls(s.input));
    expectRefusedWith(failure, "CONTROL_APPROVAL_NOT_EFFECTIVE");
  });
});

describe("control canonical size counts each array element and record member exactly", () => {
  it("matches the canonical text for mixed arrays and records, and is exact at its own limit", () => {
    const values: unknown[] = [
      ["a", { b: "c", u: undefined, d: [1, "e"] }, undefined, "é\"", [], {}, "last"],
      { s: "x", n: { m: ["y", undefined, { z: "w" }] }, u: undefined, e: [], t: "é\"" },
      [{ a: undefined }, [undefined], "tail"],
      { first: undefined, nested: { deep: [[], {}, "v"] }, "k\"é": "end" },
    ];
    for (const value of values) {
      const exact = Buffer.byteLength(JSON.stringify(value), "utf8");
      expect(canonicalByteLength(value)).toBe(exact);
      expect(canonicalByteLength(value, exact)).toBe(exact);
      expect(canonicalByteLength(value, exact - 1)).toBe(exact);
    }
    expect(canonicalByteLength(values[0])).toBe(52);
    expect(canonicalByteLength(values[1])).toBe(58);
  });
});
