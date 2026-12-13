-- Apply before enabling section-proof/compact-2. Neither the existing writer
-- nor legacy readers need this table. No backfill or parser change.
CREATE TABLE special_evidence_parts (
  import_id TEXT NOT NULL REFERENCES special_imports(id) ON DELETE CASCADE,
  attempt TEXT NOT NULL,
  reading INTEGER NOT NULL CHECK(reading BETWEEN 0 AND 2),
  part INTEGER NOT NULL CHECK(part BETWEEN 0 AND 31),
  parts INTEGER NOT NULL CHECK(parts BETWEEN 1 AND 32 AND part < parts),
  digest TEXT NOT NULL CHECK(length(digest)=64),
  body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 24000),
  PRIMARY KEY(import_id,attempt,reading,part)
) WITHOUT ROWID;

-- Reading 2 is the application receipt. Originals cannot be replaced,
-- re-indexed or removed separately from the existing retention lifecycle.
CREATE TRIGGER section_no_replace BEFORE INSERT ON special_evidence_parts
WHEN EXISTS (SELECT 1 FROM special_evidence_parts
  WHERE import_id=NEW.import_id AND attempt=NEW.attempt
    AND (reading=2 OR (reading=NEW.reading AND part=NEW.part)))
BEGIN
  SELECT RAISE(ABORT,'Evidence already recorded');
END;
CREATE TRIGGER section_no_update BEFORE UPDATE ON special_evidence_parts
BEGIN
  SELECT RAISE(ABORT,'Immutable evidence');
END;
CREATE TRIGGER section_retain BEFORE DELETE ON special_evidence_parts
WHEN EXISTS (SELECT 1 FROM special_imports WHERE id=OLD.import_id)
BEGIN
  SELECT RAISE(ABORT,'Evidence follows import retention');
END;
-- Freeze both compatible views after staging. Review state and staff
-- decisions still change independently. A failed import can be requeued.
CREATE TRIGGER section_source_identity BEFORE UPDATE ON special_imports
WHEN OLD.classification_reason LIKE 'section-proof/%' AND (
  NEW.classification_reason IS NOT OLD.classification_reason OR NEW.id IS NOT OLD.id
  OR NEW.fb_post_id IS NOT OLD.fb_post_id OR NEW.fb_created_time IS NOT OLD.fb_created_time
  OR NEW.fb_updated_time IS NOT OLD.fb_updated_time OR NEW.caption IS NOT OLD.caption
  OR NEW.image_source_version IS NOT OLD.image_source_version OR NEW.model_id IS NOT OLD.model_id
  OR NEW.caption_hash IS NOT OLD.caption_hash OR NEW.parser_version IS NOT OLD.parser_version
  OR (OLD.processing_status='staged' AND (
    NEW.image_r2_key IS NOT OLD.image_r2_key OR NEW.image_hash IS NOT OLD.image_hash
    OR NEW.attempt_token IS NOT OLD.attempt_token OR NEW.candidate_json IS NOT OLD.candidate_json
    OR NEW.extracted_json IS NOT OLD.extracted_json OR NEW.validation_reason IS NOT OLD.validation_reason
    OR NEW.validation_result IS NOT OLD.validation_result OR NEW.processing_status IS NOT OLD.processing_status)))
BEGIN
  SELECT RAISE(ABORT,'Immutable section projection');
END;
CREATE TRIGGER section_stage BEFORE UPDATE OF processing_status ON special_imports
WHEN OLD.classification_reason LIKE 'section-proof/%' AND NEW.processing_status='staged'
 AND NOT EXISTS (SELECT 1 FROM special_evidence_parts p
    WHERE p.import_id=NEW.id AND p.attempt=NEW.attempt_token AND p.reading=2
    AND p.part=0 AND p.parts=1 AND json_extract(p.body,'$.accepted')=1
    AND json_extract(NEW.candidate_json,'$.section_proof')=p.digest
    AND json_extract(NEW.extracted_json,'$.section_proof')=p.digest)
BEGIN
  SELECT RAISE(ABORT,'Missing evidence receipt');
END;
