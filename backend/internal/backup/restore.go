package backup

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"kinetirx/backend/internal/db"
)

// restoreFromFile replaces the database with the dump in one transaction: on
// any failure the current data is left untouched. The whole schema is
// replaced, so a backup from an older version restores cleanly even though
// newer tables exist; migrations must be run afterwards to upgrade it.
func restoreFromFile(ctx context.Context, databaseURL, srcPath string) error {
	// Refuse anything that is not a KinetiRx dump before touching the database.
	listing, err := exec.CommandContext(ctx, "pg_restore", "--list", srcPath).CombinedOutput()
	if err != nil {
		return fmt.Errorf("the backup file cannot be read (corrupt or not a pg_dump archive): %w: %s", err, listing)
	}
	for _, table := range []string{"employees", "medicines", "sales_history", "schema_migrations"} {
		if !strings.Contains(string(listing), "TABLE public "+table+" ") {
			return fmt.Errorf("the backup file is not a KinetiRx backup: table %s is missing", table)
		}
	}

	dir := filepath.Dir(srcPath)
	prefix, script := filepath.Join(dir, "prefix.sql"), filepath.Join(dir, "restore.sql")
	if err := os.WriteFile(prefix, []byte("SET client_min_messages = warning;\nDROP SCHEMA public CASCADE;\nCREATE SCHEMA public;\n"), 0o600); err != nil {
		return err
	}
	if out, err := exec.CommandContext(ctx, "pg_restore", "--no-owner", "--no-privileges", "--file="+script, srcPath).CombinedOutput(); err != nil {
		return fmt.Errorf("pg_restore failed: %w: %s", err, out)
	}
	if err := dropNewerSettings(script); err != nil {
		return err
	}
	cmd := exec.CommandContext(ctx, "psql", "--no-psqlrc", "--quiet", "--single-transaction", "--set=ON_ERROR_STOP=1",
		"--file="+prefix, "--file="+script, "--dbname="+databaseURL)
	cmd.Stdout = nil
	var stderr strings.Builder
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("restore failed and was rolled back: %w: %s", err, stderr.String())
	}
	return nil
}

// dropNewerSettings comments out, in place, the session setting that pg_restore
// 17 and later writes into the script header and an older server rejects. Only
// the header is touched, never the data.
func dropNewerSettings(script string) error {
	f, err := os.OpenFile(script, os.O_RDWR, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	head := make([]byte, 4096)
	n, err := f.ReadAt(head, 0)
	if err != nil && !errors.Is(err, io.EOF) {
		return err
	}
	if i := bytes.Index(head[:n], []byte("\nSET transaction_timeout = 0;")); i >= 0 {
		if _, err := f.WriteAt([]byte("--"), int64(i+1)); err != nil {
			return err
		}
	}
	return f.Close()
}

// CheckDrillTarget refuses any target that could be the live database. A
// restore drill erases its target, so the database name must say "drill".
func CheckDrillTarget(liveURL, drillURL string) error {
	if drillURL == "" {
		return fmt.Errorf("set BACKUP_DRILL_DATABASE_URL to an empty scratch database whose name contains \"drill\"")
	}
	live, err := pgx.ParseConfig(liveURL)
	if err != nil {
		return fmt.Errorf("parse live database URL: %w", err)
	}
	drill, err := pgx.ParseConfig(drillURL)
	if err != nil {
		return fmt.Errorf("BACKUP_DRILL_DATABASE_URL is not a valid database URL")
	}
	if !strings.Contains(drill.Database, "drill") || drill.Database == live.Database {
		return fmt.Errorf("the drill database name must contain \"drill\" and differ from the live database")
	}
	return nil
}

// DrillResult reports what a restore test found in the restored copy.
type DrillResult struct {
	Employees int `json:"employees"`
	Medicines int `json:"medicines"`
	Sales     int `json:"sales"`
}

// drillFile restores a dump into the drill database, upgrades it and checks it.
func drillFile(ctx context.Context, liveURL, drillURL, path string, migrations fs.FS) (*DrillResult, error) {
	if err := CheckDrillTarget(liveURL, drillURL); err != nil {
		return nil, err
	}
	if err := restoreFromFile(ctx, drillURL, path); err != nil {
		return nil, err
	}
	pool, err := pgxpool.New(ctx, drillURL)
	if err != nil {
		return nil, err
	}
	defer pool.Close()
	if err := db.Migrate(ctx, pool, migrations); err != nil {
		return nil, fmt.Errorf("the restored data could not be upgraded: %w", err)
	}
	var r DrillResult
	err = pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM employees), (SELECT count(*) FROM medicines), (SELECT count(*) FROM sales_history)`).
		Scan(&r.Employees, &r.Medicines, &r.Sales)
	if err != nil {
		return nil, fmt.Errorf("verify restored data: %w", err)
	}
	if r.Employees == 0 {
		return nil, fmt.Errorf("the restored copy has no staff accounts; nobody could sign in")
	}
	return &r, nil
}

// Drill downloads a backup, checks its checksum, restores it into the drill
// database and records the outcome against the backup.
func Drill(ctx context.Context, pool *pgxpool.Pool, cfg Config, liveURL, drillURL string, rec Record, migrations fs.FS) (*DrillResult, error) {
	if err := CheckDrillTarget(liveURL, drillURL); err != nil {
		return nil, err
	}
	var result *DrillResult
	path, cleanup, err := fetch(ctx, cfg, rec)
	if err == nil {
		defer cleanup()
		result, err = drillFile(ctx, liveURL, drillURL, path, migrations)
	}
	var failure *string
	if err != nil {
		msg := err.Error()
		failure = &msg
	}
	if _, dbErr := pool.Exec(ctx, `UPDATE backup_history SET restore_tested_at = now(), restore_test_error = $2 WHERE id = $1`,
		rec.ID, failure); dbErr != nil && err == nil {
		err = dbErr
	}
	return result, err
}
