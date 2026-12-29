package main

import (
	"context"
	"encoding/hex"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type inboxRoundTrip func(*http.Request) (*http.Response, error)

func (fn inboxRoundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return fn(r) }

func TestPrewakeOverlapsWriteAndDoesNotReplaceQueueCommit(t *testing.T) {
	previous := storageHTTP
	defer func() { storageHTTP = previous }()
	asked := make(chan struct{}, 4)
	published := make(chan struct{}, 1)
	storageHTTP = &http.Client{Transport: inboxRoundTrip(func(r *http.Request) (*http.Response, error) {
		reply := &http.Response{Header: make(http.Header), Body: io.NopCloser(strings.NewReader(""))}
		if r.URL.Path == "/api/internal/replication/wake" {
			asked <- struct{}{}
			reply.StatusCode = 204
			reply.Header.Set("X-TM-Awake", "1")
		} else {
			published <- struct{}{}
			reply.StatusCode = 503
		}
		return reply, nil
	})}
	cfg := M{"wakeKey": strings.Repeat("x", 64), "provider": "ymq", "credentials": M{}}
	ctx, finish := prepareInbox(context.Background(), cfg)
	defer finish()
	select {
	case <-asked:
	case <-time.After(time.Second):
		t.Fatal("wake did not start before publish")
	}
	_, err := caught(func() any {
		publishInbox(ctx, cfg, M{"installationId": "vps-1", "address": "queue"}, []M{{"kind": "pong"}})
		return nil
	})
	if err == nil || len(published) != 1 {
		t.Fatal("wake masked a failed durable write")
	}
}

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
