package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRecoveryPeerCanCompleteExistingLink(t *testing.T) {
	ctx := context.Background()
	adminID, userID := uuid(), uuid()
	adminToken, oldToken, newToken := randomToken(), randomToken(), randomToken()
	key := strings.Repeat("p", 32)
	sv := &Service{Database: newMemoryDB(), ID: "issuer", Config: M{"adminIDs": adminID, "peerKeys": M{"near": key}}}
	sv.transaction(ctx, false, func(tx Tx) any {
		for id, token := range map[string]string{adminID: adminToken, userID: oldToken} {
			tx.Put("users", id, M{"id": id, "name": "Test", "tokenHash": sha(token), "createdAt": now(), "updatedAt": now()})
			tx.Put("tokens", sha(token), M{"userId": id})
		}
		return nil
	})
	receipt := sv.issueTokenRecovery(ctx, adminToken, M{"userId": userID})
	requestBody := M{"userId": userID, "code": receipt["code"], "replacementToken": newToken, "installationId": "issuer"}
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var parsed M
		if err := json.NewDecoder(r.Body).Decode(&parsed); err != nil {
			t.Error(err)
			return
		}
		headers := map[string]string{"x-tm-recovery-peer": r.Header.Get("x-tm-recovery-peer"), "x-tm-replication-key": r.Header.Get("x-tm-replication-key")}
		result, err := caught(func() any { return sv.recoverThroughInstallation(r.Context(), headers, parsed) })
		w.Header().Set("X-TM-Installation-Id", "issuer")
		if e, ok := err.(*HTTPError); ok {
			w.WriteHeader(e.Status)
			_ = json.NewEncoder(w).Encode(M{"ok": false, "error": M{"code": e.Code}})
			return
		}
		if err != nil {
			t.Error(err)
			return
		}
		_ = json.NewEncoder(w).Encode(M{"ok": true, "data": result})
	}))
	defer server.Close()
	bad := requestRecoveryPeer(ctx, server.Client(), server.URL, "near", "issuer", key+"bad", requestBody)
	if s(get(bad, "error"), "code") != "peer_unauthorized" {
		t.Fatal("Untrusted forwarder was accepted")
	}
	internal := requestRecoveryPeer(ctx, server.Client(), server.URL, "near", "issuer", key, requestBody)
	if op := get(get(internal, "data"), "operation"); s(op, "tokenHash") != sha(newToken) || s(op, "userId") != userID {
		t.Fatal("The trusted peer did not receive the credential update")
	}
	public := sv.recoverThroughInstallation(ctx, nil, requestBody)
	if own(public, "operation") || s(public, "userId") != userID {
		t.Fatal("The public response must omit the credential change")
	}
}
