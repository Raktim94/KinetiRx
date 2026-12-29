package handlers

import (
	"context"
	"time"

	"github.com/google/uuid"
)

// paymentEntry is one movement of money. Register totals are kept in step with
// the ledger inside the same transaction.
type paymentEntry struct {
	Kind, Method, Label                 string
	Amount                              float64
	SaleID, DueID, PatientID, PartyName string
	Day                                 time.Time
	EmployeeID                          string
}

var paymentMethods = map[string]bool{"cash": true, "upi": true, "card": true, "bank": true, "other": true}

func recordPayment(ctx context.Context, q querier, p paymentEntry) error {
	_, err := q.Exec(ctx, `INSERT INTO payments (id, kind, method, label, amount, sale_id, due_id, patient_id, party_name, business_date, employee_id)
		VALUES ($1,$2,$3,$4,$5,NULLIF($6,''),NULLIF($7,''),NULLIF($8,''),$9,$10,$11)`,
		uuid.NewString(), p.Kind, p.Method, p.Label, p.Amount, p.SaleID, p.DueID, p.PatientID, p.PartyName, p.Day, p.EmployeeID)
	return err
}

// addToRegister adds billed value and money received (negative for refunds) to
// the day's register, creating it if needed. today_sell is all money received;
// phone_pe and card_sales are the parts that never reach the cash drawer.
func addToRegister(ctx context.Context, q querier, day time.Time, billed, received float64, method string) error {
	var cash, upi, other float64
	switch method {
	case "cash":
		cash = received
	case "upi":
		upi = received
	case "card", "bank", "other":
		other = received
	}
	_, err := q.Exec(ctx, `
		INSERT INTO daily_registers AS r (business_date, total_sales, today_sell, cash_sales, upi_sales, phone_pe, card_sales)
		VALUES ($1,$2,$3,$4,$5,$5,$6)
		ON CONFLICT (business_date) DO UPDATE SET
			total_sales = r.total_sales + $2, today_sell = r.today_sell + $3, cash_sales = r.cash_sales + $4,
			upi_sales = r.upi_sales + $5, phone_pe = r.phone_pe + $5, card_sales = r.card_sales + $6,
			version = r.version + 1, updated_at = now()`,
		day, billed, received, cash, upi, other)
	return err
}
