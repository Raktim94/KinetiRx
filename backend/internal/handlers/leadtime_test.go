package handlers

import "testing"

func TestLeadTimeIsStoredOrUnknown(t *testing.T) {
	e := newEnv(t)
	body := map[string]any{"name": "Synthetic", "mrp": 10, "leadTimeDays": 3}
	made := e.must(201, "POST", "/api/medicines", body)
	if made["leadTimeDays"] != float64(3) {
		t.Fatalf("got %v", made["leadTimeDays"])
	}
	delete(body, "leadTimeDays")
	if _, set := e.must(200, "PUT", "/api/medicines/"+made["id"].(string), body)["leadTimeDays"]; set {
		t.Fatal("an unknown lead time must stay unknown")
	}
	body["leadTimeDays"] = -1
	e.must(400, "POST", "/api/medicines", body)
}
