package handlers

import (
	"context"
	"errors"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"kinetirx/backend/internal/httpx"
	"kinetirx/backend/internal/middleware"
	"kinetirx/backend/internal/models"
)

type checkoutCustomer struct {
	PatientID string `json:"patientId"`
	Name      string `json:"name"`
	Phone     string `json:"phone"`
	PhoneE164 string `json:"phoneE164"`
	Age       string `json:"age"`
	Gender    string `json:"gender"`
	Address   string `json:"address"`
	Doctor    string `json:"doctor"`
}

type checkoutLine struct {
	MedicineID string  `json:"medicineId" binding:"required"`
	Unit       string  `json:"unit" binding:"required,oneof=pack loose"`
	Qty        float64 `json:"qty" binding:"gt=0,lte=100000"`
}

type checkoutReturn struct {
	SaleID  string  `json:"saleId" binding:"required"`
	LineNo  int     `json:"lineNo" binding:"gte=1"`
	Qty     float64 `json:"qty" binding:"gt=0,lte=100000"`
	Restock bool    `json:"restock"`
}

type checkoutPayment struct {
	// Method is how money moves now; "due" puts the whole bill on credit.
	Method   string   `json:"method" binding:"required,oneof=cash upi card bank other due"`
	Label    string   `json:"label" binding:"max=60"`
	Tendered *float64 `json:"tendered" binding:"omitempty,gte=0"`
	// Split is an exact non-cash part paid another way; Method covers the rest.
	Split *struct {
		Method string  `json:"method" binding:"required,oneof=upi card bank other"`
		Amount float64 `json:"amount" binding:"gt=0"`
	} `json:"split"`
}

type checkoutRequest struct {
	IdempotencyKey  string           `json:"idempotencyKey" binding:"required,min=8,max=100"`
	Date            string           `json:"date"`
	Customer        checkoutCustomer `json:"customer"`
	Lines           []checkoutLine   `json:"lines" binding:"max=200,dive"`
	Returns         []checkoutReturn `json:"returns" binding:"max=200,dive"`
	DiscountPercent float64          `json:"discountPercent" binding:"gte=0,lte=100"`
	Payment         checkoutPayment  `json:"payment" binding:"required"`
	// ExpectedTotal is what the cashier saw; a different server total aborts.
	ExpectedTotal *float64 `json:"expectedTotal"`
}

type checkoutResult struct {
	Sale      models.SalesRecord    `json:"sale"`
	Medicines []models.Medicine     `json:"medicines"`
	Patient   *models.PatientRecord `json:"patient,omitempty"`
}

type billedLine struct {
	models.SaleLine
	gross, net, tax int64
}

// Checkout handles POST /api/checkout: invoice, stock, credit, payments and
// register are committed together or not at all.
func (d *Deps) Checkout(c *gin.Context) {
	var in checkoutRequest
	if err := c.ShouldBindJSON(&in); err != nil {
		httpx.BadRequest(c, "Invalid checkout payload: "+err.Error())
		return
	}
	if len(in.Lines) == 0 && len(in.Returns) == 0 {
		httpx.BadRequest(c, "The bill has no items")
		return
	}
	employee := middleware.EmployeeID(c)
	ctx := c.Request.Context()

	body, replayed, err := d.runOnce(ctx, "checkout:"+in.IdempotencyKey, in, func(tx pgx.Tx) (any, error) {
		return checkout(ctx, tx, in, employee, time.Now())
	})
	if err != nil {
		respondError(c, err, "Checkout failed; nothing was saved")
		return
	}
	if replayed {
		c.Data(200, "application/json; charset=utf-8", body)
		return
	}
	for _, r := range []string{"sales", "medicines", "patients", "dueKhata", "dailyRegister"} {
		d.Events.Publish(r)
	}
	c.Data(201, "application/json; charset=utf-8", body)
}

func checkout(ctx context.Context, tx pgx.Tx, in checkoutRequest, employee string, now time.Time) (*checkoutResult, error) {
	settings, err := loadStoreSettings(ctx, tx)
	if err != nil {
		return nil, err
	}
	day, err := businessDate(settings.Timezone, in.Date, now)
	if err != nil {
		return nil, invalidf("%s", err.Error())
	}
	cur := moneyFor(settings.Currency)

	// Lock every affected medicine in a stable order so tills cannot deadlock
	// or both sell the last pack.
	ids := []string{}
	for _, l := range in.Lines {
		ids = append(ids, l.MedicineID)
	}
	returns, originalPatient, err := prepareReturns(ctx, tx, in.Returns, cur)
	if err != nil {
		return nil, err
	}
	for _, r := range returns {
		if r.restock && r.MedicineID != "" {
			ids = append(ids, r.MedicineID)
		}
	}
	meds, err := lockMedicines(ctx, tx, ids)
	if err != nil {
		return nil, err
	}

	stockChange := map[string]int64{}
	sold, err := priceLines(in, meds, day, cur, settings.PricesIncludeTax, stockChange)
	if err != nil {
		return nil, err
	}
	for i := range returns {
		r := &returns[i]
		if !r.restock {
			continue
		}
		m, ok := meds[r.MedicineID]
		switch {
		case !ok:
			return nil, invalidf("%s cannot be restocked: the stock item cannot be identified", r.Name)
		case m.Recalled:
			return nil, invalidf("%s is recalled and cannot be restocked", r.Name)
		case isExpired(m.Expiry, day), unreadableExpiry(m.Expiry):
			return nil, invalidf("%s has expired and cannot be restocked", r.Name)
		}
		if m.TrackStock {
			stockChange[m.ID] += r.Units
		}
	}

	var subtotal, saleNet, saleTax, refundNet, refundTax int64
	for _, l := range sold {
		subtotal += l.gross
		saleNet += l.net
		saleTax += l.tax
	}
	for _, r := range returns {
		refundNet += r.net
		refundTax += r.tax
	}
	net := saleNet - refundNet
	if in.ExpectedTotal != nil && cur.minor(*in.ExpectedTotal) != net {
		return nil, rejectf(409, "price_changed", "Prices or tax changed: the bill is now %v. Review it before taking payment.", cur.decimal(net))
	}

	// Money now versus credit.
	method := in.Payment.Method
	var applied, tendered, change, due, refundOut, dueReduction, split int64
	if in.Payment.Split != nil {
		if split = cur.minor(in.Payment.Split.Amount); method == "due" || split > net {
			return nil, invalidf("The split payment cannot exceed the bill total")
		}
	}
	if net >= 0 {
		if method != "due" {
			tendered = net - split
			if in.Payment.Tendered != nil {
				tendered = cur.minor(*in.Payment.Tendered)
			}
			applied = min(tendered, net-split)
			if tendered > net-split && method != "cash" {
				return nil, invalidf("A %s payment cannot exceed the bill total", method)
			}
			change = tendered - applied
		}
		due = net - applied - split
	}

	customer := in.Customer
	customer.Name = strings.TrimSpace(customer.Name)
	customer.PatientID = strings.TrimSpace(customer.PatientID)
	if customer.PatientID == "" {
		customer.PatientID = originalPatient
	} else if originalPatient != "" && customer.PatientID != originalPatient {
		// Otherwise the refund would settle another customer's balance.
		return nil, invalidf("The returned invoice belongs to patient %s. Return it separately or select that customer", originalPatient)
	}
	if due > 0 && customer.Name == "" && customer.PatientID == "" {
		return nil, invalidf("Credit needs a named customer")
	}
	patient, err := findOrCreatePatient(ctx, tx, &customer, day, due > 0)
	if err != nil {
		return nil, err
	}

	account, err := lockDueAccount(ctx, tx, customer.PatientID)
	if err != nil {
		return nil, err
	}
	if net < 0 {
		// A refund first clears what the customer still owes.
		refundOut = -net
		if account != nil {
			dueReduction = min(refundOut, cur.minor(account.balance))
			refundOut -= dueReduction
		}
		if refundOut > 0 && method == "due" {
			return nil, invalidf("Choose how to pay the refund of %v", cur.decimal(refundOut))
		}
	}

	saleID := uuid.NewString()
	var counter int64
	if err := tx.QueryRow(ctx, `INSERT INTO document_counters (series, period, value) VALUES ('INV', $1, 1)
		ON CONFLICT (series, period) DO UPDATE SET value = document_counters.value + 1 RETURNING value`,
		day.Format(isoDate)).Scan(&counter); err != nil {
		return nil, err
	}
	invoice := fmt.Sprintf("INV-%s-%05d", day.Format("060102"), counter)

	lines := append([]billedLine{}, sold...)
	for _, r := range returns {
		lines = append(lines, r.billedLine)
	}
	details := make([]models.SalesItemDetail, 0, len(lines))
	names := make([]string, 0, len(lines))
	var count float64
	for i := range lines {
		l := &lines[i]
		sign := 1.0
		name := l.Name
		if l.ReturnOfLineID != "" {
			sign, name = -1, "[RETURN] "+name
		}
		if l.UnitType == "loose" {
			name += " (loose)"
		}
		details = append(details, models.SalesItemDetail{Name: name, Qty: sign * l.Qty, Price: l.UnitPrice,
			Total: sign * cur.decimal(l.gross), HSN: l.HSN, GST: l.TaxRate, Batch: l.Batch, Expiry: l.Expiry})
		names = append(names, fmt.Sprintf("%s (x%g)", name, l.Qty))
		count += l.Qty
	}

	kind := "sale"
	if len(returns) > 0 {
		kind = "return"
		if len(sold) > 0 {
			kind = "exchange"
		}
	}
	label := strings.TrimSpace(in.Payment.Label)
	if label == "" {
		label = map[string]string{"cash": "Cash", "upi": "UPI", "card": "Card", "bank": "Bank", "other": "Other", "due": "Due"}[method]
	}
	custName := customer.Name
	if custName == "" {
		custName = "Counter Customer"
	}
	items := strings.Join(names, ", ")
	paid := applied + split
	if net < 0 {
		paid = -refundOut
	}
	var patientID *string
	if patient != nil {
		patientID = &patient.ID
	}
	ageGender := strings.Trim(customer.Age+" / "+customer.Gender, " /")

	sale, err := scanSale(tx.QueryRow(ctx, `
		INSERT INTO sales_history (id, inv, invoice_no, date, cust, name, patient, patient_id, phone, items, qty, amt, total,
			mode, items_detail, subtotal, discount_percent, doctor, address, age_gender, paid_amount, due_amount, kind,
			business_date, currency, tax_amount, refund_amount, tendered_amount, change_amount, employee_id)
		VALUES ($1,$2,$2,$3,$4,$5,$4,$6,$7,$5,$8,$9,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)
		RETURNING `+saleColumns,
		saleID, invoice, day.Format(isoDate), custName, items, patientID, customer.Phone,
		strconv.FormatFloat(count, 'f', -1, 64)+" Items", cur.decimal(net), label, details,
		cur.decimal(subtotal), in.DiscountPercent, customer.Doctor, customer.Address, ageGender,
		cur.decimal(paid), cur.decimal(due), kind, day, settings.Currency, cur.decimal(saleTax-refundTax),
		cur.decimal(refundNet), cur.decimal(tendered+split), cur.decimal(change), employee))
	if err != nil {
		return nil, err
	}

	for i := range lines {
		l := &lines[i]
		l.ID, l.SaleID, l.LineNo = uuid.NewString(), saleID, i+1
		l.NetTotal, l.TaxAmount = cur.decimal(l.net), cur.decimal(l.tax)
		if _, err := tx.Exec(ctx, `INSERT INTO sale_lines (id, sale_id, line_no, medicine_id, name, batch, expiry, unit_type,
				qty, units, units_per_pack, unit_price, net_total, tax_rate, tax_amount, hsn, return_of_line_id, restocked)
			VALUES ($1,$2,$3,NULLIF($4,''),$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,NULLIF($17,''),$18)`,
			l.ID, l.SaleID, l.LineNo, l.MedicineID, l.Name, l.Batch, l.Expiry, l.UnitType, l.Qty, l.Units, l.UnitsPerPack,
			l.UnitPrice, l.NetTotal, l.TaxRate, l.TaxAmount, l.HSN, l.ReturnOfLineID, l.Restocked); err != nil {
			return nil, err
		}
		sale.Lines = append(sale.Lines, l.SaleLine)
	}

	result := &checkoutResult{Sale: sale, Medicines: []models.Medicine{}}
	for _, id := range sortedKeys(stockChange) {
		m, err := scanMedicine(tx.QueryRow(ctx, `UPDATE medicines SET stock_units = stock_units + $2, updated_at = now()
			WHERE id = $1 RETURNING `+medicineColumns, id, stockChange[id]))
		if err != nil {
			return nil, err
		}
		result.Medicines = append(result.Medicines, m)
	}

	dueID := ""
	switch {
	case due > 0:
		dueID, err = addDue(ctx, tx, account, patient, cur.decimal(due), "Bill #"+invoice+" pending", day)
	case dueReduction > 0:
		dueID = account.id
		err = reduceDue(ctx, tx, account, cur.decimal(dueReduction), day)
	}
	if err != nil {
		return nil, err
	}

	pay := paymentEntry{Method: method, Label: label, SaleID: saleID, DueID: dueID, PartyName: custName, Day: day, EmployeeID: employee}
	if patient != nil {
		pay.PatientID = patient.ID
	}
	received := int64(0)
	if applied > 0 {
		pay.Kind, pay.Amount, received = "sale", cur.decimal(applied), applied
	} else if refundOut > 0 {
		pay.Kind, pay.Amount, received = "refund", cur.decimal(refundOut), -refundOut
	}
	if received != 0 {
		if err := recordPayment(ctx, tx, pay); err != nil {
			return nil, err
		}
	}
	if err := addToRegister(ctx, tx, day, cur.decimal(net), cur.decimal(received), method); err != nil {
		return nil, err
	}
	if split > 0 {
		pay.Kind, pay.Method, pay.Label, pay.Amount = "sale", in.Payment.Split.Method, in.Payment.Split.Method, cur.decimal(split)
		if err := recordPayment(ctx, tx, pay); err != nil {
			return nil, err
		}
		if err := addToRegister(ctx, tx, day, 0, pay.Amount, pay.Method); err != nil {
			return nil, err
		}
	}

	if patient != nil {
		p, err := scanPatient(tx.QueryRow(ctx, `UPDATE patients SET
				total_due = COALESCE((SELECT due FROM patients_due WHERE patient_id = $1 OR id = $1 LIMIT 1), 0),
				due_amount = COALESCE((SELECT due FROM patients_due WHERE patient_id = $1 OR id = $1 LIMIT 1), 0),
				last_date = $2, last_visit_date = $2, total_visits = COALESCE(total_visits, 0) + 1,
				purchase_history = jsonb_build_array(jsonb_build_object('date', $2::text, 'items', $3::text, 'amount', $4::numeric))
					|| purchase_history,
				updated_at = now()
			WHERE id = $1 RETURNING `+patientColumns, patient.ID, day.Format(isoDate), items, cur.decimal(net)))
		if err != nil {
			return nil, err
		}
		result.Patient = &p
	}
	return result, nil
}

func sortedKeys(m map[string]int64) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

type lockedMedicine struct {
	models.Medicine
	upp int64
}

func lockMedicines(ctx context.Context, tx pgx.Tx, ids []string) (map[string]lockedMedicine, error) {
	out := map[string]lockedMedicine{}
	rows, err := tx.Query(ctx, `SELECT `+medicineColumns+` FROM medicines WHERE id = ANY($1) ORDER BY id FOR UPDATE`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		m, err := scanMedicine(rows)
		if err != nil {
			return nil, err
		}
		out[m.ID] = lockedMedicine{m, max(int64(math.Round(m.TabsPerStrip)), 1)}
	}
	return out, rows.Err()
}

// wholeUnits converts a quantity of packs to smallest units, refusing amounts
// that do not correspond to a whole number of units.
func wholeUnits(packs float64, upp int64) (int64, bool) {
	u := packs * float64(upp)
	return int64(math.Round(u)), math.Abs(u-math.Round(u)) < 1e-6
}

// priceLines validates stock, expiry and recall and prices each line from the
// server's own records.
func priceLines(in checkoutRequest, meds map[string]lockedMedicine, day time.Time, cur money, inclusive bool,
	stockChange map[string]int64) ([]billedLine, error) {
	lines := make([]billedLine, 0, len(in.Lines))
	wanted := map[string]int64{}
	var subtotal int64
	for _, req := range in.Lines {
		m, ok := meds[req.MedicineID]
		if !ok {
			return nil, invalidf("An item on the bill no longer exists in stock")
		}
		if m.Recalled {
			return nil, invalidf("%s (batch %s) is recalled and cannot be sold", m.Name, m.Batch)
		}
		isService := m.IsLabTest || m.ItemType == "lab_test"
		if !isService && isExpired(m.Expiry, day) {
			return nil, invalidf("%s (batch %s) expired %s and cannot be sold", m.Name, m.Batch, m.Expiry)
		}
		if !isService && unreadableExpiry(m.Expiry) {
			return nil, invalidf("%s (batch %s) has an unreadable expiry %q: correct it in Inventory", m.Name, m.Batch, m.Expiry)
		}
		var units, gross int64
		price := cur.minor(m.MRP)
		unitPrice := price
		if req.Unit == "loose" {
			if req.Qty != math.Trunc(req.Qty) {
				return nil, invalidf("%s: loose units must be a whole number", m.Name)
			}
			units = int64(req.Qty)
			gross = share(price, req.Qty, float64(m.upp))
			unitPrice = share(price, 1, float64(m.upp))
		} else {
			var whole bool
			if units, whole = wholeUnits(req.Qty, m.upp); !whole {
				return nil, invalidf("%s: %g packs is not a whole number of units", m.Name, req.Qty)
			}
			gross = share(price, req.Qty, 1)
		}
		if !m.TrackStock {
			units = 0
		} else {
			wanted[m.ID] += units
			var have int64
			have = m.StockUnits
			if wanted[m.ID] > have {
				return nil, rejectf(409, "insufficient_stock", "%s (batch %s): only %d units in stock", m.Name, m.Batch, have)
			}
			stockChange[m.ID] -= units
		}
		subtotal += gross
		lines = append(lines, billedLine{gross: gross, SaleLine: models.SaleLine{
			MedicineID: m.ID, Name: m.Name, Batch: m.Batch, Expiry: m.Expiry, UnitType: req.Unit, Qty: req.Qty,
			Units: units, UnitsPerPack: m.upp, UnitPrice: cur.decimal(unitPrice), TaxRate: m.GST, HSN: m.HSN}})
	}

	// Spread the bill discount over lines so they add up to the total exactly.
	discount := int64(math.Round(float64(subtotal) * in.DiscountPercent / 100))
	var running int64
	for i := range lines {
		l := &lines[i]
		before := share(discount, float64(running), float64(subtotal))
		running += l.gross
		l.net = l.gross - (share(discount, float64(running), float64(subtotal)) - before)
		if inclusive {
			l.tax = share(l.net, l.TaxRate, 100+l.TaxRate)
		} else {
			l.tax = share(l.net, l.TaxRate, 100)
			l.net += l.tax
		}
	}
	return lines, nil
}

type returnLine struct {
	billedLine
	restock bool
}

// prepareReturns validates each return against what was actually sold, marks
// the quantity as returned and works out the proportional refund.
func prepareReturns(ctx context.Context, tx pgx.Tx, reqs []checkoutReturn, cur money) ([]returnLine, string, error) {
	sorted := append([]checkoutReturn{}, reqs...)
	sort.SliceStable(sorted, func(i, j int) bool { return sorted[i].SaleID < sorted[j].SaleID })

	out := []returnLine{}
	patient := ""
	for _, req := range sorted {
		var patientID, kind string
		err := tx.QueryRow(ctx, `SELECT COALESCE(patient_id,''), kind FROM sales_history WHERE id = $1 FOR UPDATE`,
			req.SaleID).Scan(&patientID, &kind)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, "", invalidf("The original invoice was not found")
		}
		if err != nil {
			return nil, "", err
		}
		if err := ensureSaleLines(ctx, tx, req.SaleID); err != nil {
			return nil, "", err
		}
		if patient == "" {
			patient = patientID
		} else if patientID != "" && patient != patientID {
			return nil, "", invalidf("Return invoices of different customers separately")
		}

		var o models.SaleLine
		err = tx.QueryRow(ctx, `SELECT id, COALESCE(medicine_id,''), name, batch, expiry, unit_type, qty, units, units_per_pack,
				unit_price, net_total, tax_rate, tax_amount, hsn, returned_qty, return_of_line_id IS NOT NULL
			FROM sale_lines WHERE sale_id = $1 AND line_no = $2 FOR UPDATE`, req.SaleID, req.LineNo).
			Scan(&o.ID, &o.MedicineID, &o.Name, &o.Batch, &o.Expiry, &o.UnitType, &o.Qty, &o.Units, &o.UnitsPerPack,
				&o.UnitPrice, &o.NetTotal, &o.TaxRate, &o.TaxAmount, &o.HSN, &o.ReturnedQty, &o.IsReturn)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && o.IsReturn) {
			return nil, "", invalidf("That line cannot be returned")
		}
		if err != nil {
			return nil, "", err
		}
		if req.Qty > o.Qty-o.ReturnedQty+1e-9 {
			return nil, "", invalidf("%s: only %g can still be returned", o.Name, o.Qty-o.ReturnedQty)
		}
		if o.UnitType == "loose" && req.Qty != math.Trunc(req.Qty) {
			return nil, "", invalidf("%s: loose units must be a whole number", o.Name)
		}
		after := o.ReturnedQty + req.Qty
		portion := func(total int64) int64 { return share(total, after, o.Qty) - share(total, o.ReturnedQty, o.Qty) }
		units := portion(o.Units)
		if req.Restock && (o.MedicineID == "" || o.UnitType == "legacy") {
			return nil, "", invalidf("%s was billed before batch tracking, so it cannot be restocked automatically", o.Name)
		}
		if !req.Restock {
			units = 0
		}
		if _, err := tx.Exec(ctx, `UPDATE sale_lines SET returned_qty = $2 WHERE id = $1`, o.ID, after); err != nil {
			return nil, "", err
		}
		net, tax := portion(cur.minor(o.NetTotal)), portion(cur.minor(o.TaxAmount))
		out = append(out, returnLine{restock: req.Restock, billedLine: billedLine{gross: net, net: net, tax: tax, SaleLine: models.SaleLine{
			MedicineID: o.MedicineID, Name: o.Name, Batch: o.Batch, Expiry: o.Expiry, UnitType: o.UnitType, Qty: req.Qty,
			Units: units, UnitsPerPack: o.UnitsPerPack, UnitPrice: o.UnitPrice, TaxRate: o.TaxRate, HSN: o.HSN,
			ReturnOfLineID: o.ID, Restocked: req.Restock}}})
	}
	return out, patient, nil
}

// ensureSaleLines builds return-tracking lines for an invoice recorded before
// sale_lines existed. They carry no stock identity, so nothing is restocked.
func ensureSaleLines(ctx context.Context, q querier, saleID string) error {
	_, err := q.Exec(ctx, `
		INSERT INTO sale_lines (id, sale_id, line_no, name, unit_type, qty, unit_price, net_total, hsn)
		SELECT s.id || ':' || i.ord, s.id, i.ord, COALESCE(i.item->>'name','Item'), 'legacy', (i.item->>'qty')::numeric,
			COALESCE((i.item->>'price')::numeric, 0),
			round(COALESCE((i.item->>'total')::numeric, 0) * (100 - COALESCE(s.discount_percent, 0)) / 100, 3),
			COALESCE(i.item->>'hsn','')
		FROM sales_history s, jsonb_array_elements(s.items_detail) WITH ORDINALITY AS i(item, ord)
		WHERE s.id = $1 AND s.business_date IS NULL AND (i.item->>'qty')::numeric > 0
			AND NOT EXISTS (SELECT 1 FROM sale_lines WHERE sale_id = $1)`, saleID)
	return err
}

// findOrCreatePatient returns the patient the bill belongs to, or nil for an
// anonymous counter sale. Patients are matched by ID only, never by phone.
func findOrCreatePatient(ctx context.Context, tx pgx.Tx, cust *checkoutCustomer, day time.Time, needed bool) (*models.PatientRecord, error) {
	if cust.PatientID != "" {
		p, err := scanPatient(tx.QueryRow(ctx, `SELECT `+patientColumns+` FROM patients WHERE id = $1 FOR UPDATE`, cust.PatientID))
		if err == nil {
			return &p, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
	}
	if cust.Name == "" && cust.Phone == "" && !needed {
		cust.PatientID = ""
		return nil, nil
	}
	// A hand-typed ID may sit ahead of the sequence, so skip numbers in use.
	for cust.PatientID == "" {
		var next string
		var taken bool
		if err := tx.QueryRow(ctx, `WITH n AS (SELECT nextval('patient_id_seq')::text AS id)
			SELECT id, EXISTS (SELECT 1 FROM patients p WHERE p.id = n.id) FROM n`).Scan(&next, &taken); err != nil {
			return nil, err
		}
		if !taken {
			cust.PatientID = next
		}
	}
	name := cust.Name
	if name == "" {
		name = "Counter Customer"
	}
	p, err := scanPatient(tx.QueryRow(ctx, `INSERT INTO patients (id, name, phone, age, gender, age_gender, addr, address, doc, doctor, reason, phone_e164)
		VALUES ($1,$2,$3,NULLIF($4,''),NULLIF($5,''),NULLIF($6,''),$7,$7,$8,$8,'Counter purchase',NULLIF($9,'')) RETURNING `+patientColumns,
		cust.PatientID, name, cust.Phone, cust.Age, cust.Gender, strings.Trim(cust.Age+" / "+cust.Gender, " /"),
		cust.Address, cust.Doctor, cust.PhoneE164))
	if err != nil {
		return nil, err
	}
	return &p, nil
}
