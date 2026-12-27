import { describe, expect, it } from "vitest";
import {
  assertControlAssessmentIntegrity,
  assertControlReassessmentReceipt,
  assertControlTransitionApplyRequest,
  assertControlWriter,
  ControlAssessmentError,
  controlBindingDigest,
  controlDigest,
  evaluateControls,
  type ControlActor,
  type ControlApproval,
  type ControlAssessment,
  type ControlEvidence,
  type ControlInput,
  type ControlReassessmentReceipt,
  type ControlRuleset,
} from "./index.ts";
import { defineArrayItem, isPlainDataTree } from "./control-plain.ts";
import { escapedStringBytes } from "./control-canonical-size.ts";

const asOf = "2026-12-03T12:00:00.000Z";
const resolvedAt = "2026-12-03T11:00:00.000Z";
const expiresAt = "2026-12-03T13:00:00.000Z";
const shorterExpiry = "2026-12-03T12:30:00.000Z";

function fixture() {
  const organizationId = "org-intrinsics";
  const jobId = "job-intrinsics";
  const systemId = "system-intrinsics";
  const snapshotDigest = "a".repeat(64);
  const reviewer: ControlActor = { kind: "user", id: "reviewer-intrinsics" };
  const rule: ControlRuleset = {
    id: "rule-intrinsics",
    version: 1,
    appliesTo: ["primary-workflow"],
    requiredChecks: ["primary", "secondary"],
  };
  const ruleset = { id: rule.id, version: rule.version, digest: controlDigest(rule) };
  const evidence: ControlEvidence[] = [];

  function control(criterionId: string, outcomes: readonly [string | null, string | null], workflowKind = "primary-workflow"): ControlInput {
    const scopeEvidenceId = `${criterionId}-scope`;
    evidence.push({
      id: scopeEvidenceId,
      criterionIds: [criterionId],
      outcome: "supports",
      reliability: "strong",
      observation: { details: { systemId, snapshotDigest, workflowKind } },
    });
    const checkEvidence: ControlInput["checkEvidence"] = {};
    if (workflowKind === "primary-workflow") {
      for (let i = 0; i < rule.requiredChecks.length; i += 1) {
        const checkId = rule.requiredChecks[i] as string;
        const outcome = outcomes[i];
        const id = `${criterionId}-${checkId}`;
        checkEvidence[checkId] = outcome ? id : null;
        if (outcome) {
          evidence.push({
            id,
            criterionIds: [criterionId],
            outcome,
            reliability: "strong",
            observation: { details: { controlCheckId: checkId, systemId, snapshotDigest, rulesetDigest: ruleset.digest } },
          });
        }
      }
    }
    return {
      criterionId,
      ruleset: { ...ruleset },
      scope: { systemId, snapshotDigest, workflowKind, evidenceIds: [scopeEvidenceId] },
      checkEvidence,
    };
  }

  const controls = [
    control("met", ["supports", "supports"]),
    control("partial", ["supports", "contradicts"]),
    control("failed", ["contradicts", "contradicts"]),
    control("outside", [null, null], "adjacent-workflow"),
    control("uncertain", ["supports", null]),
  ];
  const outside = controls[3] as ControlInput;
  outside.applicabilityReason = " Outside the configured workflow. ";
  outside.reviewerApprovalId = "approval-intrinsics";
  const bindingDigest = controlBindingDigest(outside);
  const approval: ControlApproval = {
    id: "approval-intrinsics",
    organizationId,
    jobId,
    status: "GRANTED",
    approver: { ...reviewer },
    requestedAction: { action: "control_not_applicable", bindingDigest },
    scope: { environment: "synthetic-control-assessment", bindingDigest },
    resolution: { scope: { action: "control_not_applicable", environment: "synthetic-control-assessment", expires_at: shorterExpiry } },
    expiresAt,
    resolvedAt,
    version: 2,
  };
  const input: Parameters<typeof evaluateControls>[0] = {
    organizationId,
    jobId,
    snapshotDigest,
    asOf,
    request: { schemaVersion: "1.0.0", requestId: "request-intrinsics", expectedVersion: 0, controls },
    policy: { id: "policy-intrinsics", version: 1, organizationId, reviewers: [{ ...reviewer }], rulesets: [rule] },
    criterionIds: ["met", "partial", "failed", "outside", "uncertain"],
    evidence,
    approvals: [approval],
  };
  return { input, reviewer };
}

function buildAssessment(input: Parameters<typeof evaluateControls>[0]): ControlAssessment {
  const { results, inputDigest } = evaluateControls(input);
  const body: Omit<ControlAssessment, "digest"> = {
    schemaVersion: "1.0.0",
    organizationId: input.organizationId,
    jobId: input.jobId,
    version: 1,
    priorDigest: null,
    request: input.request,
    requestDigest: controlDigest(input.request),
    policyDigest: controlDigest(input.policy),
    inputDigest,
    evaluatedAt: input.asOf,
    results,
  };
  return { ...body, digest: controlDigest(body) };
}

function buildReceipt(): ControlReassessmentReceipt {
  const body: Omit<ControlReassessmentReceipt, "digest"> = {
    schemaVersion: "1.0.0",
    transitionId: "transition-intrinsics",
    caseId: "case-intrinsics",
    jobId: "job-intrinsics",
    fromPolicyVersion: 1,
    policyVersion: 2,
    priorAssessmentVersion: 1,
    assessmentVersion: 2,
    priorAssessmentDigest: "a".repeat(64),
    assessmentDigest: "b".repeat(64),
    planDigest: "c".repeat(64),
    approvalId: "approval-intrinsics",
    approvalDigest: "d".repeat(64),
    approver: { kind: "user", id: "reviewer-intrinsics" },
    recordedAt: "2026-12-03T12:00:00.000Z",
  };
  return { ...body, digest: controlDigest(body) };
}

function outcomeOf<T>(run: () => T): { ok: true; value: T } | { ok: false; code: string; statusCode?: number } {
  try {
    return { ok: true, value: run() };
  } catch (error) {
    if (error instanceof ControlAssessmentError) {
      return { ok: false, code: error.code, statusCode: error.statusCode };
    }
    throw error;
  }
}

function withPatchedProperty<T>(target: object, key: PropertyKey, descriptor: PropertyDescriptor, run: () => T): T {
  const original = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, descriptor);
  try {
    return run();
  } finally {
    if (original) Object.defineProperty(target, key, original);
    else Reflect.deleteProperty(target, key);
  }
}

describe("control guards under patched realm intrinsics (#62)", () => {
  it("vector 1: matches stock decisions when Array.prototype[Symbol.iterator] is suppressed or throws", () => {
    const { input, reviewer } = fixture();
    const assessment = buildAssessment(input);
    const receipt = buildReceipt();
    const request = { proposalId: "proposal-intrinsics", idempotencyKey: "idem-intrinsics" };

    const stockEval = evaluateControls(input);
    const stockWriter = outcomeOf(() => assertControlWriter(input.policy, input.organizationId, reviewer));
    const stockIntegrity = outcomeOf(() => assertControlAssessmentIntegrity(assessment));
    const stockRequest = outcomeOf(() => assertControlTransitionApplyRequest(request));
    const stockReceipt = outcomeOf(() => assertControlReassessmentReceipt(receipt));

    const patches = [
      () => ({ next: () => ({ done: true, value: undefined }) }),
      () => { throw new Error("iterator suppressed"); },
    ];
    for (const patch of patches) {
      const results = withPatchedProperty(Array.prototype, Symbol.iterator, { value: patch, configurable: true, writable: true }, () => ({
        writer: outcomeOf(() => assertControlWriter(input.policy, input.organizationId, reviewer)),
        evaluation: evaluateControls(input),
        integrity: outcomeOf(() => assertControlAssessmentIntegrity(assessment)),
        request: outcomeOf(() => assertControlTransitionApplyRequest(request)),
        receipt: outcomeOf(() => assertControlReassessmentReceipt(receipt)),
      }));
      expect(results.writer).toEqual(stockWriter);
      expect(results.evaluation).toEqual(stockEval);
      expect(results.integrity).toEqual(stockIntegrity);
      expect(results.request).toEqual(stockRequest);
      expect(results.receipt).toEqual(stockReceipt);
    }

    // Per-caller Symbol.iterator is an own symbol key, so isPlainDataTree refuses it.
    const badReviewers = [...input.policy.reviewers];
    Object.defineProperty(badReviewers, Symbol.iterator, {
      value: () => ({ next: () => ({ done: true, value: undefined }) }),
      configurable: true,
    });
    expect(isPlainDataTree(badReviewers)).toBe(false);
    expect(outcomeOf(() => assertControlWriter({ ...input.policy, reviewers: badReviewers }, input.organizationId, reviewer)))
      .toEqual({ ok: false, code: "CONTROL_REVIEWER_UNAUTHORIZED", statusCode: 403 });
  });

  it("vector 2: ignores patched Array.prototype methods and refuses per-receiver patches", () => {
    const { input, reviewer } = fixture();
    const assessment = buildAssessment(input);
    const receipt = buildReceipt();
    const stockEval = evaluateControls(input);
    const outsider: ControlActor = { kind: "user", id: "outsider" };

    for (const forced of [true, false]) {
      const results = withPatchedProperty(Array.prototype, "some", { value: () => forced, configurable: true, writable: true }, () =>
        withPatchedProperty(Array.prototype, "every", { value: () => forced, configurable: true, writable: true }, () =>
          withPatchedProperty(Array.prototype, "includes", { value: () => forced, configurable: true, writable: true }, () =>
            withPatchedProperty(Array.prototype, "find", { value: () => undefined, configurable: true, writable: true }, () =>
              withPatchedProperty(Array.prototype, "filter", { value: () => [], configurable: true, writable: true }, () =>
                withPatchedProperty(Array.prototype, "map", { value: () => [], configurable: true, writable: true }, () =>
                  withPatchedProperty(Array.prototype, "sort", { value: function (this: unknown[]) { return this; }, configurable: true, writable: true }, () => ({
                    writer: outcomeOf(() => assertControlWriter(input.policy, input.organizationId, reviewer)),
                    outsider: outcomeOf(() => assertControlWriter(input.policy, input.organizationId, outsider)),
                    evaluation: evaluateControls(input),
                    integrity: outcomeOf(() => assertControlAssessmentIntegrity(assessment)),
                    receipt: outcomeOf(() => assertControlReassessmentReceipt(receipt)),
                  })),
                ),
              ),
            ),
          ),
        ),
      );
      expect(results.writer).toEqual({ ok: true, value: undefined });
      expect(results.outsider).toEqual({ ok: false, code: "CONTROL_REVIEWER_UNAUTHORIZED", statusCode: 403 });
      expect(results.evaluation).toEqual(stockEval);
      expect(results.integrity).toEqual({ ok: true, value: undefined });
      expect(results.receipt).toEqual({ ok: true, value: undefined });
    }

    for (const method of ["some", "every"] as const) {
      const poisoned = [...input.policy.reviewers];
      Object.defineProperty(poisoned, method, { value: () => true, configurable: true });
      expect(isPlainDataTree(poisoned)).toBe(false);
      expect(outcomeOf(() => assertControlWriter({ ...input.policy, reviewers: poisoned }, input.organizationId, outsider)))
        .toEqual({ ok: false, code: "CONTROL_REVIEWER_UNAUTHORIZED", statusCode: 403 });
    }
  });

  it("vector 3: rejects inherited Object.prototype.recordedAt and keeps Object.prototype.toJSON fail-closed", () => {
    const { input, reviewer } = fixture();
    const assessment = buildAssessment(input);
    const receipt = buildReceipt();
    const { recordedAt: _dropped, digest: _digest, ...withoutRecordedAt } = receipt;
    // Keep exact RECEIPT_KEYS count using an unrelated own key so only Object.hasOwn blocks inherited recordedAt.
    const substitutedBody = { ...withoutRecordedAt, extraKey: "substitute" };
    const missingRecordedAt = { ...substitutedBody, digest: controlDigest(substitutedBody) } as unknown as ControlReassessmentReceipt;

    const recordedAtResults = withPatchedProperty(
      Object.prototype,
      "recordedAt",
      { value: "2026-12-03T12:00:00.000Z", configurable: true, writable: true },
      () =>
        withPatchedProperty(Array.prototype, "every", { value: () => true, configurable: true, writable: true }, () => ({
          writer: outcomeOf(() => assertControlWriter(input.policy, input.organizationId, reviewer)),
          evaluation: evaluateControls(input),
          integrity: outcomeOf(() => assertControlAssessmentIntegrity(assessment)),
          receipt: outcomeOf(() => assertControlReassessmentReceipt(receipt)),
          missing: outcomeOf(() => assertControlReassessmentReceipt(missingRecordedAt)),
        })),
    );
    expect(recordedAtResults.writer).toEqual({ ok: true, value: undefined });
    expect(recordedAtResults.evaluation.results).toHaveLength(5);
    expect(recordedAtResults.integrity).toEqual({ ok: true, value: undefined });
    expect(recordedAtResults.receipt).toEqual({ ok: true, value: undefined });
    expect(recordedAtResults.missing).toEqual({ ok: false, code: "TRANSITION_RECEIPT_INTEGRITY", statusCode: 400 });

    const toJsonResults = withPatchedProperty(
      Object.prototype,
      "toJSON",
      { value: () => ({ spoofed: true }), configurable: true, writable: true },
      () => ({
        // assertControlWriter does not digest, so its stock decision is unchanged.
        writer: outcomeOf(() => assertControlWriter(input.policy, input.organizationId, reviewer)),
        // Digesting guards refuse with 413 whenever Object.prototype defines toJSON (#67).
        evaluation: outcomeOf(() => evaluateControls(input)),
        integrity: outcomeOf(() => assertControlAssessmentIntegrity(assessment)),
        receipt: outcomeOf(() => assertControlReassessmentReceipt(receipt)),
      }),
    );
    expect(toJsonResults.writer).toEqual({ ok: true, value: undefined });
    expect(toJsonResults.evaluation).toEqual({ ok: false, code: "CONTROL_INPUT_TOO_LARGE", statusCode: 413 });
    expect(toJsonResults.integrity).toEqual({ ok: false, code: "CONTROL_INPUT_TOO_LARGE", statusCode: 413 });
    expect(toJsonResults.receipt).toEqual({ ok: false, code: "CONTROL_INPUT_TOO_LARGE", statusCode: 413 });
  });

  it("vector 4: ignores an Array.prototype['2'] setter across walk, evaluation, and receipt checks", () => {
    const { input, reviewer } = fixture();
    const assessment = buildAssessment(input);
    const receipt = buildReceipt();
    const stockEval = evaluateControls(input);
    let setterHits = 0;

    const deepTree = { a: { b: { c: [1, 2, 3] } } };
    const results = withPatchedProperty(
      Array.prototype,
      "2",
      {
        get() { return undefined; },
        set() {
          setterHits += 1;
          throw new Error("Array.prototype['2'] setter invoked");
        },
        configurable: true,
      },
      () => ({
        plain: isPlainDataTree(deepTree),
        writer: outcomeOf(() => assertControlWriter(input.policy, input.organizationId, reviewer)),
        evaluation: evaluateControls(input),
        integrity: outcomeOf(() => assertControlAssessmentIntegrity(assessment)),
        receipt: outcomeOf(() => assertControlReassessmentReceipt(receipt)),
      }),
    );

    expect(setterHits).toBe(0);
    expect(results.plain).toBe(true);
    expect(results.writer).toEqual({ ok: true, value: undefined });
    expect(results.evaluation).toEqual(stockEval);
    expect(results.integrity).toEqual({ ok: true, value: undefined });
    expect(results.receipt).toEqual({ ok: true, value: undefined });
  });

  it("vector 4b: ignores Object.prototype.get/set when defineArrayItem defines array elements", () => {
    const { input, reviewer } = fixture();
    const assessment = buildAssessment(input);
    const receipt = buildReceipt();
    const stockEval = evaluateControls(input);
    const target: unknown[] = [];
    let protoHits = 0;

    const origGet = Object.getOwnPropertyDescriptor(Object.prototype, "get");
    const origSet = Object.getOwnPropertyDescriptor(Object.prototype, "set");
    const makeDesc = (value: unknown): PropertyDescriptor => {
      const d = Object.create(null) as PropertyDescriptor;
      d.value = value;
      d.configurable = true;
      d.writable = true;
      return d;
    };

    Object.defineProperty(Object.prototype, "get", makeDesc(() => {
      protoHits += 1;
      throw new Error("Object.prototype.get invoked");
    }));
    Object.defineProperty(Object.prototype, "set", makeDesc(() => {
      protoHits += 1;
      throw new Error("Object.prototype.set invoked");
    }));

    let results: {
      writer: ReturnType<typeof outcomeOf>;
      evaluation: ReturnType<typeof evaluateControls>;
      integrity: ReturnType<typeof outcomeOf>;
      receipt: ReturnType<typeof outcomeOf>;
    };
    try {
      defineArrayItem(target, 0, "safe");
      results = {
        writer: outcomeOf(() => assertControlWriter(input.policy, input.organizationId, reviewer)),
        evaluation: evaluateControls(input),
        integrity: outcomeOf(() => assertControlAssessmentIntegrity(assessment)),
        receipt: outcomeOf(() => assertControlReassessmentReceipt(receipt)),
      };
    } finally {
      if (origGet) {
        const d = Object.create(null) as PropertyDescriptor;
        Object.assign(d, origGet);
        Object.defineProperty(Object.prototype, "get", d);
      } else {
        Reflect.deleteProperty(Object.prototype, "get");
      }
      if (origSet) {
        const d = Object.create(null) as PropertyDescriptor;
        Object.assign(d, origSet);
        Object.defineProperty(Object.prototype, "set", d);
      } else {
        Reflect.deleteProperty(Object.prototype, "set");
      }
    }

    expect(protoHits).toBe(0);
    expect(target).toEqual(["safe"]);
    expect(results.writer).toEqual({ ok: true, value: undefined });
    expect(results.evaluation).toEqual(stockEval);
    expect(results.integrity).toEqual({ ok: true, value: undefined });
    expect(results.receipt).toEqual({ ok: true, value: undefined });
  });

  it("vector 5 (documented known limit): String.prototype.charCodeAt stays live for #67 budget spy tests", () => {
    let calls = 0;
    const original = String.prototype.charCodeAt;
    const measured = withPatchedProperty(
      String.prototype,
      "charCodeAt",
      {
        value(this: string, index: number): number {
          calls += 1;
          return Reflect.apply(original, this, [index]);
        },
        configurable: true,
        writable: true,
      },
      () => escapedStringBytes("abc", 100),
    );
    expect(measured).toBe(5);
    expect(calls).toBe(3);
  });

  it("sorts 10,000 reverse-ordered keys canonically without quadratic work", () => {
    const record: Record<string, number> = {};
    for (let i = 9999; i >= 0; i -= 1) {
      record[`k${String(i).padStart(4, "0")}`] = i;
    }
    const start = performance.now();
    const digest = controlDigest(record);
    const elapsedMs = performance.now() - start;
    const expected: Record<string, number> = {};
    for (let i = 0; i < 10000; i += 1) {
      expected[`k${String(i).padStart(4, "0")}`] = i;
    }
    expect(digest).toBe(controlDigest(expected));
    expect(elapsedMs).toBeLessThan(1000);
  });
});
