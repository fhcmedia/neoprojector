package schedule

import (
	"context"
	"database/sql"
	"testing"

	"neoprojector/database"

	_ "modernc.org/sqlite"
)

func TestNewServiceKeepsDefaultBackground(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	s := New(db)
	create := func(name string) database.Service {
		t.Helper()
		out, err := s.CreateService(ctx, name)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	first := create("a")
	if first.BackgroundID.Valid {
		t.Fatalf("first service: %v", first.BackgroundID)
	}
	if _, err := db.Exec(`INSERT INTO background(id, name, engine) VALUES (7, 'photo', 'image')`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetServiceBackground(ctx, first.ID, 7); err != nil {
		t.Fatal(err)
	}
	second := create("b")
	if second.BackgroundID.Int64 != 7 {
		t.Fatalf("picture not kept: %v", second.BackgroundID)
	}
	if _, err := db.Exec(`DELETE FROM background WHERE id = 7`); err != nil {
		t.Fatal(err)
	}
	third := create("c")
	if third.BackgroundID.Valid {
		t.Fatalf("deleted background kept: %v", third.BackgroundID)
	}
	if _, err := s.SetServiceBackground(ctx, third.ID, -2); err != nil {
		t.Fatal(err)
	}
	if got := create("d"); got.BackgroundID.Int64 != -2 {
		t.Fatalf("built-in not kept: %v", got.BackgroundID)
	}
}
