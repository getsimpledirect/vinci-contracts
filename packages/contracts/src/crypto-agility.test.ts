import { generateKeyPairSync, sign, verify } from "node:crypto";
import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import {
  ALGORITHM_STATUSES,
  CONSUMER_COMPATIBILITY_MATRIX,
  CRYPTO_ENVELOPE_SCHEMA_META,
  CRYPTO_POLICY_SCHEMA_META,
  CRYPTO_PURPOSES,
  DEFAULT_SYNTHETIC_CRYPTO_POLICY,
  FIRST_POLICY_USE,
  RECOVERABLE_PURPOSES,
  SECURITY_TIERS,
  acceptCryptoPolicy,
  canReadEnvelope,
  cryptoPolicyRecord,
  cryptoPolicySigningPayload,
  isAlgorithmStatus,
  isCryptoPurpose,
  isEnvelopeEncodingFormat,
  isSecurityTier,
  negotiateAlgorithm,
  selectWriteAlgorithm,
  validateCryptoEnvelope,
  validateCryptoPolicy,
  type AcceptCryptoPolicyOptions,
  type CryptoPolicy,
  type ValidateCryptoEnvelopeOptions,
  type VerifiedCryptoPolicy,
} from "./crypto-agility.ts";
import { assertSchemaMetaComplete } from "./schema-meta.ts";

const NOW_ISO = "2026-12-05T12:00:00.000Z";

function makeValidEnvelope(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    envelopeId: "env-synthetic-1",
    purpose: "kem",
    algorithmId: "X25519-ML-KEM-768",
    keyId: "key-synthetic-1",
    policyId: DEFAULT_SYNTHETIC_CRYPTO_POLICY.policyId,
    policyVersion: DEFAULT_SYNTHETIC_CRYPTO_POLICY.policyVersion,
    domainSeparation: "vinci:kem:x25519-mlkem768:v1",
    createdAt: "2026-12-05T11:30:00.000Z",
    encodingFormat: "synthetic-v1",
    payloadBytesLength: 1088,
    ...overrides,
  };
}

function clonePolicy(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    ...JSON.parse(JSON.stringify(DEFAULT_SYNTHETIC_CRYPTO_POLICY)),
    ...overrides,
  };
}

// A real signature scheme, so the tests exercise the bytes that are signed and
// not a stub's opinion of them. The key is made for this run and used nowhere else.
const ISSUER = generateKeyPairSync("ed25519");
const ISSUER_KEY_ID = DEFAULT_SYNTHETIC_CRYPTO_POLICY.issuerKeyId;
const ISSUER_ALGORITHM = "Ed25519";

function signPolicy(policy: unknown, names: { algorithmId?: string; keyId?: string } = {}) {
  const signature = {
    algorithmId: names.algorithmId ?? ISSUER_ALGORITHM,
    keyId: names.keyId ?? ISSUER_KEY_ID,
  };
  const payload = cryptoPolicySigningPayload(policy as CryptoPolicy, signature);
  return {
    policy,
    signature: { ...signature, value: sign(null, payload, ISSUER.privateKey).toString("base64url") },
  };
}

function acceptOptions(overrides: Partial<AcceptCryptoPolicyOptions> = {}): AcceptCryptoPolicyOptions {
  return {
    nowIso: NOW_ISO,
    trustedIssuers: [{ keyId: ISSUER_KEY_ID, algorithmId: ISSUER_ALGORITHM }],
    lastAccepted: FIRST_POLICY_USE,
    verifySignature: ({ payload, signature }) =>
      verify(null, payload, ISSUER.publicKey, Buffer.from(signature, "base64url")),
    ...overrides,
  };
}

function acceptExactly(policy: unknown): VerifiedCryptoPolicy {
  const result = acceptCryptoPolicy(signPolicy(policy), acceptOptions());
  if (!result.ok) throw new Error(`policy not accepted: ${JSON.stringify(result.issues)}`);
  return result.value;
}

const BASELINE = acceptExactly(DEFAULT_SYNTHETIC_CRYPTO_POLICY);

let variants = 0;

/**
 * Sign and accept a policy, as a host would, so a test can act on it. One
 * process holds one history per policyId, so a variant of the baseline gets an
 * id of its own and cannot supersede the policy of another test.
 */
function accepted(policy: unknown): VerifiedCryptoPolicy {
  const record = policy as CryptoPolicy;
  if (record.policyId !== BASELINE.policyId) return acceptExactly(record);
  variants += 1;
  return acceptExactly({ ...record, policyId: `${BASELINE.policyId}-variant-${variants}` });
}

/** An envelope of the baseline policy, as it would read under this variant's id. */
function under(policy: CryptoPolicy, raw: Record<string, unknown>): Record<string, unknown> {
  return raw.policyId === BASELINE.policyId ? { ...raw, policyId: policy.policyId } : raw;
}

function canRead(raw: Record<string, unknown>, policy: VerifiedCryptoPolicy, nowIso: string): boolean {
  return canReadEnvelope(under(policy, raw), policy, nowIso);
}

function codes(result: { ok: boolean; issues?: readonly { code: string }[] }): string[] {
  return result.ok ? [] : (result.issues ?? []).map((item) => item.code);
}

function envelopeCodes(
  raw: Record<string, unknown>,
  policy: VerifiedCryptoPolicy,
  options: Partial<ValidateCryptoEnvelopeOptions> = {},
): string[] {
  return codes(validateCryptoEnvelope(under(policy, raw), policy, { nowIso: NOW_ISO, ...options }));
}

type Entry = CryptoPolicy["algorithms"][number];

/** The baseline with named algorithms changed, and any other policy fields. */
function policyWith(
  changes: Record<string, Partial<Entry>>,
  overrides: Partial<Record<string, unknown>> = {},
): VerifiedCryptoPolicy {
  return accepted(
    clonePolicy({
      algorithms: DEFAULT_SYNTHETIC_CRYPTO_POLICY.algorithms.map((a) => ({ ...a, ...changes[a.id] })),
      ...overrides,
    }),
  );
}

const EMERGENCY = {
  status: "disabled_emergency",
  emergencyDisabledAt: "2026-12-05T11:55:00.000Z",
} as const;

const LEGACY_KEM = {
  algorithmId: "X25519",
  domainSeparation: "vinci:kem:x25519:v1",
  payloadBytesLength: 32,
} as const;

describe("crypto-agility schemas and baseline fixtures", () => {
  it("satisfies SchemaMeta completeness for policy and envelope schemas", () => {
    expect(() => assertSchemaMetaComplete(CRYPTO_POLICY_SCHEMA_META)).not.toThrow();
    expect(() => assertSchemaMetaComplete(CRYPTO_ENVELOPE_SCHEMA_META)).not.toThrow();
    expect(CRYPTO_POLICY_SCHEMA_META.unknownFields).toBe("reject");
    expect(CRYPTO_ENVELOPE_SCHEMA_META.unknownFields).toBe("reject");
    expect(CRYPTO_POLICY_SCHEMA_META.malformedData).toBe("fail-closed");
    expect(CRYPTO_ENVELOPE_SCHEMA_META.malformedData).toBe("fail-closed");
  });

  it("separates all seven cryptographic concerns and validates the synthetic baseline policy", () => {
    expect(CRYPTO_PURPOSES).toEqual([
      "kem",
      "signature",
      "aead",
      "key_wrap",
      "kdf",
      "trust_anchor",
      "authorization",
    ]);
    expect(ALGORITHM_STATUSES).toEqual([
      "active",
      "legacy_read_only",
      "deprecated",
      "disabled_emergency",
    ]);
    expect(SECURITY_TIERS).toEqual(["classical", "hybrid_pq", "pq"]);

    const res = validateCryptoPolicy(DEFAULT_SYNTHETIC_CRYPTO_POLICY, NOW_ISO);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    for (const purpose of CRYPTO_PURPOSES) {
      expect(res.value.algorithms.some((a) => a.purpose === purpose)).toBe(true);
      const selected = selectWriteAlgorithm(BASELINE, purpose, NOW_ISO);
      expect(selected.ok, `expected active write algorithm for ${purpose}`).toBe(true);
    }
  });

  it("pins consumer compatibility matrix constraints without claiming production deployment", () => {
    const bySurface = new Map(CONSUMER_COMPATIBILITY_MATRIX.map((c) => [c.surface, c]));
    expect(bySurface.get("Contracts")?.contractsVersionPinned).toBe("0.4.1");
    expect(bySurface.get("Relay")?.contractsVersionPinned).toBe("0.2.0");
    expect(bySurface.get("Platform")?.contractsVersionPinned).toBe("0.2.0");
    expect(bySurface.get("CLI / Updater")?.runtimeConstraint).toContain("Fixed signature-size");
    expect(bySurface.get("Vero / Work")?.runtimeConstraint).toContain("Dec 8 Vero rehearsal preserved");
    for (const entry of CONSUMER_COMPATIBILITY_MATRIX) {
      expect(entry.stage).not.toBe("deployed");
      expect(entry.stage).not.toBe("verified");
    }
  });

  it("exposes total enum membership predicates", () => {
    expect(isCryptoPurpose("kem")).toBe(true);
    expect(isCryptoPurpose("toString")).toBe(false);
    expect(isAlgorithmStatus("disabled_emergency")).toBe(true);
    expect(isAlgorithmStatus("constructor")).toBe(false);
    expect(isSecurityTier("hybrid_pq")).toBe(true);
    expect(isSecurityTier("__proto__")).toBe(false);
    expect(isEnvelopeEncodingFormat("cose")).toBe(true);
    expect(isEnvelopeEncodingFormat("valueOf")).toBe(false);
  });
});

describe("malformed input and hostile-key fail-closed behavior", () => {
  it("refuses malformed policy and envelope inputs without throwing", () => {
    expect(validateCryptoPolicy(null, NOW_ISO).ok).toBe(false);
    expect(validateCryptoPolicy([], NOW_ISO).ok).toBe(false);
    expect(validateCryptoPolicy(clonePolicy({ schemaVersion: 2 }), NOW_ISO).ok).toBe(false);
    expect(validateCryptoPolicy(clonePolicy({ algorithms: [] }), NOW_ISO).ok).toBe(false);
    expect(validateCryptoPolicy(clonePolicy({ extraField: true }), NOW_ISO).ok).toBe(false);
    expect(
      validateCryptoPolicy(
        clonePolicy({
          expiresAt: DEFAULT_SYNTHETIC_CRYPTO_POLICY.issuedAt,
        }),
        NOW_ISO,
      ).ok,
    ).toBe(false);

    const dupAlgo = clonePolicy({
      algorithms: [
        DEFAULT_SYNTHETIC_CRYPTO_POLICY.algorithms[0],
        DEFAULT_SYNTHETIC_CRYPTO_POLICY.algorithms[0],
      ],
    });
    const dupRes = validateCryptoPolicy(dupAlgo, NOW_ISO);
    expect(dupRes.ok).toBe(false);
    if (!dupRes.ok) {
      expect(dupRes.issues.some((i) => i.code === "duplicate_algorithm_id")).toBe(true);
    }

    expect(
      validateCryptoEnvelope(null, BASELINE, { nowIso: NOW_ISO }).ok,
    ).toBe(false);
    expect(
      validateCryptoEnvelope(makeValidEnvelope({ unexpected: "x" }), BASELINE, {
        nowIso: NOW_ISO,
      }).ok,
    ).toBe(false);
    expect(
      validateCryptoEnvelope(
        makeValidEnvelope({ payloadBytesLength: 2048 }),
        BASELINE,
        { nowIso: NOW_ISO },
      ).ok,
    ).toBe(false);
    expect(
      validateCryptoEnvelope(
        makeValidEnvelope({ payloadDigest: "NOT_HEX" }),
        BASELINE,
        { nowIso: NOW_ISO },
      ).ok,
    ).toBe(false);
  });

  it("refuses hostile keys (__proto__, constructor, toString, valueOf) and double-read Proxies", () => {
    const protoPolicy = JSON.parse(
      JSON.stringify(DEFAULT_SYNTHETIC_CRYPTO_POLICY),
    ) as Record<string, unknown>;
    const rawWithProto = JSON.parse('{"__proto__":{"polluted":true},"schemaVersion":1}');
    expect(validateCryptoPolicy(rawWithProto, NOW_ISO).ok).toBe(false);
    expect(
      validateCryptoEnvelope(rawWithProto, BASELINE, { nowIso: NOW_ISO }).ok,
    ).toBe(false);
    expect(canReadEnvelope(rawWithProto, BASELINE, NOW_ISO)).toBe(false);

    for (const hostileKey of ["__proto__", "constructor", "toString", "valueOf", "hasOwnProperty"]) {
      expect(
        validateCryptoEnvelope(
          makeValidEnvelope({ purpose: hostileKey }),
          BASELINE,
          { nowIso: NOW_ISO },
        ).ok,
      ).toBe(false);
      expect(
        validateCryptoEnvelope(
          makeValidEnvelope({ algorithmId: hostileKey }),
          BASELINE,
          { nowIso: NOW_ISO },
        ).ok,
      ).toBe(false);
      expect(
        selectWriteAlgorithm(BASELINE, hostileKey as never, NOW_ISO).ok,
      ).toBe(false);
      expect(
        negotiateAlgorithm([hostileKey], BASELINE, "kem", NOW_ISO).ok,
      ).toBe(false);
      expect(
        validateCryptoPolicy(
          { ...protoPolicy, purposeMinimumTiers: { [hostileKey]: "pq" } },
          NOW_ISO,
        ).ok,
      ).toBe(false);
    }

    // Double-read Proxy defense: getter switches from valid to invalid/evil after first read.
    let reads = 0;
    const proxyEnvelope = new Proxy(makeValidEnvelope(), {
      get(target, prop) {
        if (prop === "algorithmId") {
          reads += 1;
          return reads === 1 ? "X25519-ML-KEM-768" : "X25519";
        }
        return Reflect.get(target, prop);
      },
    });
    const result = validateCryptoEnvelope(proxyEnvelope, BASELINE, {
      nowIso: NOW_ISO,
      operation: "write",
    });
    expect(reads).toBe(1);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.algorithmId).toBe("X25519-ML-KEM-768");
    }
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
  });
});

describe("unsupported, wrong-purpose, domain separation, and expiry enforcement", () => {
  it("rejects unsupported algorithms across envelope, preferred write, and negotiation", () => {
    const envRes = validateCryptoEnvelope(
      makeValidEnvelope({ algorithmId: "UNKNOWN-KEM-9000" }),
      BASELINE,
      { nowIso: NOW_ISO },
    );
    expect(envRes.ok).toBe(false);
    if (!envRes.ok) expect(envRes.issues[0]?.code).toBe("unsupported_algorithm");

    expect(
      negotiateAlgorithm(["UNKNOWN-KEM-9000"], BASELINE, "kem", NOW_ISO).ok,
    ).toBe(false);

    const badPref = validateCryptoPolicy(
      clonePolicy({ preferredWriteAlgorithmIds: { kem: "UNKNOWN-KEM-9000" } }),
      NOW_ISO,
    );
    expect(badPref.ok).toBe(false);
  });

  it("rejects wrong-purpose algorithm reuse and domain separation mismatches", () => {
    // Using an AEAD algorithm in a KEM envelope must fail closed with wrong_purpose.
    const wrongPurpose = validateCryptoEnvelope(
      makeValidEnvelope({
        purpose: "kem",
        algorithmId: "AES-256-GCM",
        domainSeparation: "vinci:aead:aes256gcm:v1",
      }),
      BASELINE,
      { nowIso: NOW_ISO },
    );
    expect(wrongPurpose.ok).toBe(false);
    if (!wrongPurpose.ok) {
      expect(wrongPurpose.issues.some((i) => i.code === "wrong_purpose")).toBe(true);
    }

    // Expected purpose mismatch on valid signature envelope.
    const sigEnv = makeValidEnvelope({
      purpose: "signature",
      algorithmId: "ML-DSA-65",
      domainSeparation: "vinci:sig:mldsa65:v1",
      payloadBytesLength: 3293,
    });
    const wrongExpected = validateCryptoEnvelope(sigEnv, BASELINE, {
      nowIso: NOW_ISO,
      expectedPurpose: "authorization",
    });
    expect(wrongExpected.ok).toBe(false);

    // Offering an AEAD algorithm when negotiating KEM fails with wrong_purpose.
    const negWrongPurpose = negotiateAlgorithm(
      ["AES-256-GCM"],
      BASELINE,
      "kem",
      NOW_ISO,
    );
    expect(negWrongPurpose.ok).toBe(false);
    if (!negWrongPurpose.ok) {
      expect(negWrongPurpose.issues[0]?.code).toBe("wrong_purpose");
    }

    // Domain separation mismatch fails closed.
    const wrongDomain = validateCryptoEnvelope(
      makeValidEnvelope({ domainSeparation: "vinci:sig:mldsa65:v1" }),
      BASELINE,
      { nowIso: NOW_ISO },
    );
    expect(wrongDomain.ok).toBe(false);
    if (!wrongDomain.ok) {
      expect(wrongDomain.issues.some((i) => i.code === "domain_separation_mismatch")).toBe(true);
    }
  });

  it("refuses expired and not-yet-valid policies and expired envelopes fail-closed", () => {
    // Boundary: nowIso === expiresAt is expired (exclusive upper bound).
    expect(
      validateCryptoPolicy(DEFAULT_SYNTHETIC_CRYPTO_POLICY, DEFAULT_SYNTHETIC_CRYPTO_POLICY.expiresAt)
        .ok,
    ).toBe(false);
    expect(
      canReadEnvelope(
        makeValidEnvelope(),
        BASELINE,
        DEFAULT_SYNTHETIC_CRYPTO_POLICY.expiresAt,
      ),
    ).toBe(false);
    expect(
      selectWriteAlgorithm(
        BASELINE,
        "kem",
        "2025-12-31T23:59:59.999Z",
      ).ok,
    ).toBe(false);
    expect(
      negotiateAlgorithm(
        ["X25519-ML-KEM-768"],
        BASELINE,
        "kem",
        "2027-06-01T00:00:00.000Z",
      ).ok,
    ).toBe(false);

    // The window is checked at every use, not only at acceptance, and at both
    // ends. Exact codes: an algorithm's own dates would refuse some of these too.
    const before = "2025-12-31T23:59:59.999Z";
    const after = BASELINE.expiresAt;
    for (const [nowIso, code] of [[before, "policy_not_yet_valid"], [after, "policy_expired"]] as const) {
      expect(codes(selectWriteAlgorithm(BASELINE, "kem", nowIso))).toEqual([code]);
      expect(codes(negotiateAlgorithm(["X25519-ML-KEM-768"], BASELINE, "kem", nowIso))).toEqual([code]);
      expect(envelopeCodes(makeValidEnvelope(), BASELINE, { nowIso })).toContain(code);
    }

    // Envelope expired even though policy is still valid.
    expect(
      canReadEnvelope(
        makeValidEnvelope({
          createdAt: "2026-12-01T00:00:00.000Z",
          expiresAt: "2026-12-05T12:00:00.000Z",
        }),
        BASELINE,
        NOW_ISO,
      ),
    ).toBe(false);
  });
});

describe("accepting a signed policy", () => {
  it("accepts a policy signed by a trusted issuer and hands back a frozen, usable one", () => {
    const result = acceptCryptoPolicy(signPolicy(clonePolicy()), acceptOptions());
    expect(codes(result)).toEqual([]);
    if (!result.ok) return;
    expect(result.value).toEqual(DEFAULT_SYNTHETIC_CRYPTO_POLICY);
    expect(Object.isFrozen(result.value)).toBe(true);
    expect(Object.isFrozen(result.value.algorithms)).toBe(true);
    expect(Object.isFrozen(result.value.algorithms[0])).toBe(true);
    expect(selectWriteAlgorithm(result.value, "kem", NOW_ISO).ok).toBe(true);
  });

  it("refuses to act on any policy object it did not accept, however well formed", () => {
    // The review's probe: floors removed and X25519 made active by the caller.
    const forged = clonePolicy({
      minimumSecurityTier: "classical",
      purposeMinimumTiers: {},
      algorithms: DEFAULT_SYNTHETIC_CRYPTO_POLICY.algorithms.map((a) =>
        a.id === "X25519" ? { ...a, status: "active" } : a,
      ),
    });
    expect(validateCryptoPolicy(forged, NOW_ISO).ok).toBe(true);
    const legacyWrite = makeValidEnvelope(LEGACY_KEM);

    for (const policy of [forged, { ...BASELINE }, structuredClone(BASELINE), new Proxy(BASELINE, {})]) {
      const cast = policy as unknown as VerifiedCryptoPolicy;
      expect(envelopeCodes(legacyWrite, cast, { operation: "write" })).toEqual(["policy_not_verified"]);
      expect(canRead(makeValidEnvelope(), cast, NOW_ISO)).toBe(false);
      expect(codes(selectWriteAlgorithm(cast, "kem", NOW_ISO))).toEqual(["policy_not_verified"]);
      expect(codes(negotiateAlgorithm(["X25519"], cast, "kem", NOW_ISO))).toEqual(["policy_not_verified"]);
    }

    // Control: the same content, signed and accepted, does all of it. The
    // refusals above are about the missing acceptance and nothing else.
    const trusted = accepted(forged);
    expect(envelopeCodes(legacyWrite, trusted, { operation: "write" })).toEqual([]);
    expect(negotiateAlgorithm(["X25519"], trusted, "kem", NOW_ISO).ok).toBe(true);
  });

  it("refuses a policy changed after signing, or a signature bound to other names", () => {
    const signed = signPolicy(clonePolicy());
    const altered = { ...signed, policy: clonePolicy({ allowLegacyReads: false }) };
    expect(codes(acceptCryptoPolicy(altered, acceptOptions()))).toEqual(["invalid_policy_signature"]);

    // The algorithm and key id are under the signature: renaming either one,
    // even to a name the host also trusts, must not verify.
    const renamed = { ...signed, signature: { ...signed.signature, algorithmId: "Ed25519-other" } };
    expect(
      codes(
        acceptCryptoPolicy(
          renamed,
          acceptOptions({ trustedIssuers: [{ keyId: ISSUER_KEY_ID, algorithmId: "Ed25519-other" }] }),
        ),
      ),
    ).toEqual(["invalid_policy_signature"]);
  });

  it("refuses an unknown issuer, a key used with another algorithm, and a key the policy does not name", () => {
    const signed = signPolicy(clonePolicy());
    for (const trustedIssuers of [
      [{ keyId: "another-issuer", algorithmId: ISSUER_ALGORITHM }],
      [{ keyId: ISSUER_KEY_ID, algorithmId: "ML-DSA-87" }],
    ]) {
      expect(codes(acceptCryptoPolicy(signed, acceptOptions({ trustedIssuers })))).toEqual([
        "untrusted_policy_issuer",
      ]);
    }
    const otherKey = signPolicy(clonePolicy(), { keyId: "second-issuer" });
    expect(
      codes(
        acceptCryptoPolicy(
          otherKey,
          acceptOptions({
            trustedIssuers: [
              { keyId: ISSUER_KEY_ID, algorithmId: ISSUER_ALGORITHM },
              { keyId: "second-issuer", algorithmId: ISSUER_ALGORITHM },
            ],
          }),
        ),
      ),
    ).toEqual(["untrusted_policy_issuer"]);
  });

  it("accepts only an exact true from the verifier", () => {
    const answers: (() => unknown)[] = [
      () => false,
      () => undefined,
      () => 1,
      () => "true",
      () => Promise.resolve(true), // an async verifier must not pass by being truthy
      () => {
        throw new Error("verifier failed");
      },
    ];
    for (const answer of answers) {
      const verifySignature = answer as unknown as AcceptCryptoPolicyOptions["verifySignature"];
      expect(
        codes(acceptCryptoPolicy(signPolicy(clonePolicy()), acceptOptions({ verifySignature }))),
      ).toEqual(["invalid_policy_signature"]);
    }
    expect(
      codes(
        acceptCryptoPolicy(
          signPolicy(clonePolicy()),
          acceptOptions({ verifySignature: undefined as never }),
        ),
      ),
    ).toEqual(["missing_signature_verifier"]);
  });

  it("refuses an older policy, a different one at the same version, and another policyId", () => {
    // A policyId this process has not accepted, so only the stored record can refuse.
    const own = { policyId: "stored-record-policy" };
    const second = clonePolicy({ ...own, policyVersion: 2 }) as unknown as VerifiedCryptoPolicy;
    // Stored as JSON, as a host would.
    const lastAccepted = JSON.parse(JSON.stringify(cryptoPolicyRecord(second)));
    const attempt = (overrides: Partial<Record<string, unknown>>) =>
      codes(acceptCryptoPolicy(signPolicy(clonePolicy({ ...own, ...overrides })), acceptOptions({ lastAccepted })));

    expect(attempt({ policyVersion: 1 })).toEqual(["policy_rollback"]);
    expect(attempt({ policyVersion: 2, allowLegacyReads: false })).toEqual(["policy_version_conflict"]);
    expect(attempt({ policyVersion: 3, policyId: "another-policy" })).toEqual(["policy_id_mismatch"]);
    // Controls: the same policy again after a restart, and the next version.
    expect(attempt({ policyVersion: 2 })).toEqual([]);
    expect(attempt({ policyVersion: 3 })).toEqual([]);
  });

  it("stops an older accepted policy from deciding as soon as a newer one is accepted", () => {
    const own = { policyId: "superseded-policy" };
    const v4 = policyWith({}, { ...own, policyVersion: 4 });
    const stored = makeValidEnvelope({ ...own, policyVersion: 4 });
    const decisions = (policy: VerifiedCryptoPolicy) => [
      envelopeCodes(stored, policy),
      envelopeCodes(stored, policy, { operation: "write" }),
      codes(selectWriteAlgorithm(policy, "kem", NOW_ISO)),
      codes(negotiateAlgorithm(["X25519-ML-KEM-768"], policy, "kem", NOW_ISO)),
    ];
    expect(decisions(v4)).toEqual([[], [], [], []]);

    // A newer version that is NOT accepted changes nothing.
    const v5 = clonePolicy({
      ...own,
      policyVersion: 5,
      algorithms: DEFAULT_SYNTHETIC_CRYPTO_POLICY.algorithms.map((entry) =>
        entry.id === "X25519-ML-KEM-768" ? { ...entry, ...EMERGENCY } : entry,
      ),
    });
    const signed = signPolicy(v5);
    expect(codes(acceptCryptoPolicy(signed, acceptOptions({ verifySignature: () => false })))).toEqual([
      "invalid_policy_signature",
    ]);
    expect(decisions(v4)).toEqual([[], [], [], []]);

    // Accepted: a caller still holding version 4 cannot use the disabled algorithm.
    const current = accepted(v5);
    const refused = ["policy_superseded"];
    expect(decisions(v4)).toEqual([refused, refused, refused, refused]);
    expect(canRead(stored, v4, NOW_ISO)).toBe(false);
    expect(envelopeCodes(stored, current)).toEqual(["emergency_disabled"]);

    // Accepting the same version again does not retire the first object, and
    // another policyId is not affected.
    const again = accepted(v5);
    for (const policy of [current, again]) {
      expect(negotiateAlgorithm(["ML-KEM-768"], policy, "kem", NOW_ISO).ok).toBe(true);
    }
    expect(selectWriteAlgorithm(BASELINE, "kem", NOW_ISO).ok).toBe(true);
  });

  it("does not let an out-of-date stored record bring back an older policy in the same process", () => {
    const own = { policyId: "stale-record-policy" };
    accepted(clonePolicy({ ...own, policyVersion: 5 }));
    for (const lastAccepted of [
      FIRST_POLICY_USE,
      cryptoPolicyRecord(clonePolicy({ ...own, policyVersion: 4 }) as unknown as VerifiedCryptoPolicy),
    ] as const) {
      const attempt = (overrides: Partial<Record<string, unknown>>) =>
        codes(acceptCryptoPolicy(signPolicy(clonePolicy({ ...own, ...overrides })), acceptOptions({ lastAccepted })));
      expect(attempt({ policyVersion: 4 })).toEqual(["policy_rollback"]);
      expect(attempt({ policyVersion: 5, allowLegacyReads: false })).toEqual(["policy_version_conflict"]);
      expect(attempt({ policyVersion: 5 })).toEqual([]);
    }
  });

  it("does not mistake a lost or damaged record for a first use", () => {
    const record = cryptoPolicyRecord(BASELINE);
    for (const lastAccepted of [
      null, // what an empty store or a missing row returns
      undefined,
      false,
      "",
      {},
      { ...record, policyVersion: 0 },
      { ...record, policyId: "" },
      { ...record, canonicalPolicy: "" },
    ]) {
      expect(
        codes(acceptCryptoPolicy(signPolicy(clonePolicy()), acceptOptions({ lastAccepted: lastAccepted as never }))),
      ).toEqual(["invalid_last_accepted"]);
    }
  });

  it("refuses malformed signed records and options without throwing", () => {
    const signed = signPolicy(clonePolicy());
    const signatures: unknown[] = [
      { ...signed.signature, value: "" },
      { ...signed.signature, value: "not base64url!" },
      { ...signed.signature, value: "A".repeat(70_001) },
      { ...signed.signature, keyId: 7 },
    ];
    for (const signature of signatures) {
      expect(codes(acceptCryptoPolicy({ ...signed, signature }, acceptOptions()))).toEqual([
        "invalid_signature_encoding",
      ]);
    }
    expect(codes(acceptCryptoPolicy({ policy: signed.policy }, acceptOptions()))).toEqual(["invalid_record"]);
    expect(codes(acceptCryptoPolicy({ ...signed, extra: 1 }, acceptOptions()))).toEqual(["unknown_field"]);
    expect(codes(acceptCryptoPolicy({ ...signed, signature: { ...signed.signature, extra: 1 } }, acceptOptions())))
      .toEqual(["unknown_field"]);
    expect(codes(acceptCryptoPolicy(signed, acceptOptions({ nowIso: "2027-01-01T00:00:00.000Z" }))))
      .toEqual(["policy_expired"]);
    const issuer = { keyId: ISSUER_KEY_ID, algorithmId: ISSUER_ALGORITHM };
    for (const trustedIssuers of [[], null, [issuer, issuer], [{ keyId: ISSUER_KEY_ID }]]) {
      expect(
        codes(acceptCryptoPolicy(signed, acceptOptions({ trustedIssuers: trustedIssuers as never }))),
      ).toEqual(["invalid_trusted_issuers"]);
    }
    expect(acceptCryptoPolicy(signed, undefined as never).ok).toBe(false);
    expect(acceptCryptoPolicy(null, acceptOptions()).ok).toBe(false);
  });
});

describe("downgrade resistance and emergency algorithm disablement", () => {
  it("rejects classical downgrade attempts in writes and negotiation", () => {
    // Under the baseline X25519 is legacy_read_only, so two separate rules refuse it.
    const legacy = makeValidEnvelope(LEGACY_KEM);
    expect(envelopeCodes(legacy, BASELINE, { operation: "write" })).toEqual([
      "algorithm_not_writable",
      "downgrade_rejected",
    ]);
    expect(codes(negotiateAlgorithm(["X25519"], BASELINE, "kem", NOW_ISO))).toEqual([
      "algorithm_not_negotiable",
    ]);

    // Made active, only the floor is left to refuse it.
    const classicalActive = policyWith(
      { X25519: { status: "active" } },
      { preferredWriteAlgorithmIds: { kem: "X25519" } },
    );
    expect(envelopeCodes(legacy, classicalActive, { operation: "write" })).toEqual(["downgrade_rejected"]);
    expect(codes(selectWriteAlgorithm(classicalActive, "kem", NOW_ISO))).toEqual(["downgrade_rejected"]);
    expect(codes(negotiateAlgorithm(["X25519"], classicalActive, "kem", NOW_ISO))).toEqual([
      "downgrade_rejected",
    ]);
  });

  it("never negotiates a retired algorithm, even where no floor would refuse it", () => {
    const noFloor = { minimumSecurityTier: "classical", purposeMinimumTiers: {} };
    for (const change of [
      { status: "legacy_read_only" },
      { status: "deprecated", deprecatedAt: "2026-12-01T00:00:00.000Z" },
    ] as const) {
      const policy = policyWith({ X25519: change }, noFloor);
      expect(codes(negotiateAlgorithm(["X25519"], policy, "kem", NOW_ISO))).toEqual([
        "algorithm_not_negotiable",
      ]);
      const mixed = negotiateAlgorithm(["X25519", "X25519-ML-KEM-768"], policy, "kem", NOW_ISO);
      expect(mixed.ok && mixed.value.id).toBe("X25519-ML-KEM-768");
    }
    const active = policyWith({ X25519: { status: "active" } }, noFloor);
    expect(negotiateAlgorithm(["X25519"], active, "kem", NOW_ISO).ok).toBe(true);
  });

  it("refuses emergency-disabled algorithms for reads, writes, and negotiation without silent downgrade", () => {
    const emergency = policyWith({ "X25519-ML-KEM-768": EMERGENCY }, { policyVersion: 2 });
    const stored = makeValidEnvelope();
    expect(canRead(stored, emergency, NOW_ISO)).toBe(false);
    // The archival override is for deprecated algorithms and must not reach this one.
    expect(envelopeCodes(stored, emergency, { allowDeprecatedRead: true })).toEqual(["emergency_disabled"]);
    expect(envelopeCodes(makeValidEnvelope({ policyVersion: 2 }), emergency, { operation: "write" })).toEqual([
      "emergency_disabled",
    ]);
    expect(codes(selectWriteAlgorithm(emergency, "kem", NOW_ISO))).toEqual(["emergency_disabled"]);

    // Negotiation refuses to fall from a disabled pq algorithm to an active classical one.
    const classicalFallback = policyWith(
      { "ML-KEM-768": EMERGENCY, X25519: { status: "active" } },
      { minimumSecurityTier: "classical", purposeMinimumTiers: {} },
    );
    expect(codes(negotiateAlgorithm(["ML-KEM-768", "X25519"], classicalFallback, "kem", NOW_ISO))).toEqual([
      "emergency_disabled",
    ]);
  });

  it("requires the emergency status and its time to agree", () => {
    for (const change of [
      { status: "disabled_emergency" },
      { status: "active", emergencyDisabledAt: "2026-12-05T11:55:00.000Z" },
    ]) {
      const policy = clonePolicy({
        algorithms: DEFAULT_SYNTHETIC_CRYPTO_POLICY.algorithms.map((a) =>
          a.id === "ML-KEM-768" ? { ...a, ...change } : a,
        ),
      });
      expect(codes(validateCryptoPolicy(policy, NOW_ISO))).toEqual(["emergency_state_mismatch"]);
    }
  });
});

describe("recovering data after an emergency disablement", () => {
  const recovery = { policyVersion: 2, recoveryEnabledPurposes: ["kem"] };
  const disabled = { "X25519-ML-KEM-768": EMERGENCY };

  it("lets stored data be read once more and written again under an approved algorithm", () => {
    const policy = policyWith(disabled, { ...recovery, preferredWriteAlgorithmIds: { kem: "ML-KEM-768" } });
    const stored = makeValidEnvelope();

    // An ordinary read still refuses: recovery is a separate, named step.
    expect(canRead(stored, policy, NOW_ISO)).toBe(false);
    expect(envelopeCodes(stored, policy, { operation: "recover" })).toEqual([]);

    const replacement = selectWriteAlgorithm(policy, "kem", NOW_ISO);
    expect(replacement.ok && replacement.value.id).toBe("ML-KEM-768");
    if (!replacement.ok) return;
    const rewritten = makeValidEnvelope({
      envelopeId: "env-rewrapped",
      algorithmId: replacement.value.id,
      domainSeparation: replacement.value.domainSeparationTag,
      policyVersion: 2,
      createdAt: NOW_ISO,
    });
    expect(envelopeCodes(rewritten, policy, { operation: "write" })).toEqual([]);
    expect(canRead(rewritten, policy, NOW_ISO)).toBe(true);
  });

  it("stays closed unless the accepted policy opens it for that purpose", () => {
    const stored = makeValidEnvelope();
    for (const recoveryEnabledPurposes of [undefined, [], ["aead"]]) {
      const policy = policyWith(disabled, {
        policyVersion: 2,
        ...(recoveryEnabledPurposes === undefined ? {} : { recoveryEnabledPurposes }),
      });
      expect(envelopeCodes(stored, policy, { operation: "recover" })).toEqual(["recovery_disabled_by_policy"]);
    }
  });

  it("is not a way around the other read rules", () => {
    const policy = policyWith(disabled, recovery);
    const recover = { operation: "recover" } as const;
    expect(envelopeCodes(makeValidEnvelope(LEGACY_KEM), policy, recover)).toEqual(["recovery_not_applicable"]);
    expect(envelopeCodes(makeValidEnvelope({ createdAt: EMERGENCY.emergencyDisabledAt }), policy, recover))
      .toEqual(["created_after_disablement"]);
    expect(envelopeCodes(makeValidEnvelope({ expiresAt: NOW_ISO }), policy, recover)).toEqual(["envelope_expired"]);
    expect(envelopeCodes(makeValidEnvelope({ domainSeparation: "vinci:kem:x25519:v1" }), policy, recover))
      .toEqual(["domain_separation_mismatch"]);
    expect(envelopeCodes(makeValidEnvelope(), policy, { ...recover, minimumSecurityTier: "pq" }))
      .toEqual(["downgrade_rejected"]);
  });

  it("never recovers a signature, trust anchor or authorization", () => {
    expect(RECOVERABLE_PURPOSES).toEqual(["kem", "aead", "key_wrap", "kdf"]);
    for (const purpose of ["signature", "trust_anchor", "authorization"]) {
      expect(codes(validateCryptoPolicy(clonePolicy({ recoveryEnabledPurposes: [purpose] }), NOW_ISO)))
        .toEqual(["purpose_not_recoverable"]);
    }
    expect(codes(validateCryptoPolicy(clonePolicy({ recoveryEnabledPurposes: "kem" }), NOW_ISO)))
      .toEqual(["invalid_array"]);
    expect(codes(validateCryptoPolicy(clonePolicy({ recoveryEnabledPurposes: ["kem", "kem"] }), NOW_ISO)))
      .toEqual(["duplicate_purpose"]);

    const policy = policyWith({ "ML-DSA-65": EMERGENCY }, recovery);
    const signature = makeValidEnvelope({
      purpose: "signature",
      algorithmId: "ML-DSA-65",
      domainSeparation: "vinci:sig:mldsa65:v1",
      payloadBytesLength: 3309,
    });
    expect(envelopeCodes(signature, policy, { operation: "recover" })).toEqual(["purpose_not_recoverable"]);
  });
});

describe("reads-first rollout, feature-flag write controls, deprecation, and rollback", () => {
  it("keeps stored data readable across policy versions", () => {
    // Written under version 1 and NOT re-stamped: what is really on disk after an upgrade.
    const writtenUnderV1 = makeValidEnvelope({ algorithmId: "ML-KEM-768", domainSeparation: "vinci:kem:mlkem768:v1" });
    expect(envelopeCodes(writtenUnderV1, BASELINE, { operation: "write" })).toEqual([]);

    const v3 = policyWith({ "ML-KEM-768": { status: "legacy_read_only" } }, { policyVersion: 3 });
    expect(canRead(writtenUnderV1, v3, NOW_ISO)).toBe(true);
    expect(canRead(makeValidEnvelope(LEGACY_KEM), v3, NOW_ISO)).toBe(true);

    // The CURRENT policy judges the algorithm: an old version number buys nothing.
    const closed = policyWith(
      { "ML-KEM-768": { status: "legacy_read_only" } },
      { policyVersion: 3, allowLegacyReads: false },
    );
    expect(envelopeCodes(writtenUnderV1, closed)).toEqual(["legacy_reads_disabled"]);
  });

  it("refuses an old version on writes, a newer version anywhere, and another policy's envelope", () => {
    const v2 = policyWith({}, { policyVersion: 2 });
    expect(envelopeCodes(makeValidEnvelope(), v2, { operation: "write" })).toEqual(["policy_version_mismatch"]);
    const newer = makeValidEnvelope({ policyVersion: 3 });
    expect(envelopeCodes(newer, v2)).toEqual(["policy_version_unknown"]);
    expect(envelopeCodes(newer, v2, { operation: "write" })).toEqual(["policy_version_unknown"]);
    expect(envelopeCodes(makeValidEnvelope({ policyId: "another-policy" }), v2)).toEqual(["policy_id_mismatch"]);
  });

  it("supports reads-first old/new compatibility and deprecation lifecycle", () => {
    const legacyKemEnvelope = makeValidEnvelope({ envelopeId: "env-legacy-kem", ...LEGACY_KEM });
    const newKemEnvelope = makeValidEnvelope({ envelopeId: "env-hybrid-kem" });

    // The kem floor is hybrid_pq, and it does not block reading older data...
    expect(canRead(legacyKemEnvelope, BASELINE, NOW_ISO)).toBe(true);
    expect(canRead(newKemEnvelope, BASELINE, NOW_ISO)).toBe(true);
    // ...unless the caller asks for a floor on this read.
    expect(envelopeCodes(legacyKemEnvelope, BASELINE, { minimumSecurityTier: "hybrid_pq" })).toEqual([
      "downgrade_rejected",
    ]);

    const selected = selectWriteAlgorithm(BASELINE, "kem", NOW_ISO);
    expect(selected.ok && selected.value.id).toBe("X25519-ML-KEM-768");

    const noLegacyPolicy = policyWith({}, { allowLegacyReads: false });
    expect(envelopeCodes(legacyKemEnvelope, noLegacyPolicy)).toEqual(["legacy_reads_disabled"]);
    expect(canRead(newKemEnvelope, noLegacyPolicy, NOW_ISO)).toBe(true);

    const deprecatedPolicy = policyWith({
      X25519: { status: "deprecated", deprecatedAt: "2026-12-01T00:00:00.000Z" },
    });
    expect(envelopeCodes(legacyKemEnvelope, deprecatedPolicy)).toEqual(["algorithm_deprecated"]);
    expect(envelopeCodes(legacyKemEnvelope, deprecatedPolicy, { allowDeprecatedRead: true })).toEqual([]);
  });

  it("stops new writes by feature flag while reads go on", () => {
    const writeGated = policyWith({}, { writeEnabledPurposes: ["signature", "aead"] });
    expect(codes(selectWriteAlgorithm(writeGated, "kem", NOW_ISO))).toEqual(["write_disabled_by_policy"]);
    expect(envelopeCodes(makeValidEnvelope(), writeGated, { operation: "write" })).toEqual([
      "write_disabled_by_policy",
    ]);
    expect(canRead(makeValidEnvelope(), writeGated, NOW_ISO)).toBe(true);
  });

  it("refuses a preferred algorithm it cannot use instead of quietly choosing another", () => {
    // X25519-ML-KEM-768 stays active, so a fall-through would have had somewhere to go.
    const preferred = { preferredWriteAlgorithmIds: { kem: "ML-KEM-768" } };
    for (const change of [
      { status: "legacy_read_only" },
      { status: "deprecated" },
      { introducedAt: "2026-12-05T12:00:00.001Z" },
    ] as const) {
      const policy = policyWith({ "ML-KEM-768": change }, preferred);
      expect(codes(selectWriteAlgorithm(policy, "kem", NOW_ISO))).toEqual(["algorithm_not_writable"]);
    }
    const usable = selectWriteAlgorithm(policyWith({}, preferred), "kem", NOW_ISO);
    expect(usable.ok && usable.value.id).toBe("ML-KEM-768");
  });

  it("does not use an algorithm before its introduction date", () => {
    const at = (introducedAt: string) =>
      policyWith({ "ML-KEM-768": { introducedAt } }, { preferredWriteAlgorithmIds: {} });
    const envelope = makeValidEnvelope({ algorithmId: "ML-KEM-768", domainSeparation: "vinci:kem:mlkem768:v1" });

    const early = at("2026-12-05T12:00:00.001Z");
    expect(envelopeCodes(envelope, early, { operation: "write" })).toEqual(["algorithm_not_introduced"]);
    expect(codes(negotiateAlgorithm(["ML-KEM-768"], early, "kem", NOW_ISO))).toEqual(["algorithm_not_negotiable"]);
    const other = selectWriteAlgorithm(early, "kem", NOW_ISO);
    expect(other.ok && other.value.id).toBe("X25519-ML-KEM-768");

    const onTime = at(NOW_ISO);
    expect(envelopeCodes(envelope, onTime, { operation: "write" })).toEqual([]);
    expect(negotiateAlgorithm(["ML-KEM-768"], onTime, "kem", NOW_ISO).ok).toBe(true);
    const strongest = selectWriteAlgorithm(onTime, "kem", NOW_ISO);
    expect(strongest.ok && strongest.value.id).toBe("ML-KEM-768");
  });

  it("refuses an envelope from the future or with an empty payload", () => {
    expect(envelopeCodes(makeValidEnvelope({ createdAt: "2026-12-05T12:00:00.001Z" }), BASELINE)).toEqual([
      "envelope_not_yet_valid",
    ]);
    expect(envelopeCodes(makeValidEnvelope({ createdAt: NOW_ISO }), BASELINE)).toEqual([]);
    expect(envelopeCodes(makeValidEnvelope({ payloadBytesLength: 0 }), BASELINE)).toEqual([
      "invalid_payload_length",
    ]);
  });
});

describe("performance budget", () => {
  it("validates 1,000 crypto envelopes and policies well within the latency budget", () => {
    const env = makeValidEnvelope();
    const start = performance.now();
    for (let i = 0; i < 1_000; i += 1) {
      const res = validateCryptoEnvelope(env, BASELINE, {
        nowIso: NOW_ISO,
        operation: "write",
      });
      if (!res.ok) throw new Error("unexpected failure in performance benchmark");
    }
    const elapsedMs = performance.now() - start;
    // Budget: 1,000 full inert-snapshot envelope+policy validations under 2,000 ms.
    expect(elapsedMs).toBeLessThan(2_000);
  });
});
