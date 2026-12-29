package handlers

import (
	"errors"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"kinetirx/backend/internal/httpx"
	"kinetirx/backend/internal/middleware"
)

// SetRecall handles POST /api/medicines/:id/recall. A recalled batch cannot be
// sold or restocked until the recall is lifted.
func (d *Deps) SetRecall(c *gin.Context) {
	var in struct {
		Recalled *bool  `json:"recalled" binding:"required"`
		Reason   string `json:"reason" binding:"max=500"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		httpx.BadRequest(c, "Invalid recall payload: "+err.Error())
		return
	}
	if *in.Recalled && strings.TrimSpace(in.Reason) == "" {
		httpx.BadRequest(c, "Give the reason for the recall")
		return
	}
	m, err := scanMedicine(d.DB.QueryRow(c.Request.Context(), `UPDATE medicines SET recalled = $2, recall_reason = $3, updated_at = now()
		WHERE id = $1 RETURNING `+medicineColumns, c.Param("id"), *in.Recalled, strings.TrimSpace(in.Reason)))
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.NotFound(c, "Medicine not found")
		return
	}
	if err != nil {
		httpx.Internal(c, "Failed to update the recall")
		return
	}
	d.Events.Publish("medicines")
	httpx.OK(c, m)
}

type dispensedLine struct {
	InvoiceNo   string  `json:"invoiceNo"`
	Date        string  `json:"date"`
	Customer    string  `json:"customer"`
	Phone       string  `json:"phone"`
	PatientID   string  `json:"patientId"`
	Batch       string  `json:"batch"`
	UnitType    string  `json:"unitType"`
	Qty         float64 `json:"qty"`
	ReturnedQty float64 `json:"returnedQty"`
}

// DispensedFrom handles GET /api/medicines/:id/dispensed: who received stock
// from this batch. Invoices recorded before batch tracking are not included.
func (d *Deps) DispensedFrom(c *gin.Context) {
	rows, err := d.DB.Query(c.Request.Context(), `
		SELECT COALESCE(s.invoice_no,''), s.date, COALESCE(s.cust,''), COALESCE(s.phone,''), COALESCE(s.patient_id,''),
			l.batch, l.unit_type, l.qty, l.returned_qty
		FROM sale_lines l JOIN sales_history s ON s.id = l.sale_id
		WHERE l.medicine_id = $1 AND l.return_of_line_id IS NULL ORDER BY s.created_at DESC`, c.Param("id"))
	if err != nil {
		httpx.Internal(c, "Failed to search sales")
		return
	}
	defer rows.Close()
	out := []dispensedLine{}
	for rows.Next() {
		var l dispensedLine
		if err := rows.Scan(&l.InvoiceNo, &l.Date, &l.Customer, &l.Phone, &l.PatientID, &l.Batch, &l.UnitType, &l.Qty, &l.ReturnedQty); err != nil {
			httpx.Internal(c, "Failed to read sale line")
			return
		}
		out = append(out, l)
	}
	if rows.Err() != nil {
		httpx.Internal(c, "The list could not be read completely")
		return
	}
	httpx.OK(c, out)
}

type purchaseOrder struct {
	ID     string `json:"id"`
	Number string `json:"number"`
	Status string `json:"status"`
}

// CreatePurchaseOrder handles POST /api/purchase-orders. It records a draft
// and allocates its number; nothing is marked as ordered yet.
func (d *Deps) CreatePurchaseOrder(c *gin.Context) {
	var in struct {
		IdempotencyKey string   `json:"idempotencyKey" binding:"required,min=8,max=100"`
		Date           string   `json:"date"`
		Dist           string   `json:"dist" binding:"max=200"`
		OrderIDs       []string `json:"orderIds" binding:"required,min=1,max=500"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		httpx.BadRequest(c, "Invalid purchase order: "+err.Error())
		return
	}
	ctx := c.Request.Context()
	body, _, err := d.runOnce(ctx, "po:"+in.IdempotencyKey, in, func(tx pgx.Tx) (any, error) {
		settings, err := loadStoreSettings(ctx, tx)
		if err != nil {
			return nil, err
		}
		day, err := businessDate(settings.Timezone, in.Date, time.Now())
		if err != nil {
			return nil, invalidf("%s", err.Error())
		}
		var n int64
		if err := tx.QueryRow(ctx, `INSERT INTO document_counters (series, period, value) VALUES ('PO', $1, 1)
			ON CONFLICT (series, period) DO UPDATE SET value = document_counters.value + 1 RETURNING value`,
			day.Format(isoDate)).Scan(&n); err != nil {
			return nil, err
		}
		po := purchaseOrder{ID: uuid.NewString(), Number: "PO-" + day.Format("060102") + "-" + padNumber(n), Status: "draft"}
		_, err = tx.Exec(ctx, `INSERT INTO purchase_orders (id, number, business_date, dist, order_ids, created_by) VALUES ($1,$2,$3,$4,$5,$6)`,
			po.ID, po.Number, day, in.Dist, in.OrderIDs, middleware.EmployeeID(c))
		return po, err
	})
	if err != nil {
		respondError(c, err, "Failed to create the purchase order")
		return
	}
	c.Data(201, "application/json; charset=utf-8", body)
}

// ConfirmPurchaseOrder handles POST /api/purchase-orders/:id/confirm, sent
// only when a person says the order reached the supplier.
func (d *Deps) ConfirmPurchaseOrder(c *gin.Context) {
	ctx := c.Request.Context()
	tx, err := d.DB.Begin(ctx)
	if err != nil {
		httpx.Internal(c, "Failed to confirm the order")
		return
	}
	defer tx.Rollback(ctx)
	var po purchaseOrder
	var orderIDs []string
	err = tx.QueryRow(ctx, `UPDATE purchase_orders SET status = 'ordered', confirmed_at = COALESCE(confirmed_at, now())
		WHERE id = $1 RETURNING id, number, status, order_ids`, c.Param("id")).Scan(&po.ID, &po.Number, &po.Status, &orderIDs)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.NotFound(c, "Purchase order not found")
		return
	}
	if err == nil {
		_, err = tx.Exec(ctx, `UPDATE needed_meds SET status = 'Distributor Ordered', updated_at = now()
			WHERE id = ANY($1) AND status IN ('Pending','Processing')`, orderIDs)
	}
	if err == nil {
		err = tx.Commit(ctx)
	}
	if err != nil {
		httpx.Internal(c, "Failed to confirm the order")
		return
	}
	d.Events.Publish("neededMeds")
	httpx.OK(c, po)
}
