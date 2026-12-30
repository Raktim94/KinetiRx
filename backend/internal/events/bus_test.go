package events

import "testing"

func TestSlowListenerIsToldToReloadEverything(t *testing.T) {
	b := NewBus()
	ch, cancel := b.Subscribe()
	defer cancel()
	for range cap(ch) + 1 {
		b.Publish("medicines")
	}
	if got := <-ch; got.Resource != "*" {
		t.Fatalf("got %q", got.Resource)
	}
}
