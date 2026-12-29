package main

import (
	"context"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestInboxSignal(t *testing.T) {
	secret := strings.Repeat("x", 64)
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/internal/replication/wake" || r.Method != "POST" || r.ContentLength != 0 {
			http.Error(w, "wrong route", 404)
			return
		}
		parts := strings.Split(r.Header.Get("X-TM-Wake"), ".")
		if len(parts) != 3 || len(parts[1]) != 32 || parts[2] != hex.EncodeToString(hmacBytes([]byte(secret), "tm/ymq/v1/vps-1/"+strings.Join(parts[:2], "."))) {
			http.Error(w, "invalid", 401)
			return
		}
		w.Header().Set("X-TM-Awake", "1")
		w.WriteHeader(204)
	}))
	defer srv.Close()
	ctx := context.Background()
	if !wakeInbox(ctx, srv.Client(), secret, []string{srv.URL + "/down", srv.URL}) {
		t.Fatal("failed route blocked working route")
	}
	if wakeInbox(ctx, srv.Client(), strings.Repeat("z", 64), []string{srv.URL}) {
		t.Fatal("invalid signal acknowledged")
	}
}
