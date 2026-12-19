# Design: moving signatures and trust to post-quantum algorithms (PLAT-132)

- Status: DRAFT, not reviewed. Design only: no key, signer, release or deployment changes.
- Builds on: the policy and registry in `adr-crypto-agility.md` (PLAT-143, vinci-contracts #61 at 1cce0c8: reviewed, not merged, waiting for George's security acceptance). That file is not on main yet.
- Source read on 2026-12-19: vinci-contracts 6c605c1, vinci-platform 0e6a00f2, vinci-relay 00bc67b5, vinci-code-cli 706607a22. This is what the source says, not what is deployed.

## 1. What signs what today

Every signature below is Ed25519.

| Record | Signer | Verifier | Lifetime | What blocks a new algorithm |
|---|---|---|---|---|
| CLI release manifest | CLI release workflow | `vinci/install.sh`, then the installed `vinci/updater/update.mjs` | As long as an old installer or updater is in use | Both require exactly 64 signature bytes and use one public key shipped with them |
| Attribution records (GitHub action, review publication) | Platform issuer role | Anyone checking the record later | As long as the record is used as evidence | `alg` must be `Ed25519`; review publication also builds an Ed25519 key itself |
| Relay access token | Platform | Relay | 10 minutes at most | `alg` must be `Ed25519`, 64 bytes |
| Revocation snapshot | Platform | Relay | Until the next one | `alg` must be `Ed25519` |
| Authority command | Device | Relay and host | Short | `alg` must be `Ed25519`; device public keys must be 32 bytes |
| Key directory entry | Not signed | Relay | Refresh after 1 hour | Key kind must be Ed25519 or X25519, 32 bytes |

Three facts shape the plan:

1. **The key directory is not signed.** Relay learns Platform's issuer key from Platform over HTTPS with a service secret. Relay's trust therefore rests on that channel. Post-quantum signatures on tokens add little until the directory itself is authenticated by a key Relay already holds.
2. **Platform holds one issuer key.** Its directory route answers for the current key only. After a key change the old key id is reported as not found, so there is no overlap period. Any migration needs two issuer keys at once, so this must be fixed first.
3. **The Node version we ship cannot do this natively.** Measured on this Mac with `node:crypto`:

| Runtime | ML-DSA-65 | ML-DSA-87 | SLH-DSA-SHA2-128s |
|---|---|---|---|
| Node 22.23.2 | not available | not available | not available |
| Node 24.18.0 | 3,309-byte signature | 4,627 bytes | 7,856 bytes |

Platform CI uses Node 22, Relay CI Node 20, and the CLI supports Node 22.19 and newer.

## 2. Order of work

A forged signature needs a working quantum computer at the time of the forgery. Unlike encrypted data, a signed record cannot be collected now and broken later to any effect once it has expired. So the order follows how long a verifier or a record stays in use:

1. **CLI releases.** An installed verifier that only knows Ed25519 cannot be repaired safely after Ed25519 falls, because the repair itself arrives under Ed25519. The new public key has to be in users' hands well before it is needed.
2. **Attribution records.** They must still prove something long after they were signed, and existing ones carry Ed25519 only (step B5).
3. **Platform, Relay and device signatures.** Short-lived, and both ends are ours to deploy. Last.

## 3. Rules

Attribution records follow these rules with one difference: the second signature is in a separate companion record (step B5).

- **Two signatures, both required.** During the transition a record carries an Ed25519 and an ML-DSA signature over the same bytes, as two separate standard signatures. Once the migration is complete, a reader requires both. We do not combine them into a construction of our own.
- **The transition itself gives no protection.** Until a reader requires both signatures, it still accepts a record that names only Ed25519, so someone who can forge Ed25519 can still deceive it. Only the last step of each track closes that gap, which is why the tracks must finish before Ed25519 is in doubt.
- **The reader decides what is required**, from its accepted policy or, for the installer, from a rule built into that release. A record never says which signatures are enough. Otherwise removing the second signature would be a downgrade.
- **Each key is pinned to one algorithm and one role.** This is the rule `acceptCryptoPolicy` already applies to policy issuers.
- **Both signatures name both algorithms** inside the signed bytes, so neither can be dropped or swapped unnoticed. An attribution record cannot name its companion, so a reader that needs the stronger proof must require the companion and treat a missing one as a failure.
- **Policy root.** The key that signs policies is separate from the issuer key, kept offline, and built into each consumer. Proposed: ML-DSA-87. Replacing it needs a statement signed by the old root, shipped in a release; after a compromise it needs a new release through another channel.
- **Libraries.** Native `node:crypto` on Node 24 is preferred. A JavaScript implementation is acceptable only after a security review of the exact version.

## 4. Steps

Two tracks. They do not wait for each other, and track A goes first if only one can be staffed. Within a track each step is released and confirmed before the next begins, and readers always go before writers. Attribution records (B5) are the exception: other people read them, and we cannot update their readers first.

**Track A: CLI releases**

1. Ship a release whose installer and updater contain the second public key. They accept a manifest with one signature, or with two valid ones.
2. Sign manifests twice. The existing `signature` field keeps its meaning, so old installers continue to work.
3. In a later release, require both. This relies on the updater refusing a manifest whose sequence is lower than the last one it installed. Otherwise an older release that accepts Ed25519 alone could be put back. A fresh install has no such history: it trusts the HTTPS channel that delivers `install.sh`.

**Track B: Platform, Relay, devices and attribution records**

1. **Contracts:** accept larger keys and signatures by registered algorithm in place of the fixed 32 and 64 bytes, as a new schema version. Version 1 records stay valid and unchanged.
2. **Platform:** serve a current and a next issuer key, with an overlap longer than the directory refresh (1 hour) plus the longest token (10 minutes). This is useful for ordinary key changes too.
3. **Relay:** read both schema versions, and check the key directory against a root it already holds. Then Platform signs tokens and snapshots twice. Then Relay requires both.
4. **Devices:** register a second device key, then sign commands twice, then require both.
5. **Attribution records:** the record itself does not change, so every existing reader still works.
   - **New records:** Platform also publishes a separate companion record. It holds the digest of the complete signed record and is signed with the new algorithm. A reader that does not know about companions sees only the Ed25519 signature and gets no added protection.
   - **Existing records:** while Ed25519 is still sound, check each Ed25519 signature, then publish a list of the digests of the records that passed. The list states that this check was made and is signed with the new algorithm.
   - **What this proves:** the signature on a companion or a list shows only that the holder of the new key vouched for those digests. It does not show when, and that holder could add a record later. An Ed25519-only record therefore keeps its value after Ed25519 falls only if its signature was checked before it was listed, and if something other than the list's own signature shows that the list existed before then, such as a public publication or an independent timestamp. An Ed25519-only record without both should not be relied on after that point.

Until readers require both signatures, rollback is to stop writing the new form while keeping its reader. After that, readers must first go back to accepting one signature, which lets an Ed25519 forger in again. So that last step is taken only when the second signature has proved reliable, and going back on it is a security decision, not a routine rollback.

## 5. Compatibility to prove with synthetic keys

| Reader | Old record | Record with both | Second signature removed | Second signature wrong |
|---|---|---|---|---|
| Today's | accepts | must be tested; today's schemas reject unknown fields | accepts | accepts (cannot see it) |
| New, transition | accepts | accepts | refuses, because the signed part names both | refuses |
| New, both required | refuses | accepts | refuses | refuses |

Also: a wrong-length key or signature, an unknown algorithm, a revoked key, an older policy, and an interruption before and after each activation.

Today's Contracts readers reject unknown fields, so a record with two signatures cannot simply be sent to them. Platform must know a reader's version before it sends the new form. For the CLI manifest, neither `install.sh` nor `update.mjs` rejects extra fields beside `signed` and `signature`, so a second signature placed there does not break them. Tested on 2026-12-19 with synthetic keys on Node 22: the real `update.mjs` (`verify-manifest`) and the installer's own check, in every distinct version found in the repository's 22 tags (three updaters, one installer; releases 0.0.50 to 0.0.67) and at 706607a22. All accept today's manifest and one with an added ML-DSA-65 signature. They also accept a manifest that names both algorithms inside `signed`, and refuse it once a name is removed. All refuse an altered manifest, a wrong Ed25519 signature, and an ML-DSA signature alone. This covers the signature check only, not a full install or update; track A must still do that. The updater also limits the manifest to 64 KiB, which leaves room for any signature in section 1.

## 6. Open decisions

| Decision | Owner | Recommendation |
|---|---|---|
| Node 24 for Platform and Relay | Platform lead | Yes, before step B3. A normal runtime upgrade with its own tests |
| ML-DSA on users' machines that have Node 22 | CLI lead | Use a reviewed JavaScript verifier in the installer, rather than forcing a Node upgrade |
| Libraries that only verify asynchronously, such as WebCrypto. `acceptCryptoPolicy` needs a synchronous answer | Contracts, with Mobile and web leads | Keep it synchronous and use a synchronous reviewed library there. Add an async entry point only if a consumer cannot |
| Who holds the policy root key, and where | George | Needed only before production; synthetic keys until then |
| Accepting this design | George (security acceptance) | After independent review |

## 7. Not checked

- What is deployed in production for any of these.
- Mobile, Vero and Work, and CLI versions before 0.0.50, which have no tag.
- Speed and size of ML-DSA in Relay's connection path.
- The December 2026 NIST timeline revision mentioned on PLAT-131.
