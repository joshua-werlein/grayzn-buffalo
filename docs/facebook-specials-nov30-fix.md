# November 30 specials reconciliation and alert reliability release

Status: reviewed and deployed on November 30 with the owner's explicit Worker, site, commit and push authorization. The implementation was verified against base `a358a11df0c3a78f635e08ce1e362c4aff66fce7`; see the [production closeout](facebook-specials-nov30-deployment.md) for final versions, CI results, preserved manual corrections and remaining verification limits. No direct production D1/KV/R2 writes, test emails, forced imports or configuration changes were part of the release.

## Root causes confirmed from stored production evidence

1. Morning source fidelity incorrectly rejected a correctly extracted $9.75 Chicken Strips lunch. Removing `11-1:30` left the attached `FROM` word in the meal comparison.
2. Evening service resolution coupled all four offers to strict recognition of the two All Day repeats. `Club on Rye [Bread]` and `with [a] Cup of Chili` were accurate readings of different posters, but failed exact identity comparison. Existing known All Day values disabled the positional fallback. Both real nightly prices were extracted correctly but no evening slots published.
3. Legacy lunch replacement consulted a day-wide daily-publication audit. An unrelated All Day write disabled the older-weekly-source exception. With a delayed weekly save, the valid daily lunch disappeared into staleSlots and alert policy incorrectly resolved the incident. This was reproduced separately; today's actual legacy bound was earlier than the daily poster.
4. Day-wide daily incident identity allowed the morning sent alert to absorb a distinct evening failure. The same design existed in delivery, Mexican Night and Special Events alerts. Existing sent history prevented dispatch of later independent failures.

The public website's corrected lunch was a newer staff edit, not automation recovery. Its `and French Fries` wording differs from the daily `with French Fries`; price alone does not establish exact equivalence. The correct outcome is to retain the deliberate newer correction, not falsely claim automation publication.

### Morning publication and alert check

Weekly import `2ebdb31d9646a3ab2d8c6f2d61b957de` came from Facebook post `583672228384067_1786673939667149`, created at 9:24:18 AM CST. Its unpriced lunch published at 9:25:48 AM. Daily import `424cb4517e0ea89cf2fbe04e47a7b36e`, post `583672228384067_1786682199666323`, followed at 9:32:20 AM. Its original extraction retained the $9.75 meal and attached FROM window; validation incorrectly rejected that offer while the two All Day offers published.

The alert was due at 10:04 AM and successfully sent at 10:30:27.863 AM, with one dispatch attempt. This was neither a missing transport nor an ongoing grace period. Its held-lunch diagnosis came from rejected source evidence while the verified current snapshot correctly displayed the owner's newer 10:06:22.222 AM correction. The new planner revalidates the original evidence and the alert evaluator suppresses that intentional correction outcome; it retains the prior sent history.

### Evening publication and alert check

Evening import `cdc0fd6467158010d50c8d55f54b5b3d`, post `583672228384067_1786992766301933`, was created at 3:55:30 PM CST and extracted around 3:57 PM. Original evidence contained burgers $14, half rack ribs $18.75 and both priced All Day repetitions. All four candidates were factually valid but had unknown service. Reconciliation audit events 1077–1080 recorded zero writes, four unknown offers and a possible All Day contradiction, alongside the morning lunch hold. Morning lunch was not the direct cause of the evening classification failure; repeated All Day identity was. The already-sent day-wide morning incident nevertheless concealed the separate evening failure.

Webhook receipt itself remains unconfirmed: historic telemetry returned 401. The stored extraction and reconciliation sequence is confirmed; off-cron timing alone is insufficient to prove webhook delivery.

### Current manual corrections check

The later read-only production snapshot confirmed both owner-saved nightly prices at 4:31:51.348 PM CST and the unchanged $9.75 lunch correction. Replaying those actual manual values keeps all three corrections. No production recovery write is necessary for that verified snapshot.

## Architecture implemented

### Fidelity, identity and assignment are distinct

`normalizeEvidenceOffer()` still compares each extraction against its own original evidence with ordered meal tokens and exact corroborated prices. Attached service introducers are consumed only together with a complete bounded time window. Supported house times, compact lunch notation, case, spacing and dash variations are covered. Standalone FROM and meal quantity/size ranges remain significant; changed ingredients, quantities, side choices and prices still fail validation.

`sameMealIdentity()` is a separate cross-poster comparator. It permits only closed grammatical equivalences: `on rye/wheat/white/sourdough [bread]` and the indefinite article before `cup`, `side salad` or `drink` after a meal connector. Existing punctuation/and/&/w-with and bounded dish-word ordering rules remain. New relaxed equivalence requires printed prices, and no price, ingredient, quantity, size, modifier or side-choice exemption was added to source validation. This is not fuzzy matching.

Equivalent evening All Day repeats preserve the established displayed wording and its writer timestamp. Separate per-slot authority metadata records newer corroboration, preventing an intermediate older conflicting poster from winning a later replay. A different staff correction still yields to a genuinely newer verified Facebook offer; a later staff correction remains protected.

Service assignment combines printed heading, offer-level labels/windows, verified same-day caption context, supported weekday layout, positions, existing verified All Day identities and source history. Caption context is supplied by the publisher, not trusted from model JSON, and does not override explicit printed scope.

For a supported dated night layout, a verifiable Nightly prefix can publish while an uncertain trailing All Day reading holds. Trailing offers need positive All Day role evidence, from explicit labels or matching main dishes in both extracted content and original evidence. Explicit service contradictions, competing Nightly dish identities, unsupported capacities, joined variants and current-day restrictions remain safety gates. Recognized repeats may appear in a different order without becoming extra nightly offers. Unknown or malformed whole-poster evidence can still fail closed when its possible scope genuinely contradicts every service; that safety dependency is retained deliberately.

### Slot-specific publication eligibility and honest outcomes

Audited older weekly lunch writers are checked for the lunch slot regardless of unrelated daily publications. Verified Facebook times determine precedence; import/save order is not source ordering. The legacy publication bound stays frozen and publication settings must match both day and week.

Initializing the legacy frame requires an existing populated automation value. An already-correct staff-approved display does not acquire a redundant revision just to initialize metadata. Its historical no-write regression is preserved.

Proven older proposals remain excluded as superseded. An unexplained legacy ordering conflict becomes an explicit `Existing publication provenance is unresolved` hold, instead of disappearing and implying resolution. Complete matching facts may be reported already correct. Outcomes distinguish published, pending automatic recovery, unresolved/partial publication, newer staff correction retained, already correct and superseded evidence. Repeated weekly reconciliation cannot replace a newer daily automation value.

### Independent incidents under the existing verified dispatch lifecycle

Daily failures are grouped by contributing verified content versions and affected service. Content versions use the Facebook post, image/caption hashes and verified publication/edit time, rather than a transient import ID or a comment-only updated_time. Related positions and failure categories produce one stable identity. Adding unrelated sources, reordering scans or changing harmless provider-message wording does not change that identity. Multiple terminal imports retain separate identities rather than selecting only the first. Publication holds now carry their actual contributing source IDs.

Delivery uses available source evidence and its fixed service window. Mexican Night uses its selected source version and category. Special Events groups the held event/source identities. Weekly Lunch and Wing Wednesday retain their existing independently fingerprinted lifecycles. Per-image alerts use the shared verified-content identity too, so comment-only reimports stay deduplicated and actual edited images can alert independently.

A Wing Wednesday hold groups with a related unsent daily failure only when both refer to the same poster. The daily proof retains that Wing identity. Repeated scans do not send a second Wing email after a combined notification, while a later poster's Wing failure can take its own verified lifecycle. An unrelated Lunch failure cannot consume the Wing notification.

The first existing base key in each scope is preserved for compatibility. Legacy attribution compares the true verified content edit time, not merely the original post creation time, so editing a morning post later cannot inherit a pre-edit sent incident. Later distinct failures receive fingerprinted keys. A legacy sent key can be associated only with sources already posted at its original observation; an unattributed legacy key is permanently retired from binding to later failures. Existing sent/uncertain history is never reset. First detection and due times are retained for sent incidents.

Each independent incident gets its own grace period. Recovery resolves or intentionally suppresses it before dispatch; repeated scans of the same failure do not resend it. The original scan token, complete business-snapshot comparison, monotonic observation guard, atomic claim, final evidence fence, bounded send lifecycle and uncertain-send quarantine remain in force. No D1 schema migration is needed.

## Files changed

- `workers/fb-feed/evidence.js`: service phrases, separate meal identity, independent supported service assignment, verified caption context, repeat preservation and contributing-source attribution.
- `workers/fb-feed/reconcile.js`: pass verified source caption context to contract 2 planning.
- `workers/fb-feed/guarded-auto.js`: slot-specific weekly provenance, explicit stale holds and per-offer outcomes.
- `workers/fb-feed/alert-runtime.js`: stable incident grouping and compatible lifecycle for daily, delivery, Mexican Night and Special Events; preserve sent history and identity at revalidation.
- `workers/fb-feed/alert-detail.js`: fixed diagnostic labels for provenance holds and incomplete publication.
- `workers/fb-feed/nov30-regression.test.js`: convert every investigation reproduction and TODO into desired behavior; add systematic variations and related-scope coverage.
- `tests/automation-approval.test.mjs`: preserve the existing approval regression and extend it to distinguish independently valid raw meal facts from uncertain readings that still require their exact saved staff approval.
- Existing `alert-runtime.test.js`, `nov5-newer-poster.test.js`, `oct2-regression.test.js`, `oct23-friday-night.test.js` and `same-cron.test.js`: retain historical and persistence-failure coverage while asserting intentional provenance holds, source attribution, unchanged All Day wording and independent Nightly publication.
- `workers/fb-feed/wing-wednesday-integration.test.js`: extend the existing combined-notification regression to verify deduplication after another complete scan.
- `tests/fixtures/nov30-facebook-posters.json`: immutable actual morning/weekly/evening imports, original responses, candidates, audit events, provenance and alert snapshot from the investigation.
- This release report.

Existing unrelated files and all historical evidence were preserved. No dependencies, parser version, bindings, secrets, schedules, SQL migrations or runtime modes were changed. No task worktree or temporary branch was created. The reviewed implementation was committed and pushed from the primary checkout under the owner's later explicit release authorization.

## Pre-deployment replay and verification

Actual November 30 evidence now produces the priced daily lunch. With the recorded later staff lunch correction present, the evening replay produces:

- Nightly #1: `2 Burgers with an Order of Fries $14`.
- Nightly #2: `Half Rack Ribs with Mac and Cheese and Coleslaw $18.75`.
- The original two All Day entries and their publication provenance unchanged.
- The newer manual lunch text and edit timestamp unchanged.

All 15 investigation test cases were retained and converted. Both former TODO acceptance cases are now active assertions. Expanded coverage includes service phrase variations, strict meal/price negative cases, quantity ranges, delayed weekly saves and unrelated writes, weekly/daily replay, numbered/unnumbered and reordered repeats, independently valid offers alongside uncertainty, genuinely competing offers, all seven weekday capacities, trusted versus spoofed caption context, older/newer staff edits, source-order variation, separate morning/evening incidents, grace/deduplication, recovery before/after dispatch and independent delivery/Mexican/Event failures. Existing historical, concurrent-writer and dispatch-fence regressions remain part of the complete suites.

Final validation results are recorded below after completion; investigation-era passing defect reproductions are not counted as proof of the fix.

| Final check | Result | Evidence log in project workspace implementation/ |
| --- | --- | --- |
| Complete Facebook Worker suite, `node --test --test-concurrency=8 workers/fb-feed/*.test.js` | 1,932 passed; 0 failed, skipped or TODO | `worker-final-accepted.log` |
| Complete application suite, `node --test --test-concurrency=4 tests/*.test.mjs` | 515 passed; 0 failed, skipped or TODO | `app-final-accepted.log` |
| Targeted final provenance, staff-correction and November 30 replays | 99 passed | `provenance-noop-final.log` |
| Astro check | 0 errors, 0 warnings; 29 existing hints | `astro-final-accepted.log` |
| Production build | Passed | `build-final-accepted.log` |
| Facebook Worker deployment dry-run | Passed; exited without deploying | `worker-dry-run-final-accepted.log` |
| Site Worker deployment dry-run | Passed; exited without deploying | `site-dry-run-final-accepted.log` |
| Git diff formatting and scope review | Passed; main and origin/main unchanged; local changes uncommitted | Final local Git inspection |

These totals come from the final source. Earlier failed or interrupted diagnostic runs remain archived for transparency and are not release evidence. The final complete run also passes unchanged mandatory-verification, budget-exhaustion, malformed-repair, current-day, concurrent-write and alert-fence regressions. No historical coverage was removed to obtain passing results.

Build/validation logs are retained outside the repository in the ChatGPT project workspace `implementation/`. The fixture's first two source records were compared with the original morning capture and were unchanged. Tests use disposable local databases and mocked network/email. Historical fixtures from the existing suite replay under their original dates; no production backfill was performed.

## Broader pipeline audit and remaining limits

- Monday–Sunday: supported capacities and layouts remain explicit; Tuesday Mexican Night and weekend unsupported Nightly publication are not inferred. New equivalence does not invent services or silently drop competing offers.
- Weekly Lunch: verified older writer provenance replaces day-wide audit dependency. Weekly replay and staff chronology remain guarded.
- Mexican Night: menu fidelity/uncertainty, schedule validation, source ordering and whole-menu atomic publication policy remain unchanged. Whole-menu hold on uncertain menu evidence is an established policy, not changed into partial menu publication by this release. Alert identity now distinguishes later selected sources/categories.
- Wing Wednesday: existing option-specific decisions and independently fingerprinted alerts retained; named Wing/service/price safeguards remain.
- Soup: standalone soup identity/capacity and no-price policy retained. No source-equivalence shortcut validates or invents soup choices.
- Delivery: cancellation, current-day service window, manual display override, expiration and persistence fences retained. Later independent source evidence cannot inherit a previous sent failure.
- Special Events: existing event/source identity, duplicates, removal tombstones and staff decisions remain separate from daily specials. Alert grouping now distinguishes changed held-event/source sets.

The historical webhook receipt gap remains: the telemetry API returned 401 with the available credential. Stored extraction, candidates, audits and publication state were independently available and preserved. This does not block local verification, but the original webhook receipt cannot be claimed proven.

Automatic source equivalence is deliberately bounded; materially different meals or unsupported poster layouts still require review. This release does not promise unattended publication of genuinely ambiguous evidence or exactly-once external email delivery after uncertain provider acceptance.

## Migration and backward compatibility

No migration is required. Existing incident-key and proof_json columns hold the new optional fingerprints. The existing daily publication settings JSON gains an optional per-slot `authorities` map; its original `times` writer records remain intact. Source extractions remain immutable; old incident rows and sent history are retained. No bulk requeue or data rewrite is required. Contract 2 planning revalidates staged evidence rather than relying on obsolete per-offer issue strings. Failed daily readings can recover only from a closed set of deterministic factual rejections, after complete current fidelity checks, without AI or import mutation. Failed mandatory verification, exhausted budgets and conflicting or incomplete repair readings remain held; genuine mismatches and invalid weekly/daily hybrids remain held too.

An older Worker understands the original base keys but cannot maintain the new independent failure identities. On rollback, retain all rows and avoid overlap between old/new versions. Review any ready fingerprinted incidents before resuming old alert evaluation: old code may not refresh their proof. Unknown/uncertain provider acceptance remains quarantined; never clear it as part of rollback.

## Deployment procedure — executed with owner authorization

1. Review the final diff, this report, complete validation results and unchanged production configuration. Confirm HEAD/main and no concurrent unreviewed changes. A push to main triggers the site deployment. The owner explicitly authorized both releases and the necessary commit/push after reviewing this implementation; subsequent releases require their own authorization.
2. After explicit authorization, deploy the reviewed Facebook Worker with the existing config. The same evidence/reconciliation helpers are also bundled by src/lib/automation-approval.ts for staff suggestions, so a separately authorized site release through the existing GitHub Actions pipeline keeps admin behavior consistent. Worker-first rollout repairs unattended publication; it does not update the old admin bundle. A site commit/push is not authorized by a Worker-only approval. No migrations, settings updates, binding changes, secret changes or cron changes are part of this release. Record its version and retain previous version `5a8e3bb6-a522-48e4-80cf-6bafbcaac383` for rollback.
3. Allow the normal complete current-day scan. Verify current source IDs, each slot's content/price/provenance, retained staff timestamps, reconciliation outcomes, complete alert evaluation, independent incident keys, grace times and original sent history. Verify `/specials` publicly. Do not send a real test email or force a historical run.
4. Observe the next normal poster cycle for duplicate prevention and independent failure handling. If verified content is withheld, staff corrections are overwritten, duplicate offers appear or alert fencing/identity fails, stop further rollout and investigate the exact snapshot.

## Rollback and safe recovery

If authorized rollback is necessary, pause both publication (SPECIALS_IMPORT_MODE=OFF) and alerts (SPECIALS_ALERT_MODE=OFF) only under explicit approval for that exact rollback configuration, then restore the prior runtime. The old runtime does not understand independent fingerprints or the newer authority map, so do not resume it without reviewing ready incident proofs and slot ordering. Review proof expiry and scan-token invalidation before re-enabling alerts. The previously observed site rollback version is bed2c529-4665-4b1b-93e1-473b0bf5b1b3; re-read active versions before rollout. Keep all incident rows and provenance history. Do not restore the whole database, delete incidents, reset sent timestamps or clear uncertain attempts. Manual editor corrections remain the safe content recovery path; the old runtime still has the known November 30 defects. No rollback or runtime-mode change was performed here.

Read-only production verification confirmed the owner saved both nightly prices at 2026-11-30T22:31:51.348Z (4:31:51 PM CST), while the $9.75 lunch edit stayed at 10:06:22 AM. The actual manual-recovery replay retains those values and suppresses the old incident without erasing its sent history. Before any recovery, re-read the actual current values and edit times; do not reuse the earlier investigation's unpriced nightly snapshot. After deployment, unchanged older Facebook evidence must preserve those newer corrections. If another correction is needed, use the normal staff editor to save the verified meal and price, then verify D1 and the public page. A genuinely newer verified Facebook poster may later replace it under the normal source-of-truth policy.

If this release is deployed on a later date, do not bypass current-day restrictions to republish November 30. Leave that day's history intact. No force publish, bulk requeue, new AI extraction, production incident reset or unrelated automation change is part of recovery.
