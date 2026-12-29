package handlers

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"kinetirx/backend/internal/httpx"
)

// apiError is a business-rule rejection that aborts the surrounding transaction.
type apiError struct {
	status      int
	kind, title string
}

func (e *apiError) Error() string { return e.title }

func rejectf(status int, kind, format string, args ...any) error {
	return &apiError{status, kind, fmt.Sprintf(format, args...)}
}

func invalidf(format string, args ...any) error { return rejectf(422, "rejected", format, args...) }

func respondError(c *gin.Context, err error, fallback string) {
	var ae *apiError
	if errors.As(err, &ae) {
		httpx.Error(c, ae.status, ae.kind, ae.title)
		return
	}
	var pe *pgconn.PgError
	if errors.As(err, &pe) && (pe.Code == "40001" || pe.Code == "40P01" || pe.Code == "23505") {
		httpx.Error(c, 409, "conflict", "Another till changed the same records. Try again.")
		return
	}
	log.Printf("%s: %v", fallback, err)
	httpx.Internal(c, fallback)
}

// runOnce executes fn in one transaction at most once per idempotency key. A
// retry of the same request returns the stored result (replayed = true); a
// concurrent duplicate waits for the first to finish.
func (d *Deps) runOnce(ctx context.Context, key string, request any, fn func(pgx.Tx) (any, error)) (body json.RawMessage, replayed bool, err error) {
	raw, err := json.Marshal(request)
	if err != nil {
		return nil, false, err
	}
	sum := sha256.Sum256(raw)
	hash := hex.EncodeToString(sum[:])

	tx, err := d.DB.Begin(ctx)
	if err != nil {
		return nil, false, err
	}
	defer tx.Rollback(ctx)

	tag, err := tx.Exec(ctx, `INSERT INTO idempotency_keys (key, request_hash) VALUES ($1,$2) ON CONFLICT (key) DO NOTHING`, key, hash)
	if err != nil {
		return nil, false, err
	}
	if tag.RowsAffected() == 0 {
		var storedHash string
		if err := tx.QueryRow(ctx, `SELECT request_hash, response FROM idempotency_keys WHERE key = $1`, key).Scan(&storedHash, &body); err != nil {
			return nil, false, err
		}
		if storedHash != hash {
			return nil, false, rejectf(422, "idempotency_mismatch", "This request key was already used for a different request")
		}
		return body, true, nil
	}

	result, err := fn(tx)
	if err != nil {
		return nil, false, err
	}
	if body, err = json.Marshal(result); err != nil {
		return nil, false, err
	}
	if _, err := tx.Exec(ctx, `UPDATE idempotency_keys SET response = $2 WHERE key = $1`, key, body); err != nil {
		return nil, false, err
	}
	return body, false, tx.Commit(ctx)
}
