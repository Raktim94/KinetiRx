ALTER TABLE medicines ADD COLUMN lead_time_days INTEGER CHECK (lead_time_days >= 0);
