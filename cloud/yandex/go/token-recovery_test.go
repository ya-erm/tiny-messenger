package main

import (
	"context"
	"testing"
	"time"
)

func seedRecovery(ctx context.Context, sv *Service, userID string) M {
	code := sha(uuid())[:43]
	sv.transaction(ctx, false, func(tx Tx) any {
		tx.Put("token-recovery", userID, M{
			"codeHash": sha(code), "generation": sha(s(tx.Get("users", userID), "tokenHash")),
			"operationId": uuid(), "expiresAt": time.Now().Add(time.Hour).UnixMilli(),
		})
		return nil
	})
	return M{"userId": userID, "code": code, "installationId": sv.ID}
}

func TestTokenRecoveryRotationAndReplay(t *testing.T) {
	ctx := context.Background()
	userID := uuid()
	oldToken, newToken := randomToken(), randomToken()
	svc := &Service{Database: newMemoryDB(), ID: "issuer"}
	other := &Service{Database: newMemoryDB(), ID: "another"}
	seed := func(s *Service) {
		s.transaction(ctx, false, func(tx Tx) any {
			for id, token := range map[string]string{userID: oldToken} {
				tx.Put("users", id, M{"id": id, "name": "Test", "tokenHash": sha(token), "createdAt": now(), "updatedAt": now()})
				tx.Put("tokens", sha(token), M{"userId": id})
			}
			tx.Put("states", "prior-conversation", M{"marker": "retained"})
			return nil
		})
	}
	seed(svc)
	seed(other)
	expectStatus := func(status int, run func() any) {
		t.Helper()
		_, err := caught(run)
		if apiError, ok := err.(*HTTPError); !ok || apiError.Status != status {
			t.Fatalf("Expected error status %d, got %v", status, err)
		}
	}
	first := seedRecovery(ctx, svc, userID)
	live := seedRecovery(ctx, svc, userID)
	if s(live, "installationId") != "issuer" || !recoveryCodeRE.MatchString(s(live, "code")) {
		t.Fatal("Missing issuing installation or valid code")
	}
	if s(svc.authenticate(ctx, oldToken), "id") != userID {
		t.Fatal("Issuing a link changed the current token")
	}
	body := M{"userId": userID, "code": live["code"], "replacementToken": newToken}
	expectStatus(400, func() any { return other.redeemTokenRecovery(ctx, body) })
	expectStatus(400, func() any { return svc.redeemTokenRecovery(ctx, merge(body, M{"code": first["code"]})) })
	if s(svc.redeemTokenRecovery(ctx, body), "userId") != userID ||
		s(svc.redeemTokenRecovery(ctx, body), "userId") != userID {
		t.Fatal("Recovery and its exact retry should succeed")
	}
	expectStatus(400, func() any { return svc.redeemTokenRecovery(ctx, merge(body, M{"replacementToken": randomToken()})) })
	expectStatus(401, func() any { return svc.authenticate(ctx, oldToken) })
	if s(svc.authenticate(ctx, newToken), "id") != userID {
		t.Fatal("Recovered token did not authenticate")
	}
	op := m(svc.transaction(ctx, true, func(tx Tx) any {
		events := tx.Feed(replicationFeed, "0", 10)
		if len(events) != 1 || s(tx.Get("states", "prior-conversation"), "marker") != "retained" {
			t.Fatal("Recovery should publish one change and preserve the conversation")
		}
		return get(events[0], "operation")
	}))
	other.transaction(ctx, false, func(tx Tx) any { return applyIdentity(tx, op) })
	if s(other.authenticate(ctx, newToken), "id") != userID {
		t.Fatal("Replicated credential change did not authenticate")
	}

	expired := seedRecovery(ctx, svc, userID)
	svc.transaction(ctx, false, func(tx Tx) any {
		tx.Put("token-recovery", userID, merge(tx.Get("token-recovery", userID), M{"expiresAt": time.Now().Add(-time.Second).UnixMilli()}))
		return nil
	})
	expectStatus(400, func() any {
		return svc.redeemTokenRecovery(ctx, M{"userId": userID, "code": expired["code"], "replacementToken": randomToken()})
	})
}
