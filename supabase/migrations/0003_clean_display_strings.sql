-- Safely strip developer seed suffixes and photo licensing tags from user-facing display columns
-- while preserving internal record_origin audit metadata in PostgreSQL.

UPDATE staff_profiles
SET designation = REGEXP_REPLACE(designation, '\s*\(Demo Seed\)$', '')
WHERE designation LIKE '%(Demo Seed)';

UPDATE gallery_photos
SET caption = REGEXP_REPLACE(caption, '\s*\(Illustrative [^)]*photograph\)\.?$', '.')
WHERE caption ~ '\(Illustrative [^)]*photograph\)\.?$';

UPDATE gallery_albums
SET description = CASE
  WHEN description LIKE 'Illustrative stock photography depicting %'
    THEN INITCAP(REPLACE(description, 'Illustrative stock photography depicting ', ''))
  WHEN description LIKE 'Illustrative high-resolution photography of %'
    THEN INITCAP(REPLACE(description, 'Illustrative high-resolution photography of ', ''))
  WHEN description LIKE 'Illustrative architectural walkways %'
    THEN 'Campus architectural walkways and track-and-field athletics facilities.'
  ELSE description
END
WHERE description LIKE 'Illustrative %';
