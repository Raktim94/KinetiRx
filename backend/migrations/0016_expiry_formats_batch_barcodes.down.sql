-- Expiry values stay in YYYY-MM, which every version reads. Recreating the
-- unique index fails while batches share a barcode: clear the duplicates first.
DROP TRIGGER IF EXISTS medicines_barcode_one_product ON medicines;
DROP FUNCTION IF EXISTS medicines_barcode_one_product();
DROP INDEX IF EXISTS medicines_barcode_idx;
CREATE UNIQUE INDEX medicines_barcode_key ON medicines (barcode) WHERE barcode IS NOT NULL;
