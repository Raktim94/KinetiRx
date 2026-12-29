DROP TABLE daily_registers, document_counters, idempotency_keys, payments, sale_lines;
DROP INDEX uq_sales_invoice_no, idx_sales_history_created;
ALTER TABLE sales_history
    DROP COLUMN kind, DROP COLUMN business_date, DROP COLUMN currency, DROP COLUMN tax_amount,
    DROP COLUMN refund_amount, DROP COLUMN tendered_amount, DROP COLUMN change_amount, DROP COLUMN employee_id;
ALTER TABLE patients DROP COLUMN phone_e164;
