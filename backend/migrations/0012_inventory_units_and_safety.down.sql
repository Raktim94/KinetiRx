DROP TRIGGER IF EXISTS medicines_sync_stock ON medicines;
DROP FUNCTION IF EXISTS medicines_sync_stock();
ALTER TABLE medicines
    DROP COLUMN stock_units, DROP COLUMN recalled, DROP COLUMN recall_reason,
    DROP COLUMN reorder_point, DROP COLUMN reorder_qty;
DROP FUNCTION IF EXISTS units_per_pack(NUMERIC);
