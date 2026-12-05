package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCloudJournalKeepsSeparateRecipientCursors(t *testing.T) {
	ctx := context.Background()
	sv := &Service{Database: newMemoryDB(), ID: "test-cloud"}
	sv.transaction(ctx, false, func(tx Tx) any {
		appendReplication(tx, "event:1", M{"type": "test"})
		appendReplication(tx, "event:2", M{"type": "test"})
		appendReplication(tx, "event:3", M{"type": "test"})
		tx.Put("meta", "bus:published", M{"sequence": "2"})
		return nil
	})
	config := M{}
	established := M{"installationId": "vps-1", "address": "old-queue"}
	added := M{"installationId": "vps-2", "address": "new-queue", "bootstrapCursor": "1"}
	delivered := map[string][]string{}
	publish := func(_ context.Context, _ M, target M, frames []M) {
		address := s(target, "address")
		for _, frame := range frames {
			for _, event := range list(frame, "events") {
				delivered[address] = append(delivered[address], s(m(event), "sequence"))
			}
		}
	}
	if _, err := caught(func() any {
		sv.flushJournalToTarget(ctx, config, added, false, func(context.Context, M, M, []M) { panicError("Unavailable") })
		return nil
	}); err == nil {
		t.Fatal("expected second recipient to be unavailable")
	}
	sv.flushJournalToTarget(ctx, config, established, false, publish)
	sv.flushJournalToTarget(ctx, config, added, false, publish)
	sv.flushJournalToTarget(ctx, config, established, false, publish)
	sv.flushJournalToTarget(ctx, config, added, false, publish)
	if !equal(toA(delivered["old-queue"]), A{"3"}) || !equal(toA(delivered["new-queue"]), A{"2", "3"}) {
		t.Fatalf("unexpected recipient delivery: %v", delivered)
	}
}

func TestDirectDeliveryRequiresACommittedAcknowledgement(t *testing.T) {
	secret := strings.Repeat("a", 32)
	received := make(chan string, 2)
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		received <- r.Header.Get("X-TM-Replication-Key")
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/not-acknowledged" {
			w.Write([]byte(`{"ok":true,"data":{"processed":0}}`))
		} else {
			w.Write([]byte(`{"ok":true,"data":{"processed":1}}`))
		}
	}))
	defer server.Close()
	frames := []M{{"id": "probe"}}
	pushFrames(context.Background(), server.Client(), M{"url": server.URL, "secret": secret}, frames)
	if <-received != secret {
		t.Fatal("dedicated credential missing")
	}
	if _, err := caught(func() any {
		pushFrames(context.Background(), server.Client(), M{"url": server.URL + "/not-acknowledged", "secret": secret}, frames)
		return nil
	}); err == nil {
		t.Fatal("uncommitted frame accepted")
	}
}
