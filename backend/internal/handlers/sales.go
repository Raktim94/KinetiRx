package handlers

import (
	"context"
	"errors"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"

	"kinetirx/backend/internal/httpx"
	"kinetirx/backend/internal/models"
)

const saleColumns = `id, inv, invoice_no, date, cust, name, patient, patient_id, phone, items, qty, amt, total, mode,
	items_detail, subtotal, discount_percent, doctor, address, age_gender, paid_amount, due_amount, kind, currency, tax_amount, refund_amount, tendered_amount, change_amount,
	created_at, updated_at`

func scanSale(row pgx.Row) (models.SalesRecord, error) {
	var s models.SalesRecord
	err := row.Scan(&s.ID, &s.Inv, &s.InvoiceNo, &s.Date, &s.Cust, &s.Name, &s.Patient, &s.PatientID, &s.Phone,
		&s.Items, &s.Qty, &s.Amt, &s.Total, &s.Mode, &s.ItemsDetail, &s.Subtotal, &s.DiscountPercent, &s.Doctor,
		&s.Address, &s.AgeGender, &s.PaidAmount, &s.DueAmount, &s.Kind, &s.Currency,
		&s.TaxAmount, &s.RefundAmount, &s.TenderedAmount, &s.ChangeAmount, &s.CreatedAt, &s.UpdatedAt)
	return s, err
}

// ListSales handles GET /api/sales. Supports optional ?date=YYYY-MM-DD and
// ?patientId= filters used by the daily-sales register and patient history views.
func (d *Deps) ListSales(c *gin.Context) {
	if after := c.Query("after"); after != "" {
		d.listNewSales(c, after)
		return
	}
	date := c.Query("date")
	patientID := c.Query("patientId")

	query := `SELECT ` + saleColumns + ` FROM sales_history WHERE ($1 = '' OR date = $1) AND ($2 = '' OR patient_id = $2) ORDER BY created_at DESC`
	rows, err := d.DB.Query(c.Request.Context(), query, date, patientID)
	if err != nil {
		httpx.Internal(c, "Failed to list sales")
		return
	}
	defer rows.Close()

	out := []models.SalesRecord{}
	for rows.Next() {
		s, err := scanSale(rows)
		if err != nil {
			httpx.Internal(c, "Failed to read sale row")
			return
		}
		out = append(out, s)
	}
	if rows.Err() != nil {
		httpx.Internal(c, "The list could not be read completely")
		return
	}
	httpx.OK(c, out)
}

// listNewSales answers GET /api/sales?after=<RFC 3339>: only the recent rows,
// so a till does not download the whole history after every sale. total lets
// the client notice it is out of step (a restore or reset) and reload.
func (d *Deps) listNewSales(c *gin.Context, after string) {
	since, err := time.Parse(time.RFC3339Nano, after)
	if err != nil {
		httpx.BadRequest(c, "after must be a timestamp")
		return
	}
	ctx := c.Request.Context()
	var total int
	if err := d.DB.QueryRow(ctx, `SELECT count(*) FROM sales_history`).Scan(&total); err != nil {
		httpx.Internal(c, "Failed to list sales")
		return
	}
	rows, err := d.DB.Query(ctx, `SELECT `+saleColumns+` FROM sales_history WHERE created_at >= $1 ORDER BY created_at DESC`, since)
	if err != nil {
		httpx.Internal(c, "Failed to list sales")
		return
	}
	defer rows.Close()
	out := []models.SalesRecord{}
	for rows.Next() {
		s, err := scanSale(rows)
		if err != nil {
			httpx.Internal(c, "Failed to read sale row")
			return
		}
		out = append(out, s)
	}
	if rows.Err() != nil {
		httpx.Internal(c, "The list could not be read completely")
		return
	}
	httpx.OK(c, gin.H{"total": total, "rows": out})
}

// GetSale handles GET /api/sales/:id.
func (d *Deps) GetSale(c *gin.Context) {
	row := d.DB.QueryRow(c.Request.Context(), `SELECT `+saleColumns+` FROM sales_history WHERE id = $1`, c.Param("id"))
	s, err := scanSale(row)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.NotFound(c, "Sale not found")
		return
	}
	if err != nil {
		httpx.Internal(c, "Failed to load sale")
		return
	}
	httpx.OK(c, s)
}

// CreateSale rejects the old unvalidated write. Sales are append-only and are
// recorded through POST /api/checkout, which checks price, stock and expiry.
func (d *Deps) CreateSale(c *gin.Context) {
	httpx.Error(c, 410, "gone", "POST /api/sales was replaced by POST /api/checkout")
}

// LookupSale handles GET /api/sales-lookup?invoice= for processing a return.
func (d *Deps) LookupSale(c *gin.Context) {
	ctx := c.Request.Context()
	invoice := c.Query("invoice")
	if invoice == "" {
		httpx.BadRequest(c, "invoice is required")
		return
	}
	rows, err := d.DB.Query(ctx, `SELECT `+saleColumns+` FROM sales_history WHERE upper(invoice_no) = upper($1) ORDER BY created_at DESC LIMIT 20`, invoice)
	if err != nil {
		httpx.Internal(c, "Failed to search invoices")
		return
	}
	defer rows.Close()
	sales := []models.SalesRecord{}
	for rows.Next() {
		s, err := scanSale(rows)
		if err != nil {
			httpx.Internal(c, "Failed to read sale row")
			return
		}
		sales = append(sales, s)
	}
	if rows.Err() != nil {
		httpx.Internal(c, "Failed to search invoices")
		return
	}
	for i := range sales {
		if sales[i].Lines, err = d.saleLines(ctx, sales[i].ID); err != nil {
			httpx.Internal(c, "Failed to load invoice lines")
			return
		}
	}
	httpx.OK(c, sales)
}

func (d *Deps) saleLines(ctx context.Context, saleID string) ([]models.SaleLine, error) {
	if err := ensureSaleLines(ctx, d.DB, saleID); err != nil {
		return nil, err
	}
	rows, err := d.DB.Query(ctx, `SELECT id, sale_id, line_no, COALESCE(medicine_id,''), name, batch, expiry, unit_type, qty, units,
			units_per_pack, unit_price, net_total, tax_rate, tax_amount, hsn, returned_qty, COALESCE(return_of_line_id,''), restocked
		FROM sale_lines WHERE sale_id = $1 ORDER BY line_no`, saleID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []models.SaleLine{}
	for rows.Next() {
		var l models.SaleLine
		if err := rows.Scan(&l.ID, &l.SaleID, &l.LineNo, &l.MedicineID, &l.Name, &l.Batch, &l.Expiry, &l.UnitType, &l.Qty,
			&l.Units, &l.UnitsPerPack, &l.UnitPrice, &l.NetTotal, &l.TaxRate, &l.TaxAmount, &l.HSN, &l.ReturnedQty,
			&l.ReturnOfLineID, &l.Restocked); err != nil {
			return nil, err
		}
		l.IsReturn = l.ReturnOfLineID != ""
		out = append(out, l)
	}
	return out, rows.Err()
}
