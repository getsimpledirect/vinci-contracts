import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import {
  ALGORITHM_STATUSES,
  CONSUMER_COMPATIBILITY_MATRIX,
  CRYPTO_ENVELOPE_SCHEMA_META,
  CRYPTO_POLICY_SCHEMA_META,
  CRYPTO_PURPOSES,
  DEFAULT_SYNTHETIC_CRYPTO_POLICY,
  SECURITY_TIERS,
  canReadEnvelope,
  isAlgorithmStatus,
  isCryptoPurpose,
  isEnvelopeEncodingFormat,
  isSecurityTier,
  negotiateAlgorithm,
  selectWriteAlgorithm,
  validateCryptoEnvelope,
  validateCryptoPolicy,
  type CryptoEnvelope,
  type CryptoPolicy,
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
      const selected = selectWriteAlgorithm(res.value, purpose, NOW_ISO);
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
      validateCryptoEnvelope(null, DEFAULT_SYNTHETIC_CRYPTO_POLICY, { nowIso: NOW_ISO }).ok,
    ).toBe(false);
    expect(
      validateCryptoEnvelope(makeValidEnvelope({ unexpected: "x" }), DEFAULT_SYNTHETIC_CRYPTO_POLICY, {
        nowIso: NOW_ISO,
      }).ok,
    ).toBe(false);
    expect(
      validateCryptoEnvelope(
        makeValidEnvelope({ payloadBytesLength: 2048 }),
        DEFAULT_SYNTHETIC_CRYPTO_POLICY,
        { nowIso: NOW_ISO },
      ).ok,
    ).toBe(false);
    expect(
      validateCryptoEnvelope(
        makeValidEnvelope({ payloadDigest: "NOT_HEX" }),
        DEFAULT_SYNTHETIC_CRYPTO_POLICY,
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
      validateCryptoEnvelope(rawWithProto, DEFAULT_SYNTHETIC_CRYPTO_POLICY, { nowIso: NOW_ISO }).ok,
    ).toBe(false);
    expect(canReadEnvelope(rawWithProto, DEFAULT_SYNTHETIC_CRYPTO_POLICY, NOW_ISO)).toBe(false);

    for (const hostileKey of ["__proto__", "constructor", "toString", "valueOf", "hasOwnProperty"]) {
      expect(
        validateCryptoEnvelope(
          makeValidEnvelope({ purpose: hostileKey }),
          DEFAULT_SYNTHETIC_CRYPTO_POLICY,
          { nowIso: NOW_ISO },
        ).ok,
      ).toBe(false);
      expect(
        validateCryptoEnvelope(
          makeValidEnvelope({ algorithmId: hostileKey }),
          DEFAULT_SYNTHETIC_CRYPTO_POLICY,
          { nowIso: NOW_ISO },
        ).ok,
      ).toBe(false);
      expect(
        selectWriteAlgorithm(DEFAULT_SYNTHETIC_CRYPTO_POLICY, hostileKey as never, NOW_ISO).ok,
      ).toBe(false);
      expect(
        negotiateAlgorithm([hostileKey], DEFAULT_SYNTHETIC_CRYPTO_POLICY, "kem", NOW_ISO).ok,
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
    const result = validateCryptoEnvelope(proxyEnvelope, DEFAULT_SYNTHETIC_CRYPTO_POLICY, {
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
      DEFAULT_SYNTHETIC_CRYPTO_POLICY,
      { nowIso: NOW_ISO },
    );
    expect(envRes.ok).toBe(false);
    if (!envRes.ok) expect(envRes.issues[0]?.code).toBe("unsupported_algorithm");

    expect(
      negotiateAlgorithm(["UNKNOWN-KEM-9000"], DEFAULT_SYNTHETIC_CRYPTO_POLICY, "kem", NOW_ISO).ok,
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
      DEFAULT_SYNTHETIC_CRYPTO_POLICY,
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
    const wrongExpected = validateCryptoEnvelope(sigEnv, DEFAULT_SYNTHETIC_CRYPTO_POLICY, {
      nowIso: NOW_ISO,
      expectedPurpose: "authorization",
    });
    expect(wrongExpected.ok).toBe(false);

    // Offering an AEAD algorithm when negotiating KEM fails with wrong_purpose.
    const negWrongPurpose = negotiateAlgorithm(
      ["AES-256-GCM"],
      DEFAULT_SYNTHETIC_CRYPTO_POLICY,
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
      DEFAULT_SYNTHETIC_CRYPTO_POLICY,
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
        DEFAULT_SYNTHETIC_CRYPTO_POLICY,
        DEFAULT_SYNTHETIC_CRYPTO_POLICY.expiresAt,
      ),
    ).toBe(false);
    expect(
      selectWriteAlgorithm(
        DEFAULT_SYNTHETIC_CRYPTO_POLICY,
        "kem",
        "2025-12-31T23:59:59.999Z",
      ).ok,
    ).toBe(false);
    expect(
      negotiateAlgorithm(
        ["X25519-ML-KEM-768"],
        DEFAULT_SYNTHETIC_CRYPTO_POLICY,
        "kem",
        "2027-06-01T00:00:00.000Z",
      ).ok,
    ).toBe(false);

    // Envelope expired even though policy is still valid.
    expect(
      canReadEnvelope(
        makeValidEnvelope({
          createdAt: "2026-12-01T00:00:00.000Z",
          expiresAt: "2026-12-05T12:00:00.000Z",
        }),
        DEFAULT_SYNTHETIC_CRYPTO_POLICY,
        NOW_ISO,
      ),
    ).toBe(false);
  });
});

describe("downgrade resistance and emergency algorithm disablement", () => {
  it("rejects classical downgrade attempts in writes and negotiation", () => {
    // Legacy classical X25519 cannot be written or negotiated when hybrid_pq is required.
    const writeLegacy = validateCryptoEnvelope(
      makeValidEnvelope({
        algorithmId: "X25519",
        domainSeparation: "vinci:kem:x25519:v1",
        payloadBytesLength: 32,
      }),
      DEFAULT_SYNTHETIC_CRYPTO_POLICY,
      { nowIso: NOW_ISO, operation: "write" },
    );
    expect(writeLegacy.ok).toBe(false);

    const negDowngrade = negotiateAlgorithm(
      ["X25519"],
      DEFAULT_SYNTHETIC_CRYPTO_POLICY,
      "kem",
      NOW_ISO,
    );
    expect(negDowngrade.ok).toBe(false);

    // Even if a classical algorithm is active in a custom policy, purposeMinimumTiers rejects it.
    const policyWithActiveClassical = clonePolicy({
      algorithms: DEFAULT_SYNTHETIC_CRYPTO_POLICY.algorithms.map((a) =>
        a.id === "X25519" ? { ...a, status: "active" } : a,
      ),
      preferredWriteAlgorithmIds: { kem: "X25519" },
    }) as unknown as CryptoPolicy;

    expect(selectWriteAlgorithm(policyWithActiveClassical, "kem", NOW_ISO).ok).toBe(false);
    const negClassicalFloor = negotiateAlgorithm(
      ["X25519"],
      policyWithActiveClassical,
      "kem",
      NOW_ISO,
    );
    expect(negClassicalFloor.ok).toBe(false);
    if (!negClassicalFloor.ok) {
      expect(negClassicalFloor.issues[0]?.code).toBe("downgrade_rejected");
    }
  });

  it("refuses emergency-disabled algorithms for reads, writes, and negotiation without silent downgrade", () => {
    const emergencyPolicy = clonePolicy({
      policyVersion: 2,
      algorithms: DEFAULT_SYNTHETIC_CRYPTO_POLICY.algorithms.map((a) =>
        a.id === "X25519-ML-KEM-768"
          ? {
              ...a,
              status: "disabled_emergency",
              emergencyDisabledAt: "2026-12-05T11:55:00.000Z",
            }
          : a,
      ),
    }) as unknown as CryptoPolicy;

    const disabledEnv = makeValidEnvelope({ policyVersion: 2 });
    expect(canReadEnvelope(disabledEnv, emergencyPolicy, NOW_ISO)).toBe(false);

    // Even archival override must never allow reading an emergency-disabled algorithm.
    const forcedRead = validateCryptoEnvelope(disabledEnv, emergencyPolicy, {
      nowIso: NOW_ISO,
      operation: "read",
      allowDeprecatedRead: true,
    });
    expect(forcedRead.ok).toBe(false);
    if (!forcedRead.ok) {
      expect(forcedRead.issues.some((i) => i.code === "emergency_disabled")).toBe(true);
    }

    // selectWriteAlgorithm refuses rather than silently downgrading away from preferred emergency-disabled algo.
    const writeSel = selectWriteAlgorithm(emergencyPolicy, "kem", NOW_ISO);
    expect(writeSel.ok).toBe(false);
    if (!writeSel.ok) expect(writeSel.issues[0]?.code).toBe("emergency_disabled");

    // Negotiation refuses silent downgrade from emergency-disabled pq/hybrid to an active classical fallback.
    const permissiveClassicalPolicy = clonePolicy({
      policyVersion: 2,
      minimumSecurityTier: "classical",
      purposeMinimumTiers: {},
      algorithms: DEFAULT_SYNTHETIC_CRYPTO_POLICY.algorithms.map((a) => {
        if (a.id === "ML-KEM-768") return { ...a, status: "disabled_emergency" };
        if (a.id === "X25519") return { ...a, status: "active" };
        return a;
      }),
    }) as unknown as CryptoPolicy;

    const negNoDowngrade = negotiateAlgorithm(
      ["ML-KEM-768", "X25519"],
      permissiveClassicalPolicy,
      "kem",
      NOW_ISO,
    );
    expect(negNoDowngrade.ok).toBe(false);
    if (!negNoDowngrade.ok) {
      expect(negNoDowngrade.issues[0]?.code).toBe("emergency_disabled");
    }
  });
});

describe("reads-first rollout, feature-flag write controls, deprecation, and rollback", () => {
  it("supports reads-first old/new compatibility and deprecation lifecycle", () => {
    const legacyKemEnvelope = makeValidEnvelope({
      envelopeId: "env-legacy-kem",
      algorithmId: "X25519",
      domainSeparation: "vinci:kem:x25519:v1",
      payloadBytesLength: 32,
    });
    const newKemEnvelope = makeValidEnvelope({
      envelopeId: "env-hybrid-kem",
      algorithmId: "X25519-ML-KEM-768",
      domainSeparation: "vinci:kem:x25519-mlkem768:v1",
      payloadBytesLength: 1088,
    });

    // Under reads-first policy, both old legacy_read_only and new active envelopes are readable.
    expect(canReadEnvelope(legacyKemEnvelope, DEFAULT_SYNTHETIC_CRYPTO_POLICY, NOW_ISO)).toBe(true);
    expect(canReadEnvelope(newKemEnvelope, DEFAULT_SYNTHETIC_CRYPTO_POLICY, NOW_ISO)).toBe(true);

    // New writes pick hybrid_pq, never legacy_read_only.
    const selected = selectWriteAlgorithm(DEFAULT_SYNTHETIC_CRYPTO_POLICY, "kem", NOW_ISO);
    expect(selected.ok).toBe(true);
    if (selected.ok) expect(selected.value.id).toBe("X25519-ML-KEM-768");

    // Turning off allowLegacyReads blocks legacy_read_only reads.
    const noLegacyPolicy = clonePolicy({ allowLegacyReads: false }) as unknown as CryptoPolicy;
    expect(canReadEnvelope(legacyKemEnvelope, noLegacyPolicy, NOW_ISO)).toBe(false);
    expect(canReadEnvelope(newKemEnvelope, noLegacyPolicy, NOW_ISO)).toBe(true);

    // Moving X25519 to deprecated blocks default reads, allowing only explicit archival recovery.
    const deprecatedPolicy = clonePolicy({
      algorithms: DEFAULT_SYNTHETIC_CRYPTO_POLICY.algorithms.map((a) =>
        a.id === "X25519"
          ? { ...a, status: "deprecated", deprecatedAt: "2026-12-01T00:00:00.000Z" }
          : a,
      ),
    }) as unknown as CryptoPolicy;
    expect(canReadEnvelope(legacyKemEnvelope, deprecatedPolicy, NOW_ISO)).toBe(false);
    expect(
      validateCryptoEnvelope(legacyKemEnvelope, deprecatedPolicy, {
        nowIso: NOW_ISO,
        operation: "read",
        allowDeprecatedRead: true,
      }).ok,
    ).toBe(true);
  });

  it("supports feature-flag write disablement and rollback with retained readers", () => {
    // Feature flag disables KEM writes while preserving reads.
    const writeGatedPolicy = clonePolicy({
      writeEnabledPurposes: ["signature", "aead", "key_wrap", "kdf", "trust_anchor", "authorization"],
    }) as unknown as CryptoPolicy;
    const writeGateRes = selectWriteAlgorithm(writeGatedPolicy, "kem", NOW_ISO);
    expect(writeGateRes.ok).toBe(false);
    if (!writeGateRes.ok) expect(writeGateRes.issues[0]?.code).toBe("write_disabled_by_policy");
    expect(canReadEnvelope(makeValidEnvelope(), writeGatedPolicy, NOW_ISO)).toBe(true);

    // Rollback scenario: writer flips preferred KEM from ML-KEM-768 back to X25519-ML-KEM-768,
    // retaining ML-KEM-768 as legacy_read_only so envelopes written before rollback remain readable.
    const rolledBackPolicy = clonePolicy({
      policyVersion: 3,
      preferredWriteAlgorithmIds: {
        ...DEFAULT_SYNTHETIC_CRYPTO_POLICY.preferredWriteAlgorithmIds,
        kem: "X25519-ML-KEM-768",
      },
      algorithms: DEFAULT_SYNTHETIC_CRYPTO_POLICY.algorithms.map((a) =>
        a.id === "ML-KEM-768" ? { ...a, status: "legacy_read_only" } : a,
      ),
    }) as unknown as CryptoPolicy;

    const writeAfterRollback = selectWriteAlgorithm(rolledBackPolicy, "kem", NOW_ISO);
    expect(writeAfterRollback.ok).toBe(true);
    if (writeAfterRollback.ok) expect(writeAfterRollback.value.id).toBe("X25519-ML-KEM-768");

    const preRollbackPqEnvelope: CryptoEnvelope = {
      schemaVersion: 1,
      envelopeId: "env-pre-rollback-pq",
      purpose: "kem",
      algorithmId: "ML-KEM-768",
      keyId: "key-synthetic-2",
      policyId: DEFAULT_SYNTHETIC_CRYPTO_POLICY.policyId,
      policyVersion: 3,
      domainSeparation: "vinci:kem:mlkem768:v1",
      createdAt: "2026-12-05T11:45:00.000Z",
      encodingFormat: "synthetic-v1",
      payloadBytesLength: 1088,
    };
    expect(canReadEnvelope(preRollbackPqEnvelope, rolledBackPolicy, NOW_ISO)).toBe(true);
  });
});

describe("performance budget", () => {
  it("validates 1,000 crypto envelopes and policies well within the latency budget", () => {
    const env = makeValidEnvelope();
    const start = performance.now();
    for (let i = 0; i < 1_000; i += 1) {
      const res = validateCryptoEnvelope(env, DEFAULT_SYNTHETIC_CRYPTO_POLICY, {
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
