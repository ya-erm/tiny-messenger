package main

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"regexp"
	"time"
)

const recoveryTTL = 30 * time.Minute

var recoveryCodeRE = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)

func invalidRecovery() {
	fail(400, "invalid_recovery", "Ссылка недействительна или истекла. Попросите администратора создать новую.")
}

func (sv *Service) issueTokenRecovery(ctx context.Context, token string, body M) M {
	return m(sv.transaction(ctx, false, func(tx Tx) any {
		admin := sv.authenticateTx(tx, token)
		if !adminAllowed(s(admin, "id"), s(sv.Config, "adminIDs")) {
			fail(403, "admin_required", "Доступ только для администратора")
		}
		userID := s(body, "userId")
		if !validUUID(userID) {
			fail(422, "invalid_user", "Некорректный UUID")
		}
		user := tx.Get("users", userID)
		if user == nil || truth(user["deactivatedAt"]) {
			fail(404, "user_not_found", "Действующая учётная запись не найдена")
		}
		var entropy [32]byte
		if _, err := rand.Read(entropy[:]); err != nil {
			panic(err)
		}
		code := base64.RawURLEncoding.EncodeToString(entropy[:])
		expires := time.Now().Add(recoveryTTL).UnixMilli()
		tx.Put("token-recovery", userID, M{
			"codeHash": sha(code), "generation": sha(s(user, "tokenHash")), "operationId": uuid(), "expiresAt": expires,
		})
		return M{"userId": userID, "code": code, "expiresAt": expires, "installationId": sv.ID}
	}))
}

func (sv *Service) redeemTokenRecovery(ctx context.Context, body M) M {
	userID, code, replacement := s(body, "userId"), s(body, "code"), s(body, "replacementToken")
	if !validUUID(userID) || !recoveryCodeRE.MatchString(code) || !tokenRE.MatchString(replacement) {
		invalidRecovery()
	}
	hash := sha(replacement)
	return m(sv.transaction(ctx, false, func(tx Tx) any {
		recovery := tx.Get("token-recovery", userID)
		if recovery == nil || n(recovery["expiresAt"]) <= float64(time.Now().UnixMilli()) ||
			subtle.ConstantTimeCompare([]byte(s(recovery, "codeHash")), []byte(sha(code))) != 1 {
			invalidRecovery()
		}
		user := tx.Get("users", userID)
		if user == nil || truth(user["deactivatedAt"]) {
			invalidRecovery()
		}
		if used := s(recovery, "redeemedHash"); used != "" {
			if used != hash || s(user, "tokenHash") != hash {
				invalidRecovery()
			}
			return M{"userId": userID}
		}
		if s(recovery, "generation") != sha(s(user, "tokenHash")) {
			invalidRecovery()
		}
		if tx.Get("tokens", hash) != nil {
			fail(409, "token_taken", "Сгенерируйте другой токен.")
		}
		previous := get(tx.Get("identity-state", userID), "token")
		if previous == nil {
			previous = M{"at": user["createdAt"]}
		}
		operation := M{
			"version": 1, "id": recovery["operationId"], "userId": userID, "kind": "token",
			"at": nextIdentityTime(previous), "tokenHash": hash, "previousTokenHash": user["tokenHash"],
		}
		if !applyIdentity(tx, operation) || s(tx.Get("users", userID), "tokenHash") != hash {
			invalidRecovery()
		}
		tx.Put("token-recovery", userID, merge(recovery, M{"redeemedHash": hash}))
		appendReplication(tx, "identity:"+s(operation, "id"), M{"type": "identity", "operation": operation})
		return M{"userId": userID}
	}))
}
