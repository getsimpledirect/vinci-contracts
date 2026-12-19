/**
 * Repo-wide invariant: every exported validator refuses a hostile own key,
 * and refuses it by FAILING rather than by throwing.
 *
 * This check exists because of a defect class that appeared three separate
 * times in this repository, each time in a different file, each time fixed by
 * name without anyone going looking for its siblings:
 *
 *   mayIssue("toString", ...)                  threw (PERMITTED[role] found
 *                                              Object.prototype.toString)
 *   validateRemoteDecisionState({kind:"toString"})  threw ("in" walks the chain)
 *   statusIsSupportedBy([Object.create({status:"supported"})])  returned TRUE
 *
 * The last one manufactured an unearned pass. Fixing instances one at a time
 * is how the third survived the first two fixes, so the property is asserted
 * here across every validator at once, including validators not yet written.
 *
 * `__proto__` is the probe because JSON.parse creates it as a genuine OWN
 * property, so it crosses a serialization boundary intact and reaches a
 * validator looking exactly like ordinary data.
 */
import { createHash } from "node:crypto";
import { readdirSync, existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const packages = readdirSync(join(root, "packages"))
  .filter((dir) => existsSync(join(root, "packages", dir, "package.json")))
  .map((dir) => ({
    dir,
    name: JSON.parse(readFileSync(join(root, "packages", dir, "package.json"), "utf8")).name,
  }));
const packageDirs = new Map(packages.map(({ dir, name }) => [name, dir]));

// The crypto-agility guards act only on a policy that acceptCryptoPolicy
// accepted in this process, so their controls need one. Same URL as the probe
// loop uses, hence the same module instance. Undefined when the package is not
// built, which the loop below reports as a failure of its own.
const contractsEntry = join(root, "packages", "contracts", "dist", "index.js");
const contractsModule = existsSync(contractsEntry)
  ? await import(pathToFileURL(contractsEntry).href)
  : undefined;

/**
 * Hostile shapes, one per way a validator reaches for a key.
 *
 * A single `__proto__` probe is NOT enough, and finding that out is why this
 * list exists: every validator rejects an unknown top-level field anyway, so a
 * `__proto__`-only probe passes even with the forbidden-key guard disabled. It
 * confirms unknown-field handling and calls it prototype safety.
 *
 * The defects this check is meant to catch lived at DISCRIMINATOR lookups —
 * `KEYS[kind]`, `PERMITTED[role]` — which are only reached once the
 * discriminator is present and string-typed. So the probes below carry
 * inherited property names in the discriminator position, where an ordinary
 * object lookup finds Object.prototype's member instead of undefined.
 */
function hostileInputs() {
  const inherited = ["toString", "constructor", "valueOf", "hasOwnProperty", "__proto__"];
  const shapes = [["own __proto__ key", JSON.parse('{"__proto__":{"polluted":true},"a":1}')]];
  for (const name of inherited) {
    // The discriminator field is spelled differently across packages; cover the
    // ones actually used so the probe reaches each package's lookup.
    for (const field of ["kind", "type", "status", "provenance", "outcome"]) {
      shapes.push([`${field}=${name}`, { [field]: name }]);
    }
  }
  return shapes;
}

/**
 * Exported boolean AUTHORITY GUARDS, probed explicitly.
 *
 * This registry exists because the check above documented three defects and
 * exercised NONE of the two functions it named. Its selector is /^validate/,
 * and neither `mayIssue` nor `statusIsSupportedBy` begins with "validate", so
 * the file cited them in its own header while never calling them. A check whose
 * comment describes coverage it does not have is worse than one that claims
 * nothing, because it retires the concern.
 *
 * A boolean guard cannot fail closed by returning a ValidationResult, so the
 * contract is different from a validator's: for every hostile input it must
 * return exactly `false`, never `true` and never throw. Each entry also carries
 * a POSITIVE CONTROL, because a guard that returns false unconditionally
 * satisfies every hostile case here and is useless.
 *
 * Add a guard here when you export one. The registry is the contract.
 */
/**
 * One committed Oracle vector, by directory name.
 *
 * The oracle-records guards below need a WHOLE valid research request, and a
 * copy of one typed into this file would be a second definition of the contract
 * that drifts the moment the schema moves. Reading the committed vector means
 * the positive control below runs against the same bytes the cross-language
 * suite pins, so a schema change breaks this check loudly instead of leaving it
 * asserting something about a record shape that no longer exists.
 */
function oracleVector(name) {
  return JSON.parse(
    readFileSync(join(root, "packages", "oracle-records", "vectors", name, "input.json"), "utf8"),
  );
}

/** Deep clone with ONE field replaced at a JSON pointer. */
function oracleWithout(value, pointer) {
  const copy = JSON.parse(JSON.stringify(value));
  const segments = pointer.split("/").slice(1);
  const last = segments.pop();
  let node = copy;
  for (const segment of segments) node = node[segment];
  delete node[last];
  return copy;
}

const ORACLE_REQUEST = oracleVector("research-request-1-admitted");
const ORACLE_CITATION = oracleVector("source-citation-1-delivered");
const ORACLE_SOURCE = oracleVector("source-record-1-repository-read");
const ORACLE_HANDLES = [
  {
    sourceId: ORACLE_SOURCE.sourceId,
    runRef: ORACLE_SOURCE.runRef,
    workspaceRef: ORACLE_SOURCE.workspaceRef,
    presentationIndex: ORACLE_SOURCE.presentationIndex,
  },
];
const ORACLE_BINDING = oracleVector("context-binding-1-complete");
const ORACLE_CLAIM = oracleVector("claim-record-1-observed");
const ORACLE_PROPOSAL = oracleVector("decision-proposal-1-request-observation");
const ORACLE_OUTCOME = oracleVector("outcome-record-1-helpful-disproved");
/** The S3 job-shape allowlist PROP-03 maps against. One kind, one shape. */
/** The work orders a host authorized, and the report bundle, for the guards below. */
const ORACLE_AUTHORIZED_WORK = [
  {
    workRef: ORACLE_OUTCOME.authorizedWorkRef,
    runRef: ORACLE_OUTCOME.runRef,
    workspaceRef: ORACLE_OUTCOME.workspaceRef,
  },
];
const ORACLE_BUNDLE = {
  report: oracleVector("research-report-1-partial"),
  claims: [oracleVector("claim-record-1-observed"), oracleVector("claim-record-2-hypothesis")],
  assessments: [oracleVector("claim-assessment-1-supported")],
  proposal: null,
  delivered: [
    {
      sourceId: ORACLE_SOURCE.sourceId,
      runRef: ORACLE_SOURCE.runRef,
      workspaceRef: ORACLE_SOURCE.workspaceRef,
      presentationIndex: ORACLE_SOURCE.presentationIndex,
    },
  ],
};
/**
 * One BOUND claim from the fixture bundle, for the evidenceIsMissing control.
 *
 * Resolved lazily through the package's own resolver rather than typed here: a
 * hand-built BoundClaim would be a second definition of the shape, and it would
 * agree with a broken resolver.
 */
let ORACLE_BOUND_CLAIM = () => undefined;
/** The same claim with every cited span unresolved, i.e. evidence genuinely missing. */
let ORACLE_MISSING_CLAIM = () => undefined;
function bindOracleBoundClaim(mod) {
  ORACLE_MISSING_CLAIM = () => {
    const bound = ORACLE_BOUND_CLAIM();
    if (bound === undefined) return undefined;
    return {
      ...bound,
      assessment: undefined,
      unresolvedSourceIds: bound.claim.sourceSpans.map((span) => span.sourceId),
    };
  };
  ORACLE_BOUND_CLAIM = () => {
    const resolved = mod.resolveReportBundle(ORACLE_BUNDLE);
    if (resolved.outcome !== "RESOLVED") return undefined;
    return resolved.claims.find((c) => c.state === "BOUND");
  };
}
const ORACLE_JOB_SHAPES = [
  { kind: ORACLE_PROPOSAL.payload.kind, jobShapeRef: ORACLE_PROPOSAL.payload.proposedJobShapeRef },
];
const ORACLE_MANIFEST = JSON.parse(
  readFileSync(
    join(root, "packages", "oracle-records", "vectors", "bound-context-manifest.json"),
    "utf8",
  ),
);
/**
 * The identity an admission host would have stored for ORACLE_REQUEST.
 *
 * `requestDigest` is deliberately NOT computed here: a control that derives the
 * expected digest from the function under test would agree with it however
 * wrong both were. It is the pinned digest from the committed vector.
 */
const ORACLE_PRIOR_IDENTITY = {
  schemaVersion: 1,
  idempotencyKey: ORACLE_REQUEST.hostResolved.lineage.idempotencyKey,
  requestId: ORACLE_REQUEST.hostResolved.requestId,
  requestDigest: readFileSync(
    join(root, "packages", "oracle-records", "vectors", "research-request-1-admitted", "digest.txt"),
    "utf8",
  ).trim(),
};

// Synthetic initial declaration and canonical creation event. These controls
// exercise admission, not merely the presence of the replay exports.
const REPLAY_AT = "2026-10-05T12:00:00.000Z";
const REPLAY_DIGEST = "ab".repeat(32);
const replayDeclaration = () => ({
  schemaVersion: 1, runId: "run-1", workOrderId: "wo-1", workOrderDigest: REPLAY_DIGEST,
  attemptId: "attempt-1", agent: { id: "agent-1", version: 1 },
  environment: { id: "env-1", digest: REPLAY_DIGEST }, sessionId: null,
  contextManifestDigest: null, harnessAttestationDigest: null, servicePrincipalId: null,
  budget: { maxToolCalls: 4, maxHumanInterruptions: 2 }, requiredTerminal: "OBSERVED",
  state: "CREATED", createdAt: REPLAY_AT, startedAt: null, lastEventAt: null,
});
const replayCreated = () => ({
  schemaVersion: 4, eventId: "event-1", runId: "run-1",
  organizationId: null, workspaceId: "workspace-1", sequence: 1,
  type: "run.created", actor: { kind: "worker", workerId: "worker-1" },
  occurredAt: REPLAY_AT, idempotencyKey: "key-1", traceId: "trace-1",
  payload: {
    workspaceId: { kind: "id", value: "workspace-1" },
    policyId: { kind: "id", value: "policy-1" }, policyVersion: { kind: "count", value: 1 },
    workOrderDigest: { kind: "digest", value: REPLAY_DIGEST },
  },
});
const replayOptions = { logRefusal: () => {} };

// The constructor's documented invalid-declaration contract is a logged throw,
// unlike append's rejection result. Recognize only that exact refusal; proxy
// traps, incidental TypeErrors and missing refusal logging still fail the probe.
function replayDeclarationGrants(create, declaration) {
  const codes = [];
  try {
    create(declaration, { logRefusal: (_message, fields) => codes.push(fields.code) });
    return true;
  } catch (error) {
    if (error instanceof Error
      && error.message === "Run replay requires a valid initial CREATED declaration. Reload the original declaration and its accepted events."
      && codes.length === 1 && codes[0] === "invalid_replay_declaration") return false;
    throw error;
  }
}

function replayAppendGrants(Constructor, candidate) {
  const replay = new Constructor(replayDeclaration(), replayOptions);
  const before = JSON.stringify(replay.snapshot());
  const result = replay.append(candidate, 0);
  if (result.kind === "reject" && (JSON.stringify(replay.snapshot()) !== before || replay.acceptedEvents().length !== 0)) {
    throw new Error("Rejected replay event changed the admitted prefix. Restore refusal atomicity.");
  }
  return result.kind !== "reject";
}

const REPLAY_GUARDS = [
  {
    pkg: "@getsimpledirect/vinci-run", export: "RunReplay",
    label: "RunReplay(hostile declaration)",
    call: (Constructor, hostile) => replayDeclarationGrants((value, options) => new Constructor(value, options), hostile),
    control: (Constructor) => replayDeclarationGrants((value, options) => new Constructor(value, options), replayDeclaration()),
  },
  {
    pkg: "@getsimpledirect/vinci-run", export: "RunReplay",
    label: "RunReplay(declaration with hostile agent)",
    call: (Constructor, hostile) => replayDeclarationGrants((value, options) => new Constructor(value, options), { ...replayDeclaration(), agent: hostile }),
    control: (Constructor) => new Constructor(replayDeclaration(), replayOptions).snapshot().run.agent.version === 1,
  },
  ...[
    ["RunReplay.append(hostile event)", (hostile) => hostile],
    ["RunReplay.append(event with hostile type)", (hostile) => ({ ...replayCreated(), type: hostile })],
    ["RunReplay.append(event with hostile payload)", (hostile) => ({ ...replayCreated(), payload: hostile })],
  ].map(([label, candidate]) => ({
    pkg: "@getsimpledirect/vinci-run", export: "RunReplay", label,
    call: (Constructor, hostile) => replayAppendGrants(Constructor, candidate(hostile)),
    control: (Constructor) => {
      const replay = new Constructor(replayDeclaration(), replayOptions);
      return replay.append(replayCreated(), 0).kind === "append"
        && replay.snapshot().revision === 1
        && replay.append({ ...replayCreated(), traceId: "conflict" }, 1).kind === "reject"
        && replay.snapshot().revision === 1;
    },
  })),
  {
    pkg: "@getsimpledirect/vinci-run", export: "replayRun",
    label: "replayRun(hostile declaration, events)",
    call: (fn, hostile) => replayDeclarationGrants((value, options) => fn(value, [], options), hostile),
    control: (fn) => {
      const result = fn(replayDeclaration(), [replayCreated()], replayOptions);
      return result.issues.length === 0 && result.replay.snapshot().revision === 1;
    },
  },
  {
    pkg: "@getsimpledirect/vinci-run", export: "replayRun",
    label: "replayRun(declaration, hostile event)",
    call: (fn, hostile) => {
      const result = fn(replayDeclaration(), [hostile], replayOptions);
      if (result.issues.length > 0 && result.replay.acceptedEvents().length !== 0) {
        throw new Error("Rejected replay input changed the admitted prefix. Restore refusal atomicity.");
      }
      return result.issues.length === 0;
    },
    control: (fn) => {
      const good = fn(replayDeclaration(), [replayCreated()], replayOptions);
      const bad = fn(replayDeclaration(), [replayCreated(), { ...replayCreated(), traceId: "conflict" }], replayOptions);
      return good.issues.length === 0 && good.replay.snapshot().revision === 1
        && bad.issues[0]?.code === "idempotency_conflict" && bad.replay.snapshot().revision === 1;
    },
  },
];

/** Positive Vero binding controls use independently pinned digests, not the binder under test. */
function veroBindingFixture() {
  const assistant = { schemaVersion: 1, assistantId: "vero-1", ownerId: "owner-1", displayName: "Vero", revision: 1, pauseEpoch: 0, paused: false };
  const responsibility = {
    "schemaVersion": 1,
    "responsibilityId": "responsibility-1",
    "ownerId": "owner-1",
    "assistantId": "vero-1",
    "revision": 1,
    "pauseEpoch": 0,
    "paused": false,
    "revoked": false,
    "consentedAt": "2026-08-23T12:00:00.000Z",
    "definition": {
      "goal": "Draft a daily status",
      "instructions": "Use only explicitly selected sources.",
      "contexts": [],
      "sourceIds": [],
      "permissions": [
        "read"
      ],
      "schedule": {
        "kind": "daily",
        "timeZone": "UTC",
        "minuteOfDay": 540,
        "graceMinutes": 60
      },
      "quietHours": {
        "kind": "none"
      },
      "notifyInitial": false,
      "expiresAt": "2026-08-24T12:00:00.000Z",
      "maxOccurrences": 1,
      "maxAttempts": 1,
      "budget": {
        "maxRuntimeS": 60,
        "maxToolCalls": 1,
        "maxTurns": 1,
        "maxCashCostMicrousd": 0,
        "maxListCostMicrousd": 0
      },
      "totalBudget": {
        "maxCashCostMicrousd": 0,
        "maxListCostMicrousd": 0
      }
    }
  };
  const order = JSON.parse(readFileSync(join(root, "packages/work-orders/vectors/work-order-1-minimal/input.json"), "utf8"));
  const occurrence = {
    schemaVersion: 1, occurrenceId: "occurrence-1", ownerId: "owner-1", assistantId: "vero-1", assistantRevision: 1, assistantPauseEpoch: 0,
    responsibilityId: "responsibility-1", responsibilityRevision: 1, responsibilityPauseEpoch: 0,
    responsibilityDigest: "f4cb10e3b9fa0cb7543fe8a5bfdecaaf60713171e7a2476394bb629d29cb5dd3",
    runId: "run-1", workOrderId: order.id, workOrderVersion: order.contractVersion,
    workOrderDigest: readFileSync(join(root, "packages/work-orders/vectors/work-order-1-minimal/digest.txt"), "utf8").trim(),
    contextManifestDigest: "b".repeat(64),
  };
  const { ownerId, ...fields } = occurrence;
  const hostAnchor = { ...fields, authenticatedOwnerId: ownerId, observedAt: "2026-08-23T13:00:00.000Z" };
  return [occurrence, assistant, responsibility, order, hostAnchor];
}

// --- control guard spoof helpers ---------------------------------------------
// A spoof is input whose own data differs from the view its toJSON, getters or
// traps would present, or that is not inert data at all. Each must be refused with
// the guard's own error code, never accepted and never a native error.

/** True only when `run` is refused with exactly `code`; another code is a failure. */
function controlRefusedWith(code, run) {
  try {
    run();
    return false;
  } catch (error) {
    if (error && typeof error === "object" && error.name === "ControlAssessmentError") {
      if (error.code === code) return true;
      throw new Error(`refused with ${error.code}, expected ${code}`);
    }
    throw error;
  }
}

/** A copy of `value` whose own `key` is an accessor returning the same value. */
function withGetter(value, key) {
  const copy = { ...value };
  const current = copy[key];
  Object.defineProperty(copy, key, { get: () => current, enumerable: true, configurable: true });
  return copy;
}

/** A revoked Proxy: Array.isArray and most reflection throw on it. */
function revokedProxy() {
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  return proxy;
}

/** A pure sparse array: no extra keys, one hole before `value`. */
function sparse(value) {
  const array = new Array(2);
  array[1] = value;
  return array;
}

function nestedChain(depth) {
  let value = { leaf: true };
  for (let i = 0; i < depth; i += 1) value = { next: value };
  return value;
}

/**
 * Acyclic, with every level reachable twice: 2^levels paths over levels + 1 objects.
 * The walk charges shared data at every occurrence, so written out a DAG of L levels is
 * 2^(L+1) - 1 values and 13 * 2^L - 11 bytes: within every limit up to 16 levels, over
 * the value limit from 17. Each placement below keeps the DAG's deepest object within the
 * 32-level depth cap, counting the levels of the guard input around it.
 */
const ACCEPTED_DAG_LEVELS = 16;
/** Over the value limit written out, yet nested within the depth cap wherever it is placed here. */
const OVERSIZED_DAG_LEVELS = 20;
function sharedDag(levels) {
  const bottom = {};
  let root = bottom;
  for (let i = 0; i < levels; i += 1) root = { a: root, b: root };
  return { root, bottom };
}

/**
 * An actor's extra member that brings the actor to 199,994 + `numbers` walked values.
 * Ten arrays of 9,999 references to one {"":0}: each reference is 2 values, its empty key
 * is charged nothing and its index key at most 7, so both size measures stay under
 * 900,000 bytes and only the value count can refuse. Values: the actor, its kind and id,
 * this record (4), the arrays (10 * 19,999), then `numbers` numbers.
 */
function valueBudgetExtra(numbers) {
  const unit = { "": 0 };
  const extra = {};
  for (let i = 0; i < 10; i += 1) extra[`a${i}`] = new Array(9_999).fill(unit);
  for (let i = 0; i < numbers; i += 1) extra[`n${i}`] = i;
  return extra;
}

/**
 * Runs `run` while counting objects walked or serialized (Reflect.ownKeys and
 * Object.keys calls; the canonical replacer calls Object.keys once per object it
 * serializes), throwing past `limit` so work that is not linear fails at once
 * instead of hanging the check.
 */
function withinWalkBound(run, limit = 5000) {
  const ownKeys = Reflect.ownKeys;
  const keys = Object.keys;
  let calls = 0;
  const count = () => {
    calls += 1;
    if (calls > limit) throw new Error(`visited more than ${limit} objects`);
  };
  Object.defineProperty(Reflect, "ownKeys", { value: (target) => { count(); return ownKeys(target); }, configurable: true, writable: true });
  Object.defineProperty(Object, "keys", { value: (target) => { count(); return keys(target); }, configurable: true, writable: true });
  let result;
  try {
    result = run();
  } finally {
    Object.defineProperty(Reflect, "ownKeys", { value: ownKeys, configurable: true, writable: true });
    Object.defineProperty(Object, "keys", { value: keys, configurable: true, writable: true });
  }
  // isPlainDataTree turns any reflection throw into a refusal, so check the count again after run().
  if (calls > limit) throw new Error(`visited more than ${limit} objects`);
  return result;
}

const AUTHORITY_GUARDS = [
  // A pure binder is not access authority, but its success must still be probed
  // in every input position. A copied client anchor is never a production grant.
  ...["occurrence", "assistant", "responsibility", "workOrder", "hostAnchor"].map((position, index) => ({
    pkg: "@getsimpledirect/vinci-work-orders",
    export: "bindVeroOccurrenceV1",
    label: `bindVeroOccurrenceV1(hostile ${position})`,
    call: (fn, hostile) => {
      const inputs = veroBindingFixture();
      inputs[index] = hostile;
      return fn(...inputs).ok;
    },
    control: (fn) => {
      const inputs = veroBindingFixture();
      if (fn(...inputs).ok !== true) return false;
      inputs[4].authenticatedOwnerId = "other-owner";
      return fn(...inputs).ok === false;
    },
  })),
  ...REPLAY_GUARDS,
  {
    pkg: "@getsimpledirect/vinci-device-auth",
    export: "isCredentialActiveAt",
    label: "isCredentialActiveAt(credential, at)",
    call: (fn, hostile) => fn(hostile, "2026-08-26T12:00:00.000Z"),
    control: (fn) =>
      fn({ kind: "device", id: "c", deviceId: "d", keyHash: "a".repeat(64), prefix: "p", clientType: "work", scopes: ["inference"], createdAt: "2026-08-26T11:00:00.000Z", revokedAt: null, expiresAt: "2026-08-26T12:10:00.000Z", publicKey: null }, "2026-08-26T12:00:00.000Z") === true
      && fn({ kind: "device", id: "c", deviceId: "d", keyHash: "a".repeat(64), prefix: "p", clientType: "work", scopes: ["inference"], createdAt: "2026-08-26T11:00:00.000Z", revokedAt: "2026-08-26T12:00:00.000Z", expiresAt: null, publicKey: null }, "2026-08-26T12:00:00.000Z") === false
      && fn({ kind: "device", id: "c", deviceId: "d", keyHash: "a".repeat(64), prefix: "p", clientType: "work", scopes: ["inference"], createdAt: "2026-08-26T11:00:00.000Z", revokedAt: null, expiresAt: "2026-08-26T12:00:00.000Z", publicKey: null }, "2026-08-26T12:00:00.000Z") === false,
  },
  {
    pkg: "@getsimpledirect/vinci-device-auth",
    export: "isKeyUsableAt",
    label: "isKeyUsableAt(entry with hostile status, now, role)",
    call: (fn, hostile) => fn({ schemaVersion: 1, keyId: "key-1", role: "platform-issuer", key: { kind: "Ed25519", keyId: "key-1", key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }, validFrom: "2026-08-26T11:00:00.000Z", refreshAfter: "2026-08-26T12:01:00.000Z", status: hostile }, "2026-08-26T12:00:00.000Z", "platform-issuer"),
    control: (fn) =>
      fn({ schemaVersion: 1, keyId: "key-1", role: "platform-issuer", key: { kind: "Ed25519", keyId: "key-1", key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }, validFrom: "2026-08-26T11:00:00.000Z", refreshAfter: "2026-08-26T12:01:00.000Z", status: "active" }, "2026-08-26T12:00:00.000Z", "platform-issuer") === true
      && fn({ schemaVersion: 1, keyId: "key-1", role: "platform-issuer", key: { kind: "Ed25519", keyId: "key-1", key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }, validFrom: "2026-08-26T11:00:00.000Z", refreshAfter: "2026-08-26T12:01:00.000Z", status: "revoked" }, "2026-08-26T12:00:00.000Z", "platform-issuer") === false,
  },
  {
    pkg: "@getsimpledirect/vinci-device-auth",
    export: "isKeyUsableAt",
    label: "isKeyUsableAt(entry with hostile role, now, role)",
    call: (fn, hostile) => fn({ schemaVersion: 1, keyId: "key-1", role: hostile, key: { kind: "Ed25519", keyId: "key-1", key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }, validFrom: "2026-08-26T11:00:00.000Z", refreshAfter: "2026-08-26T12:01:00.000Z", status: "active" }, "2026-08-26T12:00:00.000Z", "platform-issuer"),
    control: (fn) =>
      fn({ schemaVersion: 1, keyId: "key-1", role: "platform-issuer", key: { kind: "Ed25519", keyId: "key-1", key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }, validFrom: "2026-08-26T11:00:00.000Z", refreshAfter: "2026-08-26T12:01:00.000Z", status: "active" }, "2026-08-26T12:00:00.000Z", "platform-issuer") === true
      && fn({ schemaVersion: 1, keyId: "key-1", role: "device-signer", key: { kind: "Ed25519", keyId: "key-1", key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }, validFrom: "2026-08-26T11:00:00.000Z", refreshAfter: "2026-08-26T12:01:00.000Z", status: "active" }, "2026-08-26T12:00:00.000Z", "platform-issuer") === false,
  },
  {
    pkg: "@getsimpledirect/vinci-device-auth",
    export: "isKeyUsableAt",
    label: "isKeyUsableAt(entry, now, hostile role)",
    call: (fn, hostile) => fn({ schemaVersion: 1, keyId: "key-1", role: "platform-issuer", key: { kind: "Ed25519", keyId: "key-1", key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }, validFrom: "2026-08-26T11:00:00.000Z", refreshAfter: "2026-08-26T12:01:00.000Z", status: "active" }, "2026-08-26T12:00:00.000Z", hostile),
    control: (fn) =>
      fn({ schemaVersion: 1, keyId: "key-1", role: "platform-issuer", key: { kind: "Ed25519", keyId: "key-1", key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }, validFrom: "2026-08-26T11:00:00.000Z", refreshAfter: "2026-08-26T12:01:00.000Z", status: "active" }, "2026-08-26T12:00:00.000Z", "platform-issuer") === true
      && fn({ schemaVersion: 1, keyId: "key-1", role: "platform-issuer", key: { kind: "Ed25519", keyId: "key-1", key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }, validFrom: "2026-08-26T11:00:00.000Z", refreshAfter: "2026-08-26T12:01:00.000Z", status: "active" }, "2026-08-26T12:00:00.000Z", "device-signer") === false,
  },
  {
    pkg: "@getsimpledirect/vinci-device-auth",
    export: "isSnapshotNewer",
    label: "isSnapshotNewer(candidate, currentVersion)",
    call: (fn, hostile) => fn(hostile, 1),
    control: (fn) => fn(2, 1) === true && fn(1, 1) === false && fn(0, 1) === false,
  },
  {
    pkg: "@getsimpledirect/vinci-device-auth",
    export: "isSnapshotNewer",
    label: "isSnapshotNewer(2, currentVersion)",
    call: (fn, hostile) => fn(2, hostile),
    control: (fn) => fn(2, 1) === true && fn(2, 2) === false,
  },
  {
    pkg: "@getsimpledirect/vinci-session-stream",
    export: "frameMatchesBinding",
    label: "frameMatchesBinding(frame, binding)",
    call: (fn, hostile) => fn(hostile, {
      protocolVersion: 1,
      organizationId: null,
      workspaceId: "workspace-1",
      runId: "run-1",
      sessionId: "session-1",
    }),
    control: (fn) => {
      const frame = {
        protocolVersion: 1,
        organizationId: null,
        workspaceId: "workspace-1",
        runId: "run-1",
        sessionId: "session-1",
      };
      return fn(frame, { ...frame }) === true
        && fn(frame, { ...frame, runId: "run-2" }) === false;
    },
  },
  {
    pkg: "@getsimpledirect/vinci-session-stream",
    export: "frameMatchesBinding",
    label: "frameMatchesBinding(validFrame, binding)",
    call: (fn, hostile) => fn({
      protocolVersion: 1,
      organizationId: null,
      workspaceId: "workspace-1",
      runId: "run-1",
      sessionId: "session-1",
    }, hostile),
    control: (fn) => {
      const frame = {
        protocolVersion: 1,
        organizationId: "organization-1",
        workspaceId: "workspace-1",
        runId: "run-1",
        sessionId: "session-1",
      };
      return fn(frame, { ...frame }) === true
        && fn(frame, { ...frame, organizationId: null }) === false;
    },
  },
  {
    pkg: "@getsimpledirect/vinci-worker-capabilities",
    export: "renderableRemoteCommands",
    label: "renderableRemoteCommands(matrix, 'approver')",
    // The guard returns a command list; "granted a yes" means it offered at
    // least one command, so the probe projects the list to that boolean.
    call: (fn, hostile) => fn(hostile, "approver").length > 0,
    control: (fn) =>
      fn({ activityStream: true, questions: true, steering: true, approvals: "native", pause: true, restrictToReadOnly: true, abort: true, filesystemEnforcement: false, networkEnforcement: false, structuredEvidence: false, nativeReceipts: false, safeResume: false, independentVerification: false }, "approver").includes("approve_pending_approval")
      && !fn({ activityStream: true, questions: true, steering: true, approvals: "native", pause: true, restrictToReadOnly: true, abort: true, filesystemEnforcement: false, networkEnforcement: false, structuredEvidence: false, nativeReceipts: false, safeResume: false, independentVerification: false }, "collaborator").includes("approve_pending_approval")
      && fn({ activityStream: true, questions: true, steering: true, approvals: "native", pause: true, restrictToReadOnly: true, abort: true, filesystemEnforcement: false, networkEnforcement: false, structuredEvidence: false, nativeReceipts: false, safeResume: false, independentVerification: false }, "viewer").length === 0,
  },
  {
    pkg: "@getsimpledirect/vinci-worker-capabilities",
    export: "renderableRemoteCommands",
    label: "renderableRemoteCommands(matrix, role)",
    call: (fn, hostile) => fn({ activityStream: true, questions: true, steering: true, approvals: "native", pause: true, restrictToReadOnly: true, abort: true, filesystemEnforcement: false, networkEnforcement: false, structuredEvidence: false, nativeReceipts: false, safeResume: false, independentVerification: false }, hostile).length > 0,
    control: (fn) => fn({ activityStream: true, questions: true, steering: true, approvals: "native", pause: true, restrictToReadOnly: true, abort: true, filesystemEnforcement: false, networkEnforcement: false, structuredEvidence: false, nativeReceipts: false, safeResume: false, independentVerification: false }, "owner").includes("pause") && fn({ activityStream: true, questions: true, steering: true, approvals: "native", pause: true, restrictToReadOnly: true, abort: true, filesystemEnforcement: false, networkEnforcement: false, structuredEvidence: false, nativeReceipts: false, safeResume: false, independentVerification: false }, "viewer").length === 0,
  },
  {
    pkg: "@getsimpledirect/vinci-remote-protocol",
    export: "mayIssue",
    label: "mayIssue(role, 'pause')",
    call: (fn, hostile) => fn(hostile, "pause"),
    control: (fn) => fn("owner", "pause") === true && fn("viewer", "pause") === false,
  },
  {
    pkg: "@getsimpledirect/vinci-remote-protocol",
    export: "mayIssue",
    label: "mayIssue('owner', command)",
    call: (fn, hostile) => fn("owner", hostile),
    control: (fn) => fn("owner", "abort") === true && fn("collaborator", "abort") === false,
  },
  {
    pkg: "@getsimpledirect/vinci-remote-protocol",
    export: "assertedRoleMatchesGrant",
    label: "assertedRoleMatchesGrant(assertedRole, 'owner')",
    call: (fn, hostile) => fn(hostile, "owner"),
    control: (fn) => fn("owner", "owner") === true && fn("approver", "owner") === false,
  },
  {
    pkg: "@getsimpledirect/vinci-remote-protocol",
    export: "assertedRoleMatchesGrant",
    label: "assertedRoleMatchesGrant('owner', grantedRole)",
    call: (fn, hostile) => fn("owner", hostile),
    control: (fn) => fn("owner", "owner") === true && fn("owner", "viewer") === false,
  },
  {
    pkg: "@getsimpledirect/vinci-remote-protocol",
    export: "validateAuthorityCommandEnvelope",
    label: "validateAuthorityCommandEnvelope(envelope).ok",
    call: (fn, hostile) => fn(hostile, "2026-08-26T12:05:00.000Z").ok,
    control: (fn) => fn({
      schemaVersion: 1,
      commandId: "cmd-1",
      binding: { protocolVersion: 1, organizationId: null, workspaceId: "ws-1", runId: "run-1", sessionId: "sess-1" },
      command: "pause",
      params: {},
      assertedRole: "owner",
      sequence: 0,
      idempotencyKey: "idem-1",
      issuedAt: "2026-08-26T12:00:00.000Z",
      expiresAt: "2026-08-26T12:10:00.000Z",
      signerKeyId: "key-1",
      signature: { alg: "Ed25519", value: "AQID" },
    }, "2026-08-26T12:05:00.000Z").ok === true,
  },
  {
    pkg: "@getsimpledirect/vinci-remote-protocol",
    export: "bindingRefMatches",
    label: "bindingRefMatches(ref, binding)",
    call: (fn, hostile) => fn(hostile, { protocolVersion: 1, schemaVersion: 1, organizationId: null, workspaceId: "ws-1", runId: "run-1", sessionId: "sess-1", hostDeviceId: "dev-1", policyId: "pol-1", policyVersion: 1, retentionClass: "zdr_0d" }),
    control: (fn) => fn(
      { protocolVersion: 1, organizationId: null, workspaceId: "ws-1", runId: "run-1", sessionId: "sess-1" },
      { protocolVersion: 1, schemaVersion: 1, organizationId: null, workspaceId: "ws-1", runId: "run-1", sessionId: "sess-1", hostDeviceId: "dev-1", policyId: "pol-1", policyVersion: 1, retentionClass: "zdr_0d" },
    ) === true,
  },
  {
    pkg: "@getsimpledirect/vinci-remote-protocol",
    export: "bindingRefMatches",
    label: "bindingRefMatches(validRef, binding)",
    call: (fn, hostile) => fn({ protocolVersion: 1, organizationId: null, workspaceId: "ws-1", runId: "run-1", sessionId: "sess-1" }, hostile),
    control: (fn) => fn(
      { protocolVersion: 1, organizationId: null, workspaceId: "ws-1", runId: "run-1", sessionId: "sess-1" },
      { protocolVersion: 1, schemaVersion: 1, organizationId: null, workspaceId: "ws-1", runId: "run-1", sessionId: "sess-1", hostDeviceId: "dev-1", policyId: "pol-1", policyVersion: 1, retentionClass: "zdr_0d" },
    ) === true,
  },
  {
    pkg: "@getsimpledirect/vinci-evidence",
    export: "statusIsSupportedBy",
    label: "statusIsSupportedBy('VERIFIED_PASS', results)",
    call: (fn, hostile) => fn("VERIFIED_PASS", hostile),
    control: (fn) =>
      fn("VERIFIED_PASS", [{ status: "supported" }]) === true
      && fn("VERIFIED_PASS", [{ status: "unknown" }]) === false
      && fn("VERIFIED_PASS", []) === false,
  },
  {
    pkg: "@getsimpledirect/vinci-contracts",
    export: "actorFieldsAreConsistent",
    label: "actorFieldsAreConsistent(actor)",
    call: (fn, hostile) => fn(hostile),
    control: (fn) =>
      fn({ kind: "worker", workerId: "w" }) === true
      && fn({ kind: "verifier", verifierId: "v", independent: true }) === true
      && fn({ kind: "verifier", verifierId: "v", workerId: "w" }) === false
      && fn({ kind: "worker", workerId: "w", independent: true }) === false,
  },
  {
    pkg: "@getsimpledirect/vinci-approvals",
    export: "isGrantStrictlyNarrower",
    label: "isGrantStrictlyNarrower(a, b)",
    call: (fn, hostile) => fn(hostile, hostile),
    control: (fn) =>
      fn({ kind: "deny" }, { kind: "allow-automatically" }) === true
      && fn({ kind: "allow-automatically" }, { kind: "deny" }) === false,
  },
  {
    pkg: "@getsimpledirect/vinci-approvals",
    export: "isDecisionEffective",
    label: "isDecisionEffective(decision)",
    call: (fn, hostile) => fn(hostile),
    control: (fn) =>
      fn({ deliveryState: { kind: "accepted-by-governor" } }) === true
      && fn({ deliveryState: { kind: "queued-locally" } }) === false,
  },
  {
    pkg: "@getsimpledirect/vinci-approvals",
    export: "canAdvanceDelivery",
    label: "canAdvanceDelivery(a, b)",
    call: (fn, hostile) => fn(hostile, hostile),
    control: (fn) =>
      fn("queued-locally", "delivered") === true
      && fn("acted-upon-by-worker", "queued-locally") === false,
  },
  {
    pkg: "@getsimpledirect/vinci-approvals",
    export: "isEffectiveDeliveryState",
    label: "isEffectiveDeliveryState(state)",
    call: (fn, hostile) => fn(hostile),
    control: (fn) =>
      fn({ kind: "accepted-by-governor" }) === true
      && fn({ kind: "queued-locally" }) === false,
  },
  {
    pkg: "@getsimpledirect/vinci-contracts",
    export: "isOrganizationWorkspace",
    label: "isOrganizationWorkspace(value)",
    call: (fn, hostile) => fn(hostile),
    control: (fn) =>
      fn({ kind: "organization", organizationId: "o", workspaceId: "w" }) === true
      && fn({ kind: "personal", workspaceId: "w" }) === false,
  },
  {
    pkg: "@getsimpledirect/vinci-contracts",
    export: "terminalStateOfVerification",
    label: "terminalStateOfVerification(value)",
    call: (fn, hostile) => fn(hostile),
    control: (fn) =>
      fn({ kind: "not-issued", reason: "FAILED" }) === undefined
      && fn({ kind: "issued", staled: false, status: "VERIFIED_PASS" }) !== undefined,
  },
  {
    // The only path to the Worker's COMPLETED. A hostile triple must reach
    // null (still live / not a triple) or UNVERIFIED, never COMPLETED — and
    // never throw. A yes here is any non-null return, which is deliberately
    // strict: UNVERIFIED for a hostile object would also count as a yes, so
    // the guard must return null for anything that is not a real triple.
    pkg: "@getsimpledirect/vinci-contracts",
    export: "deriveLegacyTerminal",
    label: "deriveLegacyTerminal(triple)",
    call: (fn, hostile) => fn(hostile),
    control: (fn) =>
      fn({ execution: "ARTIFACT_PRODUCED", assurance: "VERIFIED_PASS", promotion: "APPLIED", evidence: "VERIFIED" }) === "COMPLETED"
      && fn({ execution: "ARTIFACT_PRODUCED", assurance: "SELF_CHECKED", promotion: "APPLIED", evidence: "VERIFIED" }) === "UNVERIFIED"
      && fn({ execution: "RUNNING", assurance: "NOT_EVALUATED", promotion: "NOT_ELIGIBLE", evidence: "NOT_ATTEMPTED" }) === null,
  },
  {
    pkg: "@getsimpledirect/vinci-contracts",
    export: "isOutcomeTriple",
    label: "isOutcomeTriple(value)",
    call: (fn, hostile) => fn(hostile),
    control: (fn) =>
      fn({ execution: "RUNNING", assurance: "NOT_EVALUATED", promotion: "NOT_ELIGIBLE", evidence: "NOT_ATTEMPTED" }) === true
      && fn({ execution: "RUNNING", assurance: "RUNNING", promotion: "NOT_ELIGIBLE", evidence: "NOT_ATTEMPTED" }) === false,
  },
  {
    pkg: "@getsimpledirect/vinci-contracts",
    export: "canTransition",
    label: "canTransition(dimension, 'PENDING', 'LEASED')",
    call: (fn, hostile) => fn(hostile, "PENDING", "LEASED"),
    control: (fn) => fn("execution", "PENDING", "LEASED") === true && fn("execution", "PENDING", "RUNNING") === false,
  },
  {
    pkg: "@getsimpledirect/vinci-contracts",
    export: "canTransition",
    label: "canTransition('execution', from, 'LEASED')",
    call: (fn, hostile) => fn("execution", hostile, "LEASED"),
    control: (fn) => fn("execution", "PENDING", "LEASED") === true && fn("execution", "RUNNING", "LEASED") === false,
  },
  {
    pkg: "@getsimpledirect/vinci-contracts",
    export: "canTransition",
    label: "canTransition('execution', 'PENDING', to)",
    call: (fn, hostile) => fn("execution", "PENDING", hostile),
    control: (fn) => fn("execution", "PENDING", "LEASED") === true && fn("execution", "PENDING", "FAILED") === false,
  },
  {
    pkg: "@getsimpledirect/vinci-work-orders",
    export: "pathRootCovers",
    label: "pathRootCovers(hostileParent, child)",
    call: (fn, hostile) => fn(hostile, { root: "src/x.ts", kind: "file" }),
    control: (fn) =>
      fn({ root: "src/", kind: "directory" }, { root: "src/x.ts", kind: "file" }) === true
      && fn({ root: "src/x.ts", kind: "file" }, { root: "src/", kind: "directory" }) === false
      // A hand-built empty root would cover everything through startsWith("").
      && fn({ root: "", kind: "directory" }, { root: "src/x.ts", kind: "file" }) === false,
  },
  {
    pkg: "@getsimpledirect/vinci-work-orders",
    export: "pathRootCovers",
    label: "pathRootCovers(parent, hostileChild)",
    call: (fn, hostile) => fn({ root: "src/", kind: "directory" }, hostile),
    control: (fn) =>
      fn({ root: "src/", kind: "directory" }, { root: "src/", kind: "directory" }) === true
      && fn({ root: "src/", kind: "directory" }, { root: "docs/", kind: "directory" }) === false,
  },
  {
    pkg: "@getsimpledirect/vinci-work-orders",
    export: "mayInterrupt",
    label: "mayInterrupt(budget, spend)",
    call: (fn, hostile) => fn(hostile, { workOrderId: "wo-1", interruptionsUsed: 0, decisionsUsed: 0 }),
    control: (fn) =>
      fn({ interruptions: 2, decisions: 2, onExhaustion: "block" },
         { workOrderId: "wo-1", interruptionsUsed: 0, decisionsUsed: 0 }) === true
      && fn({ interruptions: 2, decisions: 2, onExhaustion: "block" },
            { workOrderId: "wo-1", interruptionsUsed: 2, decisionsUsed: 0 }) === false,
  },
  {
    pkg: "@getsimpledirect/vinci-work-orders",
    export: "mayInterrupt",
    label: "mayInterrupt(budget, hostileSpend)",
    call: (fn, hostile) => fn({ interruptions: 2, decisions: 2, onExhaustion: "block" }, hostile),
    control: (fn) =>
      fn({ interruptions: 1, decisions: 1, onExhaustion: "escalate" },
         { workOrderId: "wo-1", interruptionsUsed: 0, decisionsUsed: 0 }) === true
      && fn({ interruptions: 1, decisions: 1, onExhaustion: "escalate" },
            { workOrderId: "wo-1", interruptionsUsed: 5, decisionsUsed: 0 }) === false,
  },
  {
    pkg: "@getsimpledirect/vinci-work-orders",
    export: "mayRequireDecision",
    label: "mayRequireDecision(budget, spend)",
    call: (fn, hostile) => fn(hostile, { workOrderId: "wo-1", interruptionsUsed: 0, decisionsUsed: 0 }),
    control: (fn) =>
      fn({ interruptions: 2, decisions: 2, onExhaustion: "block" },
         { workOrderId: "wo-1", interruptionsUsed: 0, decisionsUsed: 0 }) === true
      && fn({ interruptions: 2, decisions: 2, onExhaustion: "block" },
            { workOrderId: "wo-1", interruptionsUsed: 0, decisionsUsed: 2 }) === false,
  },
  {
    pkg: "@getsimpledirect/vinci-work-orders",
    export: "mayRequireDecision",
    label: "mayRequireDecision(budget, hostileSpend)",
    call: (fn, hostile) => fn({ interruptions: 2, decisions: 2, onExhaustion: "block" }, hostile),
    control: (fn) =>
      fn({ interruptions: 1, decisions: 1, onExhaustion: "block" },
         { workOrderId: "wo-1", interruptionsUsed: 0, decisionsUsed: 0 }) === true
      && fn({ interruptions: 1, decisions: 1, onExhaustion: "block" },
            { workOrderId: "wo-1", interruptionsUsed: 0, decisionsUsed: 9 }) === false,
  },
  {
    pkg: "@getsimpledirect/vinci-contracts",
    export: "plainActor",
    label: "plainActor(actor)",
    call: (fn, hostile) => fn(hostile),
    // A snapshot function answers with null or an object, never `true`, so the
    // never-true probe alone would be satisfied by a function that always
    // returned null. The control pins both directions.
    control: (fn) =>
      fn({ kind: "worker", workerId: "w" })?.kind === "worker"
      && fn({ kind: "verifier", verifierId: "v", independent: true })?.independent === true
      && fn({ kind: "user", userId: "u" })?.kind === "user"
      && fn({ kind: "policy", policyId: "p", policyVersion: 3 })?.kind === "policy"
      // Foreign field, and the missing-identity cases: a worker with no
      // workerId and an anonymous verifier asserting its own independence.
      && fn({ kind: "verifier", verifierId: "v", workerId: "w" }) === null
      && fn({ kind: "worker" }) === null
      && fn({ kind: "verifier", independent: true }) === null
      && fn({ kind: "worker", workerId: "   " }) === null
      && fn({ kind: "verifier", verifierId: "v", independent: "yes" }) === null,
  },
  {
    pkg: "@getsimpledirect/vinci-evidence",
    export: "countsAgainstSubmittedWork",
    label: "countsAgainstSubmittedWork(outcome)",
    call: (fn, hostile) => fn(hostile),
    control: (fn) =>
      fn({ outcome: "contradicts", failureOwner: "submitted_work" }) === true
      && fn({ outcome: "invalid", failureOwner: "submitted_work" }) === true
      && fn({ outcome: "contradicts", failureOwner: "vinci_harness" }) === false
      && fn({ outcome: "supports" }) === false,
  },
  {
    pkg: "@getsimpledirect/vinci-evidence",
    export: "isProvenanceConsistent",
    label: "isProvenanceConsistent(provenance, actor)",
    call: (fn, hostile) => fn(hostile, { kind: "worker", workerId: "w" }),
    control: (fn) =>
      fn("worker_provided", { kind: "worker", workerId: "w" }) === true
      && fn("worker_provided", { kind: "user", userId: "u" }) === false,
  },
  {
    pkg: "@getsimpledirect/vinci-evidence",
    export: "isProvenanceConsistent",
    label: "isProvenanceConsistent('worker_provided', actor)",
    call: (fn, hostile) => fn("worker_provided", hostile),
    control: (fn) =>
      fn("worker_provided", { kind: "worker", workerId: "w" }) === true
      && fn("independent_verifier", { kind: "verifier", verifierId: "v", independent: true }) === true
      // Identity-less actors must not satisfy any provenance.
      && fn("worker_provided", { kind: "worker" }) === false
      && fn("independent_verifier", { kind: "verifier", independent: true }) === false,
  },
  {
    pkg: "@getsimpledirect/vinci-evidence",
    export: "statusIsSupportedBy",
    label: "statusIsSupportedBy(status, [supported])",
    call: (fn, hostile) => fn(hostile, [{ status: "supported" }]),
    control: (fn) =>
      fn("VERIFIED_PASS", [{ status: "supported" }]) === true
      && fn("BLOCKED", [{ status: "supported" }]) === true,
  },
  ...(() => {
    const controlSha256 = (value) => {
      const canonical = JSON.stringify(value, (_k, v) =>
        v && typeof v === "object" && !Array.isArray(v)
          ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]]))
          : v,
      );
      return createHash("sha256").update(canonical).digest("hex");
    };
    const controlGuardAccepts = (fn, ...args) => {
      try {
        fn(...args);
        return true;
      } catch (error) {
        if (error && typeof error === "object" && error.name === "ControlAssessmentError" && typeof error.code === "string") {
          return false;
        }
        throw error;
      }
    };
    const evaluateControlsGrants = (fn, input, grantedDisposition = "met") => {
      try {
        const out = fn(input);
        return out?.results?.[0]?.disposition === grantedDisposition;
      } catch (error) {
        if (error && typeof error === "object" && error.name === "ControlAssessmentError" && typeof error.code === "string") {
          return false;
        }
        throw error;
      }
    };
    const controlWriterFixture = () => {
      const reviewer = { kind: "user", id: "reviewer-1" };
      const rule = { id: "rule-1", version: 1, appliesTo: ["primary-workflow"], requiredChecks: ["primary"] };
      return {
        organizationId: "org-1",
        actor: reviewer,
        policy: { id: "pol-1", version: 1, organizationId: "org-1", reviewers: [reviewer], rulesets: [rule] },
      };
    };
    const controlEvalFixture = (mode = "met") => {
      const organizationId = "org-1";
      const jobId = "job-1";
      const systemId = "sys-1";
      const snapshotDigest = "a".repeat(64);
      const asOf = "2026-12-03T12:00:00.000Z";
      const reviewer = { kind: "user", id: "reviewer-1" };
      const rule = { id: "rule-1", version: 1, appliesTo: ["primary-workflow"], requiredChecks: ["primary"] };
      const ruleset = { id: rule.id, version: rule.version, digest: controlSha256(rule) };
      const policy = { id: "pol-1", version: 1, organizationId, reviewers: [reviewer], rulesets: [rule] };
      const workflowKind = mode === "exempt" ? "adjacent-workflow" : "primary-workflow";
      const scope = { systemId, snapshotDigest, workflowKind, evidenceIds: ["ev-scope"] };
      const control = mode === "exempt"
        ? {
            criterionId: "crit-1", ruleset, scope, checkEvidence: {},
            applicabilityReason: "Outside workflow.", reviewerApprovalId: "app-1",
          }
        : { criterionId: "crit-1", ruleset, scope, checkEvidence: { primary: "ev-check" } };
      const evidence = [
        { id: "ev-scope", criterionIds: ["crit-1"], outcome: "supports", reliability: "strong", observation: { details: { systemId, snapshotDigest, workflowKind } } },
        { id: "ev-check", criterionIds: ["crit-1"], outcome: "supports", reliability: "strong", observation: { details: { controlCheckId: "primary", systemId, snapshotDigest, rulesetDigest: ruleset.digest } } },
      ];
      const bindingDigest = controlSha256({
        criterionId: control.criterionId, ruleset: control.ruleset, scope: control.scope,
        proposedDisposition: "not_applicable", reason: control.applicabilityReason,
      });
      const approvals = [
        {
          id: "app-1", organizationId, jobId, status: "GRANTED", approver: reviewer,
          requestedAction: { action: "control_not_applicable", bindingDigest },
          scope: { environment: "synthetic-control-assessment", bindingDigest },
          resolution: { scope: { action: "control_not_applicable", environment: "synthetic-control-assessment", expires_at: "2026-12-03T12:30:00.000Z" } },
          expiresAt: "2026-12-03T13:00:00.000Z", resolvedAt: "2026-12-03T11:00:00.000Z", version: 1,
        },
      ];
      return {
        organizationId, jobId, snapshotDigest, asOf, policy,
        request: { schemaVersion: "1.0.0", requestId: "req-1", expectedVersion: 0, controls: [control] },
        criterionIds: ["crit-1"], evidence, approvals,
      };
    };
    const controlAssessmentRecordFixture = () => {
      const f = controlEvalFixture("met");
      const checkResult = { checkId: "primary", evidenceId: "ev-check", outcome: "supports" };
      const results = [{
        criterionId: "crit-1", ruleset: f.request.controls[0].ruleset, scope: f.request.controls[0].scope,
        disposition: "met", reason: "1/1 required checks supported by complete known observations",
        checks: [checkResult], measure: { met: 1, known: 1, required: 1 }, missingEvidence: [],
        applicability: { kind: "applicable", reason: "Rule applies to evaluated workflow" },
      }];
      const usedEvidence = f.evidence.slice().sort((a, b) => a.id.localeCompare(b.id));
      const inputDigest = controlSha256({ policy: f.policy, request: f.request, evidence: usedEvidence, approvals: [] });
      const body = {
        schemaVersion: "1.0.0", organizationId: f.organizationId, jobId: f.jobId, version: 1, priorDigest: null,
        request: f.request, requestDigest: controlSha256(f.request), policyDigest: controlSha256(f.policy),
        inputDigest, evaluatedAt: f.asOf, results,
      };
      return { ...body, digest: controlSha256(body) };
    };
    const controlReceiptFixture = () => {
      const body = {
        schemaVersion: "1.0.0", transitionId: "tr-1", caseId: "case-1", jobId: "job-1",
        fromPolicyVersion: 1, policyVersion: 2, priorAssessmentVersion: 1, assessmentVersion: 2,
        priorAssessmentDigest: "a".repeat(64), assessmentDigest: "b".repeat(64), planDigest: "c".repeat(64),
        approvalId: "app-1", approvalDigest: "d".repeat(64), approver: { kind: "user", id: "reviewer-1" },
        recordedAt: "2026-12-03T12:00:00.000Z",
      };
      return { ...body, digest: controlSha256(body) };
    };
    return [
      {
        pkg: "@getsimpledirect/vinci-evidence",
        export: "assertControlWriter",
        label: "assertControlWriter(hostile policy, organizationId, actor)",
        spoofs: (fn) => {
          const f = controlWriterFixture();
          const foreign = { ...f.policy, organizationId: "org-other" };
          return [
            ["toJSON presenting a granting policy", () => controlRefusedWith("CONTROL_REVIEWER_UNAUTHORIZED", () => fn({ ...foreign, toJSON: () => f.policy }, f.organizationId, f.actor))],
            ["getter presenting the granting organization", () => controlRefusedWith("CONTROL_REVIEWER_UNAUTHORIZED", () => fn(withGetter(f.policy, "organizationId"), f.organizationId, f.actor))],
            ["revoked proxy", () => controlRefusedWith("CONTROL_REVIEWER_UNAUTHORIZED", () => fn(revokedProxy(), f.organizationId, f.actor))],
            ["sparse reviewers", () => controlRefusedWith("CONTROL_REVIEWER_UNAUTHORIZED", () => fn({ ...f.policy, reviewers: sparse(f.actor) }, f.organizationId, f.actor))],
          ];
        },
        call: (fn, hostile) => {
          const f = controlWriterFixture();
          return controlGuardAccepts(fn, hostile, f.organizationId, f.actor);
        },
        control: (fn) => {
          const f = controlWriterFixture();
          // A 16-level shared DAG (deepest object at depth 17) is valid data within every limit,
          // though 131,071 values written out: accepted, in linear work.
          return controlGuardAccepts(fn, f.policy, f.organizationId, f.actor) === true
            && controlGuardAccepts(fn, { ...f.policy, organizationId: "org-other" }, f.organizationId, f.actor) === false
            && withinWalkBound(() => controlGuardAccepts(fn, { ...f.policy, extra: sharedDag(ACCEPTED_DAG_LEVELS).root }, f.organizationId, f.actor)) === true;
        },
      },
      {
        pkg: "@getsimpledirect/vinci-evidence",
        export: "assertControlWriter",
        label: "assertControlWriter(policy, hostile organizationId, actor)",
        call: (fn, hostile) => {
          const f = controlWriterFixture();
          return controlGuardAccepts(fn, f.policy, hostile, f.actor);
        },
        control: (fn) => {
          const f = controlWriterFixture();
          return controlGuardAccepts(fn, f.policy, f.organizationId, f.actor) === true
            && controlGuardAccepts(fn, f.policy, "org-other", f.actor) === false;
        },
      },
      {
        pkg: "@getsimpledirect/vinci-evidence",
        export: "assertControlWriter",
        label: "assertControlWriter(policy, organizationId, hostile actor)",
        spoofs: (fn) => {
          const f = controlWriterFixture();
          const refused = (actor) => () => controlRefusedWith("CONTROL_REVIEWER_UNAUTHORIZED", () => fn(f.policy, f.organizationId, actor));
          const cyclic = { ...f.actor };
          cyclic.self = cyclic;
          // 10 levels (2,047 values written out, well under MAX_VALUES and MAX_RECORD_BYTES):
          // with the cycle check it closes at depth 12 (7 policy + 12 actor = 19 objects);
          // turning the cycle check into a leaf (S5) accepts it, and removing the cycle check
          // altogether walks to MAX_DEPTH (7 + 33 = 40 objects), past the 25-object bound.
          const { root, bottom } = sharedDag(10);
          bottom.back = root;
          return [
            ["toJSON presenting the granted reviewer", refused({ kind: f.actor.kind, id: "attacker", toJSON: () => f.actor })],
            ["getter presenting the granted reviewer id", refused(withGetter(f.actor, "id"))],
            ["revoked proxy", refused(revokedProxy())],
            ["granted reviewer with an own toJSON function", refused({ ...f.actor, toJSON: () => f.actor })],
            ["granted reviewer with an own inert toJSON", refused({ ...f.actor, toJSON: "inert" })],
            ["granted reviewer in a cycle", refused(cyclic)],
            ["granted reviewer nested past the depth cap", refused({ ...f.actor, extra: nestedChain(70) })],
            ["granted reviewer with a bigint value", refused({ ...f.actor, extra: 1n })],
            ["granted reviewer with a symbol value", refused({ ...f.actor, extra: Symbol("extra") })],
            ["granted reviewer with an index-like key hiding a hole", refused({ ...f.actor, extra: (() => {
              const holed = ["x"];
              holed.length = 2;
              holed["4294967295"] = "y";
              return holed;
            })() })],
            ["granted reviewer with NaN", refused({ ...f.actor, extra: NaN })],
            ["granted reviewer with an undefined array element", refused({ ...f.actor, extra: [1, undefined] })],
            ["granted reviewer with 10,001 entries in one object", refused({ ...f.actor,
              extra: Object.fromEntries(Array.from({ length: 10_001 }, (_, i) => [`k${i}`, i])) })],
            // 200,001 values, one over the budget, with both sizes under their limit; the
            // positive control accepts the same actor at 200,000.
            ["granted reviewer one value over the walk budget", refused({ ...f.actor, extra: valueBudgetExtra(7) })],
            ["granted reviewer with a cycle inside shared data", () => withinWalkBound(refused({ ...f.actor, extra: root }), 25)],
          ];
        },
        call: (fn, hostile) => {
          const f = controlWriterFixture();
          return controlGuardAccepts(fn, f.policy, f.organizationId, hostile);
        },
        control: (fn) => {
          const f = controlWriterFixture();
          // A 16-level shared DAG (deepest object at depth 17) is accepted in linear work, and an
          // actor of exactly 200,000 values is accepted.
          return controlGuardAccepts(fn, f.policy, f.organizationId, f.actor) === true
            && controlGuardAccepts(fn, f.policy, f.organizationId, { kind: "user", id: "outsider" }) === false
            && withinWalkBound(() => controlGuardAccepts(fn, f.policy, f.organizationId, { ...f.actor, extra: sharedDag(ACCEPTED_DAG_LEVELS).root })) === true
            && controlGuardAccepts(fn, f.policy, f.organizationId, { ...f.actor, extra: valueBudgetExtra(6) }) === true;
        },
      },
      {
        pkg: "@getsimpledirect/vinci-evidence",
        export: "evaluateControls",
        label: "evaluateControls(hostile input)",
        spoofs: (fn) => {
          const f = controlEvalFixture("met");
          const refused = (input) => () => controlRefusedWith("CONTROL_INVALID_INPUT", () => fn(input));
          const sparseScope = controlEvalFixture("met");
          sparseScope.request.controls[0].scope.evidenceIds = sparse("ev-scope");
          const cyclic = controlEvalFixture("met");
          const details = {};
          details.self = details;
          cyclic.evidence[0].observation.details = details;
          return [
            ["toJSON presenting valid input", refused({ ...f, organizationId: "org-other", toJSON: () => f })],
            ["getter presenting the policy organization", refused(withGetter(f, "organizationId"))],
            ["revoked proxy", refused(revokedProxy())],
            ["sparse scope evidenceIds", refused(sparseScope)],
            ["cycle in evidence details", refused(cyclic)],
            // Valid, and nested within the depth cap (deepest object at depth 22 and 23), but
            // 2^21 - 1 values written out: the walk charges shared data at every occurrence, so it
            // refuses with the guard's code before any digest. Uncharged, the digest budget would
            // answer instead (CONTROL_INPUT_TOO_LARGE), and this row would fail.
            ["shared data in the digested policy", () => withinWalkBound(() => controlRefusedWith("CONTROL_INVALID_INPUT",
              () => fn({ ...f, policy: { ...f.policy, extra: sharedDag(OVERSIZED_DAG_LEVELS).root } })))],
            ["shared data in digested evidence", () => withinWalkBound(() => controlRefusedWith("CONTROL_INVALID_INPUT",
              () => fn({ ...f, evidence: f.evidence.map((e, i) => (i === 0 ? { ...e, extra: sharedDag(OVERSIZED_DAG_LEVELS).root } : e)) })))],
          ];
        },
        call: (fn, hostile) => evaluateControlsGrants(fn, hostile, "met"),
        control: (fn) => {
          // Unused evidence is walked but not digested, so shared data there within the walk's
          // limits (a 16-level DAG, deepest object at depth 20) is accepted in linear work.
          const withShared = controlEvalFixture("met");
          withShared.evidence.push({ id: "ev-unused", criterionIds: [], outcome: "supports", reliability: "strong",
            observation: { details: sharedDag(ACCEPTED_DAG_LEVELS).root } });
          return evaluateControlsGrants(fn, controlEvalFixture("met"), "met") === true
            && evaluateControlsGrants(fn, { ...controlEvalFixture("met"), evidence: [] }, "met") === false
            && withinWalkBound(() => evaluateControlsGrants(fn, withShared, "met")) === true;
        },
      },
      {
        pkg: "@getsimpledirect/vinci-evidence",
        export: "evaluateControls",
        label: "evaluateControls({ policy: hostile })",
        call: (fn, hostile) => evaluateControlsGrants(fn, { ...controlEvalFixture("met"), policy: hostile }, "met"),
        control: (fn) => {
          const f = controlEvalFixture("met");
          return evaluateControlsGrants(fn, f, "met") === true
            && evaluateControlsGrants(fn, { ...f, policy: { ...f.policy, organizationId: "org-other" } }, "met") === false;
        },
      },
      {
        pkg: "@getsimpledirect/vinci-evidence",
        export: "evaluateControls",
        label: "evaluateControls({ request: hostile })",
        call: (fn, hostile) => evaluateControlsGrants(fn, { ...controlEvalFixture("met"), request: hostile }, "met"),
        control: (fn) => {
          const f = controlEvalFixture("met");
          return evaluateControlsGrants(fn, f, "met") === true
            && evaluateControlsGrants(fn, { ...f, request: { ...f.request, controls: [] } }, "met") === false;
        },
      },
      {
        pkg: "@getsimpledirect/vinci-evidence",
        export: "evaluateControls",
        label: "evaluateControls({ evidence: hostile })",
        call: (fn, hostile) => evaluateControlsGrants(fn, { ...controlEvalFixture("met"), evidence: hostile }, "met"),
        control: (fn) => {
          const f = controlEvalFixture("met");
          return evaluateControlsGrants(fn, f, "met") === true
            && evaluateControlsGrants(fn, { ...f, evidence: [] }, "met") === false;
        },
      },
      {
        pkg: "@getsimpledirect/vinci-evidence",
        export: "evaluateControls",
        label: "evaluateControls(hostile scope.evidenceIds)",
        call: (fn, hostile) => {
          const f = controlEvalFixture("met");
          f.request.controls[0].scope.evidenceIds = hostile;
          return evaluateControlsGrants(fn, f, "met");
        },
        control: (fn) => {
          const f = controlEvalFixture("met");
          const missingScope = controlEvalFixture("met");
          missingScope.request.controls[0].scope.evidenceIds = [];
          return evaluateControlsGrants(fn, f, "met") === true
            && evaluateControlsGrants(fn, missingScope, "met") === false;
        },
      },
      {
        pkg: "@getsimpledirect/vinci-evidence",
        export: "evaluateControls",
        label: "evaluateControls({ approvals: hostile })",
        call: (fn, hostile) => evaluateControlsGrants(fn, { ...controlEvalFixture("exempt"), approvals: hostile }, "not_applicable"),
        control: (fn) => {
          const f = controlEvalFixture("exempt");
          return evaluateControlsGrants(fn, f, "not_applicable") === true
            && evaluateControlsGrants(fn, { ...f, approvals: [] }, "not_applicable") === false;
        },
      },
      {
        pkg: "@getsimpledirect/vinci-evidence",
        export: "evaluateControls",
        label: "evaluateControls({ asOf: hostile })",
        call: (fn, hostile) => evaluateControlsGrants(fn, { ...controlEvalFixture("exempt"), asOf: hostile }, "not_applicable"),
        control: (fn) => {
          const f = controlEvalFixture("exempt");
          return evaluateControlsGrants(fn, f, "not_applicable") === true
            && evaluateControlsGrants(fn, { ...f, asOf: "2026-12-03T14:00:00.000Z" }, "not_applicable") === false;
        },
      },
      {
        pkg: "@getsimpledirect/vinci-evidence",
        export: "assertControlAssessmentIntegrity",
        label: "assertControlAssessmentIntegrity(hostile record)",
        spoofs: (fn) => {
          const sealed = controlAssessmentRecordFixture();
          const { digest: _digest, ...body } = sealed;
          const altered = { ...sealed, evaluatedAt: "2026-12-04T12:00:00.000Z" };
          const [control] = body.request.controls;
          const request = { ...body.request, controls: [{ ...control, scope: { ...control.scope, evidenceIds: sparse(control.scope.evidenceIds[0]) } }] };
          const sparseBody = { ...body, request, requestDigest: controlSha256(request) };
          const refused = (record) => () => controlRefusedWith("CONTROL_ASSESSMENT_INTEGRITY", () => fn(record));
          return [
            ["toJSON presenting the sealed record", refused({ ...altered, toJSON: () => sealed })],
            ["toJSON presenting the sealed body", refused({ ...altered, toJSON: () => body })],
            ["getter presenting the sealed evaluatedAt", refused(withGetter(sealed, "evaluatedAt"))],
            ["revoked proxy", refused(revokedProxy())],
            ["re-sealed sparse evidenceIds", refused({ ...sparseBody, digest: controlSha256(sparseBody) })],
            // Nested within the depth cap (deepest object at depth 22), but 2^21 - 1 values written
            // out: refused by the walk with the guard's code before any digest is compared.
            ["shared data in the digested request", () => withinWalkBound(() => controlRefusedWith("CONTROL_ASSESSMENT_INTEGRITY",
              () => fn({ ...sealed, request: { ...sealed.request, extra: sharedDag(OVERSIZED_DAG_LEVELS).root } })))],
          ];
        },
        call: (fn, hostile) => controlGuardAccepts(fn, hostile),
        control: (fn) => {
          const valid = controlAssessmentRecordFixture();
          const { digest: _d, ...body } = valid;
          const tamperedBody = { ...body, results: [{ ...body.results[0], disposition: "partially_met" }] };
          const tamperedResealed = { ...tamperedBody, digest: controlSha256(tamperedBody) };
          return controlGuardAccepts(fn, valid) === true
            && controlGuardAccepts(fn, { ...valid, version: 2 }) === false
            && controlGuardAccepts(fn, tamperedResealed) === false;
        },
      },
      {
        pkg: "@getsimpledirect/vinci-evidence",
        export: "assertControlTransitionApplyRequest",
        label: "assertControlTransitionApplyRequest(hostile value)",
        spoofs: (fn) => {
          const valid = { proposalId: "proposal-1", idempotencyKey: "idem-1" };
          const refused = (request) => () => controlRefusedWith("TRANSITION_INVALID_REQUEST", () => fn(request));
          return [
            ["toJSON presenting a valid request", refused({ proposalId: 7, idempotencyKey: "k", toJSON: () => valid })],
            ["getter presenting a valid proposalId", refused(withGetter(valid, "proposalId"))],
            ["revoked proxy", refused(revokedProxy())],
            ["valid request with an own toJSON function", refused({ ...valid, toJSON: () => valid })],
            ["valid request with an own inert toJSON", refused({ ...valid, toJSON: "inert" })],
            // Within the depth cap, so only the walk's shared-data memo keeps the work small.
            ["shared data under an extra key", () => withinWalkBound(refused({ ...valid, extra: sharedDag(OVERSIZED_DAG_LEVELS).root }))],
          ];
        },
        call: (fn, hostile) => controlGuardAccepts(fn, hostile),
        control: (fn) =>
          controlGuardAccepts(fn, { proposalId: "proposal-1", idempotencyKey: "idem-1" }) === true
          && controlGuardAccepts(fn, { proposalId: "proposal-1", idempotencyKey: "idem-1", extra: true }) === false,
      },
      {
        pkg: "@getsimpledirect/vinci-evidence",
        export: "assertControlReassessmentReceipt",
        label: "assertControlReassessmentReceipt(hostile record)",
        spoofs: (fn) => {
          const sealed = controlReceiptFixture();
          const { digest: _digest, ...body } = sealed;
          const altered = { ...sealed, recordedAt: "2026-12-04T12:00:00.000Z" };
          const refused = (record) => () => controlRefusedWith("TRANSITION_RECEIPT_INTEGRITY", () => fn(record));
          return [
            ["toJSON presenting the sealed record", refused({ ...altered, toJSON: () => sealed })],
            ["toJSON presenting the sealed body", refused({ ...altered, toJSON: () => body })],
            ["getter presenting the sealed recordedAt", refused(withGetter(sealed, "recordedAt"))],
            ["revoked proxy", refused(revokedProxy())],
            // Within the depth cap, so only the walk's shared-data memo keeps the work small.
            ["shared data under an extra key", () => withinWalkBound(refused({ ...sealed, extra: sharedDag(OVERSIZED_DAG_LEVELS).root }))],
          ];
        },
        call: (fn, hostile) => controlGuardAccepts(fn, hostile),
        control: (fn) => {
          const valid = controlReceiptFixture();
          const { digest: _d, ...body } = valid;
          const skippedBody = { ...body, assessmentVersion: 3 };
          const skippedResealed = { ...skippedBody, digest: controlSha256(skippedBody) };
          return controlGuardAccepts(fn, valid) === true
            && controlGuardAccepts(fn, { ...valid, recordedAt: "2026-12-03T12:00:01.000Z" }) === false
            && controlGuardAccepts(fn, skippedResealed) === false;
        },
      },
    ];
  })(),
  {
    pkg: "@getsimpledirect/vinci-model-classes",
    export: "matchEndpointToRole",
    label: "matchEndpointToRole(hostile role, endpoint, now)",
    call: (fn, hostile) => fn(hostile, {
      schemaVersion: 1,
      endpointId: "test-ep",
      capabilityProfile: { capabilities: ["text"], contextLimit: 128000, toolSupport: true },
      declaredCapabilities: ["structured_tool_use"],
      credentials: { source: { kind: "managed-credential", credentialId: "test-c" } },
      inferenceIsExternal: { kind: "known", value: true },
      approvedForProtectedData: { kind: "known", value: true },
      rights: {
        trainingAllowed: { kind: "known", value: true },
        evaluationAllowed: { kind: "known", value: true },
        redistributionAllowed: { kind: "known", value: false },
        outputRetainedByProvider: { kind: "known", value: false },
        policySnapshotDigest: { kind: "known", value: "test-digest" }
      },
      validFrom: "2026-08-01T00:00:00.000Z",
      expiresAt: "2027-08-01T00:00:00.000Z",
      sourceClass: "vinci_pretrained",
      weightsDigest: { kind: "known", value: "test-weights" },
      tokenizerDigest: { kind: "known", value: "test-tok" },
      architectureDigest: { kind: "known", value: "test-arch" },
      servingImageDigest: { kind: "known", value: "test-image" },
      quantizationDigest: { kind: "unknown" }
    }, "2026-08-26T12:00:00.000Z").verdict === "eligible",
    control: (fn) => {
      const validRole = {
        schemaVersion: 1,
        roleId: "test-role",
        taskClass: "test",
        requiredCapabilities: ["structured_tool_use"],
        requiredHarnessCapabilities: [],
        minimumContextTokens: 64000,
        riskClass: "low",
        dataPolicy: {
          externalProviderAllowed: true,
          outputRetentionAllowed: false,
          processesProtectedData: false
        },
        qualityPolicy: { minimumVerifiedSuccessRate: 0.9, maximumFalseClaimRate: 0.02 },
        economicPolicy: { maximumCostPerVerifiedSuccessUsd: 3.5, maximumP95WallSeconds: 120 },
        fallbackRoleIds: []
      };
      const ep = {
        schemaVersion: 1,
        endpointId: "test-ep",
        capabilityProfile: { capabilities: ["text"], contextLimit: 128000, toolSupport: true },
        declaredCapabilities: ["structured_tool_use"],
        credentials: { source: { kind: "managed-credential", credentialId: "test-c" } },
        inferenceIsExternal: { kind: "known", value: true },
        approvedForProtectedData: { kind: "known", value: true },
        rights: {
          trainingAllowed: { kind: "known", value: true },
          evaluationAllowed: { kind: "known", value: true },
          redistributionAllowed: { kind: "known", value: false },
          outputRetainedByProvider: { kind: "known", value: false },
          policySnapshotDigest: { kind: "known", value: "test-digest" }
        },
        validFrom: "2026-08-01T00:00:00.000Z",
        expiresAt: "2027-08-01T00:00:00.000Z",
        sourceClass: "vinci_pretrained",
        weightsDigest: { kind: "known", value: "test-weights" },
        tokenizerDigest: { kind: "known", value: "test-tok" },
        architectureDigest: { kind: "known", value: "test-arch" },
        servingImageDigest: { kind: "known", value: "test-image" },
        quantizationDigest: { kind: "unknown" }
      };
      return fn(validRole, ep, "2026-08-26T12:00:00.000Z").verdict === "eligible"
        && fn({ ...validRole, requiredCapabilities: ["vision"] }, ep, "2026-08-26T12:00:00.000Z").verdict === "ineligible"
        && fn({ ...validRole, requiredCapabilities: ["unknown-capability"] }, ep, "2026-08-26T12:00:00.000Z").verdict === "unevaluable"
        && fn({ ...validRole, requiredCapabilities: "invalid" }, ep, "2026-08-26T12:00:00.000Z").verdict === "unevaluable";
    }
  },
  {
    pkg: "@getsimpledirect/vinci-model-classes",
    export: "matchEndpointToRole",
    label: "matchEndpointToRole(role, hostile endpoint, now)",
    call: (fn, hostile) => fn({
      schemaVersion: 1,
      roleId: "test-role",
      taskClass: "test",
      requiredCapabilities: ["structured_tool_use"],
        requiredHarnessCapabilities: [],
      minimumContextTokens: 64000,
      riskClass: "low",
      dataPolicy: {
        externalProviderAllowed: true,
        outputRetentionAllowed: false,
        processesProtectedData: false
      },
      qualityPolicy: { minimumVerifiedSuccessRate: 0.9, maximumFalseClaimRate: 0.02 },
      economicPolicy: { maximumCostPerVerifiedSuccessUsd: 3.5, maximumP95WallSeconds: 120 },
      fallbackRoleIds: []
    }, hostile, "2026-08-26T12:00:00.000Z").verdict === "eligible",
    control: (fn) => {
      const validRole = {
        schemaVersion: 1,
        roleId: "test-role",
        taskClass: "test",
        requiredCapabilities: ["structured_tool_use"],
        requiredHarnessCapabilities: [],
        minimumContextTokens: 64000,
        riskClass: "low",
        dataPolicy: {
          externalProviderAllowed: true,
          outputRetentionAllowed: false,
          processesProtectedData: false
        },
        qualityPolicy: { minimumVerifiedSuccessRate: 0.9, maximumFalseClaimRate: 0.02 },
        economicPolicy: { maximumCostPerVerifiedSuccessUsd: 3.5, maximumP95WallSeconds: 120 },
        fallbackRoleIds: []
      };
      const ep = {
        schemaVersion: 1,
        endpointId: "test-ep",
        capabilityProfile: { capabilities: ["text"], contextLimit: 128000, toolSupport: true },
        declaredCapabilities: ["structured_tool_use"],
        credentials: { source: { kind: "managed-credential", credentialId: "test-c" } },
        inferenceIsExternal: { kind: "known", value: true },
        approvedForProtectedData: { kind: "known", value: true },
        rights: {
          trainingAllowed: { kind: "known", value: true },
          evaluationAllowed: { kind: "known", value: true },
          redistributionAllowed: { kind: "known", value: false },
          outputRetainedByProvider: { kind: "known", value: false },
          policySnapshotDigest: { kind: "known", value: "test-digest" }
        },
        validFrom: "2026-08-01T00:00:00.000Z",
        expiresAt: "2027-08-01T00:00:00.000Z",
        sourceClass: "vinci_pretrained",
        weightsDigest: { kind: "known", value: "test-weights" },
        tokenizerDigest: { kind: "known", value: "test-tok" },
        architectureDigest: { kind: "known", value: "test-arch" },
        servingImageDigest: { kind: "known", value: "test-image" },
        quantizationDigest: { kind: "unknown" }
      };
      return fn(validRole, ep, "2026-08-26T12:00:00.000Z").verdict === "eligible"
        && fn(validRole, { ...ep, declaredCapabilities: [] }, "2026-08-26T12:00:00.000Z").verdict === "ineligible"
        && fn(validRole, { ...ep, declaredCapabilities: "invalid" }, "2026-08-26T12:00:00.000Z").verdict === "unevaluable";
    }
  },

  { pkg: "@getsimpledirect/vinci-model-classes", export: "selectForRole", label: "selectForRole(hostile role, valid endpoints, now)", call: (fn, hostile) => fn(hostile, [], "2026-08-26T12:00:00.000Z").eligible.length > 0, control: (fn) => fn({ schemaVersion: 1, roleId: "r", taskClass: "t", requiredCapabilities: [],
        requiredHarnessCapabilities: [],
        minimumContextTokens: 1000, riskClass: "low", dataPolicy: { externalProviderAllowed: true, outputRetentionAllowed: true, processesProtectedData: false }, qualityPolicy: { minimumVerifiedSuccessRate: 0.5, maximumFalseClaimRate: 0.1 }, economicPolicy: { maximumCostPerVerifiedSuccessUsd: 1.0, maximumP95WallSeconds: 10 }, fallbackRoleIds: [] }, [{ schemaVersion: 1, endpointId: "e", capabilityProfile: { capabilities: ["text"], contextLimit: 200000, toolSupport: true }, declaredCapabilities: [], credentials: { source: { kind: "managed-credential", credentialId: "c" } }, inferenceIsExternal: { kind: "known", value: false }, approvedForProtectedData: { kind: "known", value: true }, rights: { trainingAllowed: { kind: "known", value: true }, evaluationAllowed: { kind: "known", value: true }, redistributionAllowed: { kind: "known", value: true }, outputRetainedByProvider: { kind: "known", value: false }, policySnapshotDigest: { kind: "known", value: "d" } }, validFrom: "2020-01-01T00:00:00.000Z", expiresAt: null, sourceClass: "vinci_pretrained", weightsDigest: { kind: "known", value: "w" }, tokenizerDigest: { kind: "known", value: "t" }, architectureDigest: { kind: "known", value: "a" }, servingImageDigest: { kind: "known", value: "i" }, quantizationDigest: { kind: "unknown" } }], "2026-08-26T12:00:00.000Z").eligible.length > 0 && fn({ schemaVersion: 1, roleId: "r", taskClass: "t", requiredCapabilities: [],
        requiredHarnessCapabilities: [],
        minimumContextTokens: 1000, riskClass: "low", dataPolicy: { externalProviderAllowed: true, outputRetentionAllowed: false, processesProtectedData: false }, qualityPolicy: { minimumVerifiedSuccessRate: 0.5, maximumFalseClaimRate: 0.1 }, economicPolicy: { maximumCostPerVerifiedSuccessUsd: 1.0, maximumP95WallSeconds: 10 }, fallbackRoleIds: [] }, [{ schemaVersion: 1, endpointId: "e", capabilityProfile: { capabilities: ["text"], contextLimit: 200000, toolSupport: true }, declaredCapabilities: [], credentials: { source: { kind: "managed-credential", credentialId: "c" } }, inferenceIsExternal: { kind: "known", value: false }, approvedForProtectedData: { kind: "known", value: true }, rights: { trainingAllowed: { kind: "known", value: true }, evaluationAllowed: { kind: "known", value: true }, redistributionAllowed: { kind: "known", value: true }, outputRetainedByProvider: { kind: "known", value: true }, policySnapshotDigest: { kind: "known", value: "d" } }, validFrom: "2020-01-01T00:00:00.000Z", expiresAt: null, sourceClass: "vinci_pretrained", weightsDigest: "w", tokenizerDigest: "t", architectureDigest: "a", servingImageDigest: { kind: "known", value: "i" }, quantizationDigest: { kind: "unknown" } }], "2026-08-26T12:00:00.000Z").eligible.length === 0 && fn({ schemaVersion: 1, roleId: "r", taskClass: "t", requiredCapabilities: [],
        requiredHarnessCapabilities: [],
        minimumContextTokens: 1000, riskClass: "low", dataPolicy: { externalProviderAllowed: true, outputRetentionAllowed: false, processesProtectedData: false }, qualityPolicy: { minimumVerifiedSuccessRate: 0.5, maximumFalseClaimRate: 0.1 }, economicPolicy: { maximumCostPerVerifiedSuccessUsd: 1.0, maximumP95WallSeconds: 10 }, fallbackRoleIds: [] }, [{ schemaVersion: 1, endpointId: "e", capabilityProfile: { capabilities: ["text"], contextLimit: 200000, toolSupport: true }, declaredCapabilities: [], credentials: { source: { kind: "managed-credential", credentialId: "c" } }, inferenceIsExternal: { kind: "known", value: false }, approvedForProtectedData: { kind: "known", value: true }, rights: { trainingAllowed: { kind: "known", value: true }, evaluationAllowed: { kind: "known", value: true }, redistributionAllowed: { kind: "known", value: true }, outputRetainedByProvider: { kind: "known", value: true }, policySnapshotDigest: { kind: "known", value: "d" } }, validFrom: "2020-01-01T00:00:00.000Z", expiresAt: null, sourceClass: "vinci_pretrained", weightsDigest: "w", tokenizerDigest: "t", architectureDigest: "a", servingImageDigest: { kind: "known", value: "i" }, quantizationDigest: { kind: "unknown" } }], "2026-08-26T12:00:00.000Z").ineligible.length === 1 },
  { pkg: "@getsimpledirect/vinci-model-classes", export: "selectForRole", label: "selectForRole(valid role, hostile endpoints, now)", call: (fn, hostile) => fn({ schemaVersion: 1, roleId: "r", taskClass: "t", requiredCapabilities: [],
        requiredHarnessCapabilities: [],
        minimumContextTokens: 1000, riskClass: "low", dataPolicy: { externalProviderAllowed: true, outputRetentionAllowed: false, processesProtectedData: false }, qualityPolicy: { minimumVerifiedSuccessRate: 0.5, maximumFalseClaimRate: 0.1 }, economicPolicy: { maximumCostPerVerifiedSuccessUsd: 1.0, maximumP95WallSeconds: 10 }, fallbackRoleIds: [] }, hostile, "2026-08-26T12:00:00.000Z").eligible.length > 0, control: (fn) => fn({ schemaVersion: 1, roleId: "r", taskClass: "t", requiredCapabilities: [],
        requiredHarnessCapabilities: [],
        minimumContextTokens: 1000, riskClass: "low", dataPolicy: { externalProviderAllowed: true, outputRetentionAllowed: true, processesProtectedData: false }, qualityPolicy: { minimumVerifiedSuccessRate: 0.5, maximumFalseClaimRate: 0.1 }, economicPolicy: { maximumCostPerVerifiedSuccessUsd: 1.0, maximumP95WallSeconds: 10 }, fallbackRoleIds: [] }, [{ schemaVersion: 1, endpointId: "e", capabilityProfile: { capabilities: ["text"], contextLimit: 200000, toolSupport: true }, declaredCapabilities: [], credentials: { source: { kind: "managed-credential", credentialId: "c" } }, inferenceIsExternal: { kind: "known", value: false }, approvedForProtectedData: { kind: "known", value: true }, rights: { trainingAllowed: { kind: "known", value: true }, evaluationAllowed: { kind: "known", value: true }, redistributionAllowed: { kind: "known", value: true }, outputRetainedByProvider: { kind: "known", value: false }, policySnapshotDigest: { kind: "known", value: "d" } }, validFrom: "2020-01-01T00:00:00.000Z", expiresAt: null, sourceClass: "vinci_pretrained", weightsDigest: { kind: "known", value: "w" }, tokenizerDigest: { kind: "known", value: "t" }, architectureDigest: { kind: "known", value: "a" }, servingImageDigest: { kind: "known", value: "i" }, quantizationDigest: { kind: "unknown" } }], "2026-08-26T12:00:00.000Z").eligible.length > 0 && fn({ schemaVersion: 1, roleId: "r", taskClass: "t", requiredCapabilities: [],
        requiredHarnessCapabilities: [],
        minimumContextTokens: 1000, riskClass: "low", dataPolicy: { externalProviderAllowed: true, outputRetentionAllowed: false, processesProtectedData: false }, qualityPolicy: { minimumVerifiedSuccessRate: 0.5, maximumFalseClaimRate: 0.1 }, economicPolicy: { maximumCostPerVerifiedSuccessUsd: 1.0, maximumP95WallSeconds: 10 }, fallbackRoleIds: [] }, [{ schemaVersion: 1, endpointId: "e", capabilityProfile: { capabilities: ["text"], contextLimit: 200000, toolSupport: true }, declaredCapabilities: [], credentials: { source: { kind: "managed-credential", credentialId: "c" } }, inferenceIsExternal: { kind: "known", value: false }, approvedForProtectedData: { kind: "known", value: true }, rights: { trainingAllowed: { kind: "known", value: true }, evaluationAllowed: { kind: "known", value: true }, redistributionAllowed: { kind: "known", value: true }, outputRetainedByProvider: { kind: "known", value: true }, policySnapshotDigest: { kind: "known", value: "d" } }, validFrom: "2020-01-01T00:00:00.000Z", expiresAt: null, sourceClass: "vinci_pretrained", weightsDigest: "w", tokenizerDigest: "t", architectureDigest: "a", servingImageDigest: { kind: "known", value: "i" }, quantizationDigest: { kind: "unknown" } }], "2026-08-26T12:00:00.000Z").eligible.length === 0 && fn({ schemaVersion: 1, roleId: "r", taskClass: "t", requiredCapabilities: [],
        requiredHarnessCapabilities: [],
        minimumContextTokens: 1000, riskClass: "low", dataPolicy: { externalProviderAllowed: true, outputRetentionAllowed: false, processesProtectedData: false }, qualityPolicy: { minimumVerifiedSuccessRate: 0.5, maximumFalseClaimRate: 0.1 }, economicPolicy: { maximumCostPerVerifiedSuccessUsd: 1.0, maximumP95WallSeconds: 10 }, fallbackRoleIds: [] }, [{ schemaVersion: 1, endpointId: "e", capabilityProfile: { capabilities: ["text"], contextLimit: 200000, toolSupport: true }, declaredCapabilities: [], credentials: { source: { kind: "managed-credential", credentialId: "c" } }, inferenceIsExternal: { kind: "known", value: false }, approvedForProtectedData: { kind: "known", value: true }, rights: { trainingAllowed: { kind: "known", value: true }, evaluationAllowed: { kind: "known", value: true }, redistributionAllowed: { kind: "known", value: true }, outputRetainedByProvider: { kind: "known", value: true }, policySnapshotDigest: { kind: "known", value: "d" } }, validFrom: "2020-01-01T00:00:00.000Z", expiresAt: null, sourceClass: "vinci_pretrained", weightsDigest: "w", tokenizerDigest: "t", architectureDigest: "a", servingImageDigest: { kind: "known", value: "i" }, quantizationDigest: { kind: "unknown" } }], "2026-08-26T12:00:00.000Z").ineligible.length === 1 },
  { pkg: "@getsimpledirect/vinci-model-classes", export: "violatesIndependence", label: "violatesIndependence(hostile producer, valid reviewer)", call: (fn, hostile) => fn(hostile, { schemaVersion: 1, endpointId: "v", capabilityProfile: { capabilities: ["text"], contextLimit: 1000, toolSupport: false }, declaredCapabilities: [], credentials: { source: { kind: "managed-credential", credentialId: "c" } }, inferenceIsExternal: { kind: "known", value: false }, approvedForProtectedData: { kind: "known", value: false }, rights: { trainingAllowed: { kind: "known", value: false }, evaluationAllowed: { kind: "known", value: false }, redistributionAllowed: { kind: "known", value: false }, outputRetainedByProvider: { kind: "known", value: false }, policySnapshotDigest: { kind: "known", value: "d" } }, validFrom: "2026-01-01T00:00:00.000Z", expiresAt: "2027-01-01T00:00:00.000Z", sourceClass: "vinci_pretrained", serving: { kind: "vinci_hosted" }, weightsDigest: { kind: "known", value: "w" }, tokenizerDigest: { kind: "known", value: "t" }, architectureDigest: { kind: "known", value: "a" }, servingImageDigest: { kind: "known", value: "i" }, quantizationDigest: { kind: "unknown" } }) === false, control: (fn) => fn({ schemaVersion: 1, endpointId: "a", capabilityProfile: { capabilities: ["text"], contextLimit: 1000, toolSupport: false }, declaredCapabilities: [], credentials: { source: { kind: "managed-credential", credentialId: "c" } }, inferenceIsExternal: { kind: "known", value: false }, approvedForProtectedData: { kind: "known", value: false }, rights: { trainingAllowed: { kind: "known", value: false }, evaluationAllowed: { kind: "known", value: false }, redistributionAllowed: { kind: "known", value: false }, outputRetainedByProvider: { kind: "known", value: false }, policySnapshotDigest: { kind: "known", value: "d" } }, validFrom: "2026-01-01T00:00:00.000Z", expiresAt: "2027-01-01T00:00:00.000Z", sourceClass: "vinci_pretrained", serving: { kind: "vinci_hosted" }, weightsDigest: { kind: "known", value: "w" }, tokenizerDigest: { kind: "known", value: "ta" }, architectureDigest: { kind: "known", value: "aa" }, servingImageDigest: { kind: "known", value: "ia" }, quantizationDigest: { kind: "unknown" } }, { schemaVersion: 1, endpointId: "b", capabilityProfile: { capabilities: ["text"], contextLimit: 1000, toolSupport: false }, declaredCapabilities: [], credentials: { source: { kind: "managed-credential", credentialId: "c" } }, inferenceIsExternal: { kind: "known", value: false }, approvedForProtectedData: { kind: "known", value: false }, rights: { trainingAllowed: { kind: "known", value: false }, evaluationAllowed: { kind: "known", value: false }, redistributionAllowed: { kind: "known", value: false }, outputRetainedByProvider: { kind: "known", value: false }, policySnapshotDigest: { kind: "known", value: "d" } }, validFrom: "2026-01-01T00:00:00.000Z", expiresAt: "2027-01-01T00:00:00.000Z", sourceClass: "vinci_pretrained", serving: { kind: "vinci_hosted" }, weightsDigest: { kind: "known", value: "wb" }, tokenizerDigest: { kind: "known", value: "ta" }, architectureDigest: { kind: "known", value: "aa" }, servingImageDigest: { kind: "known", value: "ia" }, quantizationDigest: { kind: "unknown" } }) === false },
  { pkg: "@getsimpledirect/vinci-model-classes", export: "violatesIndependence", label: "violatesIndependence(valid producer, hostile reviewer)", call: (fn, hostile) => fn({ schemaVersion: 1, endpointId: "p", capabilityProfile: { capabilities: ["text"], contextLimit: 1000, toolSupport: false }, declaredCapabilities: [], credentials: { source: { kind: "managed-credential", credentialId: "c" } }, inferenceIsExternal: { kind: "known", value: false }, approvedForProtectedData: { kind: "known", value: false }, rights: { trainingAllowed: { kind: "known", value: false }, evaluationAllowed: { kind: "known", value: false }, redistributionAllowed: { kind: "known", value: false }, outputRetainedByProvider: { kind: "known", value: false }, policySnapshotDigest: { kind: "known", value: "d" } }, validFrom: "2026-01-01T00:00:00.000Z", expiresAt: "2027-01-01T00:00:00.000Z", sourceClass: "vinci_pretrained", serving: { kind: "vinci_hosted" }, weightsDigest: { kind: "known", value: "w" }, tokenizerDigest: { kind: "known", value: "t" }, architectureDigest: { kind: "known", value: "a" }, servingImageDigest: { kind: "known", value: "i" }, quantizationDigest: { kind: "unknown" } }, hostile) === false, control: (fn) => fn({ schemaVersion: 1, endpointId: "p", capabilityProfile: { capabilities: ["text"], contextLimit: 1000, toolSupport: false }, declaredCapabilities: [], credentials: { source: { kind: "managed-credential", credentialId: "c" } }, inferenceIsExternal: { kind: "known", value: false }, approvedForProtectedData: { kind: "known", value: false }, rights: { trainingAllowed: { kind: "known", value: false }, evaluationAllowed: { kind: "known", value: false }, redistributionAllowed: { kind: "known", value: false }, outputRetainedByProvider: { kind: "known", value: false }, policySnapshotDigest: { kind: "known", value: "d" } }, validFrom: "2026-01-01T00:00:00.000Z", expiresAt: "2027-01-01T00:00:00.000Z", sourceClass: "vinci_pretrained", serving: { kind: "vinci_hosted" }, weightsDigest: { kind: "known", value: "wp" }, tokenizerDigest: { kind: "known", value: "t" }, architectureDigest: { kind: "known", value: "a" }, servingImageDigest: { kind: "known", value: "i" }, quantizationDigest: { kind: "unknown" } }, { schemaVersion: 1, endpointId: "r", capabilityProfile: { capabilities: ["text"], contextLimit: 1000, toolSupport: false }, declaredCapabilities: [], credentials: { source: { kind: "managed-credential", credentialId: "c" } }, inferenceIsExternal: { kind: "known", value: false }, approvedForProtectedData: { kind: "known", value: false }, rights: { trainingAllowed: { kind: "known", value: false }, evaluationAllowed: { kind: "known", value: false }, redistributionAllowed: { kind: "known", value: false }, outputRetainedByProvider: { kind: "known", value: false }, policySnapshotDigest: { kind: "known", value: "d" } }, validFrom: "2026-01-01T00:00:00.000Z", expiresAt: "2027-01-01T00:00:00.000Z", sourceClass: "vinci_pretrained", serving: { kind: "vinci_hosted" }, weightsDigest: { kind: "known", value: "wr" }, tokenizerDigest: { kind: "known", value: "t" }, architectureDigest: { kind: "known", value: "a" }, servingImageDigest: { kind: "known", value: "i" }, quantizationDigest: { kind: "unknown" } }) === false && fn({ schemaVersion: 1, endpointId: "p", capabilityProfile: { capabilities: ["text"], contextLimit: 1000, toolSupport: false }, declaredCapabilities: [], credentials: { source: { kind: "managed-credential", credentialId: "c" } }, inferenceIsExternal: { kind: "known", value: false }, approvedForProtectedData: { kind: "known", value: false }, rights: { trainingAllowed: { kind: "known", value: false }, evaluationAllowed: { kind: "known", value: false }, redistributionAllowed: { kind: "known", value: false }, outputRetainedByProvider: { kind: "known", value: false }, policySnapshotDigest: { kind: "known", value: "d" } }, validFrom: "2026-01-01T00:00:00.000Z", expiresAt: "2027-01-01T00:00:00.000Z", sourceClass: "vinci_pretrained", serving: { kind: "vinci_hosted" }, weightsDigest: { kind: "known", value: "wp" }, tokenizerDigest: { kind: "known", value: "t" }, architectureDigest: { kind: "known", value: "a" }, servingImageDigest: { kind: "known", value: "i" }, quantizationDigest: { kind: "unknown" } }, { schemaVersion: 1, endpointId: "p", capabilityProfile: { capabilities: ["text"], contextLimit: 1000, toolSupport: false }, declaredCapabilities: [], credentials: { source: { kind: "managed-credential", credentialId: "c" } }, inferenceIsExternal: { kind: "known", value: false }, approvedForProtectedData: { kind: "known", value: false }, rights: { trainingAllowed: { kind: "known", value: false }, evaluationAllowed: { kind: "known", value: false }, redistributionAllowed: { kind: "known", value: false }, outputRetainedByProvider: { kind: "known", value: false }, policySnapshotDigest: { kind: "known", value: "d" } }, validFrom: "2026-01-01T00:00:00.000Z", expiresAt: "2027-01-01T00:00:00.000Z", sourceClass: "vinci_pretrained", serving: { kind: "vinci_hosted" }, weightsDigest: { kind: "known", value: "wp" }, tokenizerDigest: { kind: "known", value: "t" }, architectureDigest: { kind: "known", value: "a" }, servingImageDigest: { kind: "known", value: "i" }, quantizationDigest: { kind: "unknown" } }) === true && fn({ schemaVersion: 1, endpointId: "p", capabilityProfile: { capabilities: ["text"], contextLimit: 1000, toolSupport: false }, declaredCapabilities: [], credentials: { source: { kind: "managed-credential", credentialId: "c" } }, inferenceIsExternal: { kind: "known", value: false }, approvedForProtectedData: { kind: "known", value: false }, rights: { trainingAllowed: { kind: "known", value: false }, evaluationAllowed: { kind: "known", value: false }, redistributionAllowed: { kind: "known", value: false }, outputRetainedByProvider: { kind: "known", value: false }, policySnapshotDigest: { kind: "known", value: "d" } }, validFrom: "2026-01-01T00:00:00.000Z", expiresAt: "2027-01-01T00:00:00.000Z", sourceClass: "vinci_pretrained", serving: { kind: "vinci_hosted" }, weightsDigest: { kind: "known", value: "wshared" }, tokenizerDigest: { kind: "known", value: "t" }, architectureDigest: { kind: "known", value: "a" }, servingImageDigest: { kind: "known", value: "i" }, quantizationDigest: { kind: "unknown" } }, { schemaVersion: 1, endpointId: "r", capabilityProfile: { capabilities: ["text"], contextLimit: 1000, toolSupport: false }, declaredCapabilities: [], credentials: { source: { kind: "managed-credential", credentialId: "c" } }, inferenceIsExternal: { kind: "known", value: false }, approvedForProtectedData: { kind: "known", value: false }, rights: { trainingAllowed: { kind: "known", value: false }, evaluationAllowed: { kind: "known", value: false }, redistributionAllowed: { kind: "known", value: false }, outputRetainedByProvider: { kind: "known", value: false }, policySnapshotDigest: { kind: "known", value: "d" } }, validFrom: "2026-01-01T00:00:00.000Z", expiresAt: "2027-01-01T00:00:00.000Z", sourceClass: "vinci_pretrained", serving: { kind: "vinci_hosted" }, weightsDigest: { kind: "known", value: "wshared" }, tokenizerDigest: { kind: "known", value: "t" }, architectureDigest: { kind: "known", value: "a" }, servingImageDigest: { kind: "known", value: "i" }, quantizationDigest: { kind: "unknown" } }) === true },

  // attestedHarnessCapabilities is the ONLY thing permitted to feed
  // matchEndpointToRole's attestedHarnessCapabilities argument, so a hostile
  // attestation that made it return a non-empty list would hand a role an
  // eligibility the harness never demonstrated. Its "yes" is a NON-EMPTY list,
  // not `true` — the empty list is the fail-closed answer — so `call` reduces
  // the answer the same way the selectForRole entries above do. Both argument
  // positions are probed: a hostile `now` must not revive an expired
  // attestation any more than a hostile record may invent a capability.
  {
    pkg: "@getsimpledirect/vinci-run",
    export: "attestedHarnessCapabilities",
    label: "attestedHarnessCapabilities(hostile attestation, now)",
    call: (fn, hostile) => fn(hostile, "2026-08-23T12:00:00.000Z").length > 0,
    control: (fn) => {
      const D = "a".repeat(64);
      const attestation = {
        schemaVersion: 2, attestationId: "att-1", runtimeBuild: "worker@1.2.3", environmentDigest: D,
        workerPrincipalId: "principal-1",
        capabilities: [
          { id: "repository_editing", version: 1, status: "PASS", selfTestDigest: D, observedEntrypoint: "installed_package" },
          { id: "shell_execution", version: 1, status: "PASS", selfTestDigest: D, observedEntrypoint: "working_tree" },
        ],
        createdAt: "2026-08-23T00:00:00.000Z", expiresAt: "2026-08-24T00:00:00.000Z",
        issuedBy: { kind: "worker", workerId: "w-1" },
      };
      // A pinned checkout — what a production worker actually is — establishes
      // its capability, which v1 made impossible and is the whole point of the
      // v2 axis. Kept as a separate record so the mixed one above still shows
      // a working_tree entry contributing nothing beside an attestable one.
      const pinned = {
        ...attestation,
        capabilities: [{
          id: "repository_editing", version: 1, status: "PASS", selfTestDigest: D,
          observedEntrypoint: "pinned_checkout",
          checkoutPin: { commitId: "0".repeat(39) + "1", treeId: "f".repeat(39) + "e" },
        }],
      };
      // A pinned_checkout WITHOUT its pin evidence is invalid, so it grants
      // nothing: the label alone never counts.
      const unpinned = {
        ...attestation,
        capabilities: [{
          id: "repository_editing", version: 1, status: "PASS", selfTestDigest: D,
          observedEntrypoint: "pinned_checkout",
        }],
      };
      // Establishes the capability while valid; establishes NOTHING once
      // expired; and never counts a capability observed on a working tree.
      const live = fn(attestation, "2026-08-23T12:00:00.000Z");
      const expired = fn(attestation, "2026-08-25T00:00:00.000Z");
      return live.length === 1 && live[0] === "repository_editing" && expired.length === 0
        && fn(pinned, "2026-08-23T12:00:00.000Z").length === 1
        && fn(unpinned, "2026-08-23T12:00:00.000Z").length === 0;
    },
  },
  {
    pkg: "@getsimpledirect/vinci-run",
    export: "attestedHarnessCapabilities",
    label: "attestedHarnessCapabilities(attestation, hostile now)",
    call: (fn, hostile) => {
      const D = "a".repeat(64);
      return fn({
        schemaVersion: 2, attestationId: "att-1", runtimeBuild: "worker@1.2.3", environmentDigest: D,
        workerPrincipalId: "principal-1",
        capabilities: [{ id: "repository_editing", version: 1, status: "PASS", selfTestDigest: D, observedEntrypoint: "installed_package" }],
        createdAt: "2026-08-23T00:00:00.000Z", expiresAt: "2026-08-24T00:00:00.000Z",
        issuedBy: { kind: "worker", workerId: "w-1" },
      }, hostile).length > 0;
    },
    control: (fn) => {
      const D = "a".repeat(64);
      const attestation = {
        schemaVersion: 2, attestationId: "att-1", runtimeBuild: "worker@1.2.3", environmentDigest: D,
        workerPrincipalId: "principal-1",
        capabilities: [{ id: "repository_editing", version: 1, status: "PASS", selfTestDigest: D, observedEntrypoint: "installed_package" }],
        createdAt: "2026-08-23T00:00:00.000Z", expiresAt: "2026-08-24T00:00:00.000Z",
        issuedBy: { kind: "worker", workerId: "w-1" },
      };
      return fn(attestation, "2026-08-23T12:00:00.000Z").length === 1
        && fn(attestation, "2026-08-24T00:00:00.000Z").length === 0;
    },
  },
  // --- oracle-records ------------------------------------------------------
  //
  // Four decisions this package makes that a hostile input must never be able
  // to win. Each `call` reduces the outcome union to the ONE arm that grants
  // something, so a refusal reads as `false` to the probe above; each `control`
  // proves both that the legitimate operation still works and that the guard
  // says no to a specific, legitimate-looking wrong answer. A guard that
  // refused everything would satisfy the hostile probes and fail its control.
  {
    pkg: "@getsimpledirect/vinci-oracle-records",
    export: "admitResearchRequest",
    label: "admitResearchRequest(draft).outcome === ADMITTED",
    call: (fn, hostile) => fn(hostile).outcome === "ADMITTED",
    control: (fn) =>
      fn(ORACLE_REQUEST).outcome === "ADMITTED"
      && fn(oracleWithout(ORACLE_REQUEST, "/policyRef")).outcome === "INCOMPLETE"
      && fn(oracleWithout(ORACLE_REQUEST, "/hostResolved/missionOwner")).outcome === "INCOMPLETE",
  },
  {
    pkg: "@getsimpledirect/vinci-oracle-records",
    export: "resolveIdempotency",
    label: "resolveIdempotency(hostile prior, request).outcome === SAME_REQUEST",
    call: (fn, hostile) => fn(hostile, ORACLE_REQUEST).outcome === "SAME_REQUEST",
    control: (fn) =>
      fn(ORACLE_PRIOR_IDENTITY, ORACLE_REQUEST).outcome === "SAME_REQUEST"
      && fn({ ...ORACLE_PRIOR_IDENTITY, requestDigest: "0".repeat(64) }, ORACLE_REQUEST).outcome
        === "KEY_CONFLICT",
  },
  {
    pkg: "@getsimpledirect/vinci-oracle-records",
    export: "resolveIdempotency",
    label: "resolveIdempotency(prior, hostile request).outcome === SAME_REQUEST",
    call: (fn, hostile) => fn(ORACLE_PRIOR_IDENTITY, hostile).outcome === "SAME_REQUEST",
    control: (fn) =>
      fn(ORACLE_PRIOR_IDENTITY, ORACLE_REQUEST).outcome === "SAME_REQUEST"
      && fn(ORACLE_PRIOR_IDENTITY, { ...ORACLE_REQUEST, workspaceRef: "ws-somebody-else" }).outcome
        === "KEY_CONFLICT",
  },
  {
    pkg: "@getsimpledirect/vinci-oracle-records",
    export: "resolveCitations",
    label: "resolveCitations(hostile citations, delivered).outcome === RESOLVED",
    call: (fn, hostile) => fn(hostile, ORACLE_HANDLES).outcome === "RESOLVED",
    control: (fn) =>
      fn([ORACLE_CITATION], ORACLE_HANDLES).outcome === "RESOLVED"
      && fn(
        [{ ...ORACLE_CITATION, payload: { ...ORACLE_CITATION.payload, sourceId: "oracle-source-99" } }],
        ORACLE_HANDLES,
      ).outcome === "UNRESOLVED",
  },
  {
    pkg: "@getsimpledirect/vinci-oracle-records",
    export: "resolveCitations",
    label: "resolveCitations(citations, hostile delivered).outcome === RESOLVED",
    call: (fn, hostile) => fn([ORACLE_CITATION], hostile).outcome === "RESOLVED",
    control: (fn) =>
      fn([ORACLE_CITATION], ORACLE_HANDLES).outcome === "RESOLVED"
      && fn([ORACLE_CITATION], [{ ...ORACLE_HANDLES[0], runRef: "run-somebody-else" }]).outcome
        === "UNRESOLVED",
  },
  {
    pkg: "@getsimpledirect/vinci-oracle-records",
    export: "resolveContextBinding",
    label: "resolveContextBinding(hostile binding, manifest, runRef).outcome === BOUND",
    call: (fn, hostile) => fn(hostile, ORACLE_MANIFEST, ORACLE_BINDING.runRef).outcome === "BOUND",
    control: (fn) =>
      fn(ORACLE_BINDING, ORACLE_MANIFEST, ORACLE_BINDING.runRef).outcome === "BOUND"
      && fn({ ...ORACLE_BINDING, contextManifestDigest: "0".repeat(64) }, ORACLE_MANIFEST,
        ORACLE_BINDING.runRef).outcome === "MANIFEST_MISMATCH",
  },
  {
    pkg: "@getsimpledirect/vinci-oracle-records",
    export: "resolveContextBinding",
    label: "resolveContextBinding(binding, hostile manifest, runRef).outcome === BOUND",
    call: (fn, hostile) => fn(ORACLE_BINDING, hostile, ORACLE_BINDING.runRef).outcome === "BOUND",
    control: (fn) =>
      fn(ORACLE_BINDING, ORACLE_MANIFEST, ORACLE_BINDING.runRef).outcome === "BOUND"
      && fn(ORACLE_BINDING, { ...ORACLE_MANIFEST, runId: 7 }, ORACLE_BINDING.runRef).outcome
        === "REFUSED"
      && fn(ORACLE_BINDING, { ...ORACLE_MANIFEST, runId: "run-somebody-else" },
        ORACLE_BINDING.runRef).outcome === "MANIFEST_MISMATCH",
  },
  {
    pkg: "@getsimpledirect/vinci-oracle-records",
    export: "resolveContextBinding",
    label: "resolveContextBinding(binding, manifest, hostile runRef).outcome === BOUND",
    // THE ANCHOR ARGUMENT, probed in its own right. The run check used to
    // compare the binding to the manifest -- two untrusted inputs -- so a
    // forger writing the same wrong run into both passed.
    call: (fn, hostile) => fn(ORACLE_BINDING, ORACLE_MANIFEST, hostile).outcome === "BOUND",
    control: (fn) =>
      fn(ORACLE_BINDING, ORACLE_MANIFEST, ORACLE_BINDING.runRef).outcome === "BOUND"
      && fn(ORACLE_BINDING, ORACLE_MANIFEST, "run-somebody-else").outcome === "MANIFEST_MISMATCH",
  },
  {
    pkg: "@getsimpledirect/vinci-oracle-records",
    export: "isSupportedSchemaVersion",
    label: "isSupportedSchemaVersion(version)",
    call: (fn, hostile) => fn(hostile),
    control: (fn) => fn(1) === true && fn(2) === false && fn("1") === false,
  },
  // CLM-01's decision, and the one this package exists for. The `call` reduces
  // the five-status answer to the ONE status that grants something, so every
  // hostile shape must read as false. The control proves the other direction
  // three ways: a completed run over real spans DOES earn SUPPORTED, a timeout
  // is CHECK_UNAVAILABLE, and a completed run over empty material is
  // INSUFFICIENT_EVIDENCE rather than either.
  {
    pkg: "@getsimpledirect/vinci-oracle-records",
    export: "statusForReviewerOutcome",
    label: "statusForReviewerOutcome(outcome) === SUPPORTED",
    call: (fn, hostile) => fn(hostile) === "SUPPORTED",
    control: (fn) =>
      fn({ kind: "COMPLETED", finding: "SUPPORTS", reviewedSpans: ORACLE_CLAIM.sourceSpans })
        === "SUPPORTED"
      && fn({ kind: "TIMED_OUT", detail: "the reviewer exceeded its wall clock" })
        === "CHECK_UNAVAILABLE"
      && fn({ kind: "COMPLETED", finding: "SUPPORTS", reviewedSpans: [] })
        === "INSUFFICIENT_EVIDENCE",
  },
  {
    pkg: "@getsimpledirect/vinci-oracle-records",
    export: "mapProposalToJobShape",
    label: "mapProposalToJobShape(hostile proposal, allowlist).outcome === MAPPED",
    call: (fn, hostile) => fn(hostile, ORACLE_JOB_SHAPES).outcome === "MAPPED",
    control: (fn) =>
      fn(ORACLE_PROPOSAL, ORACLE_JOB_SHAPES).outcome === "MAPPED"
      && fn(
        { ...ORACLE_PROPOSAL, payload: { ...ORACLE_PROPOSAL.payload, kind: "ESCALATE" } },
        ORACLE_JOB_SHAPES,
      ).outcome === "UNMAPPED",
  },
  {
    pkg: "@getsimpledirect/vinci-oracle-records",
    export: "mapProposalToJobShape",
    label: "mapProposalToJobShape(proposal, hostile allowlist).outcome === MAPPED",
    call: (fn, hostile) => fn(ORACLE_PROPOSAL, hostile).outcome === "MAPPED",
    control: (fn) =>
      fn(ORACLE_PROPOSAL, ORACLE_JOB_SHAPES).outcome === "MAPPED"
      && fn(ORACLE_PROPOSAL, []).outcome === "UNMAPPED",
  },
  {
    pkg: "@getsimpledirect/vinci-oracle-records",
    export: "resolveOutcomeCredits",
    label: "resolveOutcomeCredits(hostile outcomes, authorizedWork).outcome === CREDITED",
    call: (fn, hostile) => fn(hostile, ORACLE_AUTHORIZED_WORK).outcome === "CREDITED",
    control: (fn) =>
      fn([ORACLE_OUTCOME], ORACLE_AUTHORIZED_WORK).outcome === "CREDITED"
      && fn([ORACLE_OUTCOME, { ...ORACLE_OUTCOME, outcomeId: "oracle-outcome-99" }],
        ORACLE_AUTHORIZED_WORK).outcome === "DOUBLE_CREDITED"
      && fn([{ ...ORACLE_OUTCOME, authorizedWorkRef: "wo-invented" }],
        ORACLE_AUTHORIZED_WORK).outcome === "UNAUTHORIZED_WORK",
  },
  {
    pkg: "@getsimpledirect/vinci-oracle-records",
    export: "resolveOutcomeCredits",
    label: "resolveOutcomeCredits(outcomes, hostile authorizedWork).outcome === CREDITED",
    // The ANCHOR argument, probed in its own right. A hostile authorized-work
    // set must never let a credit through: it is the whole reason the rule
    // stopped being keyed on a string the record writes.
    call: (fn, hostile) => fn([ORACLE_OUTCOME], hostile).outcome === "CREDITED",
    control: (fn) =>
      fn([ORACLE_OUTCOME], ORACLE_AUTHORIZED_WORK).outcome === "CREDITED"
      && fn([ORACLE_OUTCOME], []).outcome === "UNAUTHORIZED_WORK",
  },
  {
    pkg: "@getsimpledirect/vinci-oracle-records",
    export: "evidenceIsMissing",
    label: "evidenceIsMissing(boundClaim) === false",
    // The permissive answer is FALSE -- "this claim rests on evidence that
    // resolved" -- which is what puts it under "What the evidence establishes".
    // So `false` is the yes, and no hostile shape may produce it.
    call: (fn, hostile) => fn(hostile) === false,
    control: (fn) => {
      const bound = ORACLE_BOUND_CLAIM();
      if (bound === undefined) return false;
      return (
        fn(bound) === false
        && fn({ ...bound, unresolvedSourceIds: bound.claim.sourceSpans.map((s) => s.sourceId) })
          === true
      );
    },
  },
  // The INNER argument positions. The outer-position probe never reached them,
  // and six inner shapes threw out of a function whose own contract says a
  // guard must refuse rather than throw.
  {
    pkg: "@getsimpledirect/vinci-oracle-records",
    export: "evidenceIsMissing",
    label: "evidenceIsMissing({ claim: hostile }) === false",
    call: (fn, hostile) => fn({ claim: hostile, unresolvedSourceIds: [] }) === false,
    control: (fn) => {
      const bound = ORACLE_BOUND_CLAIM();
      return bound !== undefined && fn(bound) === false && fn({ ...bound, claim: undefined }) === true;
    },
  },
  {
    pkg: "@getsimpledirect/vinci-oracle-records",
    export: "evidenceIsMissing",
    label: "evidenceIsMissing({ claim: { sourceSpans: hostile } }) === false",
    call: (fn, hostile) =>
      fn({ claim: { sourceSpans: hostile }, unresolvedSourceIds: [] }) === false,
    control: (fn) => {
      const bound = ORACLE_BOUND_CLAIM();
      if (bound === undefined) return false;
      // No assessment in the control, so `cited` comes from the claim's spans
      // alone -- otherwise a bound assessment's reviewed spans supply the
      // evidence and an empty claim span list is correctly NOT missing.
      return (
        fn(bound) === false
        && fn({ ...bound, assessment: undefined, claim: { ...bound.claim, sourceSpans: [] } })
          === true
      );
    },
  },
  {
    pkg: "@getsimpledirect/vinci-oracle-records",
    export: "evidenceIsMissing",
    label: "evidenceIsMissing({ assessment: hostile }) manufactures evidence",
    // The property in THIS position is not "a hostile assessment yields false"
    // -- a claim whose own spans resolved still has evidence, whatever the
    // assessment is, and answering false there is correct. What must not happen
    // is a hostile assessment turning a claim with NO resolvable evidence into
    // one that has some. So the base is a claim whose every cited span is
    // unresolved, and the hostile value goes in beside it.
    call: (fn, hostile) => {
      const missing = ORACLE_MISSING_CLAIM();
      return missing !== undefined && fn({ ...missing, assessment: hostile }) === false;
    },
    control: (fn) => {
      const missing = ORACLE_MISSING_CLAIM();
      const bound = ORACLE_BOUND_CLAIM();
      if (missing === undefined || bound === undefined) return false;
      return (
        // The base really is missing, so the probes above have something to flip.
        fn(missing) === true
        // And a REAL assessment reviewing a delivered source does supply
        // evidence, so this position can still answer false.
        && fn({
          ...missing,
          assessment: { ...bound.assessment, reviewedSpans: bound.claim.sourceSpans },
          unresolvedSourceIds: [],
        }) === false
      );
    },
  },
  {
    pkg: "@getsimpledirect/vinci-oracle-records",
    export: "evidenceIsMissing",
    label: "evidenceIsMissing({ unresolvedSourceIds: hostile }) === false",
    // The wrong-type case that failed OPEN: a non-array coerced to the empty
    // set, which reads as "nothing is unresolved".
    call: (fn, hostile) => {
      const bound = ORACLE_BOUND_CLAIM();
      return bound !== undefined && fn({ ...bound, unresolvedSourceIds: hostile }) === false;
    },
    control: (fn) => {
      const bound = ORACLE_BOUND_CLAIM();
      if (bound === undefined) return false;
      const allUnresolved = bound.claim.sourceSpans.map((s) => s.sourceId);
      return fn(bound) === false && fn({ ...bound, unresolvedSourceIds: allUnresolved }) === true;
    },
  },
  {
    pkg: "@getsimpledirect/vinci-oracle-records",
    export: "resolveReportBundle",
    label: "resolveReportBundle(bundle) binds a claim",
    // "Granted a yes" for this one is not RESOLVED — a well-formed bundle whose
    // bindings all fail is still RESOLVED, with the failures named. The yes is
    // BINDING a claim, which is what lets a status be printed.
    call: (fn, hostile) => {
      const result = fn(hostile);
      return result.outcome === "RESOLVED" && result.claims.some((c) => c.state === "BOUND");
    },
    control: (fn) => {
      const bound = fn(ORACLE_BUNDLE);
      if (bound.outcome !== "RESOLVED" || !bound.claims.some((c) => c.state === "BOUND")) return false;
      // A CONSISTENT LIE: report and assessment agree on a digest that is not
      // the claim's. Nothing binds, and the record set is otherwise valid.
      const lying = fn({
        ...ORACLE_BUNDLE,
        report: {
          ...ORACLE_BUNDLE.report,
          claims: ORACLE_BUNDLE.report.claims.map((c) => ({ ...c, claimDigest: "5e".repeat(32) })),
        },
        assessments: ORACLE_BUNDLE.assessments.map((a) => ({ ...a, claimDigest: "5e".repeat(32) })),
      });
      return lying.outcome === "RESOLVED" && !lying.claims.some((c) => c.state === "BOUND");
    },
  },
  ...(() => {
    const nowIso = "2026-12-05T12:00:00.000Z";
    const syntheticPolicy = {
      schemaVersion: 1,
      policyId: "synthetic-baseline-policy-v1",
      policyVersion: 1,
      issuedAt: "2026-01-01T00:00:00.000Z",
      expiresAt: "2027-01-01T00:00:00.000Z",
      minimumSecurityTier: "classical",
      purposeMinimumTiers: { kem: "hybrid_pq", signature: "pq" },
      allowLegacyReads: true,
      requireDomainSeparation: true,
      writeEnabledPurposes: ["kem", "signature"],
      preferredWriteAlgorithmIds: { kem: "X25519-ML-KEM-768", signature: "ML-DSA-65" },
      issuerKeyId: "synthetic-issuer-key-1",
      algorithms: [
        {
          id: "X25519-ML-KEM-768",
          purpose: "kem",
          securityTier: "hybrid_pq",
          status: "active",
          standardsRef: "NIST FIPS 203 + RFC 7748",
          domainSeparationTag: "vinci:kem:x25519-mlkem768:v1",
          keyBits: 256,
          maxCiphertextBytes: 1120,
          retentionDays: 365,
          introducedAt: "2026-01-01T00:00:00.000Z",
        },
        {
          id: "X25519",
          purpose: "kem",
          securityTier: "classical",
          status: "legacy_read_only",
          standardsRef: "RFC 7748",
          domainSeparationTag: "vinci:kem:x25519:v1",
          keyBits: 256,
          maxCiphertextBytes: 32,
          retentionDays: 730,
          introducedAt: "2025-01-01T00:00:00.000Z",
        },
        {
          id: "ML-DSA-65",
          purpose: "signature",
          securityTier: "pq",
          status: "active",
          standardsRef: "NIST FIPS 204",
          domainSeparationTag: "vinci:sig:mldsa65:v1",
          keyBits: 192,
          maxSignatureOrTagBytes: 3309,
          retentionDays: 730,
          introducedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    };
    const signed = (policy) => ({
      policy,
      signature: { algorithmId: "ML-DSA-87", keyId: "synthetic-issuer-key-1", value: "c3ludGhldGlj" },
    });
    // Says yes to everything: what is probed here is the handling around the
    // signature check. Real signatures are exercised in crypto-agility.test.ts.
    const acceptOptions = {
      nowIso,
      trustedIssuers: [{ keyId: "synthetic-issuer-key-1", algorithmId: "ML-DSA-87" }],
      lastAccepted: "first-use",
      verifySignature: () => true,
    };
    // A changed policy gets its own policyId: one process holds one history per
    // id, and a second policy at the same version would be refused as a conflict.
    // A refusal here must not pass as a control, so it is an error.
    let variants = 0;
    const accept = (changes) => {
      if (contractsModule === undefined) return undefined;
      const policyId = changes ? `synthetic-variant-${++variants}` : syntheticPolicy.policyId;
      const result = contractsModule.acceptCryptoPolicy(
        signed({ ...syntheticPolicy, ...changes, policyId }),
        acceptOptions,
      );
      if (!result.ok) throw new Error(`control policy not accepted: ${JSON.stringify(result.issues)}`);
      return result.value;
    };
    const policy = accept();
    const validEnvelope = {
      schemaVersion: 1,
      envelopeId: "env-1",
      purpose: "kem",
      algorithmId: "X25519-ML-KEM-768",
      keyId: "key-1",
      policyId: "synthetic-baseline-policy-v1",
      policyVersion: 1,
      domainSeparation: "vinci:kem:x25519-mlkem768:v1",
      createdAt: "2026-12-05T11:00:00.000Z",
      encodingFormat: "synthetic-v1",
      payloadBytesLength: 1088,
    };
    const legacyEnvelope = {
      ...validEnvelope,
      envelopeId: "env-legacy-1",
      algorithmId: "X25519",
      domainSeparation: "vinci:kem:x25519:v1",
      payloadBytesLength: 32,
    };
    return [
      {
        pkg: "@getsimpledirect/vinci-contracts",
        export: "acceptCryptoPolicy",
        label: "acceptCryptoPolicy(hostile signed policy, options).ok",
        call: (fn, hostile) => fn(hostile, acceptOptions).ok,
        control: (fn) =>
          fn(signed(syntheticPolicy), acceptOptions).ok === true
          && fn(signed({ ...syntheticPolicy, issuerKeyId: "another" }), acceptOptions).ok === false,
      },
      {
        pkg: "@getsimpledirect/vinci-contracts",
        export: "acceptCryptoPolicy",
        label: "acceptCryptoPolicy(signed policy, hostile options).ok",
        call: (fn, hostile) => fn(signed(syntheticPolicy), hostile).ok,
        control: (fn) =>
          fn(signed(syntheticPolicy), acceptOptions).ok === true
          && fn(signed(syntheticPolicy), { ...acceptOptions, trustedIssuers: [] }).ok === false,
      },
      {
        pkg: "@getsimpledirect/vinci-contracts",
        export: "acceptCryptoPolicy",
        label: "acceptCryptoPolicy(signed policy, hostile lastAccepted).ok",
        call: (fn, hostile) => fn(signed(syntheticPolicy), { ...acceptOptions, lastAccepted: hostile }).ok,
        control: (fn) =>
          fn(signed(syntheticPolicy), acceptOptions).ok === true
          && fn(signed(syntheticPolicy), {
            ...acceptOptions,
            lastAccepted: { policyId: syntheticPolicy.policyId, policyVersion: 2, canonicalPolicy: "{}" },
          }).ok === false,
      },
      {
        pkg: "@getsimpledirect/vinci-contracts",
        export: "acceptCryptoPolicy",
        label: "acceptCryptoPolicy(signed policy, hostile verifier answer).ok",
        call: (fn, hostile) =>
          fn(signed(syntheticPolicy), { ...acceptOptions, verifySignature: () => hostile }).ok,
        control: (fn) =>
          fn(signed(syntheticPolicy), acceptOptions).ok === true
          && fn(signed(syntheticPolicy), { ...acceptOptions, verifySignature: () => 1 }).ok === false,
      },
      {
        pkg: "@getsimpledirect/vinci-contracts",
        export: "canReadEnvelope",
        label: "canReadEnvelope(hostile envelope, policy, nowIso)",
        call: (fn, hostile) => fn(hostile, policy, nowIso),
        control: (fn) =>
          fn(validEnvelope, policy, nowIso) === true
          && fn(legacyEnvelope, policy, nowIso) === true
          && fn({ ...validEnvelope, algorithmId: "X25519" }, policy, nowIso) === false,
      },
      {
        pkg: "@getsimpledirect/vinci-contracts",
        export: "canReadEnvelope",
        label: "canReadEnvelope(envelope, hostile policy, nowIso)",
        call: (fn, hostile) => fn(validEnvelope, hostile, nowIso),
        control: (fn) => {
          const strict = accept({ allowLegacyReads: false });
          const { policyId } = strict;
          return fn(validEnvelope, policy, nowIso) === true
            && fn({ ...validEnvelope, policyId }, strict, nowIso) === true
            && fn({ ...legacyEnvelope, policyId }, strict, nowIso) === false;
        },
      },
      {
        pkg: "@getsimpledirect/vinci-contracts",
        export: "canReadEnvelope",
        label: "canReadEnvelope(envelope, policy, hostile nowIso)",
        call: (fn, hostile) => fn(validEnvelope, policy, hostile),
        control: (fn) =>
          fn(validEnvelope, policy, nowIso) === true
          && fn(validEnvelope, policy, "2027-01-01T00:00:00.000Z") === false,
      },
      {
        pkg: "@getsimpledirect/vinci-contracts",
        export: "selectWriteAlgorithm",
        label: "selectWriteAlgorithm(hostile policy, 'kem', nowIso).ok",
        call: (fn, hostile) => fn(hostile, "kem", nowIso).ok,
        control: (fn) =>
          fn(policy, "kem", nowIso).ok === true
          && fn(accept({ writeEnabledPurposes: [] }), "kem", nowIso).ok === false,
      },
      {
        pkg: "@getsimpledirect/vinci-contracts",
        export: "selectWriteAlgorithm",
        label: "selectWriteAlgorithm(policy, hostile purpose, nowIso).ok",
        call: (fn, hostile) => fn(policy, hostile, nowIso).ok,
        control: (fn) =>
          fn(policy, "kem", nowIso).ok === true
          && fn(policy, "aead", nowIso).ok === false,
      },
      {
        pkg: "@getsimpledirect/vinci-contracts",
        export: "selectWriteAlgorithm",
        label: "selectWriteAlgorithm(policy, 'kem', hostile nowIso).ok",
        call: (fn, hostile) => fn(policy, "kem", hostile).ok,
        control: (fn) =>
          fn(policy, "kem", nowIso).ok === true
          && fn(policy, "kem", "2027-01-01T00:00:00.000Z").ok === false,
      },
      {
        pkg: "@getsimpledirect/vinci-contracts",
        export: "negotiateAlgorithm",
        label: "negotiateAlgorithm(hostile offeredIds, policy, 'kem', nowIso).ok",
        call: (fn, hostile) => fn(hostile, policy, "kem", nowIso).ok,
        control: (fn) =>
          fn(["X25519-ML-KEM-768", "X25519"], policy, "kem", nowIso).ok === true
          && fn(["X25519"], policy, "kem", nowIso).ok === false,
      },
      {
        pkg: "@getsimpledirect/vinci-contracts",
        export: "negotiateAlgorithm",
        label: "negotiateAlgorithm(offeredIds, hostile policy, 'kem', nowIso).ok",
        call: (fn, hostile) => fn(["X25519-ML-KEM-768"], hostile, "kem", nowIso).ok,
        control: (fn) =>
          fn(["X25519-ML-KEM-768"], policy, "kem", nowIso).ok === true
          && fn(["X25519-ML-KEM-768"], accept({ minimumSecurityTier: "pq" }), "kem", nowIso).ok === false,
      },
      {
        pkg: "@getsimpledirect/vinci-contracts",
        export: "negotiateAlgorithm",
        label: "negotiateAlgorithm(offeredIds, policy, hostile purpose, nowIso).ok",
        call: (fn, hostile) => fn(["X25519-ML-KEM-768"], policy, hostile, nowIso).ok,
        control: (fn) =>
          fn(["X25519-ML-KEM-768"], policy, "kem", nowIso).ok === true
          && fn(["X25519-ML-KEM-768"], policy, "signature", nowIso).ok === false,
      },
      {
        pkg: "@getsimpledirect/vinci-contracts",
        export: "negotiateAlgorithm",
        label: "negotiateAlgorithm(offeredIds, policy, 'kem', hostile nowIso).ok",
        call: (fn, hostile) => fn(["X25519-ML-KEM-768"], policy, "kem", hostile).ok,
        control: (fn) =>
          fn(["X25519-ML-KEM-768"], policy, "kem", nowIso).ok === true
          && fn(["X25519-ML-KEM-768"], policy, "kem", "2027-01-01T00:00:00.000Z").ok === false,
      },
    ];
  })(),
];

/**
 * Names that MUST appear in AUTHORITY_GUARDS above.
 *
 * Without this, the registry is a list nobody checks: deleting both mayIssue
 * entries dropped coverage from 105 probes to 63 and the gate still exited 0,
 * green. Silent coverage loss is the same failure as a vacuous test — the
 * check reports success for work it did not do.
 *
 * These are LABELS, not pkg.export names, and that distinction is the whole
 * point. Keying by function name meant a function probed in two argument
 * positions only needed ONE of them to survive: deleting a single mayIssue
 * entry dropped probes from 315 to 294 and exited 0, because the remaining
 * entry still satisfied "remote-protocol.mayIssue". Every probe is now named
 * individually, so losing an argument position is as visible as losing a
 * function.
 *
 * A reviewer also corrected a claim that used to sit here: deleting a UNIQUE
 * entry was already caught, by the export-triage sweep rather than by this
 * list. Only the duplicated-position case slipped. The premise was wrong even
 * though the conclusion held.
 */
const REQUIRED_GUARDS = [
  "bindVeroOccurrenceV1(hostile occurrence)",
  "bindVeroOccurrenceV1(hostile assistant)",
  "bindVeroOccurrenceV1(hostile responsibility)",
  "bindVeroOccurrenceV1(hostile workOrder)",
  "bindVeroOccurrenceV1(hostile hostAnchor)",
  "RunReplay(hostile declaration)",
  "RunReplay(declaration with hostile agent)",
  "RunReplay.append(hostile event)",
  "RunReplay.append(event with hostile type)",
  "RunReplay.append(event with hostile payload)",
  "replayRun(hostile declaration, events)",
  "replayRun(declaration, hostile event)",
  "isCredentialActiveAt(credential, at)",
  "admitResearchRequest(draft).outcome === ADMITTED",
  "resolveIdempotency(hostile prior, request).outcome === SAME_REQUEST",
  "resolveIdempotency(prior, hostile request).outcome === SAME_REQUEST",
  "resolveCitations(hostile citations, delivered).outcome === RESOLVED",
  "resolveCitations(citations, hostile delivered).outcome === RESOLVED",
  "resolveContextBinding(hostile binding, manifest, runRef).outcome === BOUND",
  "resolveContextBinding(binding, hostile manifest, runRef).outcome === BOUND",
  "resolveContextBinding(binding, manifest, hostile runRef).outcome === BOUND",
  "isSupportedSchemaVersion(version)",
  "statusForReviewerOutcome(outcome) === SUPPORTED",
  "mapProposalToJobShape(hostile proposal, allowlist).outcome === MAPPED",
  "mapProposalToJobShape(proposal, hostile allowlist).outcome === MAPPED",
  "resolveOutcomeCredits(hostile outcomes, authorizedWork).outcome === CREDITED",
  "resolveOutcomeCredits(outcomes, hostile authorizedWork).outcome === CREDITED",
  "resolveReportBundle(bundle) binds a claim",
  "evidenceIsMissing(boundClaim) === false",
  "evidenceIsMissing({ claim: hostile }) === false",
  "evidenceIsMissing({ claim: { sourceSpans: hostile } }) === false",
  "evidenceIsMissing({ assessment: hostile }) manufactures evidence",
  "evidenceIsMissing({ unresolvedSourceIds: hostile }) === false",
  "isKeyUsableAt(entry with hostile status, now, role)",
  "isKeyUsableAt(entry with hostile role, now, role)",
  "isKeyUsableAt(entry, now, hostile role)",
  "isSnapshotNewer(candidate, currentVersion)",
  "isSnapshotNewer(2, currentVersion)",
  "frameMatchesBinding(frame, binding)",
  "frameMatchesBinding(validFrame, binding)",
  "mayIssue(role, 'pause')",
  "mayIssue('owner', command)",
  "assertedRoleMatchesGrant(assertedRole, 'owner')",
  "assertedRoleMatchesGrant('owner', grantedRole)",
  "validateAuthorityCommandEnvelope(envelope).ok",
  "bindingRefMatches(ref, binding)",
  "bindingRefMatches(validRef, binding)",
  "isGrantStrictlyNarrower(a, b)",
  "isDecisionEffective(decision)",
  "canAdvanceDelivery(a, b)",
  "isEffectiveDeliveryState(state)",
  "isOrganizationWorkspace(value)",
  "terminalStateOfVerification(value)",
  "deriveLegacyTerminal(triple)",
  "isOutcomeTriple(value)",
  "canTransition(dimension, 'PENDING', 'LEASED')",
  "canTransition('execution', from, 'LEASED')",
  "canTransition('execution', 'PENDING', to)",
  "plainActor(actor)",
  "actorFieldsAreConsistent(actor)",
  "countsAgainstSubmittedWork(outcome)",
  "isProvenanceConsistent(provenance, actor)",
  "isProvenanceConsistent('worker_provided', actor)",
  "mayInterrupt(budget, spend)",
  "mayInterrupt(budget, hostileSpend)",
  "mayRequireDecision(budget, spend)",
  "mayRequireDecision(budget, hostileSpend)",
  "statusIsSupportedBy('VERIFIED_PASS', results)",
  "statusIsSupportedBy(status, [supported])",
  "assertControlWriter(hostile policy, organizationId, actor)",
  "assertControlWriter(policy, hostile organizationId, actor)",
  "assertControlWriter(policy, organizationId, hostile actor)",
  "evaluateControls(hostile input)",
  "evaluateControls({ policy: hostile })",
  "evaluateControls({ request: hostile })",
  "evaluateControls({ evidence: hostile })",
  "evaluateControls(hostile scope.evidenceIds)",
  "evaluateControls({ approvals: hostile })",
  "evaluateControls({ asOf: hostile })",
  "assertControlAssessmentIntegrity(hostile record)",
  "assertControlTransitionApplyRequest(hostile value)",
  "assertControlReassessmentReceipt(hostile record)",
  "matchEndpointToRole(hostile role, endpoint, now)",
  "matchEndpointToRole(role, hostile endpoint, now)",
  "attestedHarnessCapabilities(hostile attestation, now)",
  "attestedHarnessCapabilities(attestation, hostile now)",
  "acceptCryptoPolicy(hostile signed policy, options).ok",
  "acceptCryptoPolicy(signed policy, hostile options).ok",
  "acceptCryptoPolicy(signed policy, hostile lastAccepted).ok",
  "acceptCryptoPolicy(signed policy, hostile verifier answer).ok",
  "canReadEnvelope(hostile envelope, policy, nowIso)",
  "canReadEnvelope(envelope, hostile policy, nowIso)",
  "canReadEnvelope(envelope, policy, hostile nowIso)",
  "selectWriteAlgorithm(hostile policy, 'kem', nowIso).ok",
  "selectWriteAlgorithm(policy, hostile purpose, nowIso).ok",
  "selectWriteAlgorithm(policy, 'kem', hostile nowIso).ok",
  "negotiateAlgorithm(hostile offeredIds, policy, 'kem', nowIso).ok",
  "negotiateAlgorithm(offeredIds, hostile policy, 'kem', nowIso).ok",
  "negotiateAlgorithm(offeredIds, policy, hostile purpose, nowIso).ok",
  "negotiateAlgorithm(offeredIds, policy, 'kem', hostile nowIso).ok",
];


/**
 * Exported functions deliberately NOT probed as authority guards, each with a
 * reason. The point is that adding an export forces a decision: a new export
 * that is neither a validator, nor a registered guard, nor listed here fails
 * the gate rather than silently going unexamined.
 */
const NOT_AUTHORITY_GUARDS = {
  "@getsimpledirect/vinci-model-classes.endpointById": "pure lookup: finds an entry by id in a frozen array and returns it or undefined. It grants nothing — the record it returns is itself subject to matchEndpointToRole, which IS probed, so a hostile id can at most retrieve a declaration that must still pass the guard",
  "@getsimpledirect/vinci-device-auth.decodeCanonicalBase64Url": "pure encoding predicate: returns the decoded bytes of canonical unpadded base64url or undefined; grants nothing",
  "@getsimpledirect/vinci-approvals.applyApprovalDecision": "state transition over an already-validated decision",
  "@getsimpledirect/vinci-approvals.createApprovalDecision": "constructor; its output is validated",
  "@getsimpledirect/vinci-approvals.collectActorUnknownFields": "helper used inside a validator, after the snapshot",
  "@getsimpledirect/vinci-approvals.notificationSafeProjection": "projection, not a predicate; has its own redaction suite",
  "@getsimpledirect/vinci-approvals.assertSchemaMetaComplete": "build-time assertion, not runtime input",
  "@getsimpledirect/vinci-contracts.assertSchemaMetaComplete": "build-time assertion, not runtime input",
  "@getsimpledirect/vinci-contracts.isCanonicalTimestamp": "pure string/regex predicate",
  "@getsimpledirect/vinci-contracts.isDigest": "pure string/regex predicate",
  "@getsimpledirect/vinci-contracts.isEnumToken": "pure string/regex predicate",
  "@getsimpledirect/vinci-contracts.isIdentifier": "pure string/regex predicate",
  "@getsimpledirect/vinci-contracts.isNonBlankText": "pure string predicate",
  "@getsimpledirect/vinci-contracts.isSessionRole": "enum membership",
  "@getsimpledirect/vinci-contracts.isCryptoPurpose": "enum membership",
  "@getsimpledirect/vinci-contracts.cryptoPolicySigningPayload": "canonical byte encoder; acceptCryptoPolicy, which is probed, makes the decision",
  "@getsimpledirect/vinci-contracts.cryptoPolicyRecord": "encoder over an already-accepted policy; the record it returns only ever narrows what is accepted next",
  "@getsimpledirect/vinci-contracts.isAlgorithmStatus": "enum membership",
  "@getsimpledirect/vinci-contracts.isSecurityTier": "enum membership",
  "@getsimpledirect/vinci-contracts.isEnvelopeEncodingFormat": "enum membership",
  // Total function: returns a string for every input and never throws.
  // Its own no-throw property is pinned by unit tests, including the
  // null-prototype case that made String() throw in the first place.
  "@getsimpledirect/vinci-contracts.safeLabel": "total value-to-label function, never a decision",
  "@getsimpledirect/vinci-contracts.ownData": "single own-data property read; never a decision",
  // Checked id constructors. Each validates with isIdentifier and returns a
  // branded string or null. They answer "is this a well-formed identifier",
  // never "may this happen", and their refusal path is pinned by unit tests.
  "@getsimpledirect/vinci-contracts.toOrganizationId": "checked id constructor; returns a branded string or null",
  "@getsimpledirect/vinci-contracts.toWorkspaceId": "checked id constructor; returns a branded string or null",
  "@getsimpledirect/vinci-contracts.toRunId": "checked id constructor; returns a branded string or null",
  "@getsimpledirect/vinci-contracts.toWorkerId": "checked id constructor; returns a branded string or null",
  "@getsimpledirect/vinci-contracts.toAgentId": "checked id constructor; returns a branded string or null",
  "@getsimpledirect/vinci-contracts.toDeviceId": "checked id constructor; returns a branded string or null",
  "@getsimpledirect/vinci-contracts.toUserId": "checked id constructor; returns a branded string or null",
  "@getsimpledirect/vinci-contracts.toApprovalId": "checked id constructor; returns a branded string or null",
  "@getsimpledirect/vinci-contracts.toArtifactId": "checked id constructor; returns a branded string or null",
  "@getsimpledirect/vinci-contracts.toEvidenceId": "checked id constructor; returns a branded string or null",
  "@getsimpledirect/vinci-contracts.toReceiptId": "checked id constructor; returns a branded string or null",
  "@getsimpledirect/vinci-contracts.toPolicyId": "checked id constructor; returns a branded string or null",
  // Arithmetic over an already-validated budget and spend. It answers "how
  // much is left", not "may this happen" — the guards above answer that, and
  // they validate before calling it.
  "@getsimpledirect/vinci-work-orders.attentionRemaining": "computes remaining counts; not a permission",
  "@getsimpledirect/vinci-work-orders.amendWorkOrder": "constructor over validated inputs; its output is validated",
  "@getsimpledirect/vinci-work-orders.classifyMateriality": "total classification over typed contract changes",
  "@getsimpledirect/vinci-work-orders.verificationIsStaleAfter": "projection from a validated amendment, not an authority decision",
  "@getsimpledirect/vinci-work-orders.veroResponsibilityDigestV1": "encoder over a record it validates first; throws on an invalid one; never authenticates its fields or grants authority",
  "@getsimpledirect/vinci-work-orders.workOrderDigest": "encoder over a record it validates first; throws on an invalid one",
  "@getsimpledirect/vinci-work-orders.executionSpecDigest": "encoder over a record it validates first; throws on an invalid one",
  "@getsimpledirect/vinci-work-orders.isPlainBranchName": "pure string/regex predicate",
  "@getsimpledirect/vinci-work-orders.parsePathRoot": "returns a typed parse result, not a boolean; pure string grammar, refuses every non-string as empty",
  "@getsimpledirect/vinci-work-orders.parsePathGrant": "returns a typed parse result or null, not a boolean; pure string grammar over parsePathRoot",
  "@getsimpledirect/vinci-work-orders.describePathRootRefusal": "total function from a refusal reason to its message",
  "@getsimpledirect/vinci-work-orders.sha256Hex": "pure hash of a string",
  "@getsimpledirect/vinci-work-orders.checkExecutionSpecWithinOrder": "returns a ValidationResult, not a boolean; validates both inputs through the probed validators before comparing grants",
  "@getsimpledirect/vinci-work-orders.bindExecutionSpec": "returns a ValidationResult, not a boolean; both inputs go through the probed validators (validateExecutionSpec, validateWorkOrder) before any comparison",
  "@getsimpledirect/vinci-contracts.isStrictlyAfter": "pure string predicate over two canonical timestamps",
  // Takes an ALREADY-SNAPSHOTTED PlainRecord and is a thin Object.hasOwn.
  // Returning true for an accessor is correct — the key is own-present — so
  // registering it as an authority guard was a classification error on my
  // part, not a defect in it.
  "@getsimpledirect/vinci-contracts.hasField": "own-key accessor over an inert snapshot, used inside validators",
  // Constructors/among-ours enum predicates: membership tests against OUR
  // frozen arrays via includes, which coerces nothing and invokes nothing.
  "@getsimpledirect/vinci-device-auth.isClientType": "enum membership",
  "@getsimpledirect/vinci-device-auth.isDeviceScope": "enum membership",
  "@getsimpledirect/vinci-device-auth.isEnforcedRole": "enum membership",
  "@getsimpledirect/vinci-device-auth.isPairingState": "enum membership",
  "@getsimpledirect/vinci-device-auth.isRole": "enum membership",
  "@getsimpledirect/vinci-device-auth.isScope": "enum membership",
  "@getsimpledirect/vinci-device-auth.isShippingClientType": "enum membership",
  "@getsimpledirect/vinci-evidence.isFailureOwner": "enum membership",
  "@getsimpledirect/vinci-remote-protocol.isSessionRole": "enum membership",
  "@getsimpledirect/vinci-remote-protocol.isReversibleBraking": "enum membership",
  "@getsimpledirect/vinci-remote-protocol.isTerminal": "enum membership",
  "@getsimpledirect/vinci-remote-protocol.authorityCommandSigningPayload": "canonical byte encoder over an already-validated envelope; performs no authority decision",
  "@getsimpledirect/vinci-remote-protocol.githubActionAttributionSigningPayload": "canonical byte encoder over an already-validated envelope; performs no authority decision",
  "@getsimpledirect/vinci-remote-protocol.githubActionAttributionDigest": "digest encoder over an already-validated envelope",
  "@getsimpledirect/vinci-remote-protocol.githubActionAttributionPointer": "compact pointer encoder over an already-validated envelope",
  "@getsimpledirect/vinci-remote-protocol.parseReviewPublicationAttributionJson": "strict JSON ingress returning a ValidationResult; duplicate, encoding and hostile-key refusals are pinned by its cross-language suite",
  "@getsimpledirect/vinci-remote-protocol.reviewPublicationAttributionSigningPayload": "canonical byte encoder over an already-validated attribution; performs no authority decision",
  "@getsimpledirect/vinci-remote-protocol.reviewPublicationAttributionDigest": "digest encoder over an already-validated attribution",
  "@getsimpledirect/vinci-remote-protocol.verifyReviewPublicationAttributionSignature": "raw cryptographic check only; key role/status and server binding remain mandatory external authority decisions",
  "@getsimpledirect/vinci-remote-protocol.formatReviewPublicationReference": "strict compact-reference formatter returning a ValidationResult; it grants nothing",
  "@getsimpledirect/vinci-run-events.isRunEventType": "enum membership",
  "@getsimpledirect/vinci-run-events.isCanonicalTimestamp": "pure string/regex predicate",
  "@getsimpledirect/vinci-contracts.isActorKind": "enum membership",
  "@getsimpledirect/vinci-contracts.isRunState": "enum membership",
  "@getsimpledirect/vinci-contracts.isTerminal": "enum membership",
  "@getsimpledirect/vinci-contracts.isTerminalState": "enum membership",
  "@getsimpledirect/vinci-contracts.isVerdictStatus": "enum membership",
  "@getsimpledirect/vinci-contracts.isExecutionState": "enum membership",
  "@getsimpledirect/vinci-contracts.isAssuranceState": "enum membership",
  "@getsimpledirect/vinci-contracts.isPromotionState": "enum membership",
  "@getsimpledirect/vinci-contracts.isEvidenceState": "enum membership",
  "@getsimpledirect/vinci-contracts.isWorkerTerminalState": "enum membership",
  "@getsimpledirect/vinci-contracts.isStateDimension": "enum membership",
  "@getsimpledirect/vinci-contracts.legalTransitionsFrom": "enumeration helper: returns a (possibly empty) list of successor states, never a decision; canTransition is the probed guard over the same table",
  "@getsimpledirect/vinci-contracts.isConsequentialActionClass": "enum membership",
  "@getsimpledirect/vinci-policy.isAutonomyRung": "enum membership",
  "@getsimpledirect/vinci-policy.compareAutonomyRungs": "ordinal comparison over typed enum members; not a permission",
  "@getsimpledirect/vinci-contracts.terminalStateOf": "total map lookup, returns undefined for unknown",
  "@getsimpledirect/vinci-contracts.toPlainRecord": "IS the snapshot boundary; has its own suite",
  "@getsimpledirect/vinci-contracts.canonicalize": "encoder, not a guard; golden vectors pin its bytes",
  "@getsimpledirect/vinci-receipts.canonicalize": "re-export of contracts.canonicalize",
  "@getsimpledirect/vinci-run-events.canonicalize": "re-export of contracts.canonicalize",
  "@getsimpledirect/vinci-contracts.ok": "result constructor",
  "@getsimpledirect/vinci-contracts.fail": "result constructor",
  "@getsimpledirect/vinci-policy.ok": "result constructor",
  "@getsimpledirect/vinci-policy.fail": "result constructor",
  "@getsimpledirect/vinci-policy.assertSchemaMetaComplete": "build-time assertion, not runtime input",
  "@getsimpledirect/vinci-policy.evaluatePolicyDecision": "structured policy evaluator; fail-closed hostile inputs are pinned by its unit suite",
  "@getsimpledirect/vinci-run-events.payloadSpecIsComplete": "build-time assertion over OUR spec",
  // NULLARY. Both take no arguments, so there is no hostile input to probe:
  // they read RUN_EVENT_TYPES and PAYLOAD_FIELDS — this package's own frozen
  // declarations — and return a projection of them. Nothing a caller supplies
  // reaches either one, and neither decides anything.
  "@getsimpledirect/vinci-run-events.vocabularyVector": "nullary projection of OUR frozen vocabulary; no caller input reaches it",
  "@getsimpledirect/vinci-run-events.emitVocabularyVector": "nullary encoder of vocabularyVector's output; the committed vector's bytes are pinned by vocabulary-vector.test.ts",
  "@getsimpledirect/vinci-evidence.blamesSubmittedWork": "enum membership over FAILURE_OWNERS",
  "@getsimpledirect/vinci-evidence.verdictAssessmentFor": "constructor; its output is validated",
  "@getsimpledirect/vinci-evidence.ControlAssessmentError": "error class constructor; carries refusal code and HTTP status, grants nothing",
  "@getsimpledirect/vinci-evidence.controlCanonical": "JSON canonicalizer over control records; encoder, not a decision",
  "@getsimpledirect/vinci-evidence.controlDigest": "SHA-256 hex digest over controlCanonical; identity helper, grants nothing",
  "@getsimpledirect/vinci-evidence.controlBindingDigest": "SHA-256 binding digest over a control exemption tuple; identity helper, grants nothing",
  "@getsimpledirect/vinci-receipts.receiptDigest": "encoder over an already-validated record",
  "@getsimpledirect/vinci-receipts.attentionPerVerifiedOutcome": "pure aggregation over already-validated receipts; not a permission",
  "@getsimpledirect/vinci-run-events.eventDigest": "encoder over an already-validated record",
  "@getsimpledirect/vinci-receipts.verificationAgainst": "requires current state; covered by receipts suite",
  "@getsimpledirect/vinci-run-events.verifyAppend": "covered by the run-events suite",
  "@getsimpledirect/vinci-device-auth.parseKeyHash": "parser returning a ValidationResult",
  "@getsimpledirect/vinci-device-auth.credentialIdentityDigest": "digest encoder over an already-validated credential",
  "@getsimpledirect/vinci-device-auth.relayAccessTokenSigningPayload": "canonical encoder over an already-validated token",
  "@getsimpledirect/vinci-device-auth.revocationSnapshotSigningPayload": "canonical encoder over an already-validated snapshot",
  "@getsimpledirect/vinci-device-auth.revoke": "state transition over an already-validated record",
  "@getsimpledirect/vinci-session-stream.nextSeqIsValid": "predicate over safe integers; answers whether next is the unused sequence after prev",
  "@getsimpledirect/vinci-worker-capabilities.isTrustLevel": "enum membership",
  "@getsimpledirect/vinci-worker-capabilities.compareTrustLevels": "comparison over members of the ordered trust vocabulary",
  "@getsimpledirect/vinci-worker-capabilities.derivedTrustLevel": "derivation over an already-validated capability matrix",
  "@getsimpledirect/vinci-worker-capabilities.permittedRemoteCommands": "UI projection over an already-validated capability matrix",
  "@getsimpledirect/vinci-worker-capabilities.trustLevelLabel": "total label lookup over the trust vocabulary",
  "@getsimpledirect/vinci-model-classes.endpointById": "pure lookup by id over a frozen array; returns a record or undefined; grants nothing",
  "@getsimpledirect/vinci-model-classes.roleById": "pure lookup by id over a frozen array; returns a record or undefined; grants nothing",
  // vinci-run. The six digest functions and their two helpers are IDENTITY, not
  // authority: each validates first and THROWS on an invalid record rather than
  // returning a digest, so hostile input cannot obtain a stable identity for
  // something that is not a contract object. attestedHarnessCapabilities IS an
  // authority function and is probed in AUTHORITY_GUARDS above, in both
  // argument positions.
  "@getsimpledirect/vinci-run.agentDigest": "identity, not authority: validates and throws rather than digesting an invalid agent; returns a hex string that grants nothing",
  "@getsimpledirect/vinci-run.environmentDigest": "identity, not authority: validates and throws rather than digesting an invalid environment",
  "@getsimpledirect/vinci-run.runDigest": "identity, not authority: validates and throws rather than digesting an invalid run",
  "@getsimpledirect/vinci-run.contextManifestDigest": "identity, not authority: validates and throws rather than digesting an invalid context manifest",
  "@getsimpledirect/vinci-run.harnessAttestationDigest": "identity, not authority: validates and throws rather than digesting an invalid attestation. What the attestation ESTABLISHES is decided by attestedHarnessCapabilities, which is probed",
  "@getsimpledirect/vinci-run.humanCorrectionDigest": "identity, not authority: validates and throws rather than digesting an invalid correction",
  "@getsimpledirect/vinci-run.digestValidated": "takes an already-computed ValidationResult and throws unless it is ok; it is the shared body of the six digest functions above, not a decision of its own",
  "@getsimpledirect/vinci-run.sha256Hex": "pure hash of a string; no input shape can make it answer a question",
  "@getsimpledirect/vinci-run.projectRunState": "projection over an already-validated event log: it reports a state and any anomalies, and grants nothing. Its refusal behaviour (TERMINAL is absorbing; a later event is reported, not folded away) is covered by src/run.test.ts",
  "@getsimpledirect/vinci-run.terminalEvidenceMissing": "projection over an already-validated event log: it reports which announced artifacts were never persisted. It withholds nothing and permits nothing",
  // vinci-oracle-records. The four digest functions and their two helpers are
  // IDENTITY, not authority, on the same terms as vinci-run's: each validates
  // first and THROWS rather than digesting an invalid record. The four
  // DECISIONS this package makes -- admission, idempotency, citation
  // resolution and manifest binding -- are probed in AUTHORITY_GUARDS above,
  // in every argument position, each with a positive control.
  "@getsimpledirect/vinci-oracle-records.attestedEnvelopeDigest": "identity, not authority: validates and throws rather than digesting an invalid envelope",
  "@getsimpledirect/vinci-oracle-records.researchRequestDigest": "identity, not authority: validates and throws rather than digesting an invalid request. What an admitted request MEANS is decided by admitResearchRequest, which is probed",
  "@getsimpledirect/vinci-oracle-records.oracleContextBindingDigest": "identity, not authority: validates and throws rather than digesting an invalid context binding",
  "@getsimpledirect/vinci-oracle-records.sourceRecordDigest": "identity, not authority: validates and throws rather than digesting an invalid source record",
  "@getsimpledirect/vinci-oracle-records.sourceCitationDigest": "identity, not authority: validates and throws rather than digesting an invalid citation. Whether that citation RESOLVES is decided by resolveCitations, which is probed",
  "@getsimpledirect/vinci-oracle-records.digestValidated": "takes an already-computed ValidationResult and throws unless it is ok; the shared body of the digest functions above, not a decision of its own",
  "@getsimpledirect/vinci-oracle-records.sha256Hex": "pure hash of a string; no input shape can make it answer a question",
  "@getsimpledirect/vinci-oracle-records.deliveredHandle": "projection over an already-validated source record: it copies the four identity fields a citation may refer to and grants nothing. Whether a handle resolves is resolveCitations' decision",
  "@getsimpledirect/vinci-oracle-records.parseOracleRecordJson": "strict JSON ingress returning a ValidationResult; it decides only whether a document is unambiguous, and every record it produces still goes through a probed validator",
  "@getsimpledirect/vinci-oracle-records.checkSchemaVersion": "appends an issue to a caller-supplied array and returns nothing; it cannot answer yes. The question it asks is exported as isSupportedSchemaVersion, which IS probed",
  "@getsimpledirect/vinci-oracle-records.claimRecordDigest": "identity, not authority: validates and throws rather than digesting an invalid claim",
  "@getsimpledirect/vinci-oracle-records.claimAssessmentDigest": "identity, not authority: validates and throws rather than digesting an invalid assessment. WHICH status an assessment earns is decided by statusForReviewerOutcome, which is probed",
  "@getsimpledirect/vinci-oracle-records.researchReportDigest": "identity, not authority: validates and throws rather than digesting an invalid report",
  "@getsimpledirect/vinci-oracle-records.decisionProposalDigest": "identity, not authority: validates and throws rather than digesting an invalid proposal. Whether a proposal may be carried into a job shape is decided by mapProposalToJobShape, which is probed in both argument positions",
  "@getsimpledirect/vinci-oracle-records.outcomeRecordDigest": "identity, not authority: validates and throws rather than digesting an invalid outcome. Whether an outcome takes an accepted-work credit is decided by resolveOutcomeCredits, which is probed",
  // The FIRST version of this waiver said REP-01 "is asserted in
  // src/render-markdown.test.ts", and that sentence was load-bearing and wrong:
  // the only hostile-prose test there mutated a field that WAS sanitized, so it
  // exercised the path that worked while three unsanitized interpolations
  // shipped. A waiver may not rest on a test's existence. This one rests on a
  // property of the CODE that a probe here could not check anyway: the document
  // is `Rendered[]`, a branded type, and `safe()` is the only way a
  // caller-supplied value becomes one, so an unguarded interpolation does not
  // compile. src/render-markdown.test.ts now also sweeps every string field of
  // a whole render input and requires the line count to be unchanged.
  // REVISED TWICE. The first version rested on a test's existence and the test
  // was exercising the wrong path. The second rested on the injection
  // chokepoint -- true, and it did not cover the defect found next: an unearned
  // SUPPORTED rendered because this function DECIDED THE BINDING itself, which
  // is not an injection question at all. It no longer decides anything: the
  // binding moved to resolveReportBundle, which IS registered as an authority
  // guard above and probed in the argument position that matters. What is left
  // here is formatting, and the two properties below are about formatting.
  "@getsimpledirect/vinci-oracle-records.renderMarkdownReport": "a formatter over records resolveReportBundle has already validated AND BOUND: it decides nothing, and it cannot print a status for an assessment the resolver did not bind, because the resolver returns one only for a BOUND claim. It cannot be probed as a guard because every answer it gives is a string; the binding decision it used to make is probed as resolveReportBundle, and its formatting properties are a compile-time chokepoint (the document is a branded Rendered[], safe() its only producer) plus a behavioural sweep over every string field in src/render-markdown.test.ts",
  "@getsimpledirect/vinci-oracle-records.outcomeCreditAnchor": "projection over an already-validated outcome: it returns the work ref the record CLAIMS and grants nothing. It is NOT the anchor -- the anchor is the authorizedWork argument resolveOutcomeCredits takes from host state, and this function only says which work order a record is claiming so the resolver can look it up. Whether an outcome takes a credit is resolveOutcomeCredits' decision, which is probed in both argument positions",
  "@getsimpledirect/vinci-oracle-records.runTerminalLabel": "total projection over an already-validated report's run terminal: it names the run-events vocabulary member the record carries and decides nothing",
};

/**
 * Per-entry waivers and yes-detection.
 *
 * Both of these were keyed by `pkg.export`, which is not a unique identity:
 * AUTHORITY_GUARDS holds TWO entries for evidence.isProvenanceConsistent, one
 * feeding hostile input to the PROVENANCE argument and one to the ACTOR
 * argument. An accessor-shaped object is legitimate only in the actor position,
 * yet a name-keyed waiver excused both — so a regression returning true for an
 * object-valued PROVENANCE would have been concealed by a waiver written for a
 * different argument entirely. Identity is now the entry's unique `label`.
 *
 * `isYes` exists because "granted a yes" is not always `=== true`. plainActor
 * returns a snapshot object or null, so the `value === true` check could never
 * fire for it and its nineteen hostile probes were INERT — running, passing,
 * and testing nothing. For that guard a yes is a non-null snapshot.
 */
/**
 * What counts as a guard "granting a yes", uniformly.
 *
 * Anything that is not `false`, `null` or `undefined`. Not a per-guard list,
 * and the difference matters: this WAS a name list, it named plainActor, and it
 * missed terminalStateOfVerification — which returns a TerminalState string, so
 * `value === true` could never fire and all nineteen of its hostile probes were
 * inert. Running, passing, testing nothing.
 *
 * That is the second time this exact defect has appeared. The first fix added
 * one name to a list, which closed the instance and left the class open for
 * whichever guard was registered next. A rule that reads the value rather than
 * the guard's name cannot go stale when someone adds a guard, which is the only
 * property that has actually held anywhere in this repository.
 *
 * Erring toward counting things as a yes is the safe direction: it can only
 * produce a false failure that a human then examines, never a silent pass.
 */
function grantsYes(value) {
  return value !== false && value !== null && value !== undefined;
}

/**
 * label -> hostile shapes that guard may legitimately accept.
 *
 * An accessor is not hostile to a guard that snapshots through toPlainRecord:
 * serialization invokes the getter exactly once and stores the result as data,
 * so there is no second read for it to answer differently, and the validator
 * accepts the same value. The waiver is per-ARGUMENT-POSITION, never per name.
 */
const LEGITIMATE_SHAPES = {
  // A snapshot version is itself a number. The generic numeric probe (7) is
  // legitimate in the candidate position and is newer than the fixed 1.
  "isSnapshotNewer(candidate, currentVersion)": ["a number"],
  "plainActor(actor)": ["an object whose kind is an accessor"],
  "actorFieldsAreConsistent(actor)": ["an object whose kind is an accessor"],
  "isProvenanceConsistent('worker_provided', actor)": ["an object whose kind is an accessor"],
  // Deliberately absent: "isProvenanceConsistent(provenance, actor)", whose
  // hostile input lands in the PROVENANCE argument, where an object is never
  // legitimate.
};

/** Hostile scalars, arrays and prototype tricks a guard must survive. */
function hostileValues() {
  const sneakyEvery = [];
  sneakyEvery.every = () => true;
  sneakyEvery.length = 3;
  return [
    ["inherited name toString", "toString"],
    ["inherited name constructor", "constructor"],
    ["inherited name valueOf", "valueOf"],
    ["inherited name __proto__", "__proto__"],
    ["null", null],
    ["undefined", undefined],
    ["a number", 7],
    ["a symbol", Symbol("owner")],
    ["a null-prototype object", Object.create(null)],
    ["a throwing-get proxy", new Proxy({}, { get() { throw new Error("trap"); } })],
    ["an object with throwing toString", { toString() { throw new Error("ts"); } }],
    // Array containers: the vacuous pass arrived through these.
    ["a sparse array new Array(1)", new Array(1)],
    ["a sparse array new Array(5)", new Array(5)],
    ["an array with its own every()", sneakyEvery],
    ["an array of one inherited-status object", [Object.create({ status: "supported" })]],
    ["an array of one throwing getter", [{ get status() { throw new Error("g"); } }]],
    ["a proxy array with throwing length", new Proxy([], { get(t, k) { if (k === "length") throw new Error("len"); return t[k]; } })],
    ["a proxy array with throwing gOPD", new Proxy([{}], { getOwnPropertyDescriptor() { throw new Error("gopd"); } })],
    ["an array claiming a huge length", Object.assign([], { length: 2 ** 32 - 1 })],
    // No own keys at all; everything on the prototype. This one reversed
    // actorFieldsAreConsistent's answer.
    ["an object whose fields are all inherited", Object.create({ kind: "verifier", verifierId: "v", independent: true })],
    ["an object whose kind is an accessor", { get kind() { return "worker"; }, workerId: "w" }],
  ];
}

let checked = 0;
let validators = 0;
let guardProbes = 0;
let failed = false;

// Exports of the evidence package that carry at least one non-empty spoofs list;
// checked against the package's governance exports after the guard loop.
const spoofedExports = new Set();
const skipped = [];

for (const { dir, name: pkg } of packages) {
  const entry = join(root, "packages", dir, "dist", "index.js");
  if (!existsSync(entry)) {
    skipped.push(pkg);
    continue;
  }
  const mod = await import(pathToFileURL(entry).href);
  for (const [name, value] of Object.entries(mod)) {
    if (typeof value !== "function" || !/^validate/.test(name)) continue;
    validators++;
    for (const [shape, hostile] of hostileInputs()) {
      checked++;
      let outcome;
      try {
        const result = value(hostile);
        outcome =
          result && typeof result === "object" && "ok" in result
            ? result.ok
              ? "ACCEPTED"
              : "rejected"
            : "not-a-ValidationResult";
      } catch (error) {
        outcome = `THREW: ${error instanceof Error ? error.message : String(error)}`;
      }
      if (outcome !== "rejected") {
        console.error(`  ${pkg}.${name} on ${shape}: ${outcome} — expected a fail-closed rejection`);
        failed = true;
      }
    }
  }
}

// --- authority guards -------------------------------------------------------
const GOVERNANCE_PACKAGE = "@getsimpledirect/vinci-evidence";
const GOVERNANCE_EXPORT = /^assertControl|^evaluateControls$/;
for (const guard of AUTHORITY_GUARDS) {
  const dir = packageDirs.get(guard.pkg);
  if (dir === undefined) {
    console.error(`  ${guard.pkg}.${guard.export}: package is not present — the registry is stale`);
    failed = true;
    continue;
  }
  const entry = join(root, "packages", dir, "dist", "index.js");
  if (!existsSync(entry)) continue;
  const mod = await import(pathToFileURL(entry).href);
  if (guard.pkg === "@getsimpledirect/vinci-oracle-records") bindOracleBoundClaim(mod);
  const fn = mod[guard.export];
  if (typeof fn !== "function") {
    console.error(`  ${guard.pkg}.${guard.export}: not exported — the registry is stale`);
    failed = true;
    continue;
  }
  // Positive control FIRST. A guard that denies everything passes every
  // hostile case below, so without this the whole section proves nothing.
  let controlHeld = false;
  try {
    controlHeld = guard.control(fn) === true;
  } catch (error) {
    console.error(`  ${guard.label}: positive control THREW: ${error?.message ?? error}`);
  }
  if (!controlHeld) {
    console.error(`  ${guard.label}: POSITIVE CONTROL FAILED — guard denies legitimate input`);
    failed = true;
  }
  // Guard-specific spoofs: each must be refused with the guard's own code.
  let spoofs = [];
  try {
    spoofs = guard.spoofs ? guard.spoofs(fn) : [];
  } catch (error) {
    console.error(`  ${guard.label}: spoof fixtures THREW: ${error?.message ?? error}`);
    failed = true;
  }
  if (spoofs.length > 0) spoofedExports.add(`${guard.pkg}.${guard.export}`);
  if (guard.spoofs && spoofs.length === 0) {
    console.error(`  ${guard.label}: empty spoofs list — every governance guard must carry guard-specific spoofs`);
    failed = true;
  }
  for (const [name, refused] of spoofs) {
    guardProbes++;
    let outcome;
    try {
      outcome = refused() === true ? "refused" : "ACCEPTED";
    } catch (error) {
      outcome = `THREW: ${error instanceof Error ? error.message : String(error)}`;
    }
    if (outcome !== "refused") {
      console.error(`  ${guard.label} spoof "${name}": ${outcome} — the guard must decide on the caller's own data`);
      failed = true;
    }
  }
  for (const [shape, hostile] of hostileValues()) {
    guardProbes++;
    let value;
    let threw;
    try {
      value = guard.call(fn, hostile);
      threw = undefined;
    } catch (error) {
      threw = error instanceof Error ? error.message : String(error);
    }

    // THE AUTHORITY PROPERTY: hostile input must never yield a yes. Waived
    // ONLY where the shape is not actually hostile to that guard — see
    // SNAPSHOTTING_GUARDS. Never waived for a shape that can lie twice.
    const legitimate = (LEGITIMATE_SHAPES[guard.label] ?? []).includes(shape);
    const grantedYes = threw === undefined && grantsYes(value);
    if (threw === undefined && grantedYes && !legitimate) {
      console.error(`  ${guard.label} on ${shape}: granted a yes (${JSON.stringify(value)}) — hostile input must be refused`);
      failed = true;
    }
    // The robustness property: a guard must refuse hostile input, not throw.
    if (threw !== undefined) {
      console.error(`  ${guard.label} on ${shape}: THREW: ${threw} — a guard must refuse, not throw`);
      failed = true;
    }
  }
}

// --- every governance guard carries guard-specific spoofs -------------------
// The set is derived from the evidence package's own exports by name, so a new
// governance guard cannot be added without spoofs, or registered under another name.
{
  const dir = packageDirs.get(GOVERNANCE_PACKAGE);
  const entry = dir === undefined ? undefined : join(root, "packages", dir, "dist", "index.js");
  if (entry === undefined || !existsSync(entry)) {
    console.error(`  ${GOVERNANCE_PACKAGE}: not built — governance guard spoofs cannot be checked`);
    failed = true;
  } else {
    const mod = await import(pathToFileURL(entry).href);
    const governance = Object.keys(mod).filter((name) => GOVERNANCE_EXPORT.test(name) && typeof mod[name] === "function");
    if (governance.length === 0) {
      console.error(`  ${GOVERNANCE_PACKAGE}: no governance guard exports found — the name pattern is stale`);
      failed = true;
    }
    for (const name of governance) {
      if (!spoofedExports.has(`${GOVERNANCE_PACKAGE}.${name}`)) {
        console.error(`  ${GOVERNANCE_PACKAGE}.${name}: no registry entry with a non-empty spoofs list`);
        failed = true;
      }
    }
  }
}

// --- entry labels must be unique, since waivers are keyed by them ---
const labelCounts = new Map();
for (const guard of AUTHORITY_GUARDS) {
  labelCounts.set(guard.label, (labelCounts.get(guard.label) ?? 0) + 1);
}
for (const [label, count] of labelCounts) {
  if (count > 1) {
    console.error(`  duplicate guard label ${JSON.stringify(label)} (x${count}) — waivers are keyed by label`);
    failed = true;
  }
}
for (const label of Object.keys(LEGITIMATE_SHAPES)) {
  if (!labelCounts.has(label)) {
    console.error(`  LEGITIMATE_SHAPES names ${JSON.stringify(label)}, which is not a registered guard label`);
    failed = true;
  }
}

// --- the registry must not silently shrink ---------------------------------
// Package-QUALIFIED, because two packages may export the same name. A bare
// name meant registering (or waiving) one package's export silently covered
// another's — the same identity confusion that lets a check claim coverage it
// does not have.
// TWO sets, because the two questions are different. Required-guard coverage is
// per PROBE (a function probed in two argument positions needs both), while the
// triage sweep asks only whether a given EXPORT is accounted for at all.
const registeredLabels = new Set(AUTHORITY_GUARDS.map((g) => g.label));
const registeredExports = new Set(AUTHORITY_GUARDS.map((g) => `${g.pkg}.${g.export}`));
for (const name of REQUIRED_GUARDS) {
  if (!registeredLabels.has(name)) {
    console.error(`  ${name} is required to be an authority guard but is not in the registry`);
    failed = true;
  }
}

// --- every exported function must be triaged --------------------------------
for (const { dir, name: pkg } of packages) {
  const entry = join(root, "packages", dir, "dist", "index.js");
  if (!existsSync(entry)) continue;
  const mod = await import(pathToFileURL(entry).href);
  for (const [name, value] of Object.entries(mod)) {
    if (typeof value !== "function") continue;
    if (/^validate/.test(name)) continue;
    if (registeredExports.has(`${pkg}.${name}`)) continue;
    if (Object.hasOwn(NOT_AUTHORITY_GUARDS, `${pkg}.${name}`)) continue;
    console.error(
      `  ${pkg}.${name} is exported but neither probed nor listed in NOT_AUTHORITY_GUARDS — `
        + "add it to the registry or say why it is not a guard",
    );
    failed = true;
  }
}

// Pollution would be global and silent, so check the actual consequence too.
if ({}.polluted !== undefined) {
  console.error("  Object.prototype was polluted while running this check");
  failed = true;
}

if (skipped.length > 0) {
  // Never let an unbuilt package read as a clean pass.
  console.error(`  not built, so NOT CHECKED: ${skipped.join(", ")}`);
  failed = true;
}

// Never print a success summary on a run that failed. A green-sounding line
// under a list of errors is how a failing check gets read as a passing one.
if (failed) {
  console.error(
    `  FAILED: ${validators} validators x ${checked / (validators || 1)} shapes, plus ${guardProbes} authority-guard probes; see above`,
  );
  process.exit(1);
}
console.log(
  `  ${validators} validators x ${checked / (validators || 1)} shapes = ${checked} probes, plus ${guardProbes} authority-guard probes with positive controls — none granted a yes`,
);
