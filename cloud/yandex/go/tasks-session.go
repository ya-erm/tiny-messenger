package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"regexp"
	"strings"
)

var tasksIdentityRE = regexp.MustCompile(`(?i)^(?:user-)?[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$`)
var tasksProofPartRE = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)

func tasksSessionClaims(token, key string, now int64) M {
	invalidSession := func() {
		fail(401, "invalid_token", "Подтверждение недействительно или истекло")
	}
	proof := strings.TrimPrefix(token, "tms_")
	if len(key) < 32 || proof == token || len(proof) > 4096 {
		invalidSession()
	}
	payload, signature, ok := strings.Cut(proof, ".")
	if !ok || !tasksProofPartRE.MatchString(payload) || !tasksProofPartRE.MatchString(signature) {
		invalidSession()
	}
	mac := hmac.New(sha256.New, []byte(key))
	mac.Write([]byte("tasks-tm:v1:session:" + payload))
	provided, err := base64.RawURLEncoding.DecodeString(signature)
	if err != nil || !hmac.Equal(provided, mac.Sum(nil)) {
		invalidSession()
	}
	data, err := base64.RawURLEncoding.DecodeString(payload)
	if err != nil {
		invalidSession()
	}
	decoded, err := caught(func() any { return decode(string(data)) })
	if err != nil {
		invalidSession()
	}
	claims := m(decoded)
	iat, exp := n(claims["iat"]), n(claims["exp"])
	nonce := s(claims, "nonce")
	if !safeInteger(claims["v"]) || n(claims["v"]) != 1 || s(claims, "kind") != "session" ||
		!safeInteger(claims["iat"]) || !safeInteger(claims["exp"]) || iat > float64(now+5) ||
		exp <= float64(now) || exp <= iat || exp-iat > 30*86400 ||
		len(nonce) != 32 || !tasksProofPartRE.MatchString(nonce) ||
		!tasksIdentityRE.MatchString(s(claims, "sub")) || !tasksIdentityRE.MatchString(s(claims, "tmUserId")) ||
		!hashRE.MatchString(s(claims, "version")) {
		invalidSession()
	}
	return claims
}
