package handlers

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

type querier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
}

type storeSettings struct {
	Currency         string
	Timezone         string
	PricesIncludeTax bool
}

func loadStoreSettings(ctx context.Context, q querier) (storeSettings, error) {
	s := storeSettings{PricesIncludeTax: true}
	err := q.QueryRow(ctx, `SELECT COALESCE(currency,''), timezone, prices_include_tax FROM invoice_config WHERE id = true`).
		Scan(&s.Currency, &s.Timezone, &s.PricesIncludeTax)
	if errors.Is(err, pgx.ErrNoRows) {
		return s, nil
	}
	return s, err
}
