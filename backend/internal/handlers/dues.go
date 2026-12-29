package handlers

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"

	"kinetirx/backend/internal/httpx"
	"kinetirx/backend/internal/middleware"
	"kinetirx/backend/internal/models"
)

type dueAccount struct {
	id      string
	balance float64
}

func lockDueAccount(ctx context.Context, tx pgx.Tx, patientID string) (*dueAccount, error) {
	if patientID == "" {
		return nil, nil
	}
	var a dueAccount
	err := tx.QueryRow(ctx, `SELECT id, due FROM patients_due WHERE patient_id = $1 OR id = $1
		ORDER BY (patient_id = $1) DESC NULLS LAST, id LIMIT 1 FOR UPDATE`, patientID).Scan(&a.id, &a.balance)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &a, nil
}

func addDue(ctx context.Context, tx pgx.Tx, a *dueAccount, p *models.PatientRecord, amount float64, reason string, day time.Time) (string, error) {
	if a != nil {
		_, err := tx.Exec(ctx, `UPDATE patients_due SET due = due + $2, reason = $3, last_date = $4, updated_at = now() WHERE id = $1`,
			a.id, amount, reason, day.Format(isoDate))
		return a.id, err
	}
	// The account ID follows the patient ID, as the due register expects.
	id := p.ID
	addr, doc := "", ""
	if p.Addr != nil {
		addr = *p.Addr
	}
	if p.Doc != nil {
		doc = *p.Doc
	}
	_, err := tx.Exec(ctx, `INSERT INTO patients_due (id, patient_id, name, phone, addr, doc, reason, due, last_date)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, id, p.ID, p.Name, p.Phone, addr, doc, reason, amount, day.Format(isoDate))
	return id, err
}

// reduceDue lowers a balance, closing the account when it reaches zero. The
// payment ledger keeps the history.
func reduceDue(ctx context.Context, tx pgx.Tx, a *dueAccount, amount float64, day time.Time) error {
	if _, err := tx.Exec(ctx, `UPDATE patients_due SET due = due - $2, last_date = $3, updated_at = now() WHERE id = $1`,
		a.id, amount, day.Format(isoDate)); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `DELETE FROM patients_due WHERE id = $1 AND due <= 0`, a.id)
	return err
}

type collectRequest struct {
	IdempotencyKey string  `json:"idempotencyKey" binding:"required,min=8,max=100"`
	Amount         float64 `json:"amount" binding:"gt=0"`
	Method         string  `json:"method" binding:"required,oneof=cash upi card bank other"`
	Label          string  `json:"label" binding:"max=60"`
	Date           string  `json:"date"`
}

type collectResult struct {
	AccountID string  `json:"accountId"`
	Collected float64 `json:"collected"`
	Balance   float64 `json:"balance"`
}

// CollectDue handles POST /api/due-khata/:id/collect.
func (d *Deps) CollectDue(c *gin.Context) {
	var in collectRequest
	if err := c.ShouldBindJSON(&in); err != nil {
		httpx.BadRequest(c, "Invalid collection payload: "+err.Error())
		return
	}
	id := c.Param("id")
	ctx := c.Request.Context()
	employee := middleware.EmployeeID(c)

	body, replayed, err := d.runOnce(ctx, "collect:"+id+":"+in.IdempotencyKey, in, func(tx pgx.Tx) (any, error) {
		settings, err := loadStoreSettings(ctx, tx)
		if err != nil {
			return nil, err
		}
		day, err := businessDate(settings.Timezone, in.Date, time.Now())
		if err != nil {
			return nil, invalidf("%s", err.Error())
		}
		cur := moneyFor(settings.Currency)

		// Patient row first, then the account: the same order as checkout.
		var patientID, name string
		err = tx.QueryRow(ctx, `SELECT COALESCE(patient_id, ''), name FROM patients_due WHERE id = $1`, id).Scan(&patientID, &name)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, rejectf(404, "not_found", "No outstanding balance for this account")
		}
		if err != nil {
			return nil, err
		}
		if patientID == "" {
			patientID = id
		}
		if _, err := tx.Exec(ctx, `SELECT 1 FROM patients WHERE id = $1 FOR UPDATE`, patientID); err != nil {
			return nil, err
		}
		a := &dueAccount{id: id}
		err = tx.QueryRow(ctx, `SELECT due FROM patients_due WHERE id = $1 FOR UPDATE`, id).Scan(&a.balance)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, rejectf(404, "not_found", "No outstanding balance for this account")
		}
		if err != nil {
			return nil, err
		}

		amount, balance := cur.minor(in.Amount), cur.minor(a.balance)
		if amount <= 0 || amount > balance {
			return nil, invalidf("Amount must be more than zero and no more than the balance of %v", a.balance)
		}
		if err := reduceDue(ctx, tx, a, cur.decimal(amount), day); err != nil {
			return nil, err
		}
		left := cur.decimal(balance - amount)
		if _, err := tx.Exec(ctx, `UPDATE patients SET total_due = $2, due_amount = $2, updated_at = now() WHERE id = $1`, patientID, left); err != nil {
			return nil, err
		}
		label := strings.TrimSpace(in.Label)
		if label == "" {
			label = in.Method
		}
		if err := recordPayment(ctx, tx, paymentEntry{Kind: "collection", Method: in.Method, Label: label, Amount: cur.decimal(amount),
			DueID: id, PatientID: patientID, PartyName: name, Day: day, EmployeeID: employee}); err != nil {
			return nil, err
		}
		if err := addToRegister(ctx, tx, day, 0, cur.decimal(amount), in.Method); err != nil {
			return nil, err
		}
		return &collectResult{AccountID: id, Collected: cur.decimal(amount), Balance: left}, nil
	})
	if err != nil {
		respondError(c, err, "Collection failed; nothing was saved")
		return
	}
	if !replayed {
		for _, r := range []string{"patients", "dueKhata", "dailyRegister"} {
			d.Events.Publish(r)
		}
	}
	c.Data(200, "application/json; charset=utf-8", body)
}

type paymentRecord struct {
	ID        string    `json:"id"`
	Kind      string    `json:"kind"`
	Method    string    `json:"method"`
	Label     string    `json:"label"`
	Amount    float64   `json:"amount"`
	PartyName string    `json:"partyName"`
	Date      string    `json:"date"`
	CreatedAt time.Time `json:"createdAt"`
}

// DuePayments handles GET /api/due-khata/:id/payments.
func (d *Deps) DuePayments(c *gin.Context) {
	rows, err := d.DB.Query(c.Request.Context(), `SELECT id, kind, method, label, amount, party_name, business_date::text, created_at
		FROM payments WHERE due_id = $1 ORDER BY created_at DESC LIMIT 200`, c.Param("id"))
	if err != nil {
		httpx.Internal(c, "Failed to list payments")
		return
	}
	defer rows.Close()
	out := []paymentRecord{}
	for rows.Next() {
		var p paymentRecord
		if err := rows.Scan(&p.ID, &p.Kind, &p.Method, &p.Label, &p.Amount, &p.PartyName, &p.Date, &p.CreatedAt); err != nil {
			httpx.Internal(c, "Failed to read payment row")
			return
		}
		out = append(out, p)
	}
	if rows.Err() != nil {
		httpx.Internal(c, "Failed to list payments")
		return
	}
	httpx.OK(c, out)
}
