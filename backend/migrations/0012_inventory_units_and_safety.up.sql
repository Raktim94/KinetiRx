-- Exact smallest-unit stock, batch recall and per-item reorder settings.
--
-- stock_units (tablets, capsules, ...) is the quantity of record. stock (packs)
-- stays for every existing reader and is kept in step by a trigger, so the
-- previous application version still works if this release is rolled back.
ALTER TABLE medicines
    ADD COLUMN stock_units    BIGINT,
    ADD COLUMN recalled       BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN recall_reason  TEXT NOT NULL DEFAULT '',
    ADD COLUMN reorder_point  NUMERIC(14,3),
    ADD COLUMN reorder_qty    NUMERIC(14,3),
    ALTER COLUMN stock TYPE NUMERIC(14,4),
    ALTER COLUMN rate  TYPE NUMERIC(14,3),
    ALTER COLUMN omrp  TYPE NUMERIC(14,3),
    ALTER COLUMN mrp   TYPE NUMERIC(14,3);

CREATE FUNCTION units_per_pack(tabs NUMERIC) RETURNS BIGINT
    LANGUAGE sql IMMUTABLE AS $$ SELECT GREATEST(round(COALESCE(tabs, 1)), 1)::BIGINT $$;

-- Converts existing pack quantities. Fractions that an older version already
-- rounded away cannot be recovered; count loose stock after upgrading.
UPDATE medicines SET stock_units = round(stock * units_per_pack(tabs_per_strip));

CREATE FUNCTION medicines_sync_stock() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE upp BIGINT := units_per_pack(NEW.tabs_per_strip);
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.stock_units IS NULL THEN
            NEW.stock_units := round(NEW.stock * upp);
        ELSE
            NEW.stock := round(NEW.stock_units::NUMERIC / upp, 4);
        END IF;
    ELSIF NEW.stock_units IS DISTINCT FROM OLD.stock_units THEN
        NEW.stock := round(NEW.stock_units::NUMERIC / upp, 4);
    ELSIF NEW.stock IS DISTINCT FROM OLD.stock OR upp <> units_per_pack(OLD.tabs_per_strip) THEN
        NEW.stock_units := round(NEW.stock * upp);
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER medicines_sync_stock BEFORE INSERT OR UPDATE ON medicines
    FOR EACH ROW EXECUTE FUNCTION medicines_sync_stock();

ALTER TABLE medicines ALTER COLUMN stock_units SET NOT NULL;
