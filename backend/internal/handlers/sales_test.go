package handlers

import (
	"encoding/json"
	"testing"
	"time"
)

func TestOnlyNewSalesAreSentAfterATimestamp(t *testing.T) {
	e := newEnv(t)
	for i, at := range []string{"2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z"} {
		e.exec(`INSERT INTO sales_history (id, inv, invoice_no, date, cust, items, total, mode, created_at)
			VALUES ($1, $1, $1, '2026-01-01', 'x', 'x', 1, 'Cash', $2)`, []string{"old", "new"}[i], at)
	}
	code, _, body := e.as(e.admin, "GET", "/api/sales?after="+time.Date(2026, 1, 15, 0, 0, 0, 0, time.UTC).Format(time.RFC3339), nil)
	var out struct {
		Total int
		Rows  []struct{ ID string }
	}
	if err := json.Unmarshal(body, &out); err != nil || code != 200 {
		t.Fatalf("%d %s %v", code, body, err)
	}
	if out.Total != 2 || len(out.Rows) != 1 || out.Rows[0].ID != "new" {
		t.Fatalf("got %+v", out)
	}
}
