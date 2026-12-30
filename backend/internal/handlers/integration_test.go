package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"kinetirx/backend/internal/auth"
	"kinetirx/backend/internal/db"
)

// These tests use synthetic data in a fresh database per test. Set
// TEST_DATABASE_URL to a throwaway server, never to a real installation.
type env struct {
	t      *testing.T
	db     *pgxpool.Pool
	router *gin.Engine
	admin  string
	tokens *auth.TokenIssuer
}

func freshDB(t *testing.T, maxMigration string) *pgxpool.Pool {
	t.Helper()
	base := os.Getenv("TEST_DATABASE_URL")
	if base == "" {
		if os.Getenv("CI") != "" {
			t.Fatal("TEST_DATABASE_URL must be set in CI")
		}
		t.Skip("TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	root, err := pgxpool.New(ctx, base)
	if err != nil {
		t.Fatal(err)
	}
	name := "kx_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if _, err := root.Exec(ctx, "CREATE DATABASE "+name); err != nil {
		t.Fatal(err)
	}
	u, err := url.Parse(base)
	if err != nil {
		t.Fatal(err)
	}
	u.Path = "/" + name
	pool, err := pgxpool.New(ctx, u.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		pool.Close()
		root.Exec(ctx, "DROP DATABASE "+name+" WITH (FORCE)")
		root.Close()
	})
	migrate(t, pool, maxMigration)
	return pool
}

// migrate applies migrations up to and including the given prefix ("" = all).
func migrate(t *testing.T, pool *pgxpool.Pool, max string) {
	t.Helper()
	all := os.DirFS("../../migrations")
	files := fstest.MapFS{}
	names, err := fs.Glob(all, "*.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, n := range names {
		if max != "" && n[:4] > max {
			continue
		}
		data, err := fs.ReadFile(all, n)
		if err != nil {
			t.Fatal(err)
		}
		files[n] = &fstest.MapFile{Data: data}
	}
	if err := db.Migrate(context.Background(), pool, files); err != nil {
		t.Fatal(err)
	}
}

func newEnv(t *testing.T) *env {
	gin.SetMode(gin.TestMode)
	pool := freshDB(t, "")
	tokens := auth.NewTokenIssuer("test-secret-test-secret-test-secret", time.Hour)
	r := gin.New()
	RegisterRoutes(r, NewDeps(pool, tokens, "", "", nil))
	admin, _, err := tokens.IssueAccessToken("admin", "Test Admin", "admin", nil)
	if err != nil {
		t.Fatal(err)
	}
	e := &env{t: t, db: pool, router: r, admin: admin, tokens: tokens}
	e.account("admin", "admin")
	return e
}

func (e *env) as(token, method, path string, body any) (int, map[string]any, []byte) {
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			e.t.Error(err)
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	req.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	e.router.ServeHTTP(w, req)
	var out map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	return w.Code, out, w.Body.Bytes()
}

func (e *env) call(method, path string, body any) (int, map[string]any) {
	code, out, _ := e.as(e.admin, method, path, body)
	return code, out
}

func (e *env) must(want int, method, path string, body any) map[string]any {
	e.t.Helper()
	code, out, raw := e.as(e.admin, method, path, body)
	if code != want {
		e.t.Fatalf("%s %s: got %d want %d: %s", method, path, code, want, raw)
	}
	return out
}

func (e *env) number(q string, args ...any) float64 {
	e.t.Helper()
	var v float64
	if err := e.db.QueryRow(context.Background(), q, args...).Scan(&v); err != nil {
		e.t.Fatal(err)
	}
	return v
}

func (e *env) exec(q string, args ...any) {
	e.t.Helper()
	if _, err := e.db.Exec(context.Background(), q, args...); err != nil {
		e.t.Fatal(err)
	}
}

// account adds the employee row a token refers to.
func (e *env) account(id, role string, permissions ...string) {
	e.t.Helper()
	if permissions == nil {
		permissions = []string{}
	}
	e.exec(`INSERT INTO employees (id, name, password_hash, role, permissions, must_change_password)
		VALUES ($1, $1, 'x', $2, $3, false) ON CONFLICT (id) DO NOTHING`, id, role, permissions)
}

// medicine adds a synthetic stock item: MRP per pack, stock in packs.
func (e *env) medicine(id string, mrp, stock float64, perPack int, expiry string) {
	e.t.Helper()
	e.must(201, "POST", "/api/medicines", gin.H{"id": id, "name": "Test " + id, "mrp": mrp, "stock": stock,
		"tabsPerStrip": perPack, "expiry": expiry, "batch": "B-" + id, "gst": 0})
}

func future() string { return time.Now().AddDate(1, 0, 0).Format("2006-01") }

func bill(medicineID, unit string, qty float64, payment gin.H) gin.H {
	return gin.H{"idempotencyKey": uuid.NewString(), "lines": []gin.H{{"medicineId": medicineID, "unit": unit, "qty": qty}},
		"payment": payment}
}

var cash = gin.H{"method": "cash"}

func sale(out map[string]any) map[string]any { return out["sale"].(map[string]any) }

func TestLastPackIsSoldOnce(t *testing.T) {
	e := newEnv(t)
	e.medicine("m1", 100, 1, 10, future())
	codes := make(chan int, 8)
	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			code, _ := e.call("POST", "/api/checkout", bill("m1", "pack", 1, cash))
			codes <- code
		}()
	}
	wg.Wait()
	close(codes)
	count := map[int]int{}
	for c := range codes {
		count[c]++
	}
	if count[201] != 1 || count[409] != 7 {
		t.Fatalf("status counts: %v", count)
	}
	if got := e.number(`SELECT stock_units FROM medicines WHERE id='m1'`); got != 0 {
		t.Fatalf("stock units = %v", got)
	}
	if got := e.number(`SELECT count(*) FROM sales_history`); got != 1 {
		t.Fatalf("sales = %v", got)
	}
}

func TestRetryDoesNotSellTwice(t *testing.T) {
	e := newEnv(t)
	e.medicine("m1", 100, 5, 10, future())
	req := bill("m1", "pack", 1, cash)
	var wg sync.WaitGroup
	invoices := make(chan string, 6)
	for range 6 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			code, out := e.call("POST", "/api/checkout", req)
			if code != 200 && code != 201 {
				t.Errorf("retry status %d: %v", code, out)
				return
			}
			invoices <- sale(out)["invoiceNo"].(string)
		}()
	}
	wg.Wait()
	close(invoices)
	seen := map[string]bool{}
	for i := range invoices {
		seen[i] = true
	}
	if len(seen) != 1 || e.number(`SELECT count(*) FROM sales_history`) != 1 || e.number(`SELECT stock FROM medicines`) != 4 {
		t.Fatalf("invoices %v", seen)
	}
	req["discountPercent"] = 50
	e.must(422, "POST", "/api/checkout", req)
}

func TestFailedCheckoutSavesNothing(t *testing.T) {
	e := newEnv(t)
	e.medicine("ok", 100, 5, 10, future())
	e.medicine("short", 100, 0, 10, future())
	req := bill("ok", "pack", 1, gin.H{"method": "due"})
	req["customer"] = gin.H{"name": "Synthetic Person"}
	req["lines"] = []gin.H{{"medicineId": "ok", "unit": "pack", "qty": 1}, {"medicineId": "short", "unit": "pack", "qty": 1}}
	e.must(409, "POST", "/api/checkout", req)
	for _, table := range []string{"sales_history", "patients", "patients_due", "payments", "daily_registers", "idempotency_keys", "document_counters"} {
		if n := e.number(`SELECT count(*) FROM ` + table); n != 0 {
			t.Errorf("%s has %v rows", table, n)
		}
	}
	if e.number(`SELECT stock FROM medicines WHERE id='ok'`) != 5 {
		t.Error("stock changed")
	}
}

func TestLooseUnitsStayExact(t *testing.T) {
	e := newEnv(t)
	for _, size := range []int{10, 12, 20, 15, 30} {
		id := fmt.Sprintf("m%d", size)
		e.medicine(id, 100, 1, size, future())
		var billed float64
		for range size {
			out := e.must(201, "POST", "/api/checkout", bill(id, "loose", 1, cash))
			billed += sale(out)["total"].(float64)
		}
		if got := e.number(`SELECT stock_units FROM medicines WHERE id=$1`, id); got != 0 {
			t.Errorf("size %d: %v units left", size, got)
		}
		e.must(409, "POST", "/api/checkout", bill(id, "loose", 1, cash))
	}
	// A whole pack of loose units on one line costs exactly the pack price.
	e.medicine("whole", 100, 1, 12, future())
	out := e.must(201, "POST", "/api/checkout", bill("whole", "loose", 12, cash))
	if sale(out)["total"].(float64) != 100 {
		t.Errorf("total = %v", sale(out)["total"])
	}
	e.must(422, "POST", "/api/checkout", bill("whole", "pack", 0.01, cash))
}

func TestInvoiceNumbersAreUnique(t *testing.T) {
	e := newEnv(t)
	e.medicine("m1", 10, 100, 10, future())
	var wg sync.WaitGroup
	for range 15 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if code, out := e.call("POST", "/api/checkout", bill("m1", "pack", 1, cash)); code != 201 {
				t.Errorf("%d %v", code, out)
			}
		}()
	}
	wg.Wait()
	if got := e.number(`SELECT count(DISTINCT invoice_no) FROM sales_history`); got != 15 {
		t.Fatalf("distinct invoices = %v", got)
	}
}

func TestExpiryAndRecallBlockDispensing(t *testing.T) {
	e := newEnv(t)
	now := time.Now().UTC()
	e.medicine("thisMonth", 10, 5, 10, now.Format("2006-01"))
	e.medicine("lastMonth", 10, 5, 10, now.AddDate(0, 0, -now.Day()).Format("2006-01"))
	e.medicine("yesterday", 10, 5, 10, now.AddDate(0, 0, -1).Format("2006-01-02"))
	e.medicine("unknown", 10, 5, 10, "")
	e.medicine("recalled", 10, 5, 10, future())
	e.must(201, "POST", "/api/checkout", bill("thisMonth", "pack", 1, cash))
	e.must(201, "POST", "/api/checkout", bill("unknown", "pack", 1, cash))
	e.must(422, "POST", "/api/checkout", bill("lastMonth", "pack", 1, cash))
	e.must(422, "POST", "/api/checkout", bill("yesterday", "pack", 1, cash))
	first := e.must(201, "POST", "/api/checkout", bill("recalled", "pack", 1, cash))
	e.must(400, "POST", "/api/medicines/recalled/recall", gin.H{"recalled": true})
	e.must(200, "POST", "/api/medicines/recalled/recall", gin.H{"recalled": true, "reason": "Synthetic recall"})
	e.must(422, "POST", "/api/checkout", bill("recalled", "pack", 1, cash))
	// A recalled batch may be refunded but not put back on the shelf.
	ret := gin.H{"idempotencyKey": uuid.NewString(), "payment": cash,
		"returns": []gin.H{{"saleId": sale(first)["id"], "lineNo": 1, "qty": 1, "restock": true}}}
	e.must(422, "POST", "/api/checkout", ret)
	_, _, raw := e.as(e.admin, "GET", "/api/medicines/recalled/dispensed", nil)
	if !bytes.Contains(raw, []byte(sale(first)["invoiceNo"].(string))) {
		t.Errorf("affected sale missing: %s", raw)
	}
	e.must(400, "POST", "/api/medicines", gin.H{"name": "Bad", "expiry": "next year"})
	e.must(400, "POST", "/api/medicines", gin.H{"name": "Bad", "stock": -1})
}

func TestTenderChangeAndRegister(t *testing.T) {
	e := newEnv(t)
	e.medicine("m1", 100, 10, 10, future())
	out := e.must(201, "POST", "/api/checkout", bill("m1", "pack", 1, gin.H{"method": "cash", "tendered": 150}))
	s := sale(out)
	if s["paidAmount"].(float64) != 100 || s["changeAmount"].(float64) != 50 || s["tenderedAmount"].(float64) != 150 {
		t.Fatalf("tender: %v", s)
	}
	for _, m := range []string{"upi", "card", "bank", "other"} {
		e.must(422, "POST", "/api/checkout", bill("m1", "pack", 1, gin.H{"method": m, "tendered": 150}))
	}
	e.must(201, "POST", "/api/checkout", bill("m1", "pack", 1, gin.H{"method": "upi"}))
	e.must(201, "POST", "/api/checkout", bill("m1", "pack", 1, gin.H{"method": "card", "label": "My Cash Card"}))
	reg := e.must(200, "GET", "/api/daily-register", nil)
	for k, want := range map[string]float64{"cashSales": 100, "upiSales": 100, "phonePe": 100, "cardSales": 100, "todaySell": 300, "totalSales": 300} {
		if reg[k].(float64) != want {
			t.Errorf("%s = %v want %v", k, reg[k], want)
		}
	}
	// The price the cashier saw must match the server's.
	req := bill("m1", "pack", 1, cash)
	req["expectedTotal"] = 90
	e.must(409, "POST", "/api/checkout", req)
}

func TestCreditCollection(t *testing.T) {
	e := newEnv(t)
	e.medicine("m1", 100, 10, 10, future())
	req := bill("m1", "pack", 1, gin.H{"method": "due"})
	e.must(422, "POST", "/api/checkout", req) // credit needs a named customer
	req = bill("m1", "pack", 1, gin.H{"method": "due"})
	req["customer"] = gin.H{"name": "Synthetic Person", "phone": "+15550100"}
	out := e.must(201, "POST", "/api/checkout", req)
	id := out["patient"].(map[string]any)["id"].(string)
	path := "/api/due-khata/" + id + "/collect"
	collect := func(amount float64, key string) gin.H {
		return gin.H{"idempotencyKey": key, "amount": amount, "method": "cash"}
	}
	e.must(422, "POST", path, collect(150, uuid.NewString()))
	key := uuid.NewString()
	e.must(200, "POST", path, collect(40, key))
	e.must(200, "POST", path, collect(40, key)) // retry
	if e.number(`SELECT due FROM patients_due WHERE id=$1`, id) != 60 || e.number(`SELECT total_due FROM patients WHERE id=$1`, id) != 60 {
		t.Fatal("balance after partial collection")
	}
	// A stale patient form must not overwrite the balance.
	e.must(200, "PUT", "/api/patients/"+id, gin.H{"name": "Synthetic Person", "totalDue": 0})
	if e.number(`SELECT total_due FROM patients WHERE id=$1`, id) != 60 {
		t.Fatal("stale patient update changed the balance")
	}
	e.must(200, "POST", path, collect(60, uuid.NewString()))
	e.must(404, "POST", path, collect(1, uuid.NewString()))
	if e.number(`SELECT COALESCE(sum(amount),0) FROM payments WHERE kind='collection'`) != 100 {
		t.Fatal("ledger")
	}
	reg := e.must(200, "GET", "/api/daily-register", nil)
	if reg["cashSales"].(float64) != 100 || reg["totalSales"].(float64) != 100 {
		t.Fatalf("register %v", reg)
	}
}

func TestReturns(t *testing.T) {
	e := newEnv(t)
	e.medicine("m1", 100, 10, 10, future())
	e.exec(`UPDATE medicines SET gst = 12`)
	first := e.must(201, "POST", "/api/checkout", bill("m1", "pack", 3, cash))
	sid := sale(first)["id"]
	ret := func(qty float64, restock bool) gin.H {
		return gin.H{"idempotencyKey": uuid.NewString(), "payment": cash,
			"returns": []gin.H{{"saleId": sid, "lineNo": 1, "qty": qty, "restock": restock}}}
	}
	out := e.must(201, "POST", "/api/checkout", ret(1, true))
	s := sale(out)
	if s["total"].(float64) != -100 || s["paidAmount"].(float64) != -100 || s["kind"] != "return" || s["taxAmount"].(float64) >= 0 {
		t.Fatalf("return invoice: %v", s)
	}
	if e.number(`SELECT stock FROM medicines`) != 8 {
		t.Fatal("restock")
	}
	e.must(201, "POST", "/api/checkout", ret(1, false))
	if e.number(`SELECT stock FROM medicines`) != 8 {
		t.Fatal("discarded stock must not return to the shelf")
	}
	e.must(422, "POST", "/api/checkout", ret(2, true))
	// Mixed: return one, buy two.
	mixed := ret(1, true)
	mixed["lines"] = []gin.H{{"medicineId": "m1", "unit": "pack", "qty": 2}}
	out = e.must(201, "POST", "/api/checkout", mixed)
	if sale(out)["total"].(float64) != 100 || sale(out)["kind"] != "exchange" {
		t.Fatalf("exchange: %v", sale(out))
	}
	e.must(422, "POST", "/api/checkout", ret(1, true))
	reg := e.must(200, "GET", "/api/daily-register", nil)
	if reg["cashSales"].(float64) != 200 || reg["totalSales"].(float64) != 200 {
		t.Fatalf("register %v", reg)
	}
}

func TestReturnOfCreditSaleClearsTheDebtFirst(t *testing.T) {
	e := newEnv(t)
	e.medicine("m1", 100, 10, 10, future())
	req := bill("m1", "pack", 2, gin.H{"method": "cash", "tendered": 50})
	req["customer"] = gin.H{"name": "Synthetic Person"}
	first := e.must(201, "POST", "/api/checkout", req)
	out := e.must(201, "POST", "/api/checkout", gin.H{"idempotencyKey": uuid.NewString(), "payment": cash,
		"returns": []gin.H{{"saleId": sale(first)["id"], "lineNo": 1, "qty": 2, "restock": true}}})
	if sale(out)["paidAmount"].(float64) != -50 {
		t.Fatalf("only the money actually paid is refunded: %v", sale(out))
	}
	if e.number(`SELECT count(*) FROM patients_due`) != 0 {
		t.Fatal("debt should be cleared")
	}
}

func TestCurrencyPrecision(t *testing.T) {
	for _, tc := range []struct {
		currency          string
		mrp, total, loose float64
	}{{"JPY", 1000, 1000, 333}, {"KWD", 1.25, 1.25, 0.417}, {"USD", 9.99, 9.99, 3.33}} {
		t.Run(tc.currency, func(t *testing.T) {
			e := newEnv(t)
			e.must(200, "PUT", "/api/invoice-config", gin.H{"name": "Test", "currency": tc.currency})
			e.medicine("m1", tc.mrp, 3, 3, future())
			if got := sale(e.must(201, "POST", "/api/checkout", bill("m1", "pack", 1, cash)))["total"]; got != tc.total {
				t.Errorf("pack %v", got)
			}
			if got := sale(e.must(201, "POST", "/api/checkout", bill("m1", "loose", 1, cash)))["total"]; got != tc.loose {
				t.Errorf("loose %v", got)
			}
		})
	}
}

func TestTaxExclusivePrices(t *testing.T) {
	e := newEnv(t)
	e.must(200, "PUT", "/api/invoice-config", gin.H{"name": "Test", "pricesIncludeTax": false})
	e.medicine("m1", 100, 3, 10, future())
	e.exec(`UPDATE medicines SET gst = 8.25`)
	s := sale(e.must(201, "POST", "/api/checkout", bill("m1", "pack", 1, cash)))
	if s["total"].(float64) != 108.25 || s["taxAmount"].(float64) != 8.25 || s["subtotal"].(float64) != 100 {
		t.Fatalf("%v", s)
	}
	// An older client that omits the setting must not reset it.
	e.must(200, "PUT", "/api/invoice-config", gin.H{"name": "Test"})
	if e.must(200, "GET", "/api/invoice-config", nil)["pricesIncludeTax"] != false {
		t.Fatal("setting lost")
	}
	e.must(400, "PUT", "/api/invoice-config", gin.H{"name": "Test", "timezone": "Mars/Base"})
}

func TestRegisterIsPerDateAndVersioned(t *testing.T) {
	e := newEnv(t)
	a := e.must(200, "PUT", "/api/daily-register", gin.H{"date": "2026-01-01", "version": 0, "prevBD": 10})
	e.must(200, "PUT", "/api/daily-register", gin.H{"date": "2026-01-02", "version": 0, "prevBD": 20})
	if e.must(200, "GET", "/api/daily-register?date=2026-01-01", nil)["prevBD"].(float64) != 10 {
		t.Fatal("first date was overwritten")
	}
	v := a["version"]
	locked := e.must(200, "PUT", "/api/daily-register", gin.H{"date": "2026-01-01", "version": v, "prevBD": 11, "isLocked": true})
	e.must(409, "PUT", "/api/daily-register", gin.H{"date": "2026-01-01", "version": v, "prevBD": 99})
	e.must(409, "PUT", "/api/daily-register", gin.H{"date": "2026-01-01", "version": locked["version"], "isLocked": true})
	e.must(200, "PUT", "/api/daily-register", gin.H{"date": "2026-01-01", "version": locked["version"], "isLocked": false})
	e.must(409, "PUT", "/api/daily-register", gin.H{"date": "2026-01-02", "version": 0})
}

func TestRegisterFailureIsNotAnEmptyDay(t *testing.T) {
	e := newEnv(t)
	e.exec(`ALTER TABLE daily_registers RENAME TO gone`)
	e.must(500, "GET", "/api/daily-register", nil)
}

func TestListFailsWhenRowsBreakMidStream(t *testing.T) {
	e := newEnv(t)
	e.exec(`INSERT INTO expenses (id, date, amt) VALUES ('a','2026-01-02',1), ('b','2026-01-01',0)`)
	e.exec(`ALTER TABLE expenses RENAME TO real_expenses`)
	// The second row divides by zero while the result is being streamed.
	e.exec(`CREATE FUNCTION boom(v numeric) RETURNS numeric LANGUAGE plpgsql AS 'BEGIN RETURN v / v; END'`)
	e.exec(`CREATE VIEW expenses AS SELECT id, date, cat, description, boom(amt) AS amt, created_at, updated_at FROM real_expenses`)
	e.must(500, "GET", "/api/expenses", nil)
}

func TestPermissions(t *testing.T) {
	e := newEnv(t)
	e.medicine("m1", 100, 10, 10, future())
	till, _, _ := e.tokens.IssueAccessToken("till", "Till", "staff", []string{"pos"})
	none, _, _ := e.tokens.IssueAccessToken("none", "None", "staff", []string{"opd"})
	e.account("till", "staff", "pos")
	e.account("none", "staff", "opd")
	for _, tc := range []struct {
		token, method, path string
		body                any
		want                int
	}{
		{till, "GET", "/api/medicines", nil, 200},
		{till, "POST", "/api/checkout", bill("m1", "pack", 1, cash), 201},
		{till, "DELETE", "/api/medicines/m1", nil, 403},
		{till, "POST", "/api/medicines/m1/recall", gin.H{"recalled": true, "reason": "x"}, 403},
		{none, "POST", "/api/checkout", bill("m1", "pack", 1, cash), 403},
		{e.admin, "POST", "/api/sales", gin.H{"date": "2026-01-01", "mode": "Cash"}, 410},
	} {
		if code, _, raw := e.as(tc.token, tc.method, tc.path, tc.body); code != tc.want {
			t.Errorf("%s %s: %d want %d %s", tc.method, tc.path, code, tc.want, raw)
		}
	}
}

func TestPurchaseOrders(t *testing.T) {
	e := newEnv(t)
	e.exec(`INSERT INTO needed_meds (id, med, status) VALUES ('n1','Test','Pending')`)
	numbers := sync.Map{}
	var wg sync.WaitGroup
	var id string
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			code, out := e.call("POST", "/api/purchase-orders", gin.H{"idempotencyKey": uuid.NewString(), "orderIds": []string{"n1"}})
			if code != 201 {
				t.Errorf("%d %v", code, out)
				return
			}
			if _, dup := numbers.LoadOrStore(out["number"], out["id"]); dup {
				t.Errorf("duplicate number %v", out["number"])
			}
		}()
	}
	wg.Wait()
	numbers.Range(func(_, v any) bool { id = v.(string); return false })
	var status string
	e.db.QueryRow(context.Background(), `SELECT status FROM needed_meds`).Scan(&status)
	if status != "Pending" {
		t.Fatalf("creating a draft marked the item %s", status)
	}
	e.must(200, "POST", "/api/purchase-orders/"+id+"/confirm", nil)
	e.db.QueryRow(context.Background(), `SELECT status FROM needed_meds`).Scan(&status)
	if status != "Distributor Ordered" {
		t.Fatal(status)
	}
}

func TestStaleStockEditIsRefused(t *testing.T) {
	e := newEnv(t)
	e.medicine("m1", 100, 10, 10, future())
	before := e.must(200, "GET", "/api/medicines/m1", nil)
	e.must(201, "POST", "/api/checkout", bill("m1", "pack", 1, cash))
	before["rack"] = "A1"
	e.must(409, "PUT", "/api/medicines/m1", before)
	now := e.must(200, "GET", "/api/medicines/m1", nil)
	now["rack"] = "A1"
	e.must(200, "PUT", "/api/medicines/m1", now)
}

func TestUpgradeKeepsExistingData(t *testing.T) {
	pool := freshDB(t, "0011")
	gin.SetMode(gin.TestMode)
	tokens := auth.NewTokenIssuer("test-secret-test-secret-test-secret", time.Hour)
	admin, _, _ := tokens.IssueAccessToken("admin", "Test Admin", "admin", nil)
	e := &env{t: t, db: pool, admin: admin, tokens: tokens}
	e.exec(`INSERT INTO medicines (id, name, stock, tabs_per_strip, mrp, expiry) VALUES ('a','A',0.9,20,100,'2099-01'), ('b','B',7,1,5,'junk')`)
	e.exec(`INSERT INTO daily_register (id, date, prev_bd, today_sell) VALUES (true, '2026-03-04', 500, 250)`)
	e.exec(`INSERT INTO sales_history (id, inv, invoice_no, date, total, mode, discount_percent, items_detail)
		VALUES ('old1','INV-1','INV-1','2026-03-04',180,'Cash',10,'[{"name":"A","qty":2,"price":100,"total":200}]'),
		       ('old2','INV-1','INV-1','2026-03-04',5,'Cash',0,'[]')`)
	migrate(t, pool, "")
	e.account("admin", "admin")
	e.router = gin.New()
	RegisterRoutes(e.router, NewDeps(pool, tokens, "", "", nil))

	if e.number(`SELECT stock_units FROM medicines WHERE id='a'`) != 18 || e.number(`SELECT stock FROM medicines WHERE id='b'`) != 7 {
		t.Fatal("stock conversion")
	}
	if e.number(`SELECT today_sell FROM daily_registers WHERE business_date='2026-03-04'`) != 250 || e.number(`SELECT count(*) FROM daily_register`) != 1 {
		t.Fatal("register migration")
	}
	// The previous version writes packs only; units must follow.
	e.exec(`UPDATE medicines SET stock = 0.5 WHERE id='a'`)
	if e.number(`SELECT stock_units FROM medicines WHERE id='a'`) != 10 {
		t.Fatal("rollback compatibility")
	}
	// An old invoice can be refunded after discount, without restocking.
	ret := gin.H{"idempotencyKey": uuid.NewString(), "payment": cash,
		"returns": []gin.H{{"saleId": "old1", "lineNo": 1, "qty": 1, "restock": true}}}
	e.must(422, "POST", "/api/checkout", ret)
	ret["idempotencyKey"] = uuid.NewString()
	ret["returns"] = []gin.H{{"saleId": "old1", "lineNo": 1, "qty": 1}}
	if got := sale(e.must(201, "POST", "/api/checkout", ret))["total"].(float64); got != -90 {
		t.Fatalf("legacy refund = %v", got)
	}
}

func TestSplitTender(t *testing.T) {
	e := newEnv(t)
	e.medicine("m1", 100, 10, 10, future())
	split := func(amount float64) gin.H { return gin.H{"method": "upi", "amount": amount} }
	s := sale(e.must(201, "POST", "/api/checkout", bill("m1", "pack", 1, gin.H{"method": "cash", "tendered": 70, "split": split(40)})))
	if s["paidAmount"].(float64) != 100 || s["changeAmount"].(float64) != 10 || s["dueAmount"].(float64) != 0 {
		t.Fatalf("%v", s)
	}
	e.must(422, "POST", "/api/checkout", bill("m1", "pack", 1, gin.H{"method": "cash", "split": split(101)}))
	reg := e.must(200, "GET", "/api/daily-register", nil)
	if reg["cashSales"].(float64) != 60 || reg["upiSales"].(float64) != 40 || reg["todaySell"].(float64) != 100 || reg["totalSales"].(float64) != 100 {
		t.Fatalf("register %v", reg)
	}
	sum := e.must(200, "GET", "/api/daily-register/summary", nil)
	got := sum["received"].(map[string]any)
	if got["cash"].(float64) != 60 || got["upi"].(float64) != 40 || sum["untrackedSales"].(float64) != 0 {
		t.Fatalf("summary %v", sum)
	}
}

func TestTemporaryPasswordMustBeChanged(t *testing.T) {
	e := newEnv(t)
	e.must(201, "POST", "/api/employees", gin.H{"id": "temp1", "name": "Temp Person", "password": "temporary-pass-1",
		"role": "staff", "permissions": []string{"pos"}})
	code, login := e.call("POST", "/api/auth/login", gin.H{"identifier": "Temp Person", "password": "temporary-pass-1"})
	if code != 200 {
		t.Fatalf("login: %d %v", code, login)
	}
	token := login["accessToken"].(string)
	if code, _, _ := e.as(token, "GET", "/api/medicines", nil); code != 403 {
		t.Fatalf("temporary password reached data: %d", code)
	}
	if code, _, _ := e.as(token, "PUT", "/api/auth/password",
		gin.H{"currentPassword": "temporary-pass-1", "newPassword": "chosen-pass-123"}); code != 204 {
		t.Fatalf("password change: %d", code)
	}
	if code, _, _ := e.as(token, "GET", "/api/medicines", nil); code != 200 {
		t.Fatalf("after change: %d", code)
	}
}
