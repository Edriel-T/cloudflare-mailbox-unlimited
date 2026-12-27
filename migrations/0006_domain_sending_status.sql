ALTER TABLE domains ADD COLUMN sending_confirmed INTEGER NOT NULL DEFAULT 0;

-- The primary domain was already used successfully before status tracking existed.
UPDATE domains SET sending_confirmed=1 WHERE name='example.com';
