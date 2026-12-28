package main

import (
	"context"
	"strings"
	"testing"
)

func TestContactAliasBelongsToOwner(t *testing.T) {
	ctx := context.Background()
	sv := &Service{Database: newMemoryDB(), ID: "yandex-1", Config: M{}}
	alice, bob := uuid(), uuid()
	sv.transaction(ctx, false, func(tx Tx) any {
		tx.Put("users", alice, M{"id": alice, "name": "Alice"})
		tx.Put("users", bob, M{"id": bob, "name": "Bob"})
		return true
	})
	save := func(alias M) M {
		return get(sv.contact(ctx, M{"id": alice}, merge(M{"userId": bob}, alias), false), "contact")
	}
	first := save(M{"alias": "  Мой   друг "})
	if s(first, "alias") != "Мой друг" || s(get(first, "user"), "name") != "Bob" || s(save(M{}), "alias") != "Мой друг" {
		t.Fatal("alias must be separate from the public name and survive a legacy save")
	}
	if s(save(M{"alias": ""}), "alias") != "" {
		t.Fatal("alias was not cleared")
	}
	op := M{"ownerId": alice, "userId": bob, "alias": "Боб", "id": uuid(), "at": "2099-01-01T00:00:00.000Z", "createdAt": first["createdAt"], "deleted": false}
	if !sv.relayContact(ctx, op) || sv.relayContact(ctx, op) {
		t.Fatal("relay must apply the change exactly once")
	}
	sv.transaction(ctx, true, func(tx Tx) any {
		items := list(tx.Get("user-state", alice), "contacts")
		if len(items) != 1 || s(m(items[0]), "alias") != "Боб" || len(list(tx.Get("user-state", bob), "contacts")) != 0 {
			t.Fatal("incorrect owner or alias after relay")
		}
		return true
	})
}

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
