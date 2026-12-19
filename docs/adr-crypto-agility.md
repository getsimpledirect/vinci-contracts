# ADR: Cryptographic Agility — Shared Algorithm Registry, Typed Envelope, and Migration Policy

- **Status:** Accepted. Reviewed and merged in #61; George's security acceptance is recorded on 2026-12-19 (item 79).
- **Date:** 2026-12-05
- **Primary Story:** [PLAT-143](https://app.plane.so/simpledirect/browse/PLAT-143/) — *Security upgrade — Cryptographic agility: shared algorithm registry, envelope and migration policy*
- **Program:** [OPS-107](https://app.plane.so/simpledirect/browse/OPS-107/) — *Security upgrade — Company-wide cryptographic resilience program and product accountability*
- **Linked Stories (Not Duplicated Here):**
  - [PLAT-131](https://app.plane.so/simpledirect/browse/PLAT-131/) — *Post-quantum readiness: inventory deployed cryptography and trust dependencies*
  - [PLAT-132](https://app.plane.so/simpledirect/browse/PLAT-132/) — *Post-quantum authority, device and release-signature trust migration*
  - [PLAT-134](https://app.plane.so/simpledirect/browse/PLAT-134/) — *Implement versioned hybrid key establishment for Contracts and Work*
  - [PLAT-146](https://app.plane.so/simpledirect/browse/PLAT-146/) — *Continuous cryptographic regression and dependency verification in CI*

> [!IMPORTANT]
> **Scope & Safety Constraints:** This ADR and the accompanying `@getsimpledirect/vinci-contracts` module (`packages/contracts/src/crypto-agility.ts`) define **versioned contract shapes, policy/envelope validation, algorithm selection, and anti-downgrade rules using synthetic fixtures only**. They introduce **zero custom cryptographic primitives**, **zero production keys/secrets**, **zero live environment scans**, and **no deployment authorization**. Existing `vinci-work-orders` personal Vero v1 schemas and the Dec 8 Vero rehearsal remain untouched.

---

## 1. Context & Problem

Algorithm and wire-format assumptions in the Vinci ecosystem are currently coupled directly to classical fixed-size primitives across multiple layers and repositories:

1. **Fixed Classical Key & Suite Assumptions in Contracts (`0.4.1`):**
   - `@getsimpledirect/vinci-device-auth` (`packages/device-auth/src/credential.ts`, `key-directory.ts`) hardcodes `DEVICE_PUBLIC_KEY_KINDS = ["Ed25519", "X25519"]` and enforces an exact 32-byte decoded public key length.
   - `@getsimpledirect/vinci-remote-protocol` (`packages/remote-protocol/src/e2e.ts`) hardcodes `E2E_SUITE_V1` (`X25519`, `Ed25519`, `XChaCha20-Poly1305`, `HKDF-SHA-256`) and a 64-byte `wrappedKey` ceiling.
2. **Consumer Skew & Fixed-Size Assumptions (`PLAT-131` Findings):**
   - `vinci-relay` and `vinci-platform` currently pin `@getsimpledirect/vinci-contracts` at `0.2.0`, while the Contracts repository head is `0.4.1`.
   - `vinci-code-cli` release verification assumes a fixed signature size (`PLAT-131`).
   - Shipping CI pins Node 22, whereas Dec 3 isolated PQ signature checks (`PLAT-132`) ran on Node 24 / `@noble/post-quantum` (source-qualified only, not production-eligible).
   - Work log encryption usage in production remains `unknown` (`PLAT-131`).
3. **Agility & Downgrade Risks:**
   - Introducing post-quantum or hybrid algorithms without an authenticated policy registry and explicit versioned envelope metadata risks breaking older readers, conflating key purposes (e.g., signing vs. KEM vs. authorization), or silently downgrading to weaker classical algorithms during rollout or emergency disablement.
   - Standardizing on ML-KEM / ML-DSA mitigates harvest-now/decrypt-later and classical Shor risks, but does not eliminate future cryptanalytic or implementation discoveries; the architecture must support rapid, clean algorithm retirement without losing access to retained records.

---

## 2. Architectural Decisions

### 2.1 Strict Separation of Cryptographic Concerns (`CRYPTO_PURPOSES`)

A single algorithm identifier or key must never span multiple security roles. Every registry entry and every envelope binds to exactly one closed purpose in `CRYPTO_PURPOSES`:

| Purpose | Responsibility | Standards-Based Targets | Ownership / Link |
| :--- | :--- | :--- | :--- |
| `kem` | Key encapsulation / asymmetric key establishment | NIST FIPS 203 (`ML-KEM-768`, `ML-KEM-1024`), reviewed hybrid `X25519+ML-KEM-768` | Implemented in **PLAT-134** (do not duplicate) |
| `signature` | Asymmetric authentication for commands, devices, releases, receipts | NIST FIPS 204 (`ML-DSA-65`, `ML-DSA-87`), FIPS 205 (`SLH-DSA-SHA2-128s`), reviewed hybrid | Trust migration in **PLAT-132** (do not duplicate) |
| `aead` | Symmetric authenticated encryption with associated data | NIST SP 800-38D (`AES-256-GCM`), RFC 8439 (`XChaCha20-Poly1305`) | Symmetric at-rest & channel encryption; **never** claimed PQ solely from AES |
| `key_wrap` | Wrapping content/data encryption keys (DEKs) | RFC 3394 / SP 800-38F (`AES-256-KW`), HPKE hybrid key-wrap envelopes | Coordinated with **PLAT-134** |
| `kdf` | Key derivation and domain-bound key expansion | RFC 5869 (`HKDF-SHA-256`, `HKDF-SHA-384`), Argon2id (password KDF) | Used by **PLAT-134** & session channels |
| `trust_anchor` | Root/issuer verification anchors for policy & key directories | `ML-DSA-87`, `SLH-DSA-SHA2-256f`, legacy `Ed25519` root (read-only during cutover) | Coordinated with **PLAT-132** |
| `authorization` | Cryptographic binding of grants, scopes, and capability assertions | Explicit signed capability/token bindings; separated from confidentiality | **OPS-107** / `vinci-remote-protocol` / `vinci-device-auth` |

**Fail-closed invariant:** `validateCryptoEnvelope` and `negotiateAlgorithm` verify `entry.purpose === envelope.purpose` (and `expectedPurpose` if supplied). Offering or presenting a key/algorithm registered for one purpose (e.g., `aead` or `signature`) in another context (e.g., `kem` or `authorization`) is rejected with `wrong_purpose`.

### 2.2 Standards-Based Targets, Zero Custom Primitives, No Centralized SPOF

1. **Zero Custom Cryptographic Primitives:** Implementations in higher-layer packages (`PLAT-132`, `PLAT-134`) must use maintained, standards-based libraries (NIST FIPS 203/204/205, SP 800-38D, RFC 8439, RFC 5869) or reviewed standardized hybrid constructions (`X25519+ML-KEM-768`). Bespoke KEM combiners, bespoke signature combiners, and custom ciphers are forbidden.
2. **Layer-0 Contracts Remain Pure Validation:** `@getsimpledirect/vinci-contracts` performs **no** cryptographic operations, key generation, or raw signature verification. It owns the typed schemas, closed vocabularies, inert snapshot normalization (`toPlainRecord`), policy expiry/tier enforcement, and negotiation rules.
3. **No Centralized Single Point of Failure (SPOF):** Consumers validate envelopes and select algorithms locally against signed/authenticated `CryptoPolicy` snapshots cached on the node/client and bounded by `issuedAt` / `expiresAt`. Verification does not depend on synchronous runtime calls to a single mutable central oracle; when a cached policy expires (`nowIso >= expiresAt`), consumers fail closed rather than falling back to unauthenticated defaults or bypassing checks.

### 2.3 Domain Separation, Key Lifecycle & Retention, Policy Expiry, and Lifecycle States

1. **Explicit Domain Separation (`domainSeparationTag`):**
   - Every `AlgorithmRegistryEntry` declares a canonical `domainSeparationTag` (e.g., `vinci:kem:session-key-wrap:v1`, `vinci:sig:authority-command:v1`).
   - When `policy.requireDomainSeparation === true`, every `CryptoEnvelope` must carry a matching `domainSeparation` string (`envelope.domainSeparation === entry.domainSeparationTag`, and matching `options.expectedDomainSeparation` when specified), preventing cross-protocol or cross-purpose replay/confusion.
   - Variable-size PQ bounds (`maxSignatureOrTagBytes`, `maxCiphertextBytes`) are modeled per registry entry so verifiers replace fixed classical size assumptions (such as the CLI updater fixed signature-size constraint noted in `PLAT-131`) with registry-bounded validation.
2. **Key Lifecycle & Retention (`retentionDays`):**
   - Key material identity, `validFrom` / `validUntil` / `supersededBy` / `status` live in `@getsimpledirect/vinci-device-auth` (`KeyDirectoryEntry`).
   - Registry entries carry `retentionDays` and `introducedAt` so retired algorithms in `legacy_read_only` retain decryption/verification keys for historical records (receipts, audit logs, stored artifacts) across the documented retention window without allowing new writes.
3. **Authenticated Policy Versioning & Expiry (`policyId`, `policyVersion`, `issuedAt`, `expiresAt`, `issuerKeyId`):**
   - Every `CryptoPolicy` carries a monotonic integer `policyVersion`, `issuedAt`, `expiresAt` (exclusive upper bound: `nowIso >= expiresAt` fails closed with `policy_expired`), `issuerKeyId`, and `minimumSecurityTier` (plus optional `purposeMinimumTiers`).
   - Envelopes record the `policyId` and `policyVersion` they were written under. A **write** must name the accepted policy's own version. A **read** accepts that version or an older one of the same policy, and judges the algorithm by the **current** policy, so a new version can retire an algorithm without making stored data unreadable. An envelope naming a newer version than the reader holds is refused (`policy_version_unknown`): the reader is stale.
   - **Only an accepted policy can decide anything.** `acceptCryptoPolicy(signedPolicy, options)` is the single way to obtain a `VerifiedCryptoPolicy`. `validateCryptoEnvelope`, `canReadEnvelope`, `selectWriteAlgorithm` and `negotiateAlgorithm` refuse every other object, including an exact copy, with `policy_not_verified`. `validateCryptoPolicy` checks shape and dates only.
   - The host supplies the signature check (`verifySignature`, from a maintained library) and the trusted issuers, each pinned to one algorithm. The signed bytes cover a domain prefix, the policy, and the signature's own algorithm and key id. Anything but a synchronous, exact `true` refuses, so an async-only library (WebCrypto, for example) needs its own step before this one; that is open for `PLAT-132`.
   - **No rollback.** The host passes in the record of the last accepted policy. An older version is refused (`policy_rollback`), as is a different policy at the same version (`policy_version_conflict`) or under another `policyId` (`policy_id_mismatch`). First use must be stated as `FIRST_POLICY_USE`; a missing record, `null` included, is refused, because `null` is what an empty store returns. The host must store `cryptoPolicyRecord(policy)` durably before it uses the policy. This module cannot detect a host that states a first use after losing that record, or that restores an older copy of it.
   - **A newer version replaces the older one at once, within a process.** When a newer version of a `policyId` is accepted, every older accepted object is refused with `policy_superseded`, even if a caller still holds it and it has not expired. The same memory refuses an older or different policy when the host passes in an out-of-date record.
   - Acceptance is remembered per process and per installed copy of the package. A policy is accepted again after a restart, and two installed copies do not share acceptances; both cases refuse rather than pass.
4. **Four-State Algorithm Lifecycle (`ALGORITHM_STATUSES`):**
   - `active`: Permitted for new writes (`selectWriteAlgorithm`), inbound negotiation (`negotiateAlgorithm`), and reads (`canReadEnvelope`).
   - `legacy_read_only`: **Forbidden** for new writes and outbound/inbound negotiation; **permitted for reads** when `policy.allowLegacyReads === true` and within a valid non-expired policy.
   - `deprecated`: **Forbidden** for new writes and negotiation; **refused by default for reads** (`canReadEnvelope` returns `false`). Only explicit archival recovery (`validateCryptoEnvelope(..., { allowDeprecatedRead: true })`) may inspect it, and even then only if not emergency-disabled.
   - `disabled_emergency`: **Refused for writes, negotiation and every ordinary read**; `allowDeprecatedRead` does not reach it. `emergencyDisabledAt` must be present exactly when this status is set. The only way to stored data is the recovery step in 2.4.
   - `introducedAt` is enforced for new use: an `active` algorithm cannot be written, selected or negotiated before that date. `retentionDays` is a duty on key holders to keep the key that long; it is **not** a date after which reads stop, and this module does not enforce it.
   - Tier floors apply to new output, not to reads, because retained legacy data is below the floor by design. A caller that needs a floor on a read passes `minimumSecurityTier`.
5. **Emergency Algorithm Disablement Without Silent Downgrade:**
   - Moving an algorithm to `disabled_emergency` in a bumped `policyVersion` blocks ordinary reads, writes, and negotiation for that algorithm in a process as soon as that process accepts the new version. Other processes and hosts keep using their older policy until they accept the new one or it expires, so an emergency rollout must reach every host, and `expiresAt` sets the longest delay.
   - **Anti-downgrade invariant:** Neither `selectWriteAlgorithm` nor `negotiateAlgorithm` ever silently falls back to a lower `SecurityTier` (`classical < hybrid_pq < pq`) or to a `legacy_read_only` algorithm when an expected/offered algorithm is `disabled_emergency` or when offered candidates fall below `minimumSecurityTier` (or `purposeMinimumTiers[purpose]`). Failure is explicit and fail-closed (`emergency_disabled` / `downgrade_rejected`).
   - A preferred write algorithm is the only candidate. If it is retired or not yet introduced, `selectWriteAlgorithm` refuses (`algorithm_not_writable`) and does not choose another.

### 2.4 Recovery After an Emergency Disablement

Disabling an algorithm must not lose the data already stored under it. `validateCryptoEnvelope(..., { operation: "recover" })` allows one last read so that the data can be written again under an approved algorithm.

It is open only when all of these hold: the accepted policy lists the purpose in `recoveryEnabledPurposes` (absent means none); the algorithm is `disabled_emergency`; the purpose is `kem`, `aead`, `key_wrap` or `kdf`; and the envelope says it was created before `emergencyDisabledAt`. `canReadEnvelope` never answers for recovery.

Procedure:

1. Issue a new policy version that disables the algorithm, names an approved `preferredWriteAlgorithmIds` entry for the purpose, and lists the purpose in `recoveryEnabledPurposes`.
2. In a dedicated job, not in the request path, check each stored envelope with `operation: "recover"`, decrypt it, and write it again under the algorithm from `selectWriteAlgorithm`. Keep the old record until the new one has been read back.
3. Issue a further policy version without `recoveryEnabledPurposes`. Recovery is then closed again.

Limits, stated plainly:

- **Recovered data may have been altered or already read by others.** The algorithm that protected it is broken. Check it against an independent record (a digest or a source system) where one exists, and replace any secret it contained.
- `createdAt` is not authenticated by this module. The check stops honest late writers, not an attacker who backdates an envelope.
- **Signatures, trust anchors and authorizations are never recoverable.** A signature by a broken algorithm proves nothing, and signing the record again would only hide that. Evidence that must outlive an algorithm needs a second signature or an independent timestamp made *before* the break; that design belongs to `PLAT-132`.

---

## 3. Rollout, Feature-Flag Write Controls, Retained Readers, and Rollback

Migrations across Contracts, Platform, Relay, CLI, Vero/Work, Chat, and Mobile follow a strict **reads-first** sequence:

1. **Stage 1 — Reads-First Reader Qualification:**
   - Publish updated `@getsimpledirect/vinci-contracts` and deploy reader/verifier support for the target `active` algorithm (`hybrid_pq` / `pq`) while keeping the prior classical algorithm as `active` or `legacy_read_only` (`allowLegacyReads: true`).
   - Verify old and new envelopes in CI against pinned consumer lockfiles (`PLAT-146`).
2. **Stage 2 — Feature-Flagged Write Controls (`writeEnabledPurposes`, `preferredWriteAlgorithmIds`):**
   - New writes are gated per-purpose via `CryptoPolicy.writeEnabledPurposes` and `preferredWriteAlgorithmIds`.
   - Canary/feature-flag rollouts toggle `preferredWriteAlgorithmIds[purpose]` only after all readers for that boundary are verified deployed.
   - Once new writes are stable, transition the legacy algorithm from `active` to `legacy_read_only` (keeping retained readers active).
3. **Stage 3 — Retained Readers & Rollback:**
   - If a newly activated PQ/hybrid writer causes operational or interoperability issues, **rollback disables the new writer flag** (moving `preferredWriteAlgorithmIds[purpose]` back to an approved `active` algorithm that still satisfies `minimumSecurityTier`, or pausing writes for that purpose if no compliant `active` algorithm remains) **while keeping the newer algorithm in `legacy_read_only`**.
   - Retaining the newer reader ensures envelopes already emitted before rollback remain readable without data loss or re-encryption panic.
   - Only if the algorithm itself is cryptographically broken does an operator transition it to `disabled_emergency`. Writes and ordinary reads then stop at once, and stored data is moved with the recovery step in 2.4.
   - A rollback is always a **new, higher** `policyVersion` with the earlier settings. Re-issuing an old version is refused as `policy_rollback`.

---

## 4. Consumer Compatibility Matrix (Baseline / Synthetic Reference)

> [!NOTE]
> The matrix below records **baseline inventory and contract compatibility targets** grounded in `PLAT-131`, `PLAT-132`, `PLAT-134`, and `OPS-107`. Entries marked `unknown` or `inventoried` are **not** claims of production deployment or verification.

| Surface | Package / Repo | Contracts Version | Known Runtime / Wire Constraint | Stage Tracking (`inventoried` / `implemented` / `deployed` / `verified`) | Linked Story |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Contracts** | `@getsimpledirect/vinci-contracts` | `0.4.1` (head) | Layer-0 zero-dep; `toPlainRecord` + `SchemaMeta` + `check-hostile-keys` enforced by `npm run gate` | `inventoried`: yes; `implemented`: draft PR (`crypto-agility.ts`); `deployed`: no; `verified`: pending Codex review | `PLAT-143`, `PLAT-146` |
| **Relay** | `vinci-relay` | `0.2.0` (pinned) | Classical `E2E_SUITE_V1` (`X25519`/`Ed25519`/`XChaCha20-Poly1305`) & `0.2.0` contracts; must adopt reads-first Contracts bump before `PLAT-134` | `inventoried`: yes (`PLAT-131`); `implemented`: no; `deployed`: unknown/legacy `0.2.0`; `verified`: no | `PLAT-131`, `PLAT-134` |
| **Platform** | `vinci-platform` | `0.2.0` (pinned) | Classical `Ed25519` key directory & relay access tokens; must deploy policy/key-directory reader updates before new issuers | `inventoried`: yes (`PLAT-131`); `implemented`: no; `deployed`: unknown/legacy `0.2.0`; `verified`: no | `PLAT-131`, `PLAT-132` |
| **CLI / Updater** | `vinci-code-cli` | Unadopted (public-npm gate in `E0-decisions.md`) | Release updater assumes fixed signature size (`PLAT-131`); CI pins Node 22 vs. Node 24 PQ checks (`PLAT-132`) | `inventoried`: yes (`PLAT-131`); `implemented`: no; `deployed`: legacy fixed-sig; `verified`: no | `PLAT-131`, `PLAT-132` |
| **Vero / Work** | `vinci-work-orders` / Work | `0.4.1` (Contracts) / Bun `1.3.14` | **Dec 8 Vero rehearsal preserved unchanged**; Work log encryption usage in production is `unknown` (`PLAT-131`); hybrid KEM in `PLAT-134` | `inventoried`: partial (`unknown` Work prod encryption); `implemented`: no; `deployed`: no; `verified`: no | `PLAT-131`, `PLAT-134` |
| **Chat** | `vinci-chat` | Surface tracked under `OPS-107` | Better-auth / classical edge & session surfaces; owner-lane migration queued under `OPS-107` | `inventoried`: baseline; `implemented`: no; `deployed`: no; `verified`: no | `OPS-107` |
| **Mobile** | `vinci-mobile` | Consumer of Relay E2E & authority envelopes | Must ship reader-ready variable-length envelope support before host/platform writer cutover | `inventoried`: baseline; `implemented`: no; `deployed`: no; `verified`: no | `PLAT-132`, `PLAT-134`, `OPS-107` |

---

## 5. Verification, Regression Gates, and Stage Tracking

- **Gate & Packaging Parity:** All contract changes in `packages/contracts/src/crypto-agility.ts` must pass all 11 steps of `npm run gate` (including `SchemaMeta` conformance, `check-hostile-keys`, `check-duplicate-vocabularies`, `check-dependency-graph`, `vitest`) plus `npm run check:pack` and `node --test scripts/check-consumer-install.test.mjs`.
- **Continuous CI Verification (`PLAT-146`):** Purpose-aware negative/positive fixtures (malformed inputs, hostile keys, wrong-purpose reuse, downgrade attempts, emergency disablement, expired policy, reads-first compatibility, rollback, and validation performance budgets) live in `packages/contracts/src/crypto-agility.test.ts` and feed into `PLAT-146`.
- **Stage Ledger for `PLAT-143`:**
  - `inventoried`: Complete (`PLAT-131` baseline + `0.4.1` Contracts audit).
  - `implemented`: Complete in isolated draft branch (`antigravity/plat-143-crypto-agility-contracts`, synthetic fixtures only).
  - `deployed`: **Not deployed** (no production changes, no key rotation, no release gate changes).
  - `verified`: Pending independent `engine:codex` review and CI verification on Draft PR.
