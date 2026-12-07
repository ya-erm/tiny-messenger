package main

import (
	"context"
	"testing"
)

func TestDeactivatedAccountKeepsHistoryAndCannotLogin(t *testing.T) {
	db := newMemoryDB()
	sv := &Service{Database: db, ID: "test-cloud"}
	ctx := context.Background()
	userID := uuid()
	token := randomToken()
	sv.transaction(ctx, false, func(tx Tx) any {
		at := now()
		tx.Put("users", userID, M{"id": userID, "name": "Проверка", "tokenHash": sha(token), "createdAt": at, "updatedAt": at})
		tx.Put("tokens", sha(token), M{"userId": userID})
		tx.Put("states", "prior-conversation", M{"marker": "retained"})
		op := M{"version": 1, "id": uuid(), "userId": userID, "at": at, "kind": "deactivate"}
		if !applyIdentity(tx, op) || applyIdentity(tx, op) {
			t.Fatal("Deactivation is not idempotent")
		}
		if s(tx.Get("users", userID), "deactivatedAt") != at || s(tx.Get("states", "prior-conversation"), "marker") != "retained" {
			t.Fatal("Deactivation did not preserve the account and its history")
		}
		if events := tx.Feed(replicationFeed, "0", 10); len(events) != 1 || s(get(events[0], "operation"), "kind") != "deactivate" {
			t.Fatal("Deactivation must be published once")
		}
		return nil
	})
	_, err := caught(func() any { return sv.authenticate(ctx, token) })
	if e, ok := err.(*HTTPError); !ok || e.Status != 401 {
		t.Fatal("Deactivated account could authenticate")
	}
}
