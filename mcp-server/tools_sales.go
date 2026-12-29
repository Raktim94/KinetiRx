package main

import (
	"context"
	"crypto/rand"
	"fmt"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// --- create_sale (MUTATING) -------------------------------------------

type createSaleLineInput struct {
	MedicineID string  `json:"medicineId" jsonschema:"id of the stock item from the inventory tools (required)"`
	Unit       string  `json:"unit,omitempty" jsonschema:"'pack' (default) or 'loose' for single units from a pack"`
	Qty        float64 `json:"qty" jsonschema:"number of packs or loose units (required, > 0)"`
}

type createSaleInput struct {
	Lines           []createSaleLineInput `json:"lines" jsonschema:"items to sell (required)"`
	PaymentMethod   string                `json:"paymentMethod" jsonschema:"cash, upi, card, bank, other or due (required)"`
	PaymentLabel    string                `json:"paymentLabel,omitempty" jsonschema:"name of the method when paymentMethod is other"`
	Tendered        *float64              `json:"tendered,omitempty" jsonschema:"money received; omit if paid exactly"`
	PatientID       string                `json:"patientId,omitempty" jsonschema:"id of an existing patient (optional)"`
	PatientName     string                `json:"patientName,omitempty" jsonschema:"customer name; required for a sale on credit"`
	Phone           string                `json:"phone,omitempty" jsonschema:"customer phone number (optional)"`
	DiscountPercent float64               `json:"discountPercent,omitempty" jsonschema:"0-100 (optional)"`
	Date            string                `json:"date,omitempty" jsonschema:"business date YYYY-MM-DD (optional)"`
	IdempotencyKey  string                `json:"idempotencyKey,omitempty" jsonschema:"reuse the key from a failed call to retry without selling twice"`
}

// createSale records a REAL sale through POST /api/checkout. The server prices
// the lines, takes the stock and records the payment in one transaction.
func (a *app) createSale(ctx context.Context, _ *mcp.CallToolRequest, in createSaleInput) (*mcp.CallToolResult, Sale, error) {
	if len(in.Lines) == 0 {
		return nil, Sale{}, fmt.Errorf("lines is required: refusing to record an empty sale")
	}
	if in.PaymentMethod == "" {
		return nil, Sale{}, fmt.Errorf("paymentMethod is required (cash, upi, card, bank, other or due)")
	}
	lines := make([]map[string]any, 0, len(in.Lines))
	for i, l := range in.Lines {
		if l.MedicineID == "" || l.Qty <= 0 {
			return nil, Sale{}, fmt.Errorf("lines[%d] needs a medicineId and a qty above zero", i)
		}
		unit := l.Unit
		if unit == "" {
			unit = "pack"
		}
		lines = append(lines, map[string]any{"medicineId": l.MedicineID, "unit": unit, "qty": l.Qty})
	}
	key := in.IdempotencyKey
	if key == "" {
		key = rand.Text()
	}
	payment := map[string]any{"method": in.PaymentMethod, "label": in.PaymentLabel}
	if in.Tendered != nil {
		payment["tendered"] = *in.Tendered
	}
	body := map[string]any{
		"idempotencyKey":  key,
		"date":            in.Date,
		"customer":        map[string]any{"patientId": in.PatientID, "name": in.PatientName, "phone": in.Phone},
		"lines":           lines,
		"discountPercent": in.DiscountPercent,
		"payment":         payment,
	}
	var out struct {
		Sale Sale `json:"sale"`
	}
	if err := a.client.post(ctx, "/api/checkout", body, &out); err != nil {
		return nil, Sale{}, fmt.Errorf("%w (to retry safely, pass idempotencyKey %q)", err, key)
	}
	return nil, out.Sale, nil
}

// --- get_daily_register -------------------------------------------------

// getDailyRegister returns today's/current cash-and-sales register — the
// singleton record staff maintain at cash-closing time (opening cash,
// cash/UPI/card sales, expenses, closing physical cash, denominations,
// etc.). It reflects whatever has been entered into the register, which is
// not necessarily a live, automatic total of every raw POS sale — see
// backend/API.md's Daily Register section.
func (a *app) getDailyRegister(ctx context.Context, _ *mcp.CallToolRequest, _ NoArgs) (*mcp.CallToolResult, DailyRegister, error) {
	var reg DailyRegister
	if err := a.client.get(ctx, "/api/daily-register", nil, &reg); err != nil {
		return nil, DailyRegister{}, err
	}
	return nil, reg, nil
}
