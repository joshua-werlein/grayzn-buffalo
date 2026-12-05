# Facebook temporary hours

Temporary hours are dated adjustments to kitchen, bar, or whole-business service. The website uses the notice to qualify specials and delivery while leaving stored operating hours, specials, delivery preferences, and other automation policies intact.

## Evidence and precedence

- The verified Grayz’n Buffalo Page is authoritative. A staff correction applies at its recorded time. Unchanged and older Facebook evidence preserve that correction. A newer verified Facebook decision may replace or cancel it.
- Text-only posts can be parsed directly. Every new or materially changed image can receive a focused Gemma read, including image-only specials posters with a notice in a footer. The meal prompt, model schema, and eligible publication window are unchanged.
- Focused output is a list of quotes with any uncertainties. A quote is a candidate. The hours validator requires an actual temporary change, an attributable service, a date, and an unambiguous schedule. It holds conflicting evidence, generic promotional times, and incomplete scope. Indefinite closures and recurring schedule statements are outside the feature.
- Focused readings are cached by the full SHA-256 of the downloaded image. The date resolver applies the reading in each post’s own verified context. One selective reread can supply missing context. A hard allowance of two attempts per image, including failed calls, keeps provider consumption bounded.
- The existing import ledger records the reservation under an hours-only ID, with at most 12 calls per Chicago date. Those calls do not spend the meal pipeline’s 50-call application allowance. Cloudflare account-level quotas still apply to both. A durable lease prevents concurrent queue and cron redeliveries from purchasing the same reading.
- Explicit cancellations fence older evidence. Independent equivalent sources can justify the same public notice. Deleting one source does not cancel a separately verified duplicate or supersede a newer decision. Superseded schedules cannot resurface when the newest source disappears.
- A partial reading of an edited multi-day post does not withdraw its other verified dates. Corrections to one scope still apply inside any separately verified whole-business restrictions.

## Discovery and source recovery

The existing half-hour cron and signed webhook queue run hours processing alongside the meal scan. Hours use a bounded rolling 48-hour Graph window, with up to three pages of 50 posts and a bounded work batch. Incomplete pagination does not supply absence evidence. Known unexpired sources also get exact post checks so older original posts can receive verified changes outside the discovery window.

On an uncertain lookup, persist the recovery attempt and schedule quiet checks at two and fifteen minutes from the first failure. Cron remains the fallback, and recovery finishes after the third failed check or the 30-minute bound. A last verified adjustment is visible during unresolved recovery only when it can affect a customer soon or is already affecting service. After exhaustion, material retained notices carry a call-to-confirm label. An alert can be claimed once per affected date and service after the recovery budget is exhausted, with another valid source or a newer decision fencing the claim. The existing approved email transport is reused. Routine success, retries, verified withdrawals, cancellations, and expiration generate no email.

Production deletion handling is independently gated. The verified webhook can carry only the Page-matched post identity and narrow lifecycle metadata. The local positive contract recognizes a signed exact post deletion, with notification send time used only for stale-delivery checks. It does not treat a hide, ambiguous remove, permission failure, missing feed member, or Graph error as confirmed deletion. A missed provider signal can remain unverifiable. Verify the actual Meta payload and ordering on a nonproduction Page before enabling this contract.

## Presentation and staff review

The shared resolver reads indexed active and upcoming decisions and applies them at render time. A date-only endpoint defaults to 2 AM America/Chicago on the following date. The first valid local instant after the spring gap is used for the default. An ambiguous explicit clock time is held. An evidenced overnight range or a stated cutoff can establish a different endpoint.

For December 7, the banner identifies a 4 PM kitchen close. The lunch offer and independently available 11 AM–1:30 PM delivery are unaffected. All-day food is qualified and food scheduled after closing is marked unavailable. The restriction does not apply to bar service. A kitchen or whole-business restriction that overlaps delivery changes the display only during the affected service window. Staff can see held or uncertain evidence in Automation Review and make dated corrections in existing Settings.

## Local validation and activation gates

The additive schema is [0031_temporary_hours.sql](../migrations/0031_temporary_hours.sql). Local tests apply it to disposable test databases.

Run the focused checks with `node --test workers/fb-feed/temporary-hours.test.js`. Run the standard Astro check, build, application tests, and Facebook Worker tests for integration review.

The feature is disabled unless `TEMPORARY_HOURS_MODE=ON` is provided to the respective site and Facebook Workers. The optional deletion and email gates are `TEMPORARY_HOURS_DELETE_PROOF=VERIFIED_POST_DELETE` and `TEMPORARY_HOURS_ALERTS=ON`. They are runtime checks, with no production configuration supplied by this change. Email also requires the existing provider and approval checks. If the public feature is disabled, the site falls back to its ordinary presentation.

Phase 3 accepts the limited historical image benchmark for initial publication. Before enabling deletion proof, capture a genuine signed image-post deletion from an authorized nonproduction Page on the production Graph version and verify withdrawal, replays, and independently sourced duplicates. Until then keep `TEMPORARY_HOURS_DELETE_PROOF=OFF`. Graph recovery, explicit cancellations and corrections, expiry, and unrelated webhook processing still run. The real-image set should continue to grow as mixed specials and hours posters arrive.

## Production release and December 3 replay

1. Capture the current site and Facebook Worker versions at 100% and a fresh D1 Time Travel bookmark. Take a private SQL export in a low-traffic window and verify a disposable local restore, since the export locks D1 while it runs.
2. Confirm `0031_temporary_hours.sql` is the only pending migration. Apply it to the shared `grayzn-db` only in the approved release. Check the receipt and the table and index definitions. Deploy the Facebook Worker and then the site with the feature off and verify the existing feed, webhook authentication, public pages, and staff authentication. A push to `main` starts the site deployment workflow automatically. Keep the feature variables in the intended deployment configuration so a later site build does not erase them.
3. Set the Facebook Worker to `TEMPORARY_HOURS_MODE=REPLAY_ONLY`, with `TEMPORARY_HOURS_REPROCESS_POST_ID=583672228384067_1790484622619414`. Keep presentation off. The replay-only setting permits the single private queue target without starting hours discovery. The source was published December 3 at 5:18:50 PM Central and leaves the automatic rolling scan on December 5 at 5:18:50 PM Central.
4. Through the existing private `grayzn-fb-import-trigger` queue, publish the JSON message below once using an authorized Cloudflare Queues publisher. The public webhook cannot emit this message. The Worker requires the configured Page and exact post ID, fetches the current Graph record, and uses the same focused extraction, reservation, and revision checks as the normal hours scan. A retry uses the cached reading and normal queue retry limits. This replay does not trigger historical meal processing or accept caller-supplied hours evidence. [Cloudflare’s authenticated queue publishing procedure](https://developers.cloudflare.com/queues/examples/publish-to-a-queue-via-http/)

   ```json
   {"body":{"type":"temporary-hours-reprocess","postId":"583672228384067_1790484622619414"}}
   ```

5. Confirm one authoritative kitchen notice for December 7 with `closes_ms` corresponding to 22:00 UTC, `expires_ms` to 08:00 UTC on December 8, and the stated employee Christmas party in its source evidence. Repeat the exact private replay once to verify idempotency. Clear the replay allowlist, enable `TEMPORARY_HOURS_MODE=ON` on the Facebook Worker, and set `TEMPORARY_HOURS_DISCOVERY_FROM` to the UTC cutover timestamp to prevent backfill of unrelated posts. Enable `TEMPORARY_HOURS_MODE=ON` on the site and check Home and Specials. Verify the original meal import, saved specials, delivery records, and regular operating hours. A held source, conflicting evidence, missing notice, or incorrect public scope stops the release. Keep all evidence and queue history for diagnosis.
6. If the feature mispublishes an adjustment or disrupts the existing feed or meal automation, turn off the site hours switch, then the Facebook hours switch. Restore the recorded pre-release Worker versions if needed, retaining migration 0031 and its rows. Whole-database restoration requires a separate disaster-recovery decision because it can discard intervening staff and automation writes.

### December 4 controlled release outcome

Migration 0031 was applied after a fresh private export and a verified local restore. The site stayed off and the Facebook Worker stayed in replay-only mode during the exact December 3 queue job. The two reserved Workers AI calls produced no validated reading for the poster. No public notice or hours alert was created. Both Workers were restored to their pre-release versions. The migration receipt, image attempt records, and original business data were retained.

Before another production replay, reproduce and diagnose the Workers AI response contract using the exact image and a nonproduction binding. Verify a complete structured reading containing the printed kitchen scope, December 7, 4 PM, and the employee Christmas party reason. Preserve the production inference history and obtain approval for any new production attempt. Automatic deletion proof remains off pending the separate genuine Meta event test.
