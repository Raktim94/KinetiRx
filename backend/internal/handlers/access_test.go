package handlers

import (
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRevokedAndDemotedAccountsLoseAccessAtOnce(t *testing.T) {
	e := newEnv(t)
	e.account("u1", "admin")
	token, _, err := e.tokens.IssueAccessToken("u1", "u1", "admin", nil)
	if err != nil {
		t.Fatal(err)
	}
	status := func(path string) int {
		code, _, _ := e.as(token, "GET", path, nil)
		return code
	}
	if status("/api/backup/config") != 200 {
		t.Fatal("admin should have access")
	}
	e.exec(`UPDATE employees SET role = 'staff', permissions = '{pos}' WHERE id = 'u1'`)
	if got := status("/api/backup/config"); got != 403 {
		t.Fatalf("demoted admin got %d", got)
	}
	if status("/api/medicines") != 200 {
		t.Fatal("remaining permission should work")
	}
	e.exec(`DELETE FROM employees WHERE id = 'u1'`)
	if got := status("/api/medicines"); got != 401 {
		t.Fatalf("deleted account got %d", got)
	}
}

func TestPasswordGuessingIsLimitedPerAccount(t *testing.T) {
	e := newEnv(t)
	guess := func(i int) int {
		req := httptest.NewRequest("POST", "/api/auth/login", strings.NewReader(`{"identifier":"Admin","password":"wrong-guess"}`))
		req.RemoteAddr = fmt.Sprintf("203.0.113.%d:4000", i)
		w := httptest.NewRecorder()
		e.router.ServeHTTP(w, req)
		return w.Code
	}
	for i := range maxFailedLogins {
		if got := guess(i); got != 401 {
			t.Fatalf("attempt %d: %d", i, got)
		}
	}
	if got := guess(99); got != 429 {
		t.Fatalf("a new address must not reset the limit: %d", got)
	}
}
