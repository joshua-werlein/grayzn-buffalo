# Passive import preservation

Local release candidate. The checked-in Worker is OFF with an empty schedule. No HTTP reader, inference, publishing capability, callback to the importer or cleanup trigger. Only the new Worker uses this configuration. Keep both publishing services on the existing automatic parser 19 and evidence 2 policy. Deployment, enabling the collector, later shadow and cleanup are separate owner decisions.

## Scope

Use only the existing account, grayzn-db and private grayzn-photos bucket. The scheduled entry issues one bounded SELECT against recent committed import rows. Only after the configured start, accept that Page's exact parser 19 source, matching import identity, cleaned caption digest, image source version, attempt-specific pointer, stored image hash prefix and supported positive poster evidence. Include failed verification when the retained reading still identifies offers. Do not change an import disposition. No additional Facebook requests or changes to how staff post.

This is an operational sample of the rendition received by the import system. Facebook photo IDs, other attachments, intermediate edits, exact uploaded originals and posts missed by production are outside the guarantee. Empty and unsupported readings, excluded captions, identity failures, out-of-window and unresolved posts need separate accounting. A meal signal does not establish rights or exclude every kind of personal information. Authorize the exact Page and scope, review this residual risk and restrict custody before enabling. Never substitute this inventory for independent truth, a signed original release or the 60-family blind panel.

Each capture stores an encrypted record of the source, clocks, image version, caption, import ID, disposition, SHA-256, MIME and dimensions. Names use only approach-c-eval/001.bin through 048.bin. The first owner carries image bytes and a repost or new revision with identical bytes refers to that owner. Recovery follows the post identity and clocks, independently of slot order. The campaign ID includes the pinned public key and window. Create-only conditional writes serialize appenders. A timed-out PUT might already have committed. The next complete list reconciles it. Never reuse a partially deleted prefix, replace an occupied slot, or rotate a key in an open campaign.

One scan checks the newest 129 ledger records including an overflow sentinel, up to 128 in-scope results, one list of at most 49 slots and four image reads and writes. The working limit is 10 MiB per image, 32 MiB total ciphertext, 48 versions, 25 seconds per run and up to 30 days of admission. Schedule at UTC minute 17 every six hours, away from the regular feed cron. Admission expiry never deletes evidence. Defer overflow and stop for investigation if incomplete. A missing or invalid object counts as a gap. Reads rotate so a bad object cannot monopolize the scan. Use aggregate status only. Reconcile daily against the authorized source ledger, particularly exclusions, failed reads and late revisions. No retries inside a scan.

## Privacy and isolation

Deploy the tested site and feed boundaries first. Check that r2.dev and custom domains are disabled, all other consumers remain restricted and no lifecycle rule can delete finished evaluation objects. Public images, authenticated import images, upload retirement and both Facebook prune routines use separate allowlists. No custody keys in any UI. An R2 prefix is not an IAM boundary. The two Worker bindings themselves have broader access than the code uses. Keep account and deployment access restricted and independently review exact scripts. The observer contains no D1 mutation, delete, production token, AI, queue or KV access. Separate invocations isolate failures but cannot reserve account quota or prevent shared platform outages. Confirm production headroom first.

Use one independent custodian and an RSA-3072 OAEP key pair. Only the public SPKI (base64 DER) and verified lowercase SHA-256 fingerprint go to the Worker. Keep the private key and a protected recovery copy separately, outside Git and outside Cloudflare. The existing vault uses a fresh AES-GCM key per packet and authenticated wrapping. Never paste private key data into commands or logs. Never expose private R2 objects through a website route, account preview or signed public link.

## Recovery and cleanup

Take an independently verified encrypted backup under the existing private recovery procedure before enabling, regularly during collection and after admission stops. The full capture requires fewer than 1,000 objects and strictly less than 64 MiB across both live buckets. The higher inventory reader limit does not apply to full captures. Reserve the entire remaining campaign capacity and normal growth before starting and at each daily check. Stop admission if the reserve is threatened. Never change a historical recovery bundle. Require two matching inventories around the downloads, complete object metadata, exact byte counts, independently pinned checksums and a separate encrypted recovery copy. Any missing metadata, unexpected key, reference, retention rule or backup failure stops activation or cleanup.

From the private recovery process call `snapshot(emptyNewPath, config, listing, read)` in `custody.mjs`. Supply the six approved campaign variables, exact sorted evaluation-only R2 object records including custom metadata, and a bounded offline reader that returns just the ciphertext for the verified key and size from the restored archive. snapshot creates the new directory, writes only the encrypted packets and their private index and returns the manifest digest. Pin it independently in custody. The application does not provide archive downloads. Verify against an independent inventory and a clean second restore.

PowerShell from the verified project root, with the private paths and independent digest supplied locally:

```powershell
node tools/approach-c-shadow/r2/custody.mjs --dry-run $restoredDirectory $privateKeyFile $independentPin
if ($LASTEXITCODE -ne 0) { throw 'Stop, preserve all objects' }
```

The offline command verifies the exact set, hashes, authenticated decryption, references, byte lengths, image framing and full pixel decode before listing review-only slot names. No object is deleted. The on-Worker format check does not reconstruct pixels. Treat each rendition as provisional until decoded. Only the measured FBMD APP13 profile is accepted. Do not strip metadata, transcode or substitute an export image to bypass a failure.

After evaluation and independent evidence preservation, disable admission and remove the schedule, wait for propagation and outstanding work, confirm no later writes, recheck the exact prefix and digest, then obtain written owner approval for that specific plan. A private operator may delete only the matching exact evaluation keys, in descending slot order, with a fresh version and hash check for each. Stop on any difference. Never use recursive or age-based deletion. Verify an empty evaluation prefix and unchanged unrelated inventories. Retain the encrypted records and keys under the owner's evidence policy. No automatic erasure or broad deletion tool is included.

## Local verification

```powershell
node --test tools/approach-c-shadow/r2/*.test.mjs tools/approach-c-shadow/pilot/graph.test.mjs tools/approach-c-shadow/pilot/jpeg.test.mjs
node node_modules/wrangler/bin/wrangler.js deploy --dry-run --config tools/approach-c-shadow/r2/wrangler.toml
```

The private release handoff pins the exact tree, scope, rollback versions, operator variables and approval gates. Keep all structured publication and shadow inference off.
