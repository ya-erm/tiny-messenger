package main

import (
	"context"
	"strings"
	"testing"
)

func TestThirdInstallationCanRecoverFromTheCloudJournal(t *testing.T) {
	ctx := context.Background()
	vm2Key := strings.Repeat("b", 32)
	mainKey := strings.Repeat("a", 32)
	config := M{"peerID": "vps-1", "secondaryKey": vm2Key, "replicationSecret": mainKey}
	sv := &Service{Database: newMemoryDB(), ID: "yandex-1", Config: config}
	at := "2026-01-01T12:00:00.000Z"
	alice := "00000000-0000-4000-8000-000000000001"
	bob := "00000000-0000-4000-8000-000000000002"
	device := "00000000-0000-4000-8000-000000000003"
	users := A{M{"id": alice, "name": "Alice", "createdAt": at, "updatedAt": at, "tokenHash": sha("synthetic-1")}, M{"id": bob, "name": "Bob", "createdAt": at, "updatedAt": at, "tokenHash": sha("synthetic-2")}}
	base := M{"protocolVersion": 1, "rowProtocolVersion": 1, "userProtocolVersion": 4, "relayProtocolVersion": 1, "targetId": "yandex-1", "after": "0", "operations": A{}}
	op := M{"type": "message.create", "protocolVersion": 1, "operationId": "00000000-0000-4000-8000-000000000004", "actorId": alice, "deviceId": device, "occurredAt": at, "message": M{"id": "00000000-0000-4000-8000-000000000005", "fromUserId": alice, "toUserId": bob, "kind": "text", "text": "synthetic", "sentAt": at}}
	request := merge(base, M{"sourceId": "vps-2", "directory": M{"users": users, "contacts": A{}, "receipts": A{}}, "operations": A{op}})
	invoke := func(body M, key string) Response {
		event := M{"httpMethod": "POST", "url": "/api/internal/replication/exchange", "headers": M{"x-tm-replication-key": key}, "body": encode(body)}
		return handleHTTP(ctx, event, config, sv.ID, func() *Service { return sv })
	}
	if response := invoke(request, mainKey); response.StatusCode != 401 {
		t.Fatalf("main key authenticated a second peer: %d", response.StatusCode)
	}
	if response := invoke(request, vm2Key); response.StatusCode != 200 {
		t.Fatalf("secondary exchange failed: %d %s", response.StatusCode, response.Body)
	}
	if response := invoke(request, vm2Key); response.StatusCode != 200 {
		t.Fatalf("retry failed: %d %s", response.StatusCode, response.Body)
	}
	old := invoke(merge(base, M{"sourceId": "vps-1"}), mainKey)
	events := list(get(m(decode(old.Body)), "data"), "events")
	if old.StatusCode != 200 || len(events) != 3 || s(m(events[2]), "type") != "mutation" {
		t.Fatalf("first peer did not catch up exactly once: %s", old.Body)
	}
	if response := invoke(merge(base, M{"sourceId": "vps-1"}), vm2Key); response.StatusCode != 401 {
		t.Fatalf("second key authenticated the main peer: %d", response.StatusCode)
	}
}
