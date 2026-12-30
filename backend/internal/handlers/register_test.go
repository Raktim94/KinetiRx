package handlers

import "testing"

func TestDayWithOldSalesIsMarkedAsUnrecorded(t *testing.T) {
	e := newEnv(t)
	e.exec(`INSERT INTO sales_history (id, inv, invoice_no, date, cust, items, total, mode)
		VALUES ('old', 'old', 'old', '2026-01-05', 'x', 'x', 1, 'Partial')`)
	for date, want := range map[string]bool{"2026-01-05": true, "2026-01-06": false} {
		got := e.must(200, "GET", "/api/daily-register?date="+date, nil)["unrecordedPayments"] == true
		if got != want {
			t.Fatalf("%s: unrecordedPayments=%v", date, got)
		}
	}
}
