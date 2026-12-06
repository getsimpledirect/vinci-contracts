import { describe, expect, it } from "vitest";
import { assertSchemaMetaComplete } from "@getsimpledirect/vinci-contracts";
import {
  assertControlAssessmentIntegrity,
  assertControlWriter,
  CONTROL_ASSESSMENT_REQUEST_SCHEMA_META,
  CONTROL_ASSESSMENT_SCHEMA_META,
  ControlAssessmentError,
  controlBindingDigest,
  controlDigest,
  evaluateControls,
  type ControlApproval,
  type ControlAssessment,
  type ControlEvidence,
  type ControlInput,
  type ControlRuleset,
} from "./index.ts";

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
});
