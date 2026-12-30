package main

import (
	"context"
	"crypto/subtle"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

var recoveryCodeRE = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)

func invalidRecovery() {
	fail(400, "invalid_recovery", "Ссылка недействительна или истекла. Попросите администратора создать новую.")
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
			operation := tx.Get("identity-operations", s(recovery, "operationId"))
			if operation == nil {
				invalidRecovery()
			}
			return M{"userId": userID, "operation": operation}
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
		return M{"userId": userID, "operation": operation}
	}))
}

var recoveryInstallationRE = regexp.MustCompile(`^[a-z0-9-]{1,64}$`)

func recoveryPeerUnavailable() {
	fail(503, "recovery_peer_unavailable", "Сервер, выпустивший ссылку, временно недоступен. Попробуйте позже.")
}

func (sv *Service) recoverThroughInstallation(ctx context.Context, headers map[string]string, body M) M {
	installation := s(body, "installationId")
	if !own(body, "installationId") {
		installation = sv.ID
	}
	if !recoveryInstallationRE.MatchString(installation) || !validUUID(body["userId"]) ||
		!recoveryCodeRE.MatchString(s(body, "code")) || !tokenRE.MatchString(s(body, "replacementToken")) {
		invalidRecovery()
	}
	source := headers["x-tm-recovery-peer"]
	if source != "" || headers["x-tm-replication-key"] != "" {
		if installation != sv.ID {
			fail(401, "peer_unauthorized", "Недоступно")
		}
		authorizePeer(headers, replicationPeerKey(sv.Config, source))
		return sv.redeemTokenRecovery(ctx, body)
	}
	if installation == sv.ID {
		result := sv.redeemTokenRecovery(ctx, body)
		return pick(result, "userId")
	}
	key := replicationPeerKey(sv.Config, installation)
	peers := list(get(sv.Config, "recoveryPeers"), installation)
	if len(key) < 32 || len(peers) == 0 {
		recoveryPeerUnavailable()
	}
	client := &http.Client{Timeout: 3 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error {
		return errors.New("Recovery relay redirects are disabled")
	}}
	userID := s(body, "userId")
	for _, raw := range peers {
		response := requestRecoveryPeer(ctx, client, str(raw), sv.ID, installation, key, body)
		if response == nil {
			continue
		}
		if !b(response, "ok") {
			detail := get(response, "error")
			switch s(detail, "code") {
			case "invalid_recovery":
				invalidRecovery()
			case "token_taken":
				fail(409, "token_taken", "Сгенерируйте другой токен.")
			}
			continue
		}
		op, err := caught(func() any { return parseIdentity(get(get(response, "data"), "operation")) })
		operation := m(op)
		hash := sha(s(body, "replacementToken"))
		if err != nil || s(operation, "kind") != "token" || s(operation, "userId") != userID || s(operation, "tokenHash") != hash {
			recoveryPeerUnavailable()
		}
		sv.transaction(ctx, false, func(tx Tx) any {
			user := tx.Get("users", userID)
			if user == nil || truth(user["deactivatedAt"]) {
				recoveryPeerUnavailable()
			}
			applyIdentity(tx, operation)
			if s(tx.Get("users", userID), "tokenHash") != hash {
				recoveryPeerUnavailable()
			}
			return nil
		})
		return M{"userId": userID}
	}
	recoveryPeerUnavailable()
	return nil
}

func requestRecoveryPeer(ctx context.Context, client *http.Client, origin, source, target, key string, body M) M {
	endpoint, err := url.Parse(origin)
	if err != nil || endpoint.Scheme != "https" || endpoint.Host == "" || endpoint.User != nil ||
		endpoint.RawQuery != "" || endpoint.Fragment != "" || endpoint.Path != "" {
		return nil
	}
	endpoint.Path = "/api/auth/recovery"
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint.String(), strings.NewReader(encode(body)))
	if err != nil {
		return nil
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("x-tm-recovery-peer", source)
	request.Header.Set("x-tm-replication-key", key)
	response, err := client.Do(request)
	if err != nil {
		return nil
	}
	defer response.Body.Close()
	if response.Header.Get("X-TM-Installation-Id") != target {
		return nil
	}
	raw, err := io.ReadAll(io.LimitReader(response.Body, 8192))
	if err != nil {
		return nil
	}
	data, err := caught(func() any { return decode(string(raw)) })
	if err != nil {
		return nil
	}
	return m(data)
}
