package handlers

import (
	"bufio"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

func TestLiveStreamOutlivesTheServerWriteTimeout(t *testing.T) {
	e := newEnv(t)
	bus := NewDeps(e.db, e.tokens, "", "", nil)
	router := gin.New()
	RegisterRoutes(router, bus)
	server := httptest.NewUnstartedServer(router)
	server.Config.WriteTimeout = 300 * time.Millisecond
	server.Start()
	defer server.Close()

	client := &http.Client{Timeout: 3 * time.Second}
	res, err := client.Get(server.URL + "/api/events/stream?token=" + e.admin)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	time.Sleep(600 * time.Millisecond)
	bus.Events.Publish("medicines")
	lines := bufio.NewScanner(res.Body)
	for lines.Scan() {
		if strings.Contains(lines.Text(), "medicines") {
			return
		}
	}
	t.Fatalf("the event never arrived: %v", lines.Err())
}
