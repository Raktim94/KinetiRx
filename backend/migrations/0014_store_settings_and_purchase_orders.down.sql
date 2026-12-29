DROP TABLE purchase_orders;
ALTER TABLE invoice_config
    DROP COLUMN country, DROP COLUMN locale, DROP COLUMN timezone, DROP COLUMN prices_include_tax,
    DROP COLUMN tax_label, DROP COLUMN expiry_warning_days, DROP COLUMN default_reorder_point;
