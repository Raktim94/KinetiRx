-- Store region/tax settings and durable purchase-order numbers.
ALTER TABLE invoice_config
    ADD COLUMN country             TEXT NOT NULL DEFAULT '',
    ADD COLUMN locale              TEXT NOT NULL DEFAULT '',
    ADD COLUMN timezone            TEXT NOT NULL DEFAULT '',
    ADD COLUMN prices_include_tax  BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN tax_label           TEXT NOT NULL DEFAULT '',
    ADD COLUMN expiry_warning_days INTEGER NOT NULL DEFAULT 90 CHECK (expiry_warning_days BETWEEN 0 AND 1095),
    ADD COLUMN default_reorder_point NUMERIC(14,3) NOT NULL DEFAULT 10 CHECK (default_reorder_point >= 0);

CREATE TABLE purchase_orders (
    id            TEXT PRIMARY KEY,
    number        TEXT NOT NULL UNIQUE,
    business_date DATE NOT NULL,
    dist          TEXT NOT NULL DEFAULT '',
    order_ids     TEXT[] NOT NULL DEFAULT '{}',
    status        TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','ordered')),
    created_by    TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    confirmed_at  TIMESTAMPTZ
);
