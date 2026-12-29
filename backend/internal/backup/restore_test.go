package backup

import (
	"context"
	"io/fs"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"testing/fstest"

	"github.com/jackc/pgx/v5/pgxpool"

	"kinetirx/backend/internal/db"
)

func migrations(t *testing.T, max string) fstest.MapFS {
	all, out := os.DirFS("../../migrations"), fstest.MapFS{}
	names, err := fs.Glob(all, "*.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, n := range names {
		if max == "" || n[:4] <= max {
			data, _ := fs.ReadFile(all, n)
			out[n] = &fstest.MapFile{Data: data}
		}
	}
	return out
}

// Requires a throwaway server (TEST_DATABASE_URL) and pg_dump, pg_restore and
// psql of the same or newer major version on PATH.
func TestOlderBackupRestoresAndDrills(t *testing.T) {
	base := os.Getenv("TEST_DATABASE_URL")
	_, toolErr := exec.LookPath("pg_dump")
	if base == "" || toolErr != nil {
		if os.Getenv("CI") != "" {
			t.Fatal("CI needs TEST_DATABASE_URL and the Postgres client tools")
		}
		t.Skip("TEST_DATABASE_URL or pg_dump not available")
	}
	ctx := context.Background()
	root, err := pgxpool.New(ctx, base)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	database := func(name string) (string, *pgxpool.Pool) {
		root.Exec(ctx, "DROP DATABASE IF EXISTS "+name+" WITH (FORCE)")
		if _, err := root.Exec(ctx, "CREATE DATABASE "+name); err != nil {
			t.Fatal(err)
		}
		u, _ := url.Parse(base)
		u.Path = "/" + name
		pool, err := pgxpool.New(ctx, u.String())
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			pool.Close()
			root.Exec(ctx, "DROP DATABASE IF EXISTS "+name+" WITH (FORCE)")
		})
		return u.String(), pool
	}
	exec_ := func(p *pgxpool.Pool, q string) {
		if _, err := p.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}

	// A backup taken on the previous release's schema.
	oldURL, old := database("kx_restore_old")
	if err := db.Migrate(ctx, old, migrations(t, "0011")); err != nil {
		t.Fatal(err)
	}
	exec_(old, `INSERT INTO employees (id, name, password_hash) VALUES ('e1','Synthetic','x')`)
	exec_(old, `INSERT INTO medicines (id, name, stock, tabs_per_strip) VALUES ('m1','From backup',2,10)`)
	dump := filepath.Join(t.TempDir(), "old.dump")
	if err := dumpToFile(ctx, oldURL, dump); err != nil {
		t.Fatal(err)
	}

	// The live database has since been upgraded and has newer data.
	liveURL, live := database("kx_restore_live")
	if err := db.Migrate(ctx, live, migrations(t, "")); err != nil {
		t.Fatal(err)
	}
	exec_(live, `INSERT INTO medicines (id, name) VALUES ('new','Newer item')`)

	drillURL, _ := database("kx_restore_drill")
	result, err := drillFile(ctx, liveURL, drillURL, dump, migrations(t, ""))
	if err != nil || result.Medicines != 1 {
		t.Fatalf("drill: %v %v", result, err)
	}
	count := func() (n int) {
		if err := live.QueryRow(ctx, `SELECT count(*) FROM medicines WHERE id = 'new'`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if count() != 1 {
		t.Fatal("the drill touched the live database")
	}
	if _, err := drillFile(ctx, liveURL, liveURL, dump, migrations(t, "")); err == nil {
		t.Fatal("drill accepted the live database as its target")
	}

	corrupt := filepath.Join(t.TempDir(), "corrupt.dump")
	os.WriteFile(corrupt, []byte("not a dump"), 0o600)
	if err := restoreFromFile(ctx, liveURL, corrupt); err == nil || count() != 1 {
		t.Fatalf("corrupt restore: %v", err)
	}
	if err := restoreFromFile(ctx, liveURL, dump); err != nil {
		t.Fatal(err)
	}
	live.Reset()
	if err := db.Migrate(ctx, live, migrations(t, "")); err != nil {
		t.Fatalf("upgrade after restore: %v", err)
	}
	var name string
	var units int
	if err := live.QueryRow(ctx, `SELECT name, stock_units FROM medicines`).Scan(&name, &units); err != nil {
		t.Fatal(err)
	}
	if name != "From backup" || units != 20 || count() != 0 {
		t.Fatalf("restored %q %d", name, units)
	}
}
