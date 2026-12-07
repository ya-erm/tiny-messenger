package main

import (
	"context"
	"testing"
	"time"
)

func TestTasksSessionAuthentication(t *testing.T) {
	// Created by signProof in src/lib/messenger-protocol.mjs at a fixed instant.
	const key = "test-only-tasks-session-signing-key"
	const account = "12345678-4321-4321-8123-123456789abc"
	const tokenHash = "d6055be99cbfcf956339d2bde47beb6533d6dde97f48bf31b15a0dcf325816e2"
	const proof = "tms_eyJzdWIiOiJ1c2VyLTEyMzQ1Njc4LTQzMjEtNDMyMS04MTIzLTEyMzQ1Njc4OWFiYyIsInRtVXNlcklkIjoiMTIzNDU2NzgtNDMyMS00MzIxLTgxMjMtMTIzNDU2Nzg5YWJjIiwidmVyc2lvbiI6ImU1OTBlYjExMjEzZWU5NjQ4N2NkMDE2NjM5OTliNDM1YTY5MzM2Mjg1ZmM3NzQ5NWMzMmY1YWExM2Y2ZjkzNDQiLCJ2IjoxLCJraW5kIjoic2Vzc2lvbiIsImlhdCI6MTcwMDAwMDAwMCwiZXhwIjoxNzAyNTkyMDAwLCJub25jZSI6IkZiYThMTEg5X3BMVU1ic2tuaVBDZlBWWVRteWNjSEltIn0.pNrdeO-h2kAcNMpVYex9U8EtpY1nXj767u6bHmE-LDo"
	const issuedAt = int64(1700000000)
	claims := tasksSessionClaims(proof, key, issuedAt)
	if s(claims, "tmUserId") != account || s(claims, "version") != sha(tokenHash) {
		t.Fatal("Tasks session claims do not match the JavaScript signer")
	}
	for name, input := range map[string]struct {
		token string
		key   string
		at    int64
	}{
		"wrong signing key": {proof, key + "-changed", issuedAt},
		"no signing key":    {proof, "", issuedAt},
		"malformed":         {proof + ".extra", key, issuedAt},
		"future":            {proof, key, issuedAt - 6},
		"expired":           {proof, key, issuedAt + 30*86400},
	} {
		t.Run(name, func(t *testing.T) {
			_, err := caught(func() any { return tasksSessionClaims(input.token, input.key, input.at) })
			if e, ok := err.(*HTTPError); !ok || e.Status != 401 {
				t.Fatal("Invalid session was accepted")
			}
		})
	}
	db := newMemoryDB()
	sv := &Service{Database: db, Config: M{"tasksSessionKey": key}}
	ctx := context.Background()
	at := time.Now().Unix()
	valid := "tms_" + sign("tasks-tm:v1:session:", M{
		"v": 1, "kind": "session", "sub": "user-" + account, "tmUserId": account, "version": sha(tokenHash),
		"iat": at, "exp": at + 60, "nonce": "abcdefghijklmnopqrstuv0123456789",
	}, key)[len("tasks-tm:v1:session:"):]
	user := M{"id": account, "tokenHash": tokenHash}
	sv.transaction(ctx, false, func(tx Tx) any { tx.Put("users", account, user); return nil })
	if actual := sv.authenticate(ctx, valid); s(actual, "id") != account {
		t.Fatal("Tasks session did not authenticate using the user projection")
	}
	for _, change := range []M{{"tokenHash": sha("new token")}, {"deactivatedAt": now()}} {
		sv.transaction(ctx, false, func(tx Tx) any { tx.Put("users", account, merge(user, change)); return nil })
		_, err := caught(func() any { return sv.authenticate(ctx, valid) })
		if e, ok := err.(*HTTPError); !ok || e.Status != 401 {
			t.Fatal("Revoked Tasks session was accepted")
		}
	}
}
