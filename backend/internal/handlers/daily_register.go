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

type dailyRegisterInput struct {
	Date *string `json:"date"`
	// Version is the value returned by the last read; 0 means "not saved yet".
	Version             int            `json:"version"`
	PrevBD              float64        `json:"prevBD"`
	TodaySell           float64        `json:"todaySell"`
	PhonePe             float64        `json:"phonePe"`
	Expenses            float64        `json:"expenses"`
	BankShift           float64        `json:"bankShift"`
	IsLocked            bool           `json:"isLocked"`
	OpeningCash         float64        `json:"openingCash"`
	TotalSales          float64        `json:"totalSales"`
	CashSales           float64        `json:"cashSales"`
	UpiSales            float64        `json:"upiSales"`
	CardSales           float64        `json:"cardSales"`
	TotalExpenses       float64        `json:"totalExpenses"`
	Denominations       map[string]int `json:"denominations"`
	ClosingPhysicalCash float64        `json:"closingPhysicalCash"`
	CashDifference      float64        `json:"cashDifference"`
	IsDrawerClosed      bool           `json:"isDrawerClosed"`
}

const dailyRegisterColumns = `business_date::text, version, prev_bd, today_sell, phone_pe, expenses, bank_shift, is_locked,
	opening_cash, total_sales, cash_sales, upi_sales, card_sales, total_expenses, denominations, closing_physical_cash,
	cash_difference, is_drawer_closed, updated_at`

func scanRegister(row pgx.Row) (models.DailyRegister, error) {
	var r models.DailyRegister
	err := row.Scan(&r.Date, &r.Version, &r.PrevBD, &r.TodaySell, &r.PhonePe, &r.Expenses, &r.BankShift, &r.IsLocked,
		&r.OpeningCash, &r.TotalSales, &r.CashSales, &r.UpiSales, &r.CardSales, &r.TotalExpenses, &r.Denominations,
		&r.ClosingPhysicalCash, &r.CashDifference, &r.IsDrawerClosed, &r.UpdatedAt)
	return r, err
}

// registerDay reads the requested date, defaulting to the store's today.
func (d *Deps) registerDay(c *gin.Context, requested string) (time.Time, bool) {
	if requested != "" {
		day, err := time.Parse(isoDate, requested)
		if err != nil {
			httpx.BadRequest(c, "date must be YYYY-MM-DD")
			return time.Time{}, false
		}
		return day, true
	}
	settings, err := loadStoreSettings(c.Request.Context(), d.DB)
	if err != nil {
		httpx.Internal(c, "Failed to load store settings")
		return time.Time{}, false
	}
	day, err := businessDate(settings.Timezone, "", time.Now())
	if err != nil {
		httpx.Internal(c, "Failed to determine the business date")
		return time.Time{}, false
	}
	return day, true
}

// GetDailyRegister handles GET /api/daily-register?date=YYYY-MM-DD. A date with
// no register yet returns zeroes with version 0; every other failure is an
// error, so an outage can never look like an empty day.
func (d *Deps) GetDailyRegister(c *gin.Context) {
	day, ok := d.registerDay(c, c.Query("date"))
	if !ok {
		return
	}
	r, err := scanRegister(d.DB.QueryRow(c.Request.Context(),
		`SELECT `+dailyRegisterColumns+` FROM daily_registers WHERE business_date = $1`, day))
	if errors.Is(err, pgx.ErrNoRows) {
		date := day.Format(isoDate)
		r, err = models.DailyRegister{Date: &date, Denominations: map[string]int{}}, nil
	}
	if err == nil {
		err = d.markUnrecorded(c.Request.Context(), &r, day)
	}
	if err != nil {
		httpx.Internal(c, "Failed to load daily register")
		return
	}
	httpx.OK(c, r)
}

// PutDailyRegister handles PUT /api/daily-register. It saves one date's
// register, and only if nobody else changed it since it was read.
func (d *Deps) PutDailyRegister(c *gin.Context) {
	var in dailyRegisterInput
	if err := c.ShouldBindJSON(&in); err != nil {
		httpx.BadRequest(c, "Invalid daily register payload: "+err.Error())
		return
	}
	if in.Date == nil || *in.Date == "" {
		httpx.BadRequest(c, "date is required")
		return
	}
	day, ok := d.registerDay(c, *in.Date)
	if !ok {
		return
	}
	if in.Denominations == nil {
		in.Denominations = map[string]int{}
	}
	args := []any{day, in.PrevBD, in.TodaySell, in.PhonePe, in.Expenses, in.BankShift, in.IsLocked, in.OpeningCash,
		in.TotalSales, in.CashSales, in.UpiSales, in.CardSales, in.TotalExpenses, in.Denominations,
		in.ClosingPhysicalCash, in.CashDifference, in.IsDrawerClosed}

	q := `INSERT INTO daily_registers (business_date, prev_bd, today_sell, phone_pe, expenses, bank_shift, is_locked,
			opening_cash, total_sales, cash_sales, upi_sales, card_sales, total_expenses, denominations,
			closing_physical_cash, cash_difference, is_drawer_closed)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
		ON CONFLICT (business_date) DO NOTHING RETURNING ` + dailyRegisterColumns
	if in.Version > 0 {
		// A locked register only accepts a save that explicitly unlocks it.
		q = `UPDATE daily_registers SET prev_bd=$2, today_sell=$3, phone_pe=$4, expenses=$5, bank_shift=$6, is_locked=$7,
				opening_cash=$8, total_sales=$9, cash_sales=$10, upi_sales=$11, card_sales=$12, total_expenses=$13,
				denominations=$14, closing_physical_cash=$15, cash_difference=$16, is_drawer_closed=$17,
				version=version+1, updated_at=now()
			WHERE business_date=$1 AND version=$18 AND NOT (is_locked AND $7) RETURNING ` + dailyRegisterColumns
		args = append(args, in.Version)
	}
	r, err := scanRegister(d.DB.QueryRow(c.Request.Context(), q, args...))
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Conflict(c, "The register for this date was changed or locked elsewhere. Reload it before saving.")
		return
	}
	if err != nil {
		httpx.Internal(c, "Failed to save daily register")
		return
	}
	d.Events.Publish("dailyRegister")
	if err := d.markUnrecorded(c.Request.Context(), &r, day); err != nil {
		httpx.Internal(c, "Saved, but the register could not be read back")
		return
	}
	httpx.OK(c, r)
}

func (d *Deps) markUnrecorded(ctx context.Context, r *models.DailyRegister, day time.Time) error {
	return d.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM sales_history WHERE date = $1 AND business_date IS NULL)`,
		day.Format(isoDate)).Scan(&r.UnrecordedPayments)
}

type registerSummary struct {
	Date     string             `json:"date"`
	Billed   float64            `json:"billed"`
	Received map[string]float64 `json:"received"` // net of refunds, by method
	Expenses float64            `json:"expenses"`
	// UntrackedSales counts invoices with no payment ledger (recorded before
	// this version); cash figures for such a day are not definitive.
	UntrackedSales int `json:"untrackedSales"`
}

// RegisterSummary handles GET /api/daily-register/summary?date=YYYY-MM-DD.
func (d *Deps) RegisterSummary(c *gin.Context) {
	day, ok := d.registerDay(c, c.Query("date"))
	if !ok {
		return
	}
	ctx := c.Request.Context()
	out := registerSummary{Date: day.Format(isoDate), Received: map[string]float64{}}
	err := d.DB.QueryRow(ctx, `SELECT
			COALESCE((SELECT sum(total) FROM sales_history WHERE date = $1), 0),
			COALESCE((SELECT sum(amt) FROM expenses WHERE date = $1), 0),
			(SELECT count(*) FROM sales_history WHERE date = $1 AND business_date IS NULL)`, out.Date).
		Scan(&out.Billed, &out.Expenses, &out.UntrackedSales)
	if err != nil {
		httpx.Internal(c, "Failed to total the day")
		return
	}
	rows, err := d.DB.Query(ctx, `SELECT method, sum(CASE WHEN kind = 'refund' THEN -amount ELSE amount END)
		FROM payments WHERE business_date = $1 GROUP BY method`, day)
	if err != nil {
		httpx.Internal(c, "Failed to total payments")
		return
	}
	defer rows.Close()
	for rows.Next() {
		var method string
		var sum float64
		if err := rows.Scan(&method, &sum); err != nil {
			httpx.Internal(c, "Failed to total payments")
			return
		}
		out.Received[method] = sum
	}
	if rows.Err() != nil {
		httpx.Internal(c, "Failed to total payments")
		return
	}
	httpx.OK(c, out)
}
