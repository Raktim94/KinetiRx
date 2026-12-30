package handlers

import (
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

func TestPrintedExpiryFormatsBlockExpiredStock(t *testing.T) {
	e := newEnv(t)
	e.medicine("old", 10, 5, 10, "")
	e.medicine("garbled", 10, 5, 10, "")
	e.medicine("fine", 10, 5, 10, "")
	// As stored by the 1.6.x scanner, bypassing today's validation.
	e.exec(`UPDATE medicines SET expiry='04/25' WHERE id='old'`)
	e.exec(`UPDATE medicines SET expiry='13/27' WHERE id='garbled'`)
	e.exec(`UPDATE medicines SET expiry='12-2099' WHERE id='fine'`)
	e.must(422, "POST", "/api/checkout", bill("old", "pack", 1, cash))
	e.must(422, "POST", "/api/checkout", bill("garbled", "pack", 1, cash))
	e.must(201, "POST", "/api/checkout", bill("fine", "pack", 1, cash))
	out := e.must(201, "POST", "/api/medicines", gin.H{"name": "Printed", "expiry": "4/27"})
	if out["expiry"] != "2027-04" {
		t.Fatalf("expiry stored as %v", out["expiry"])
	}
}

func TestUpgradeRewritesScannedExpiryAndSharesBatchBarcodes(t *testing.T) {
	pool := freshDB(t, "0015")
	e := &env{t: t, db: pool}
	e.exec(`INSERT INTO medicines (id, name, stock, expiry, barcode) VALUES
		('a','Alpha',1,'4/27','111'), ('b','Beta',1,'12-2028',NULL), ('c','Gamma',1,'N/A',NULL), ('d','Delta',1,'2027-01-31',NULL)`)
	migrate(t, pool, "")
	if got := e.number(`SELECT count(*) FROM medicines WHERE (id,expiry) IN (('a','2027-04'),('b','2028-12'),('c','N/A'),('d','2027-01-31'))`); got != 4 {
		t.Fatalf("converted rows = %v", got)
	}
	e.exec(`INSERT INTO medicines (id, name, barcode) VALUES ('a2','alpha ','111')`)
	if _, err := pool.Exec(t.Context(), `INSERT INTO medicines (id, name, barcode) VALUES ('x','Other','111')`); err == nil {
		t.Fatal("two products must not share a barcode")
	}
}

func TestRefundCannotSettleAnotherCustomersBalance(t *testing.T) {
	e := newEnv(t)
	e.medicine("m1", 100, 10, 10, future())
	buy := func(name string, payment gin.H) map[string]any {
		req := bill("m1", "pack", 1, payment)
		req["customer"] = gin.H{"name": name}
		return sale(e.must(201, "POST", "/api/checkout", req))
	}
	paid := buy("Synthetic One", cash)
	owing := buy("Synthetic Two", gin.H{"method": "due"})
	e.must(422, "POST", "/api/checkout", gin.H{"idempotencyKey": uuid.NewString(), "payment": cash,
		"customer": gin.H{"patientId": owing["patientId"], "name": "Synthetic Two"},
		"returns":  []gin.H{{"saleId": paid["id"], "lineNo": 1, "qty": 1}}})
	if e.number(`SELECT sum(due) FROM patients_due`) != 100 {
		t.Fatal("balance changed")
	}
}
