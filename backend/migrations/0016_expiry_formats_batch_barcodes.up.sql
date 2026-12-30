-- The 1.6.x invoice scanner stored expiry as printed (04/27), which expiry
-- blocking did not read. Rewrite those to YYYY-MM.
UPDATE medicines SET expiry =
    CASE WHEN length(p[2]) = 2 THEN '20' || p[2] ELSE p[2] END || '-' || lpad(p[1], 2, '0')
FROM (SELECT id AS mid, regexp_match(expiry, '^\s*(0?[1-9]|1[0-2])\s*[/-]\s*(\d{2}|\d{4})\s*$') AS p
      FROM medicines) parsed
WHERE id = mid AND p IS NOT NULL;

-- One row is one batch, so batches of a product share its barcode. Two
-- different products still may not.
DROP INDEX IF EXISTS medicines_barcode_key;
CREATE INDEX medicines_barcode_idx ON medicines (barcode) WHERE barcode IS NOT NULL;

CREATE FUNCTION medicines_barcode_one_product() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM public.medicines WHERE barcode = NEW.barcode AND id <> NEW.id
               AND lower(btrim(name)) <> lower(btrim(NEW.name))) THEN
        RAISE unique_violation USING MESSAGE = 'barcode is already assigned to another medicine';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER medicines_barcode_one_product BEFORE INSERT OR UPDATE OF barcode ON medicines
    FOR EACH ROW WHEN (NEW.barcode IS NOT NULL) EXECUTE FUNCTION medicines_barcode_one_product();
