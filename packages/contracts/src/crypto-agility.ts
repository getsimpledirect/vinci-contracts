import { hasField, toPlainRecord, type PlainRecord } from "./plain-record.ts";
import { fail, ok, type ValidationIssue, type ValidationResult } from "./result.ts";
import {
  isCanonicalTimestamp,
  isDigest,
  isIdentifier,
  isNonBlankText,
  safeLabel,
} from "./scalars.ts";
import type { SchemaMeta } from "./schema-meta.ts";

/**
 * Cryptographic agility contracts for Vinci (PLAT-143, OPS-107).
 *
 * This module defines typed, versioned schemas and fail-closed policy/envelope
 * validation at Layer 0 (`@getsimpledirect/vinci-contracts`). It performs NO
 * cryptographic operations, key generation, or signature verification — raw
 * primitives belong in maintained standards-based libraries used by higher
 * layers (PLAT-132, PLAT-134).
 */

/**
 * Separated cryptographic concerns. A key or algorithm approved for one purpose
 * must never be reused for another.
 */
export const CRYPTO_PURPOSES = [
  "kem",
  "signature",
  "aead",
  "key_wrap",
  "kdf",
  "trust_anchor",
  "authorization",
] as const;

export type CryptoPurpose = (typeof CRYPTO_PURPOSES)[number];

/**
 * Lifecycle state of an algorithm in a {@link CryptoPolicy}.
 *
 * - `active`: permitted for writes, reads, and negotiation.
 * - `legacy_read_only`: forbidden for writes and negotiation; permitted for reads
 *   when `allowLegacyReads` is true.
 * - `deprecated`: forbidden for writes and negotiation; refused by default on
 *   reads unless explicit archival recovery is requested.
 * - `disabled_emergency`: immediately refused for ALL operations with no silent
 *   downgrade and no override flag.
 */
export const ALGORITHM_STATUSES = [
  "active",
  "legacy_read_only",
  "deprecated",
  "disabled_emergency",
] as const;

export type AlgorithmStatus = (typeof ALGORITHM_STATUSES)[number];

/** Ordered security tiers from classical to hybrid post-quantum to pure PQ. */
export const SECURITY_TIERS = ["classical", "hybrid_pq", "pq"] as const;

export type SecurityTier = (typeof SECURITY_TIERS)[number];

/** Supported wire/envelope serialization encodings. */
export const ENVELOPE_ENCODING_FORMATS = [
  "base64url",
  "cose",
  "jwe",
  "synthetic-v1",
] as const;

export type EnvelopeEncodingFormat = (typeof ENVELOPE_ENCODING_FORMATS)[number];

const SECURITY_TIER_RANK: Readonly<Record<SecurityTier, number>> = Object.freeze(
  Object.assign(Object.create(null) as Record<SecurityTier, number>, {
    classical: 1,
    hybrid_pq: 2,
    pq: 3,
  }),
);

const DOMAIN_SEPARATION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.:/_-]{2,127}$/;

export function isCryptoPurpose(value: unknown): value is CryptoPurpose {
  return typeof value === "string" && (CRYPTO_PURPOSES as readonly string[]).includes(value);
}

export function isAlgorithmStatus(value: unknown): value is AlgorithmStatus {
  return typeof value === "string" && (ALGORITHM_STATUSES as readonly string[]).includes(value);
}

export function isSecurityTier(value: unknown): value is SecurityTier {
  return typeof value === "string" && (SECURITY_TIERS as readonly string[]).includes(value);
}

export function isEnvelopeEncodingFormat(value: unknown): value is EnvelopeEncodingFormat {
  return (
    typeof value === "string" && (ENVELOPE_ENCODING_FORMATS as readonly string[]).includes(value)
  );
}

export interface AlgorithmRegistryEntry {
  readonly id: string;
  readonly purpose: CryptoPurpose;
  readonly securityTier: SecurityTier;
  readonly status: AlgorithmStatus;
  readonly standardsRef: string;
  readonly domainSeparationTag: string;
  readonly keyBits: number;
  readonly maxSignatureOrTagBytes?: number;
  readonly maxCiphertextBytes?: number;
  readonly retentionDays: number;
  readonly introducedAt: string;
  readonly deprecatedAt?: string;
  readonly emergencyDisabledAt?: string;
}

export interface CryptoPolicy {
  readonly schemaVersion: 1;
  readonly policyId: string;
  readonly policyVersion: number;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly minimumSecurityTier: SecurityTier;
  readonly purposeMinimumTiers?: Readonly<Partial<Record<CryptoPurpose, SecurityTier>>>;
  readonly allowLegacyReads: boolean;
  readonly requireDomainSeparation: boolean;
  readonly writeEnabledPurposes: readonly CryptoPurpose[];
  readonly preferredWriteAlgorithmIds?: Readonly<Partial<Record<CryptoPurpose, string>>>;
  readonly algorithms: readonly AlgorithmRegistryEntry[];
  readonly issuerKeyId: string;
}

export interface CryptoEnvelope {
  readonly schemaVersion: 1;
  readonly envelopeId: string;
  readonly purpose: CryptoPurpose;
  readonly algorithmId: string;
  readonly keyId: string;
  readonly policyId: string;
  readonly policyVersion: number;
  readonly domainSeparation: string;
  readonly createdAt: string;
  readonly expiresAt?: string;
  readonly payloadDigest?: string;
  readonly encodingFormat: EnvelopeEncodingFormat;
  readonly payloadBytesLength: number;
}

export interface ValidateCryptoEnvelopeOptions {
  readonly nowIso: string;
  readonly operation?: "read" | "write";
  readonly expectedPurpose?: CryptoPurpose;
  readonly expectedDomainSeparation?: string;
  readonly minimumSecurityTier?: SecurityTier;
  readonly allowDeprecatedRead?: boolean;
}

export interface NegotiateAlgorithmOptions {
  readonly minimumSecurityTier?: SecurityTier;
  readonly expectedAlgorithmId?: string;
  readonly rejectIfAnyOfferedEmergencyDisabled?: boolean;
}

export interface ConsumerCompatibilityEntry {
  readonly surface: string;
  readonly packageOrRepo: string;
  readonly contractsVersionPinned: string;
  readonly runtimeConstraint: string;
  readonly readerStatus: "not_started" | "reader_ready" | "pinned_legacy";
  readonly writerGate: "disabled" | "feature_flagged" | "legacy_only";
  readonly stage: "inventoried" | "implemented" | "deployed" | "verified";
  readonly linkedIssue: string;
  readonly notes: string;
}

export const CRYPTO_POLICY_SCHEMA_META: SchemaMeta = {
  id: "vinci.contracts.crypto-policy",
  version: 1,
  compatibility: "additive-only",
  unknownFields: "reject",
  malformedData: "fail-closed",
  migration: "none",
};

export const CRYPTO_ENVELOPE_SCHEMA_META: SchemaMeta = {
  id: "vinci.contracts.crypto-envelope",
  version: 1,
  compatibility: "frozen",
  unknownFields: "reject",
  malformedData: "fail-closed",
  migration: "none",
};

const POLICY_KNOWN_FIELDS = new Set([
  "schemaVersion",
  "policyId",
  "policyVersion",
  "issuedAt",
  "expiresAt",
  "minimumSecurityTier",
  "purposeMinimumTiers",
  "allowLegacyReads",
  "requireDomainSeparation",
  "writeEnabledPurposes",
  "preferredWriteAlgorithmIds",
  "algorithms",
  "issuerKeyId",
]);

const ALGORITHM_KNOWN_FIELDS = new Set([
  "id",
  "purpose",
  "securityTier",
  "status",
  "standardsRef",
  "domainSeparationTag",
  "keyBits",
  "maxSignatureOrTagBytes",
  "maxCiphertextBytes",
  "retentionDays",
  "introducedAt",
  "deprecatedAt",
  "emergencyDisabledAt",
]);

const ENVELOPE_KNOWN_FIELDS = new Set([
  "schemaVersion",
  "envelopeId",
  "purpose",
  "algorithmId",
  "keyId",
  "policyId",
  "policyVersion",
  "domainSeparation",
  "createdAt",
  "expiresAt",
  "payloadDigest",
  "encodingFormat",
  "payloadBytesLength",
]);

const ENVELOPE_OPTIONS_KNOWN_FIELDS = new Set([
  "nowIso",
  "operation",
  "expectedPurpose",
  "expectedDomainSeparation",
  "minimumSecurityTier",
  "allowDeprecatedRead",
]);

const NEGOTIATE_OPTIONS_KNOWN_FIELDS = new Set([
  "minimumSecurityTier",
  "expectedAlgorithmId",
  "rejectIfAnyOfferedEmergencyDisabled",
]);

function issue(path: string, code: string, message: string): ValidationIssue {
  return { path, code, message };
}

function rejectUnknownFields(
  record: PlainRecord,
  allowed: ReadonlySet<string>,
  basePath: string,
  issues: ValidationIssue[],
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      issues.push(
        issue(
          `${basePath}/${key}`,
          "unknown_field",
          `field "${safeLabel(key)}" is not permitted in this schema`,
        ),
      );
    }
  }
}

function isPlainRecordValue(value: unknown): value is PlainRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function tierRank(tier: SecurityTier): number {
  return SECURITY_TIER_RANK[tier];
}

function effectiveMinTierRank(policy: CryptoPolicy, purpose: CryptoPurpose, extra?: SecurityTier): number {
  let rank = tierRank(policy.minimumSecurityTier);
  if (policy.purposeMinimumTiers !== undefined && Object.hasOwn(policy.purposeMinimumTiers, purpose)) {
    const purposeMin = policy.purposeMinimumTiers[purpose];
    if (purposeMin !== undefined) {
      rank = Math.max(rank, tierRank(purposeMin));
    }
  }
  if (extra !== undefined) {
    rank = Math.max(rank, tierRank(extra));
  }
  return rank;
}

function validateAlgorithmEntry(
  rawEntry: unknown,
  path: string,
  issues: ValidationIssue[],
): AlgorithmRegistryEntry | undefined {
  if (!isPlainRecordValue(rawEntry)) {
    issues.push(issue(path, "invalid_record", "algorithm entry must be an object"));
    return undefined;
  }
  rejectUnknownFields(rawEntry, ALGORITHM_KNOWN_FIELDS, path, issues);

  if (!isIdentifier(rawEntry.id)) {
    issues.push(issue(`${path}/id`, "invalid_id", "algorithm id must be a valid identifier"));
  }
  if (!isCryptoPurpose(rawEntry.purpose)) {
    issues.push(
      issue(`${path}/purpose`, "invalid_purpose", "algorithm purpose must be a known CRYPTO_PURPOSES member"),
    );
  }
  if (!isSecurityTier(rawEntry.securityTier)) {
    issues.push(
      issue(
        `${path}/securityTier`,
        "invalid_security_tier",
        "securityTier must be classical, hybrid_pq, or pq",
      ),
    );
  }
  if (!isAlgorithmStatus(rawEntry.status)) {
    issues.push(
      issue(
        `${path}/status`,
        "invalid_algorithm_status",
        "status must be active, legacy_read_only, deprecated, or disabled_emergency",
      ),
    );
  }
  if (!isNonBlankText(rawEntry.standardsRef)) {
    issues.push(
      issue(`${path}/standardsRef`, "invalid_text", "standardsRef must cite a concrete standard or RFC"),
    );
  }
  if (
    typeof rawEntry.domainSeparationTag !== "string"
    || !DOMAIN_SEPARATION_PATTERN.test(rawEntry.domainSeparationTag)
  ) {
    issues.push(
      issue(
        `${path}/domainSeparationTag`,
        "invalid_domain_separation",
        "domainSeparationTag must be a non-whitespace domain tag",
      ),
    );
  }
  if (!isPositiveInteger(rawEntry.keyBits) || rawEntry.keyBits < 64 || rawEntry.keyBits > 65536) {
    issues.push(
      issue(`${path}/keyBits`, "invalid_key_bits", "keyBits must be an integer between 64 and 65536"),
    );
  }
  if (
    !isNonNegativeInteger(rawEntry.retentionDays)
    || rawEntry.retentionDays > 36_500
  ) {
    issues.push(
      issue(
        `${path}/retentionDays`,
        "invalid_retention_days",
        "retentionDays must be an integer between 0 and 36500",
      ),
    );
  }
  if (!isCanonicalTimestamp(rawEntry.introducedAt)) {
    issues.push(
      issue(`${path}/introducedAt`, "invalid_timestamp", "introducedAt must be a canonical UTC timestamp"),
    );
  }

  const hasMaxSig = hasField(rawEntry, "maxSignatureOrTagBytes");
  if (hasMaxSig && !isPositiveInteger(rawEntry.maxSignatureOrTagBytes)) {
    issues.push(
      issue(
        `${path}/maxSignatureOrTagBytes`,
        "invalid_bound",
        "maxSignatureOrTagBytes must be a positive integer",
      ),
    );
  }
  const hasMaxCt = hasField(rawEntry, "maxCiphertextBytes");
  if (hasMaxCt && !isPositiveInteger(rawEntry.maxCiphertextBytes)) {
    issues.push(
      issue(
        `${path}/maxCiphertextBytes`,
        "invalid_bound",
        "maxCiphertextBytes must be a positive integer",
      ),
    );
  }
  const hasDeprecatedAt = hasField(rawEntry, "deprecatedAt");
  if (hasDeprecatedAt && !isCanonicalTimestamp(rawEntry.deprecatedAt)) {
    issues.push(
      issue(`${path}/deprecatedAt`, "invalid_timestamp", "deprecatedAt must be a canonical UTC timestamp"),
    );
  }
  const hasEmergencyAt = hasField(rawEntry, "emergencyDisabledAt");
  if (hasEmergencyAt && !isCanonicalTimestamp(rawEntry.emergencyDisabledAt)) {
    issues.push(
      issue(
        `${path}/emergencyDisabledAt`,
        "invalid_timestamp",
        "emergencyDisabledAt must be a canonical UTC timestamp",
      ),
    );
  }

  if (
    !isIdentifier(rawEntry.id)
    || !isCryptoPurpose(rawEntry.purpose)
    || !isSecurityTier(rawEntry.securityTier)
    || !isAlgorithmStatus(rawEntry.status)
    || !isNonBlankText(rawEntry.standardsRef)
    || typeof rawEntry.domainSeparationTag !== "string"
    || !DOMAIN_SEPARATION_PATTERN.test(rawEntry.domainSeparationTag)
    || !isPositiveInteger(rawEntry.keyBits)
    || rawEntry.keyBits < 64
    || rawEntry.keyBits > 65536
    || !isNonNegativeInteger(rawEntry.retentionDays)
    || rawEntry.retentionDays > 36_500
    || !isCanonicalTimestamp(rawEntry.introducedAt)
    || (hasMaxSig && !isPositiveInteger(rawEntry.maxSignatureOrTagBytes))
    || (hasMaxCt && !isPositiveInteger(rawEntry.maxCiphertextBytes))
    || (hasDeprecatedAt && !isCanonicalTimestamp(rawEntry.deprecatedAt))
    || (hasEmergencyAt && !isCanonicalTimestamp(rawEntry.emergencyDisabledAt))
  ) {
    return undefined;
  }

  return Object.freeze({
    id: rawEntry.id,
    purpose: rawEntry.purpose,
    securityTier: rawEntry.securityTier,
    status: rawEntry.status,
    standardsRef: rawEntry.standardsRef,
    domainSeparationTag: rawEntry.domainSeparationTag,
    keyBits: rawEntry.keyBits,
    ...(hasMaxSig ? { maxSignatureOrTagBytes: rawEntry.maxSignatureOrTagBytes as number } : {}),
    ...(hasMaxCt ? { maxCiphertextBytes: rawEntry.maxCiphertextBytes as number } : {}),
    retentionDays: rawEntry.retentionDays,
    introducedAt: rawEntry.introducedAt,
    ...(hasDeprecatedAt ? { deprecatedAt: rawEntry.deprecatedAt as string } : {}),
    ...(hasEmergencyAt ? { emergencyDisabledAt: rawEntry.emergencyDisabledAt as string } : {}),
  });
}

/**
 * Validate a {@link CryptoPolicy} record against a canonical validation timestamp.
 *
 * Fails closed on malformed structures, hostile keys, unknown fields,
 * duplicate algorithm IDs, wrong-purpose algorithm preferences, or expired /
 * not-yet-valid policy windows (`nowIso >= expiresAt` or `nowIso < issuedAt`).
 */
export function validateCryptoPolicy(
  raw: unknown,
  nowIso: string,
): ValidationResult<CryptoPolicy> {
  const plain = toPlainRecord(raw);
  if (!plain.ok) return plain;
  const record = plain.value;
  const issues: ValidationIssue[] = [];

  if (!isCanonicalTimestamp(nowIso)) {
    issues.push(
      issue("/nowIso", "invalid_validation_time", "policy validation requires a canonical UTC timestamp"),
    );
  }

  rejectUnknownFields(record, POLICY_KNOWN_FIELDS, "", issues);

  if (record.schemaVersion !== CRYPTO_POLICY_SCHEMA_META.version) {
    issues.push(
      issue("/schemaVersion", "schema_version_mismatch", "unsupported crypto policy schema version"),
    );
  }
  if (!isIdentifier(record.policyId)) {
    issues.push(issue("/policyId", "invalid_id", "policyId must be a valid identifier"));
  }
  if (!isPositiveInteger(record.policyVersion)) {
    issues.push(
      issue("/policyVersion", "invalid_policy_version", "policyVersion must be a positive integer"),
    );
  }
  if (!isIdentifier(record.issuerKeyId)) {
    issues.push(issue("/issuerKeyId", "invalid_id", "issuerKeyId must be a valid identifier"));
  }

  const validIssued = isCanonicalTimestamp(record.issuedAt);
  const validExpires = isCanonicalTimestamp(record.expiresAt);
  if (!validIssued) {
    issues.push(issue("/issuedAt", "invalid_timestamp", "issuedAt must be a canonical UTC timestamp"));
  }
  if (!validExpires) {
    issues.push(issue("/expiresAt", "invalid_timestamp", "expiresAt must be a canonical UTC timestamp"));
  }
  if (validIssued && validExpires && Date.parse(record.expiresAt as string) <= Date.parse(record.issuedAt as string)) {
    issues.push(
      issue("/expiresAt", "invalid_time_order", "expiresAt must be strictly after issuedAt"),
    );
  }
  if (isCanonicalTimestamp(nowIso) && validIssued) {
    if (Date.parse(nowIso) < Date.parse(record.issuedAt as string)) {
      issues.push(
        issue("/issuedAt", "policy_not_yet_valid", "policy is not yet valid at the supplied timestamp"),
      );
    }
  }
  if (isCanonicalTimestamp(nowIso) && validExpires) {
    if (Date.parse(nowIso) >= Date.parse(record.expiresAt as string)) {
      issues.push(
        issue("/expiresAt", "policy_expired", "policy has expired at the supplied timestamp"),
      );
    }
  }

  if (!isSecurityTier(record.minimumSecurityTier)) {
    issues.push(
      issue(
        "/minimumSecurityTier",
        "invalid_security_tier",
        "minimumSecurityTier must be classical, hybrid_pq, or pq",
      ),
    );
  }
  if (typeof record.allowLegacyReads !== "boolean") {
    issues.push(
      issue("/allowLegacyReads", "invalid_boolean", "allowLegacyReads must be a boolean"),
    );
  }
  if (typeof record.requireDomainSeparation !== "boolean") {
    issues.push(
      issue(
        "/requireDomainSeparation",
        "invalid_boolean",
        "requireDomainSeparation must be a boolean",
      ),
    );
  }

  const writeEnabledPurposes: CryptoPurpose[] = [];
  if (!Array.isArray(record.writeEnabledPurposes)) {
    issues.push(
      issue("/writeEnabledPurposes", "invalid_array", "writeEnabledPurposes must be an array"),
    );
  } else {
    const seenPurposes = new Set<CryptoPurpose>();
    record.writeEnabledPurposes.forEach((entry, index) => {
      if (!isCryptoPurpose(entry)) {
        issues.push(
          issue(
            `/writeEnabledPurposes/${index}`,
            "invalid_purpose",
            "writeEnabledPurposes entries must be known CRYPTO_PURPOSES members",
          ),
        );
        return;
      }
      if (seenPurposes.has(entry)) {
        issues.push(
          issue(
            `/writeEnabledPurposes/${index}`,
            "duplicate_purpose",
            `duplicate purpose "${entry}" in writeEnabledPurposes`,
          ),
        );
        return;
      }
      seenPurposes.add(entry);
      writeEnabledPurposes.push(entry);
    });
  }

  const algorithms: AlgorithmRegistryEntry[] = [];
  const byId = new Map<string, AlgorithmRegistryEntry>();
  if (!Array.isArray(record.algorithms) || record.algorithms.length === 0) {
    issues.push(
      issue("/algorithms", "invalid_algorithms", "algorithms must be a non-empty array"),
    );
  } else {
    record.algorithms.forEach((entry, index) => {
      const validated = validateAlgorithmEntry(entry, `/algorithms/${index}`, issues);
      if (validated !== undefined) {
        if (byId.has(validated.id)) {
          issues.push(
            issue(
              `/algorithms/${index}/id`,
              "duplicate_algorithm_id",
              `duplicate algorithm id "${validated.id}"`,
            ),
          );
          return;
        }
        byId.set(validated.id, validated);
        algorithms.push(validated);
      }
    });
  }

  let purposeMinimumTiers: Partial<Record<CryptoPurpose, SecurityTier>> | undefined;
  const hasPurposeMinimumTiers = hasField(record, "purposeMinimumTiers");
  if (hasPurposeMinimumTiers) {
    if (!isPlainRecordValue(record.purposeMinimumTiers)) {
      issues.push(
        issue("/purposeMinimumTiers", "invalid_record", "purposeMinimumTiers must be an object"),
      );
    } else {
      const parsedTiers: Partial<Record<CryptoPurpose, SecurityTier>> = Object.create(null);
      for (const [key, value] of Object.entries(record.purposeMinimumTiers)) {
        if (!isCryptoPurpose(key)) {
          issues.push(
            issue(
              `/purposeMinimumTiers/${key}`,
              "invalid_purpose",
              "purposeMinimumTiers keys must be known CRYPTO_PURPOSES members",
            ),
          );
          continue;
        }
        if (!isSecurityTier(value)) {
          issues.push(
            issue(
              `/purposeMinimumTiers/${key}`,
              "invalid_security_tier",
              "purposeMinimumTiers values must be classical, hybrid_pq, or pq",
            ),
          );
          continue;
        }
        parsedTiers[key] = value;
      }
      purposeMinimumTiers = Object.freeze(parsedTiers);
    }
  }

  let preferredWriteAlgorithmIds: Partial<Record<CryptoPurpose, string>> | undefined;
  const hasPreferredIds = hasField(record, "preferredWriteAlgorithmIds");
  if (hasPreferredIds) {
    if (!isPlainRecordValue(record.preferredWriteAlgorithmIds)) {
      issues.push(
        issue(
          "/preferredWriteAlgorithmIds",
          "invalid_record",
          "preferredWriteAlgorithmIds must be an object",
        ),
      );
    } else {
      const parsedPrefs: Partial<Record<CryptoPurpose, string>> = Object.create(null);
      for (const [key, value] of Object.entries(record.preferredWriteAlgorithmIds)) {
        if (!isCryptoPurpose(key)) {
          issues.push(
            issue(
              `/preferredWriteAlgorithmIds/${key}`,
              "invalid_purpose",
              "preferredWriteAlgorithmIds keys must be known CRYPTO_PURPOSES members",
            ),
          );
          continue;
        }
        if (!isIdentifier(value)) {
          issues.push(
            issue(
              `/preferredWriteAlgorithmIds/${key}`,
              "invalid_id",
              "preferredWriteAlgorithmIds values must be valid identifiers",
            ),
          );
          continue;
        }
        const entry = byId.get(value);
        if (entry === undefined) {
          issues.push(
            issue(
              `/preferredWriteAlgorithmIds/${key}`,
              "unknown_algorithm_reference",
              `preferred algorithm "${value}" is not registered in policy.algorithms`,
            ),
          );
          continue;
        }
        if (entry.purpose !== key) {
          issues.push(
            issue(
              `/preferredWriteAlgorithmIds/${key}`,
              "wrong_purpose",
              `preferred algorithm "${value}" is registered for "${entry.purpose}", not "${key}"`,
            ),
          );
          continue;
        }
        parsedPrefs[key] = value;
      }
      preferredWriteAlgorithmIds = Object.freeze(parsedPrefs);
    }
  }

  if (issues.length > 0) return fail(issues);

  return ok(
    Object.freeze({
      schemaVersion: 1,
      policyId: record.policyId as string,
      policyVersion: record.policyVersion as number,
      issuedAt: record.issuedAt as string,
      expiresAt: record.expiresAt as string,
      minimumSecurityTier: record.minimumSecurityTier as SecurityTier,
      ...(hasPurposeMinimumTiers && purposeMinimumTiers !== undefined
        ? { purposeMinimumTiers }
        : {}),
      allowLegacyReads: record.allowLegacyReads as boolean,
      requireDomainSeparation: record.requireDomainSeparation as boolean,
      writeEnabledPurposes: Object.freeze(writeEnabledPurposes),
      ...(hasPreferredIds && preferredWriteAlgorithmIds !== undefined
        ? { preferredWriteAlgorithmIds }
        : {}),
      algorithms: Object.freeze(algorithms),
      issuerKeyId: record.issuerKeyId as string,
    }),
    {},
  );
}

/**
 * Validate a {@link CryptoEnvelope} against a validated {@link CryptoPolicy}
 * and canonical timestamp options.
 *
 * Enforces purpose binding, domain separation, policy version matching,
 * payload/signature size bounds, emergency disablement refusal (never bypassed),
 * and read/write lifecycle rules without silent downgrade.
 */
export function validateCryptoEnvelope(
  raw: unknown,
  policy: CryptoPolicy,
  options: ValidateCryptoEnvelopeOptions,
): ValidationResult<CryptoEnvelope> {
  const plain = toPlainRecord(raw);
  if (!plain.ok) return plain;
  const record = plain.value;

  if (options === undefined) {
    return fail([
      issue("/options", "missing_validation_options", "options with canonical nowIso are required"),
    ]);
  }
  const plainOptions = toPlainRecord(options);
  if (!plainOptions.ok) {
    return fail(
      plainOptions.issues.map((item) =>
        issue(`/options${item.path}`, item.code, item.message),
      ),
    );
  }
  const opts = plainOptions.value;
  const issues: ValidationIssue[] = [];
  rejectUnknownFields(opts, ENVELOPE_OPTIONS_KNOWN_FIELDS, "/options", issues);

  const nowIso = opts.nowIso;
  if (!isCanonicalTimestamp(nowIso)) {
    issues.push(
      issue(
        "/options/nowIso",
        "invalid_validation_time",
        "envelope validation requires a canonical UTC nowIso",
      ),
    );
  }

  const operation = hasField(opts, "operation") ? opts.operation : "read";
  if (operation !== "read" && operation !== "write") {
    issues.push(
      issue("/options/operation", "invalid_operation", 'operation must be "read" or "write"'),
    );
  }
  if (hasField(opts, "expectedPurpose") && !isCryptoPurpose(opts.expectedPurpose)) {
    issues.push(
      issue(
        "/options/expectedPurpose",
        "invalid_purpose",
        "expectedPurpose must be a known CRYPTO_PURPOSES member",
      ),
    );
  }
  if (
    hasField(opts, "expectedDomainSeparation")
    && (typeof opts.expectedDomainSeparation !== "string"
      || !DOMAIN_SEPARATION_PATTERN.test(opts.expectedDomainSeparation))
  ) {
    issues.push(
      issue(
        "/options/expectedDomainSeparation",
        "invalid_domain_separation",
        "expectedDomainSeparation must be a valid domain tag",
      ),
    );
  }
  if (hasField(opts, "minimumSecurityTier") && !isSecurityTier(opts.minimumSecurityTier)) {
    issues.push(
      issue(
        "/options/minimumSecurityTier",
        "invalid_security_tier",
        "minimumSecurityTier must be classical, hybrid_pq, or pq",
      ),
    );
  }
  if (hasField(opts, "allowDeprecatedRead") && typeof opts.allowDeprecatedRead !== "boolean") {
    issues.push(
      issue(
        "/options/allowDeprecatedRead",
        "invalid_boolean",
        "allowDeprecatedRead must be a boolean",
      ),
    );
  }

  const validatedPolicy = validateCryptoPolicy(policy, typeof nowIso === "string" ? nowIso : "");
  if (!validatedPolicy.ok) {
    for (const item of validatedPolicy.issues) {
      issues.push(issue(`/policy${item.path}`, item.code, item.message));
    }
  }

  rejectUnknownFields(record, ENVELOPE_KNOWN_FIELDS, "", issues);

  if (record.schemaVersion !== CRYPTO_ENVELOPE_SCHEMA_META.version) {
    issues.push(
      issue("/schemaVersion", "schema_version_mismatch", "unsupported crypto envelope schema version"),
    );
  }
  if (!isIdentifier(record.envelopeId)) {
    issues.push(issue("/envelopeId", "invalid_id", "envelopeId must be a valid identifier"));
  }
  if (!isCryptoPurpose(record.purpose)) {
    issues.push(
      issue("/purpose", "invalid_purpose", "purpose must be a known CRYPTO_PURPOSES member"),
    );
  } else if (
    hasField(opts, "expectedPurpose")
    && isCryptoPurpose(opts.expectedPurpose)
    && record.purpose !== opts.expectedPurpose
  ) {
    issues.push(
      issue(
        "/purpose",
        "wrong_purpose",
        `envelope purpose "${record.purpose}" does not match expected "${opts.expectedPurpose}"`,
      ),
    );
  }
  if (!isIdentifier(record.algorithmId)) {
    issues.push(issue("/algorithmId", "invalid_id", "algorithmId must be a valid identifier"));
  }
  if (!isIdentifier(record.keyId)) {
    issues.push(issue("/keyId", "invalid_id", "keyId must be a valid identifier"));
  }
  if (!isIdentifier(record.policyId)) {
    issues.push(issue("/policyId", "invalid_id", "policyId must be a valid identifier"));
  }
  if (!isPositiveInteger(record.policyVersion)) {
    issues.push(
      issue("/policyVersion", "invalid_policy_version", "policyVersion must be a positive integer"),
    );
  }
  if (
    typeof record.domainSeparation !== "string"
    || !DOMAIN_SEPARATION_PATTERN.test(record.domainSeparation)
  ) {
    issues.push(
      issue(
        "/domainSeparation",
        "invalid_domain_separation",
        "domainSeparation must be a non-whitespace domain tag",
      ),
    );
  } else if (
    hasField(opts, "expectedDomainSeparation")
    && typeof opts.expectedDomainSeparation === "string"
    && record.domainSeparation !== opts.expectedDomainSeparation
  ) {
    issues.push(
      issue(
        "/domainSeparation",
        "domain_separation_mismatch",
        "envelope domainSeparation does not match expectedDomainSeparation",
      ),
    );
  }

  const validCreatedAt = isCanonicalTimestamp(record.createdAt);
  if (!validCreatedAt) {
    issues.push(issue("/createdAt", "invalid_timestamp", "createdAt must be a canonical UTC timestamp"));
  }
  const hasExpiresAt = hasField(record, "expiresAt");
  const validExpiresAt = hasExpiresAt && isCanonicalTimestamp(record.expiresAt);
  if (hasExpiresAt && !validExpiresAt) {
    issues.push(issue("/expiresAt", "invalid_timestamp", "expiresAt must be a canonical UTC timestamp"));
  }
  if (
    validCreatedAt
    && validExpiresAt
    && Date.parse(record.expiresAt as string) <= Date.parse(record.createdAt as string)
  ) {
    issues.push(
      issue("/expiresAt", "invalid_time_order", "envelope expiresAt must be strictly after createdAt"),
    );
  }
  if (validExpiresAt && isCanonicalTimestamp(nowIso)) {
    if (Date.parse(nowIso) >= Date.parse(record.expiresAt as string)) {
      issues.push(
        issue("/expiresAt", "envelope_expired", "envelope has expired at the supplied timestamp"),
      );
    }
  }

  const hasPayloadDigest = hasField(record, "payloadDigest");
  if (hasPayloadDigest && !isDigest(record.payloadDigest)) {
    issues.push(
      issue("/payloadDigest", "invalid_digest", "payloadDigest must be lowercase 64-hex sha256"),
    );
  }
  if (!isEnvelopeEncodingFormat(record.encodingFormat)) {
    issues.push(
      issue(
        "/encodingFormat",
        "invalid_encoding_format",
        "encodingFormat must be base64url, cose, jwe, or synthetic-v1",
      ),
    );
  }
  if (!isNonNegativeInteger(record.payloadBytesLength)) {
    issues.push(
      issue(
        "/payloadBytesLength",
        "invalid_payload_length",
        "payloadBytesLength must be a non-negative integer",
      ),
    );
  }

  if (validatedPolicy.ok && isIdentifier(record.policyId) && isPositiveInteger(record.policyVersion)) {
    const validPolicy = validatedPolicy.value;
    if (
      record.policyId !== validPolicy.policyId
      || record.policyVersion !== validPolicy.policyVersion
    ) {
      issues.push(
        issue(
          "/policyVersion",
          "policy_version_mismatch",
          "envelope policyId/policyVersion does not match the active policy",
        ),
      );
    }

    if (isIdentifier(record.algorithmId)) {
      const algoMap = new Map<string, AlgorithmRegistryEntry>(
        validPolicy.algorithms.map((entry) => [entry.id, entry]),
      );
      const entry = algoMap.get(record.algorithmId);
      if (entry === undefined) {
        issues.push(
          issue(
            "/algorithmId",
            "unsupported_algorithm",
            `algorithm "${record.algorithmId}" is not in policy registry`,
          ),
        );
      } else {
        if (isCryptoPurpose(record.purpose) && entry.purpose !== record.purpose) {
          issues.push(
            issue(
              "/purpose",
              "wrong_purpose",
              `algorithm "${entry.id}" is registered for "${entry.purpose}", not "${record.purpose}"`,
            ),
          );
        }
        if (
          validPolicy.requireDomainSeparation
          && typeof record.domainSeparation === "string"
          && record.domainSeparation !== entry.domainSeparationTag
        ) {
          issues.push(
            issue(
              "/domainSeparation",
              "domain_separation_mismatch",
              `domainSeparation must equal "${entry.domainSeparationTag}" for algorithm "${entry.id}"`,
            ),
          );
        }
        if (isNonNegativeInteger(record.payloadBytesLength)) {
          if (
            entry.maxCiphertextBytes !== undefined
            && record.payloadBytesLength > entry.maxCiphertextBytes
          ) {
            issues.push(
              issue(
                "/payloadBytesLength",
                "payload_exceeds_algorithm_bound",
                `payloadBytesLength exceeds maxCiphertextBytes (${entry.maxCiphertextBytes})`,
              ),
            );
          }
          if (
            entry.maxSignatureOrTagBytes !== undefined
            && (entry.purpose === "signature" || entry.purpose === "authorization" || entry.purpose === "trust_anchor")
            && record.payloadBytesLength > entry.maxSignatureOrTagBytes
          ) {
            issues.push(
              issue(
                "/payloadBytesLength",
                "payload_exceeds_algorithm_bound",
                `payloadBytesLength exceeds maxSignatureOrTagBytes (${entry.maxSignatureOrTagBytes})`,
              ),
            );
          }
        }

        if (entry.status === "disabled_emergency") {
          issues.push(
            issue(
              "/algorithmId",
              "emergency_disabled",
              `algorithm "${entry.id}" is emergency-disabled and refused without downgrade`,
            ),
          );
        } else if (operation === "write") {
          if (
            isCryptoPurpose(record.purpose)
            && !validPolicy.writeEnabledPurposes.includes(record.purpose)
          ) {
            issues.push(
              issue(
                "/purpose",
                "write_disabled_by_policy",
                `writes for purpose "${record.purpose}" are disabled by policy`,
              ),
            );
          }
          if (entry.status !== "active") {
            issues.push(
              issue(
                "/algorithmId",
                "algorithm_not_writable",
                `algorithm "${entry.id}" has status "${entry.status}" and cannot be used for writes`,
              ),
            );
          }
          if (isCryptoPurpose(record.purpose)) {
            const minRank = effectiveMinTierRank(
              validPolicy,
              record.purpose,
              isSecurityTier(opts.minimumSecurityTier) ? opts.minimumSecurityTier : undefined,
            );
            if (tierRank(entry.securityTier) < minRank) {
              issues.push(
                issue(
                  "/algorithmId",
                  "downgrade_rejected",
                  `algorithm "${entry.id}" (${entry.securityTier}) is below minimum required security tier`,
                ),
              );
            }
          }
        } else if (operation === "read") {
          if (entry.status === "legacy_read_only" && !validPolicy.allowLegacyReads) {
            issues.push(
              issue(
                "/algorithmId",
                "legacy_reads_disabled",
                `legacy_read_only algorithm "${entry.id}" is refused because allowLegacyReads is false`,
              ),
            );
          }
          if (entry.status === "deprecated" && opts.allowDeprecatedRead !== true) {
            issues.push(
              issue(
                "/algorithmId",
                "algorithm_deprecated",
                `deprecated algorithm "${entry.id}" is refused unless allowDeprecatedRead is explicitly enabled`,
              ),
            );
          }
          if (
            hasField(opts, "minimumSecurityTier")
            && isSecurityTier(opts.minimumSecurityTier)
            && tierRank(entry.securityTier) < tierRank(opts.minimumSecurityTier)
          ) {
            issues.push(
              issue(
                "/algorithmId",
                "downgrade_rejected",
                `algorithm "${entry.id}" (${entry.securityTier}) is below requested minimumSecurityTier`,
              ),
            );
          }
        }
      }
    }
  }

  if (issues.length > 0) return fail(issues);

  return ok(
    Object.freeze({
      schemaVersion: 1,
      envelopeId: record.envelopeId as string,
      purpose: record.purpose as CryptoPurpose,
      algorithmId: record.algorithmId as string,
      keyId: record.keyId as string,
      policyId: record.policyId as string,
      policyVersion: record.policyVersion as number,
      domainSeparation: record.domainSeparation as string,
      createdAt: record.createdAt as string,
      ...(hasExpiresAt ? { expiresAt: record.expiresAt as string } : {}),
      ...(hasPayloadDigest ? { payloadDigest: record.payloadDigest as string } : {}),
      encodingFormat: record.encodingFormat as EnvelopeEncodingFormat,
      payloadBytesLength: record.payloadBytesLength as number,
    }),
    {},
  );
}

/**
 * Select the single approved write algorithm for `purpose` under `policy` at `nowIso`.
 *
 * Refuses `legacy_read_only`, `deprecated`, and `disabled_emergency` algorithms,
 * refuses purposes omitted from `writeEnabledPurposes`, and refuses silent
 * downgrade when a preferred algorithm is emergency-disabled or below the floor.
 */
export function selectWriteAlgorithm(
  policy: CryptoPolicy,
  purpose: CryptoPurpose,
  nowIso: string,
): ValidationResult<AlgorithmRegistryEntry> {
  const validatedPolicy = validateCryptoPolicy(policy, nowIso);
  if (!validatedPolicy.ok) return validatedPolicy;
  const validPolicy = validatedPolicy.value;

  if (!isCryptoPurpose(purpose)) {
    return fail([
      issue("/purpose", "invalid_purpose", "purpose must be a known CRYPTO_PURPOSES member"),
    ]);
  }
  if (!validPolicy.writeEnabledPurposes.includes(purpose)) {
    return fail([
      issue(
        "/purpose",
        "write_disabled_by_policy",
        `writes for purpose "${purpose}" are disabled by policy feature flag`,
      ),
    ]);
  }

  const minRank = effectiveMinTierRank(validPolicy, purpose);
  const byId = new Map<string, AlgorithmRegistryEntry>(
    validPolicy.algorithms.map((entry) => [entry.id, entry]),
  );

  if (
    validPolicy.preferredWriteAlgorithmIds !== undefined
    && Object.hasOwn(validPolicy.preferredWriteAlgorithmIds, purpose)
  ) {
    const preferredId = validPolicy.preferredWriteAlgorithmIds[purpose];
    if (preferredId !== undefined) {
      const preferred = byId.get(preferredId);
      if (preferred === undefined) {
        return fail([
          issue(
            "/preferredWriteAlgorithmIds",
            "unsupported_algorithm",
            `preferred algorithm "${preferredId}" is not present`,
          ),
        ]);
      }
      if (preferred.status === "disabled_emergency") {
        return fail([
          issue(
            "/preferredWriteAlgorithmIds",
            "emergency_disabled",
            `preferred algorithm "${preferred.id}" is emergency-disabled; silent downgrade is forbidden`,
          ),
        ]);
      }
      if (preferred.status === "active" && tierRank(preferred.securityTier) >= minRank) {
        return ok(preferred, {});
      }
      if (preferred.status === "active" && tierRank(preferred.securityTier) < minRank) {
        return fail([
          issue(
            "/preferredWriteAlgorithmIds",
            "downgrade_rejected",
            `preferred algorithm "${preferred.id}" (${preferred.securityTier}) violates minimum security tier`,
          ),
        ]);
      }
    }
  }

  const purposeEntries = validPolicy.algorithms.filter((entry) => entry.purpose === purpose);
  const candidates = purposeEntries.filter(
    (entry) => entry.status === "active" && tierRank(entry.securityTier) >= minRank,
  );
  if (candidates.length === 0) {
    const hasEmergencyDisabled = purposeEntries.some(
      (entry) => entry.status === "disabled_emergency",
    );
    return fail([
      issue(
        "/algorithms",
        hasEmergencyDisabled ? "emergency_disabled" : "no_active_algorithm",
        hasEmergencyDisabled
          ? `no compliant active algorithm remains for "${purpose}" after emergency disablement`
          : `no active algorithm satisfies the minimum security tier for "${purpose}"`,
      ),
    ]);
  }

  let best = candidates[0] as AlgorithmRegistryEntry;
  for (let i = 1; i < candidates.length; i += 1) {
    const candidate = candidates[i] as AlgorithmRegistryEntry;
    if (tierRank(candidate.securityTier) > tierRank(best.securityTier)) {
      best = candidate;
    }
  }
  return ok(best, {});
}

/**
 * Boolean authority guard: may a consumer read `raw` under `policy` at `nowIso`?
 *
 * Permits `active` and (when `allowLegacyReads` is true) `legacy_read_only`
 * envelopes that pass all structural, policy-version, purpose, and domain
 * separation checks. Always returns `false` on hostile input, expired policy,
 * deprecated, or emergency-disabled algorithms, and never throws.
 */
export function canReadEnvelope(
  raw: unknown,
  policy: CryptoPolicy,
  nowIso: string,
): boolean {
  return validateCryptoEnvelope(raw, policy, { nowIso, operation: "read" }).ok;
}

/**
 * Negotiate the strongest mutually supported `active` algorithm for `purpose`
 * from `offeredIds` without silent downgrade.
 */
export function negotiateAlgorithm(
  offeredIds: readonly string[],
  policy: CryptoPolicy,
  purpose: CryptoPurpose,
  nowIso: string,
  options?: NegotiateAlgorithmOptions,
): ValidationResult<AlgorithmRegistryEntry> {
  const validatedPolicy = validateCryptoPolicy(policy, nowIso);
  if (!validatedPolicy.ok) return validatedPolicy;
  const validPolicy = validatedPolicy.value;

  if (!isCryptoPurpose(purpose)) {
    return fail([
      issue("/purpose", "invalid_purpose", "purpose must be a known CRYPTO_PURPOSES member"),
    ]);
  }

  const offeredSnapshot = toPlainRecord({ offeredIds });
  if (!offeredSnapshot.ok) {
    return fail([
      issue("/offeredIds", "invalid_offered_ids", "offeredIds must be an inert array of algorithm ids"),
    ]);
  }
  const normalizedOffered = offeredSnapshot.value.offeredIds;
  if (!Array.isArray(normalizedOffered) || normalizedOffered.length === 0) {
    return fail([
      issue("/offeredIds", "empty_offered_ids", "offeredIds must be a non-empty array"),
    ]);
  }
  const cleanOfferedIds: string[] = [];
  for (let i = 0; i < normalizedOffered.length; i += 1) {
    const id = normalizedOffered[i];
    if (!isIdentifier(id)) {
      return fail([
        issue(`/offeredIds/${i}`, "invalid_id", "each offered algorithm id must be a valid identifier"),
      ]);
    }
    cleanOfferedIds.push(id);
  }

  let extraMinTier: SecurityTier | undefined;
  let expectedAlgorithmId: string | undefined;
  let rejectIfAnyOfferedEmergencyDisabled = false;
  if (options !== undefined) {
    const optsSnapshot = toPlainRecord(options);
    if (!optsSnapshot.ok) {
      return fail([
        issue("/options", "invalid_options", "negotiation options must be an inert object"),
      ]);
    }
    const opts = optsSnapshot.value;
    const optIssues: ValidationIssue[] = [];
    rejectUnknownFields(opts, NEGOTIATE_OPTIONS_KNOWN_FIELDS, "/options", optIssues);
    if (hasField(opts, "minimumSecurityTier")) {
      if (!isSecurityTier(opts.minimumSecurityTier)) {
        optIssues.push(
          issue(
            "/options/minimumSecurityTier",
            "invalid_security_tier",
            "minimumSecurityTier must be classical, hybrid_pq, or pq",
          ),
        );
      } else {
        extraMinTier = opts.minimumSecurityTier;
      }
    }
    if (hasField(opts, "expectedAlgorithmId")) {
      if (!isIdentifier(opts.expectedAlgorithmId)) {
        optIssues.push(
          issue(
            "/options/expectedAlgorithmId",
            "invalid_id",
            "expectedAlgorithmId must be a valid identifier",
          ),
        );
      } else {
        expectedAlgorithmId = opts.expectedAlgorithmId;
      }
    }
    if (hasField(opts, "rejectIfAnyOfferedEmergencyDisabled")) {
      if (typeof opts.rejectIfAnyOfferedEmergencyDisabled !== "boolean") {
        optIssues.push(
          issue(
            "/options/rejectIfAnyOfferedEmergencyDisabled",
            "invalid_boolean",
            "rejectIfAnyOfferedEmergencyDisabled must be a boolean",
          ),
        );
      } else {
        rejectIfAnyOfferedEmergencyDisabled = opts.rejectIfAnyOfferedEmergencyDisabled;
      }
    }
    if (optIssues.length > 0) return fail(optIssues);
  }

  const byId = new Map<string, AlgorithmRegistryEntry>(
    validPolicy.algorithms.map((entry) => [entry.id, entry]),
  );

  if (expectedAlgorithmId !== undefined) {
    const expectedEntry = byId.get(expectedAlgorithmId);
    if (expectedEntry === undefined) {
      return fail([
        issue(
          "/options/expectedAlgorithmId",
          "unsupported_algorithm",
          `expectedAlgorithmId "${expectedAlgorithmId}" is not registered`,
        ),
      ]);
    }
    if (expectedEntry.purpose !== purpose) {
      return fail([
        issue(
          "/options/expectedAlgorithmId",
          "wrong_purpose",
          `expectedAlgorithmId "${expectedAlgorithmId}" belongs to "${expectedEntry.purpose}", not "${purpose}"`,
        ),
      ]);
    }
    if (expectedEntry.status === "disabled_emergency") {
      return fail([
        issue(
          "/options/expectedAlgorithmId",
          "emergency_disabled",
          `expected algorithm "${expectedEntry.id}" is emergency-disabled; silent downgrade is forbidden`,
        ),
      ]);
    }
  }

  const minRank = effectiveMinTierRank(validPolicy, purpose, extraMinTier);
  const matchingPurpose: AlgorithmRegistryEntry[] = [];
  let sawWrongPurpose = false;
  let maxEmergencyDisabledTierRank = 0;

  for (const id of cleanOfferedIds) {
    const entry = byId.get(id);
    if (entry === undefined) continue;
    if (entry.purpose !== purpose) {
      sawWrongPurpose = true;
      continue;
    }
    if (entry.status === "disabled_emergency") {
      maxEmergencyDisabledTierRank = Math.max(
        maxEmergencyDisabledTierRank,
        tierRank(entry.securityTier),
      );
      if (rejectIfAnyOfferedEmergencyDisabled) {
        return fail([
          issue(
            "/offeredIds",
            "emergency_disabled",
            `offered algorithm "${entry.id}" is emergency-disabled`,
          ),
        ]);
      }
    }
    matchingPurpose.push(entry);
  }

  if (matchingPurpose.length === 0) {
    return fail([
      issue(
        "/offeredIds",
        sawWrongPurpose ? "wrong_purpose" : "unsupported_algorithm",
        sawWrongPurpose
          ? `offered algorithms do not match purpose "${purpose}"`
          : `none of the offered algorithms are supported for "${purpose}"`,
      ),
    ]);
  }

  const activeMatching = matchingPurpose.filter((entry) => entry.status === "active");
  if (activeMatching.length === 0) {
    const hasEmergency = matchingPurpose.some((entry) => entry.status === "disabled_emergency");
    return fail([
      issue(
        "/offeredIds",
        hasEmergency ? "emergency_disabled" : "algorithm_not_negotiable",
        hasEmergency
          ? `offered algorithms for "${purpose}" are emergency-disabled`
          : `offered algorithms for "${purpose}" are not active for negotiation`,
      ),
    ]);
  }

  // Prevent silent downgrade from an emergency-disabled higher-tier algorithm to a weaker tier.
  const requiredFloor = Math.max(minRank, maxEmergencyDisabledTierRank);
  const compliant = activeMatching.filter((entry) => tierRank(entry.securityTier) >= requiredFloor);
  if (compliant.length === 0) {
    return fail([
      issue(
        "/offeredIds",
        maxEmergencyDisabledTierRank > minRank ? "emergency_disabled" : "downgrade_rejected",
        maxEmergencyDisabledTierRank > minRank
          ? `refusing silent downgrade below emergency-disabled tier for "${purpose}"`
          : `all offered active algorithms for "${purpose}" are below the minimum required security tier`,
      ),
    ]);
  }

  if (expectedAlgorithmId !== undefined) {
    const expectedMatch = compliant.find((entry) => entry.id === expectedAlgorithmId);
    if (expectedMatch === undefined) {
      return fail([
        issue(
          "/options/expectedAlgorithmId",
          "downgrade_rejected",
          `expected algorithm "${expectedAlgorithmId}" was not offered at a compliant active tier`,
        ),
      ]);
    }
    return ok(expectedMatch, {});
  }

  const preferredId =
    validPolicy.preferredWriteAlgorithmIds !== undefined
    && Object.hasOwn(validPolicy.preferredWriteAlgorithmIds, purpose)
      ? validPolicy.preferredWriteAlgorithmIds[purpose]
      : undefined;

  let best = compliant[0] as AlgorithmRegistryEntry;
  for (let i = 1; i < compliant.length; i += 1) {
    const candidate = compliant[i] as AlgorithmRegistryEntry;
    const candRank = tierRank(candidate.securityTier);
    const bestRank = tierRank(best.securityTier);
    if (candRank > bestRank || (candRank === bestRank && candidate.id === preferredId)) {
      best = candidate;
    }
  }
  return ok(best, {});
}

/**
 * Synthetic / baseline reference policy for tests and contract validation.
 * NOT a production policy and carries zero production keys or deployment claims.
 */
export const DEFAULT_SYNTHETIC_CRYPTO_POLICY: CryptoPolicy = Object.freeze({
  schemaVersion: 1,
  policyId: "synthetic-baseline-policy-v1",
  policyVersion: 1,
  issuedAt: "2026-01-01T00:00:00.000Z",
  expiresAt: "2027-01-01T00:00:00.000Z",
  minimumSecurityTier: "classical",
  purposeMinimumTiers: Object.freeze({
    kem: "hybrid_pq",
    signature: "pq",
    trust_anchor: "pq",
  }),
  allowLegacyReads: true,
  requireDomainSeparation: true,
  writeEnabledPurposes: Object.freeze([
    "kem",
    "signature",
    "aead",
    "key_wrap",
    "kdf",
    "trust_anchor",
    "authorization",
  ] as const),
  preferredWriteAlgorithmIds: Object.freeze({
    kem: "X25519-ML-KEM-768",
    signature: "ML-DSA-65",
    aead: "AES-256-GCM",
    key_wrap: "AES-256-KW",
    kdf: "HKDF-SHA-256",
    trust_anchor: "ML-DSA-87",
    authorization: "ML-DSA-65-AUTH",
  }),
  issuerKeyId: "synthetic-issuer-key-1",
  algorithms: Object.freeze([
    Object.freeze({
      id: "X25519-ML-KEM-768",
      purpose: "kem",
      securityTier: "hybrid_pq",
      status: "active",
      standardsRef: "NIST FIPS 203 + RFC 7748 reviewed hybrid",
      domainSeparationTag: "vinci:kem:x25519-mlkem768:v1",
      keyBits: 256,
      maxCiphertextBytes: 1120,
      retentionDays: 365,
      introducedAt: "2026-01-01T00:00:00.000Z",
    }),
    Object.freeze({
      id: "ML-KEM-768",
      purpose: "kem",
      securityTier: "pq",
      status: "active",
      standardsRef: "NIST FIPS 203",
      domainSeparationTag: "vinci:kem:mlkem768:v1",
      keyBits: 256,
      maxCiphertextBytes: 1088,
      retentionDays: 365,
      introducedAt: "2026-01-01T00:00:00.000Z",
    }),
    Object.freeze({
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
    }),
    Object.freeze({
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
    }),
    Object.freeze({
      id: "SLH-DSA-SHA2-128s",
      purpose: "signature",
      securityTier: "pq",
      status: "active",
      standardsRef: "NIST FIPS 205",
      domainSeparationTag: "vinci:sig:slhdsa-sha2-128s:v1",
      keyBits: 128,
      maxSignatureOrTagBytes: 7856,
      retentionDays: 1095,
      introducedAt: "2026-01-01T00:00:00.000Z",
    }),
    Object.freeze({
      id: "Ed25519",
      purpose: "signature",
      securityTier: "classical",
      status: "legacy_read_only",
      standardsRef: "RFC 8032",
      domainSeparationTag: "vinci:sig:ed25519:v1",
      keyBits: 256,
      maxSignatureOrTagBytes: 64,
      retentionDays: 730,
      introducedAt: "2025-01-01T00:00:00.000Z",
    }),
    Object.freeze({
      id: "AES-256-GCM",
      purpose: "aead",
      securityTier: "classical",
      status: "active",
      standardsRef: "NIST SP 800-38D",
      domainSeparationTag: "vinci:aead:aes256gcm:v1",
      keyBits: 256,
      maxSignatureOrTagBytes: 16,
      retentionDays: 730,
      introducedAt: "2025-01-01T00:00:00.000Z",
    }),
    Object.freeze({
      id: "XChaCha20-Poly1305",
      purpose: "aead",
      securityTier: "classical",
      status: "active",
      standardsRef: "draft-irtf-cfrg-xchacha / RFC 8439",
      domainSeparationTag: "vinci:aead:xchacha20poly1305:v1",
      keyBits: 256,
      maxSignatureOrTagBytes: 16,
      retentionDays: 730,
      introducedAt: "2025-01-01T00:00:00.000Z",
    }),
    Object.freeze({
      id: "AES-256-KW",
      purpose: "key_wrap",
      securityTier: "classical",
      status: "active",
      standardsRef: "RFC 3394 / NIST SP 800-38F",
      domainSeparationTag: "vinci:key_wrap:aes256kw:v1",
      keyBits: 256,
      maxCiphertextBytes: 128,
      retentionDays: 730,
      introducedAt: "2025-01-01T00:00:00.000Z",
    }),
    Object.freeze({
      id: "HKDF-SHA-256",
      purpose: "kdf",
      securityTier: "classical",
      status: "active",
      standardsRef: "RFC 5869",
      domainSeparationTag: "vinci:kdf:hkdf-sha256:v1",
      keyBits: 256,
      retentionDays: 730,
      introducedAt: "2025-01-01T00:00:00.000Z",
    }),
    Object.freeze({
      id: "ML-DSA-87",
      purpose: "trust_anchor",
      securityTier: "pq",
      status: "active",
      standardsRef: "NIST FIPS 204",
      domainSeparationTag: "vinci:trust_anchor:mldsa87:v1",
      keyBits: 256,
      maxSignatureOrTagBytes: 4627,
      retentionDays: 1825,
      introducedAt: "2026-01-01T00:00:00.000Z",
    }),
    Object.freeze({
      id: "ML-DSA-65-AUTH",
      purpose: "authorization",
      securityTier: "pq",
      status: "active",
      standardsRef: "NIST FIPS 204 (capability binding)",
      domainSeparationTag: "vinci:authorization:mldsa65:v1",
      keyBits: 192,
      maxSignatureOrTagBytes: 3309,
      retentionDays: 90,
      introducedAt: "2026-01-01T00:00:00.000Z",
    }),
  ]),
});

/**
 * Baseline consumer compatibility matrix (synthetic/inventory reference only;
 * zero production deployment claims). Links PLAT-131, PLAT-132, PLAT-134,
 * PLAT-146, and OPS-107 without duplicating their implementations.
 */
export const CONSUMER_COMPATIBILITY_MATRIX: readonly ConsumerCompatibilityEntry[] = Object.freeze([
  Object.freeze({
    surface: "Contracts",
    packageOrRepo: "@getsimpledirect/vinci-contracts",
    contractsVersionPinned: "0.4.1",
    runtimeConstraint: "Node >=20; zero runtime dependencies at Layer 0",
    readerStatus: "reader_ready",
    writerGate: "feature_flagged",
    stage: "implemented",
    linkedIssue: "PLAT-143",
    notes: "Baseline schema/policy/envelope contracts with synthetic fixtures only; not yet verified/published.",
  }),
  Object.freeze({
    surface: "Relay",
    packageOrRepo: "vinci-relay",
    contractsVersionPinned: "0.2.0",
    runtimeConstraint: "Pinned at Contracts 0.2.0 per PLAT-131; classical E2E_SUITE_V1",
    readerStatus: "pinned_legacy",
    writerGate: "legacy_only",
    stage: "inventoried",
    linkedIssue: "PLAT-131",
    notes: "Must adopt reads-first Contracts bump before PLAT-134 hybrid key establishment writes.",
  }),
  Object.freeze({
    surface: "Platform",
    packageOrRepo: "vinci-platform",
    contractsVersionPinned: "0.2.0",
    runtimeConstraint: "Pinned at Contracts 0.2.0 per PLAT-131; Ed25519 key directory and tokens",
    readerStatus: "pinned_legacy",
    writerGate: "legacy_only",
    stage: "inventoried",
    linkedIssue: "PLAT-132",
    notes: "Deploy policy and key-directory reader support before activating PQ issuers.",
  }),
  Object.freeze({
    surface: "CLI / Updater",
    packageOrRepo: "vinci-code-cli",
    contractsVersionPinned: "unadopted (public-npm gate)",
    runtimeConstraint: "Fixed signature-size assumption (PLAT-131); shipping CI Node 22 vs Node 24 PQ checks",
    readerStatus: "not_started",
    writerGate: "disabled",
    stage: "inventoried",
    linkedIssue: "PLAT-131",
    notes: "Remove fixed signature-size assumption and verify reader before PQ release signing (PLAT-132).",
  }),
  Object.freeze({
    surface: "Vero / Work",
    packageOrRepo: "vinci-work-orders / Work",
    contractsVersionPinned: "0.4.1",
    runtimeConstraint: "Dec 8 Vero rehearsal preserved unchanged; Work log encryption usage unknown in prod",
    readerStatus: "pinned_legacy",
    writerGate: "disabled",
    stage: "inventoried",
    linkedIssue: "PLAT-134",
    notes: "Hybrid KEM implementation scoped to PLAT-134; do not disturb Dec 8 Vero rehearsal.",
  }),
  Object.freeze({
    surface: "Chat",
    packageOrRepo: "vinci-chat",
    contractsVersionPinned: "surface-tracked",
    runtimeConstraint: "Better-auth session & classical edge surface",
    readerStatus: "not_started",
    writerGate: "disabled",
    stage: "inventoried",
    linkedIssue: "OPS-107",
    notes: "Owner-lane rollout coordinated under OPS-107 after shared Platform/Contracts readers.",
  }),
  Object.freeze({
    surface: "Mobile",
    packageOrRepo: "vinci-mobile",
    contractsVersionPinned: "surface-tracked",
    runtimeConstraint: "Relay E2E & authority command consumer",
    readerStatus: "not_started",
    writerGate: "disabled",
    stage: "inventoried",
    linkedIssue: "PLAT-132",
    notes: "Requires reader-ready variable-size PQ/hybrid envelope support prior to write activation.",
  }),
]);
