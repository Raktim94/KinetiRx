-- Server-authoritative checkout: immutable sale lines, a payment ledger,
-- idempotent writes, server-allocated numbers and one register per date.

-- Three decimal places, for currencies such as KWD, BHD and OMR.
ALTER TABLE sales_history
    ALTER COLUMN amt TYPE NUMERIC(14,3), ALTER COLUMN total TYPE NUMERIC(14,3),
    ALTER COLUMN subtotal TYPE NUMERIC(14,3), ALTER COLUMN paid_amount TYPE NUMERIC(14,3),
    ALTER COLUMN due_amount TYPE NUMERIC(14,3),
    ADD COLUMN kind              TEXT NOT NULL DEFAULT 'sale' CHECK (kind IN ('sale','return','exchange')),
    ADD COLUMN business_date     DATE,
    ADD COLUMN currency          TEXT,
    ADD COLUMN tax_amount        NUMERIC(14,3),
    ADD COLUMN refund_amount     NUMERIC(14,3),
    ADD COLUMN tendered_amount   NUMERIC(14,3),
    ADD COLUMN change_amount     NUMERIC(14,3),
    ADD COLUMN employee_id       TEXT;

-- business_date is only set by the checkout endpoint, so historical invoices,
-- which may already repeat a number, are left exactly as they are.
CREATE UNIQUE INDEX uq_sales_invoice_no ON sales_history (invoice_no) WHERE business_date IS NOT NULL;
CREATE INDEX idx_sales_history_created ON sales_history (created_at DESC, id DESC);

ALTER TABLE patients
    ALTER COLUMN total_due TYPE NUMERIC(14,3), ALTER COLUMN due_amount TYPE NUMERIC(14,3),
    ADD COLUMN phone_e164 TEXT;
ALTER TABLE patients_due ALTER COLUMN due TYPE NUMERIC(14,3);
ALTER TABLE expenses ALTER COLUMN amt TYPE NUMERIC(14,3);

CREATE TABLE sale_lines (
    id               TEXT PRIMARY KEY,
    sale_id          TEXT NOT NULL REFERENCES sales_history(id) ON DELETE CASCADE,
    line_no          INTEGER NOT NULL,
    medicine_id      TEXT,              -- snapshot, kept if the item is later deleted
    name             TEXT NOT NULL,
    batch            TEXT NOT NULL DEFAULT '',
    expiry           TEXT NOT NULL DEFAULT '',
    unit_type        TEXT NOT NULL CHECK (unit_type IN ('pack','loose','legacy')),
    qty              NUMERIC(14,3) NOT NULL CHECK (qty > 0),
    units            BIGINT NOT NULL DEFAULT 0,   -- smallest units taken from stock
    units_per_pack   BIGINT NOT NULL DEFAULT 1,
    unit_price       NUMERIC(14,3) NOT NULL,
    net_total        NUMERIC(14,3) NOT NULL,      -- after discount, including tax
    tax_rate         NUMERIC(5,2) NOT NULL DEFAULT 0,
    tax_amount       NUMERIC(14,3) NOT NULL DEFAULT 0,
    hsn              TEXT NOT NULL DEFAULT '',
    returned_qty     NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (returned_qty >= 0 AND returned_qty <= qty),
    return_of_line_id TEXT REFERENCES sale_lines(id),
    restocked        BOOLEAN NOT NULL DEFAULT false,
    UNIQUE (sale_id, line_no)
);
CREATE INDEX idx_sale_lines_medicine ON sale_lines (medicine_id);
CREATE INDEX idx_sale_lines_return_of ON sale_lines (return_of_line_id);

CREATE TABLE payments (
    id            TEXT PRIMARY KEY,
    kind          TEXT NOT NULL CHECK (kind IN ('sale','refund','collection')),
    method        TEXT NOT NULL CHECK (method IN ('cash','upi','card','bank','other')),
    label         TEXT NOT NULL DEFAULT '',
    amount        NUMERIC(14,3) NOT NULL CHECK (amount > 0),
    sale_id       TEXT REFERENCES sales_history(id) ON DELETE SET NULL,
    due_id        TEXT,
    patient_id    TEXT,
    party_name    TEXT NOT NULL DEFAULT '',
    business_date DATE NOT NULL,
    employee_id   TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_payments_date ON payments (business_date);
CREATE INDEX idx_payments_due ON payments (due_id);

-- One row per accepted write request; a retry replays the stored response.
CREATE TABLE idempotency_keys (
    key          TEXT PRIMARY KEY,
    request_hash TEXT NOT NULL,
    response     JSONB,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE document_counters (
    series TEXT NOT NULL,
    period TEXT NOT NULL,
    value  BIGINT NOT NULL,
    PRIMARY KEY (series, period)
);

CREATE TABLE daily_registers (
    business_date           DATE PRIMARY KEY,
    version                 INTEGER NOT NULL DEFAULT 1,
    prev_bd                 NUMERIC(14,3) NOT NULL DEFAULT 0,
    today_sell              NUMERIC(14,3) NOT NULL DEFAULT 0,
    phone_pe                NUMERIC(14,3) NOT NULL DEFAULT 0,
    expenses                NUMERIC(14,3) NOT NULL DEFAULT 0,
    bank_shift              NUMERIC(14,3) NOT NULL DEFAULT 0,
    is_locked               BOOLEAN NOT NULL DEFAULT false,
    opening_cash            NUMERIC(14,3) NOT NULL DEFAULT 0,
    total_sales             NUMERIC(14,3) NOT NULL DEFAULT 0,
    cash_sales              NUMERIC(14,3) NOT NULL DEFAULT 0,
    upi_sales               NUMERIC(14,3) NOT NULL DEFAULT 0,
    card_sales              NUMERIC(14,3) NOT NULL DEFAULT 0,
    total_expenses          NUMERIC(14,3) NOT NULL DEFAULT 0,
    denominations           JSONB NOT NULL DEFAULT '{}'::jsonb,
    closing_physical_cash   NUMERIC(14,3) NOT NULL DEFAULT 0,
    cash_difference         NUMERIC(14,3) NOT NULL DEFAULT 0,
    is_drawer_closed        BOOLEAN NOT NULL DEFAULT false,
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Copy the single old register to its date. The old table is left untouched
-- so it can be restored from if this release is rolled back.
DO $$
DECLARE r daily_register%ROWTYPE; d DATE;
BEGIN
    FOR r IN SELECT * FROM daily_register LOOP
        BEGIN
            d := r.date::DATE;
        EXCEPTION WHEN others THEN
            d := NULL;
        END;
        INSERT INTO daily_registers (business_date, prev_bd, today_sell, phone_pe, expenses, bank_shift, is_locked,
            opening_cash, total_sales, cash_sales, upi_sales, card_sales, total_expenses, denominations,
            closing_physical_cash, cash_difference, is_drawer_closed, updated_at)
        VALUES (COALESCE(d, r.updated_at::DATE), r.prev_bd, r.today_sell, r.phone_pe, r.expenses, r.bank_shift,
            r.is_locked, r.opening_cash, r.total_sales, r.cash_sales, r.upi_sales, r.card_sales, r.total_expenses,
            r.denominations, r.closing_physical_cash, r.cash_difference, r.is_drawer_closed, r.updated_at);
    END LOOP;
END $$;
