-- Transfer verification (checksum) and a restore test are different claims.
ALTER TABLE backup_history
    ADD COLUMN restore_tested_at  TIMESTAMPTZ,
    ADD COLUMN restore_test_error TEXT;
