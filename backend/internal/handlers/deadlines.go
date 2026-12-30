package handlers

import (
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
)

// longRequest lifts the server's short read and write deadlines for one
// request. Without it a large backup is cut off part way, and the live-update
// stream goes silent while still looking connected. Zero means no limit.
func longRequest(limit time.Duration) gin.HandlerFunc {
	return func(c *gin.Context) {
		var until time.Time
		if limit > 0 {
			until = time.Now().Add(limit)
		}
		control := http.NewResponseController(c.Writer)
		// An error means the writer has no deadlines to lift.
		_ = control.SetReadDeadline(until)
		_ = control.SetWriteDeadline(until)
		c.Next()
	}
}
