import { createHash } from "node:crypto";
import { isNonBlankText } from "@getsimpledirect/vinci-contracts";
import { describe, expect, it } from "vitest";
import {
  assertControlAssessmentIntegrity,
  assertControlReassessmentReceipt,
  assertControlTransitionApplyRequest,
  assertControlWriter,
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
  type ControlReassessmentReceipt,
  type ControlRuleset,
} from "./index.ts";
import {
  arrayEvery,
  arrayHas,
  arraySome,
  defineArrayItem,
  hasDuplicateStrings,
  isPlainDataTree,
  mapLookup,
  mapStore,
  sortById,
} from "./control-plain.ts";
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

      // Direct helper checks fail if the helpers revert to for..of iteration.
      expect(withPatchedProperty(Array.prototype, Symbol.iterator, { value: patch, configurable: true, writable: true }, () => ({
        dupTrue: hasDuplicateStrings(["a", "b", "a"]),
        dupFalse: hasDuplicateStrings(["a", "b"]),
        hasTrue: arrayHas(["a", "b"], "b"),
        hasFalse: arrayHas(["a", "b"], "c"),
        everyTrue: arrayEvery([1, 2], (n) => n > 0),
        everyFalse: arrayEvery([1, 0], (n) => n > 0),
        someTrue: arraySome([0, 2], (n) => n > 0),
        someFalse: arraySome([0, 0], (n) => n > 0),
      }))).toEqual({
        dupTrue: true,
        dupFalse: false,
        hasTrue: true,
        hasFalse: false,
        everyTrue: true,
        everyFalse: false,
        someTrue: true,
        someFalse: false,
      });
    }

    // Per-caller Symbol.iterator is an own symbol key, so isPlainDataTree refuses even an authorized actor.
    const badReviewers = [...input.policy.reviewers];
    Object.defineProperty(badReviewers, Symbol.iterator, {
      value: () => ({ next: () => ({ done: true, value: undefined }) }),
      configurable: true,
    });
    expect(isPlainDataTree(badReviewers)).toBe(false);
    expect(outcomeOf(() => assertControlWriter({ ...input.policy, reviewers: badReviewers }, input.organizationId, reviewer)))
      .toEqual({ ok: false, code: "CONTROL_REVIEWER_UNAUTHORIZED", statusCode: 403 });
  });

  it("vector 2: isolates each patched Array.prototype method with valid and invalid counterparts", () => {
    const { input, reviewer } = fixture();
    const assessment = buildAssessment(input);
    const receipt = buildReceipt();
    const stockEval = evaluateControls(input);
    const outsider: ControlActor = { kind: "user", id: "outsider" };
    const supersededInput: Parameters<typeof evaluateControls>[0] = {
      ...input,
      evidence: [
        ...input.evidence,
        {
          id: "met-scope-replacement",
          criterionIds: ["met"],
          outcome: "supports",
          reliability: "strong",
          observation: { details: { systemId: "system-intrinsics", snapshotDigest: "a".repeat(64), workflowKind: "primary-workflow" } },
          supersedesEvidenceId: "met-scope",
        },
      ],
    };
    const blankCriterionInput: Parameters<typeof evaluateControls>[0] = {
      ...input,
      criterionIds: ["met", "partial", "failed", "outside", "uncertain", "   "],
    };
    const missingCriterionInput: Parameters<typeof evaluateControls>[0] = {
      ...input,
      criterionIds: ["partial", "failed", "outside", "uncertain"],
    };
    const badRulesetDigestInput: Parameters<typeof evaluateControls>[0] = {
      ...input,
      request: {
        ...input.request,
        controls: input.request.controls.map((c, idx) => idx === 0 ? { ...c, ruleset: { ...c.ruleset, digest: "0".repeat(64) } } : c),
      },
    };
    const unsupportedCheckInput: Parameters<typeof evaluateControls>[0] = {
      ...input,
      request: {
        ...input.request,
        controls: input.request.controls.map((c, idx) => idx === 0 ? { ...c, checkEvidence: { ...c.checkEvidence, extra: null } } : c),
      },
    };

    const methodCases: ReadonlyArray<{
      name: "some" | "every" | "includes" | "find" | "filter" | "map" | "sort";
      impl: (self: unknown[]) => unknown;
      invalid: () => ReturnType<typeof outcomeOf>;
      expectedInvalid: ReturnType<typeof outcomeOf>;
    }> = [
      {
        name: "some",
        impl: () => true,
        invalid: () => outcomeOf(() => assertControlWriter(input.policy, input.organizationId, outsider)),
        expectedInvalid: { ok: false, code: "CONTROL_REVIEWER_UNAUTHORIZED", statusCode: 403 },
      },
      {
        name: "some",
        impl: () => false,
        invalid: () => outcomeOf(() => evaluateControls(supersededInput)),
        expectedInvalid: { ok: false, code: "CONTROL_EVIDENCE_SUPERSEDED", statusCode: 400 },
      },
      {
        name: "every",
        impl: () => true,
        invalid: () => outcomeOf(() => evaluateControls(blankCriterionInput)),
        expectedInvalid: { ok: false, code: "CONTROL_INVALID_INPUT", statusCode: 400 },
      },
      {
        name: "every",
        impl: () => false,
        invalid: () => outcomeOf(() => assertControlWriter(input.policy, input.organizationId, outsider)),
        expectedInvalid: { ok: false, code: "CONTROL_REVIEWER_UNAUTHORIZED", statusCode: 403 },
      },
      {
        name: "includes",
        impl: () => true,
        invalid: () => outcomeOf(() => evaluateControls(missingCriterionInput)),
        expectedInvalid: { ok: false, code: "CONTROL_CRITERION_MISMATCH", statusCode: 400 },
      },
      {
        name: "includes",
        impl: () => false,
        invalid: () => outcomeOf(() => evaluateControls(unsupportedCheckInput)),
        expectedInvalid: { ok: false, code: "CONTROL_UNSUPPORTED_CHECK", statusCode: 400 },
      },
      {
        name: "find",
        impl: () => undefined,
        invalid: () => outcomeOf(() => evaluateControls(badRulesetDigestInput)),
        expectedInvalid: { ok: false, code: "CONTROL_RULESET_MISMATCH", statusCode: 400 },
      },
      {
        name: "filter",
        impl: () => [],
        invalid: () => outcomeOf(() => evaluateControls(supersededInput)),
        expectedInvalid: { ok: false, code: "CONTROL_EVIDENCE_SUPERSEDED", statusCode: 400 },
      },
      {
        name: "map",
        impl: () => [],
        invalid: () => outcomeOf(() => evaluateControls(missingCriterionInput)),
        expectedInvalid: { ok: false, code: "CONTROL_CRITERION_MISMATCH", statusCode: 400 },
      },
      {
        name: "sort",
        impl: (self) => self,
        invalid: () => outcomeOf(() => evaluateControls(badRulesetDigestInput)),
        expectedInvalid: { ok: false, code: "CONTROL_RULESET_MISMATCH", statusCode: 400 },
      },
    ];

    for (const testCase of methodCases) {
      let methodHits = 0;
      const results = withPatchedProperty(
        Array.prototype,
        testCase.name,
        {
          value: function (this: unknown[]) {
            methodHits += 1;
            return testCase.impl(this);
          },
          configurable: true,
          writable: true,
        },
        () => ({
          writer: outcomeOf(() => assertControlWriter(input.policy, input.organizationId, reviewer)),
          evaluation: evaluateControls(input),
          integrity: outcomeOf(() => assertControlAssessmentIntegrity(assessment)),
          receipt: outcomeOf(() => assertControlReassessmentReceipt(receipt)),
          invalid: testCase.invalid(),
          canonicalDigest: controlDigest({ z: 1, a: 2 }),
        }),
      );
      expect(methodHits, testCase.name).toBe(0);
      expect(results.writer, testCase.name).toEqual({ ok: true, value: undefined });
      expect(results.evaluation, testCase.name).toEqual(stockEval);
      expect(results.integrity, testCase.name).toEqual({ ok: true, value: undefined });
      expect(results.receipt, testCase.name).toEqual({ ok: true, value: undefined });
      expect(results.invalid, testCase.name).toEqual(testCase.expectedInvalid);
      expect(results.canonicalDigest, testCase.name).toBe(createHash("sha256").update('{"a":2,"z":1}').digest("hex"));
    }

    // Per-receiver overrides are refused by isPlainDataTree even for an authorized actor (and never authorize an outsider).
    for (const method of ["some", "every"] as const) {
      const poisoned = [...input.policy.reviewers];
      Object.defineProperty(poisoned, method, { value: () => true, configurable: true });
      expect(isPlainDataTree(poisoned)).toBe(false);
      expect(outcomeOf(() => assertControlWriter({ ...input.policy, reviewers: poisoned }, input.organizationId, reviewer)))
        .toEqual({ ok: false, code: "CONTROL_REVIEWER_UNAUTHORIZED", statusCode: 403 });
      expect(outcomeOf(() => assertControlWriter({ ...input.policy, reviewers: poisoned }, input.organizationId, outsider)))
        .toEqual({ ok: false, code: "CONTROL_REVIEWER_UNAUTHORIZED", statusCode: 403 });
    }
  });

  it("vector 3: rejects inherited Object.prototype.recordedAt and keeps Object/Array.prototype.toJSON fail-closed", () => {
    const { input, reviewer } = fixture();
    const assessment = buildAssessment(input);
    const receipt = buildReceipt();
    const { recordedAt: _dropped, digest: _digest, ...withoutRecordedAt } = receipt;
    // Keep exact RECEIPT_KEYS count using an unrelated own key so only Object.hasOwn blocks inherited recordedAt.
    const substitutedBody = { ...withoutRecordedAt, extraKey: "substitute" };
    const missingRecordedAt = { ...substitutedBody, digest: controlDigest(substitutedBody) } as unknown as ControlReassessmentReceipt;

    // Combined regression case: inherited Object.prototype.recordedAt + forced-true Array.prototype.every
    // bypassed the receipt check on pre-#69 main (bea4a94) when RECEIPT_KEYS used Array.prototype.every.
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

    // Existing-budget (#67) fail-closed coverage: canonicalBudget refuses whenever Object.prototype
    // or Array.prototype defines toJSON, before JSON.stringify runs.
    // Unpatched digest control: all three digesting guards pass when neither prototype defines toJSON.
    expect(outcomeOf(() => evaluateControls(input)).ok).toBe(true);
    expect(outcomeOf(() => assertControlAssessmentIntegrity(assessment))).toEqual({ ok: true, value: undefined });
    expect(outcomeOf(() => assertControlReassessmentReceipt(receipt))).toEqual({ ok: true, value: undefined });

    for (const [label, proto] of [["Object.prototype", Object.prototype], ["Array.prototype", Array.prototype]] as const) {
      let toJsonHits = 0;
      const toJsonResults = withPatchedProperty(
        proto,
        "toJSON",
        {
          value: () => {
            toJsonHits += 1;
            return { spoofed: true };
          },
          configurable: true,
          writable: true,
        },
        () => ({
          // assertControlWriter does not digest, so its stock decision is unchanged.
          writer: outcomeOf(() => assertControlWriter(input.policy, input.organizationId, reviewer)),
          // Digesting guards refuse with 413 whenever Object.prototype or Array.prototype defines toJSON (#67).
          evaluation: outcomeOf(() => evaluateControls(input)),
          integrity: outcomeOf(() => assertControlAssessmentIntegrity(assessment)),
          receipt: outcomeOf(() => assertControlReassessmentReceipt(receipt)),
        }),
      );
      expect(toJsonHits, label).toBe(0);
      expect(toJsonResults.writer, label).toEqual({ ok: true, value: undefined });
      expect(toJsonResults.evaluation, label).toEqual({ ok: false, code: "CONTROL_INPUT_TOO_LARGE", statusCode: 413 });
      expect(toJsonResults.integrity, label).toEqual({ ok: false, code: "CONTROL_INPUT_TOO_LARGE", statusCode: 413 });
      expect(toJsonResults.receipt, label).toEqual({ ok: false, code: "CONTROL_INPUT_TOO_LARGE", statusCode: 413 });
    }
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

  it("vector 6 (MUST): ignores patched RegExp.prototype.exec/test and refuses sparse arrays with substitute keys", () => {
    const dense = [1, 2, 3];
    // Sparse array with an enumerable non-index key bringing own key count (excluding length) equal to length.
    const sparse = [1, , 3];
    Object.defineProperty(sparse, "substitute", { value: 2, enumerable: true, configurable: true });
    expect(isPlainDataTree(dense)).toBe(true);
    expect(isPlainDataTree(sparse)).toBe(false);

    for (const [key, patch] of [
      ["exec", () => ["0"]],
      ["exec", () => { throw new Error("RegExp.prototype.exec patched"); }],
      ["test", () => true],
      ["test", () => { throw new Error("RegExp.prototype.test patched"); }],
    ] as const) {
      let hits = 0;
      const result = withPatchedProperty(
        Array.prototype,
        "1",
        { value: "inherited-hole-value", configurable: true, writable: true },
        () => withPatchedProperty(
          RegExp.prototype,
          key,
          {
            value: () => {
              hits += 1;
              return patch();
            },
            configurable: true,
            writable: true,
          },
          () => ({
            inheritedSlot: sparse[1],
            dense: isPlainDataTree(dense),
            sparse: isPlainDataTree(sparse),
          }),
        ),
      );
      expect(result.inheritedSlot, `RegExp.prototype.${key}`).toBe("inherited-hole-value");
      expect(result.dense, `RegExp.prototype.${key}`).toBe(true);
      expect(result.sparse, `RegExp.prototype.${key}`).toBe(false);
      expect(hits, `RegExp.prototype.${key}`).toBe(0);
    }
  });

  it("vector 7 (MUST): ignores patched String.prototype.trim in shared isNonBlankText", () => {
    const { input, reviewer } = fixture();
    const blankReviewer: ControlActor = { kind: "user", id: "   " };
    const blankPolicy = { ...input.policy, reviewers: [blankReviewer] };
    const blankOrgPolicy = { ...input.policy, organizationId: "   " };
    const validRequest = { proposalId: "proposal-ok", idempotencyKey: "idem-ok" };
    const blankRequest = { proposalId: "   ", idempotencyKey: "   " };
    const validReceipt = buildReceipt();
    const { digest: _d, ...receiptBody } = validReceipt;
    const blankTransitionBody = { ...receiptBody, transitionId: "   " };
    const blankTransitionReceipt = { ...blankTransitionBody, digest: controlDigest(blankTransitionBody) } as ControlReassessmentReceipt;

    for (const [label, patch] of [
      ["force-nonblank", () => "x"],
      ["throw", () => { throw new Error("String.prototype.trim patched"); }],
    ] as const) {
      let trimHits = 0;
      const results = withPatchedProperty(
        String.prototype,
        "trim",
        {
          value: () => {
            trimHits += 1;
            return patch();
          },
          configurable: true,
          writable: true,
        },
        () => ({
          blankScalar: isNonBlankText("   "),
          validScalar: isNonBlankText("ok"),
          validWriter: outcomeOf(() => assertControlWriter(input.policy, input.organizationId, reviewer)),
          blankActor: outcomeOf(() => assertControlWriter(blankPolicy, input.organizationId, blankReviewer)),
          blankOrg: outcomeOf(() => assertControlWriter(blankOrgPolicy, "   ", reviewer)),
          validReq: outcomeOf(() => assertControlTransitionApplyRequest(validRequest)),
          blankReq: outcomeOf(() => assertControlTransitionApplyRequest(blankRequest)),
          validReceipt: outcomeOf(() => assertControlReassessmentReceipt(validReceipt)),
          blankReceipt: outcomeOf(() => assertControlReassessmentReceipt(blankTransitionReceipt)),
        }),
      );
      expect(results.blankScalar, label).toBe(false);
      expect(results.validScalar, label).toBe(true);
      expect(results.validWriter, label).toEqual({ ok: true, value: undefined });
      expect(results.blankActor, label).toEqual({ ok: false, code: "CONTROL_REVIEWER_UNAUTHORIZED", statusCode: 403 });
      expect(results.blankOrg, label).toEqual({ ok: false, code: "CONTROL_REVIEWER_UNAUTHORIZED", statusCode: 403 });
      expect(results.validReq, label).toEqual({ ok: true, value: undefined });
      expect(results.blankReq, label).toEqual({ ok: false, code: "TRANSITION_INVALID_REQUEST", statusCode: 400 });
      expect(results.validReceipt, label).toEqual({ ok: true, value: undefined });
      expect(results.blankReceipt, label).toEqual({ ok: false, code: "TRANSITION_RECEIPT_INTEGRITY", statusCode: 400 });
      expect(trimHits, label).toBe(0);
    }
  });

  it("vector 8: ignores patched Map, Set, and String.prototype.localeCompare individually", () => {
    const { input } = fixture();
    const stockEval = evaluateControls(input);
    const dupCriterionInput: Parameters<typeof evaluateControls>[0] = {
      ...input,
      request: {
        ...input.request,
        controls: [input.request.controls[0] as ControlInput, input.request.controls[0] as ControlInput],
      },
    };
    const sharedLeaf = { leaf: "shared" };
    const dag = { first: sharedLeaf, second: sharedLeaf };
    const sampleMap = new Map<string, number>();
    const freshMap = new Map<string, number>();
    const unsortedTable = Object.create(null) as Record<number, { id: string; order: number }>;
    unsortedTable[0] = { id: "c", order: 0 };
    unsortedTable[1] = { id: "a", order: 1 };
    unsortedTable[2] = { id: "b", order: 2 };
    unsortedTable[3] = { id: "a", order: 3 };

    const patches: ReadonlyArray<{
      label: string;
      proto: object;
      key: string;
      impl: () => unknown;
      run: () => void;
      afterRestore?: () => void;
    }> = [
      {
        label: "Map.prototype.get",
        proto: Map.prototype,
        key: "get",
        impl: () => undefined,
        run: () => {
          mapStore(sampleMap, "k", 42);
          expect(mapLookup(sampleMap, "k")).toBe(42);
          expect(isPlainDataTree(dag)).toBe(true);
          expect(evaluateControls(input)).toEqual(stockEval);
          expect(outcomeOf(() => evaluateControls({ ...input, evidence: [...input.evidence, input.evidence[0] as ControlEvidence] })))
            .toEqual({ ok: false, code: "CONTROL_DUPLICATE_EVIDENCE_ID", statusCode: 400 });
        },
        afterRestore: () => {
          expect(sampleMap.get("k")).toBe(42);
        },
      },
      {
        label: "Map.prototype.set",
        proto: Map.prototype,
        key: "set",
        impl: () => { throw new Error("Map.prototype.set patched"); },
        run: () => {
          mapStore(freshMap, "k", 99);
          expect(mapLookup(freshMap, "k")).toBe(99);
          expect(isPlainDataTree(dag)).toBe(true);
          expect(evaluateControls(input)).toEqual(stockEval);
          expect(outcomeOf(() => evaluateControls({ ...input, evidence: [...input.evidence, input.evidence[0] as ControlEvidence] })))
            .toEqual({ ok: false, code: "CONTROL_DUPLICATE_EVIDENCE_ID", statusCode: 400 });
        },
        afterRestore: () => {
          expect(freshMap.get("k")).toBe(99);
        },
      },
      {
        label: "Set.prototype.has",
        proto: Set.prototype,
        key: "has",
        impl: () => false,
        run: () => {
          expect(hasDuplicateStrings(["x", "y", "x"])).toBe(true);
          expect(hasDuplicateStrings(["x", "y"])).toBe(false);
          expect(outcomeOf(() => evaluateControls(dupCriterionInput)))
            .toEqual({ ok: false, code: "CONTROL_DUPLICATE_CRITERION", statusCode: 400 });
        },
      },
      {
        label: "Set.prototype.add",
        proto: Set.prototype,
        key: "add",
        impl: () => { throw new Error("Set.prototype.add patched"); },
        run: () => {
          expect(hasDuplicateStrings(["x", "y", "x"])).toBe(true);
          expect(hasDuplicateStrings(["x", "y"])).toBe(false);
          expect(outcomeOf(() => evaluateControls(dupCriterionInput)))
            .toEqual({ ok: false, code: "CONTROL_DUPLICATE_CRITERION", statusCode: 400 });
        },
      },
      {
        label: "String.prototype.localeCompare",
        proto: String.prototype,
        key: "localeCompare",
        impl: () => 0,
        run: () => {
          expect(sortById(unsortedTable, 4)).toEqual([
            { id: "a", order: 1 },
            { id: "a", order: 3 },
            { id: "b", order: 2 },
            { id: "c", order: 0 },
          ]);
          expect(evaluateControls(input)).toEqual(stockEval);
        },
      },
    ];

    for (const p of patches) {
      let hits = 0;
      withPatchedProperty(
        p.proto,
        p.key,
        {
          value: () => {
            hits += 1;
            return p.impl();
          },
          configurable: true,
          writable: true,
        },
        p.run,
      );
      expect(hits, p.label).toBe(0);
      p.afterRestore?.();
    }
  });

  it("vector 9a: enforces nonblank criterionId binding on both sides in assertControlAssessmentIntegrity", () => {
    const { input } = fixture();
    const base = buildAssessment(input);
    expect(outcomeOf(() => assertControlAssessmentIntegrity(base))).toEqual({ ok: true, value: undefined });

    const reseal = (record: ControlAssessment): ControlAssessment => {
      const { digest: _oldDigest, ...body } = record;
      const requestDigest = controlDigest(body.request);
      const nextBody = { ...body, requestDigest };
      return { ...nextBody, digest: controlDigest(nextBody) };
    };

    // Matching missing, null, empty, blank, and wrong-type criterionIds on both sides must fail.
    for (const badId of [undefined, null, "", "   ", 123] as const) {
      const controls = base.request.controls.map((c, idx) => {
        if (idx !== 0) return c;
        if (badId === undefined) {
          const { criterionId: _drop, ...rest } = c;
          return rest as unknown as ControlInput;
        }
        return { ...c, criterionId: badId } as unknown as ControlInput;
      });
      const results = base.results.map((r, idx) => {
        if (idx !== 0) return r;
        if (badId === undefined) {
          const { criterionId: _drop, ...rest } = r;
          return rest as unknown as ControlAssessment["results"][number];
        }
        return { ...r, criterionId: badId } as unknown as ControlAssessment["results"][number];
      });
      const tampered = reseal({ ...base, request: { ...base.request, controls }, results });
      expect(outcomeOf(() => assertControlAssessmentIntegrity(tampered)), `bad criterionId ${String(badId)}`)
        .toEqual({ ok: false, code: "CONTROL_ASSESSMENT_INTEGRITY", statusCode: 400 });
    }
  });

  it("vector 9b: enforces check outcome vocabulary before counting known checks in assertControlAssessmentIntegrity", () => {
    const { input } = fixture();
    const base = buildAssessment(input);
    expect(outcomeOf(() => assertControlAssessmentIntegrity(base))).toEqual({ ok: true, value: undefined });

    const reseal = (record: ControlAssessment): ControlAssessment => {
      const { digest: _oldDigest, ...body } = record;
      const requestDigest = controlDigest(body.request);
      const nextBody = { ...body, requestDigest };
      return { ...nextBody, digest: controlDigest(nextBody) };
    };

    // Non-vocabulary check outcomes must not count as known in met/partially_met/not_met results.
    for (const badOutcome of ["bogus", "supports ", ""]) {
      const results = base.results.map((r, idx) => {
        if (idx !== 0) return r;
        return {
          ...r,
          disposition: "partially_met" as const,
          measure: { met: 1, known: 2, required: 2 },
          checks: [
            r.checks[0] as ControlAssessment["results"][number]["checks"][number],
            { ...(r.checks[1] as ControlAssessment["results"][number]["checks"][number]), outcome: badOutcome as "supports" },
          ],
        };
      });
      const tampered = reseal({ ...base, results });
      expect(outcomeOf(() => assertControlAssessmentIntegrity(tampered)), `bad outcome ${JSON.stringify(badOutcome)}`)
        .toEqual({ ok: false, code: "CONTROL_ASSESSMENT_INTEGRITY", statusCode: 400 });
    }
  });

  it("sorts 10,000 reverse-ordered keys to exact independent canonical bytes and digest, with O(n log n) comparisons", () => {
    const count = 10_000;
    const record: Record<string, number> = {};
    for (let i = count - 1; i >= 0; i -= 1) {
      record[`k${String(i).padStart(4, "0")}`] = i;
    }
    const parts: string[] = [];
    for (let i = 0; i < count; i += 1) {
      parts.push(`"k${String(i).padStart(4, "0")}":${i}`);
    }
    const expectedCanonical = `{${parts.join(",")}}`;
    const expectedDigest = createHash("sha256").update(expectedCanonical).digest("hex");
    expect(controlCanonical(record)).toBe(expectedCanonical);
    expect(controlDigest(record)).toBe(expectedDigest);

    const sortCount = 2_000;
    let idReads = 0;
    const table = Object.create(null) as Record<number, { readonly id: string; readonly seq: number }>;
    for (let i = 0; i < sortCount; i += 1) {
      const id = `k${String(sortCount - 1 - i).padStart(4, "0")}`;
      table[i] = {
        get id() {
          idReads += 1;
          return id;
        },
        seq: i,
      };
    }
    const sorted = sortById(table, sortCount);
    const comparisons = idReads / 2;
    expect(sorted).toHaveLength(sortCount);
    expect(sorted[0]?.seq).toBe(sortCount - 1);
    expect(sorted[sortCount - 1]?.seq).toBe(0);
    expect(comparisons).toBeLessThanOrEqual(sortCount * Math.ceil(Math.log2(sortCount)));
  });
});
