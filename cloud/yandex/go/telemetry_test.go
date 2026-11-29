package main

import "testing"

func TestChannelChecksValidationAndLegacyReceipts(t *testing.T) {
	at := "2026-01-01T00:00:00.000Z"
	item := M{"channel": "vps-direct", "ok": false, "latencyMs": 6000, "status": nil, "error": "timeout", "route": "primary", "at": at}
	checks := M{"at": at, "reason": "periodic", "results": A{item}}
	if !equal(parseChannelChecks(checks), checks) {
		t.Fatal("valid check changed")
	}
	for _, key := range []string{"latencyMs", "status", "error"} {
		bad := merge(item, M{})
		delete(bad, key)
		if _, err := caught(func() any { return parseChannelChecks(merge(checks, M{"results": A{bad}})) }); err == nil {
			t.Fatal("missing field accepted", key)
		}
	}
	event := M{"id": "00000000-0000-4000-8000-000000000001", "receivedAt": at, "installationId": "first"}
	history, changed := mergeChannelChecks(nil, M{"checks": checks}, event)
	if !changed || len(history) != 1 {
		t.Fatal("check not saved")
	}
	state := M{"checkHistory": history}
	again, changed := mergeChannelChecks(state, M{}, event)
	if changed || !equal(again, history) {
		t.Fatal("legacy report lost checks")
	}
	_, changed = mergeChannelChecks(state, M{"checks": checks}, event)
	if changed {
		t.Fatal("duplicate check changed state")
	}
	bad := merge(checks, M{"results": A{merge(item, M{"latencyMs": 10})}})
	if _, err := caught(func() any { _, c := mergeChannelChecks(state, M{"checks": bad}, event); return c }); err == nil {
		t.Fatal("conflicting checks accepted")
	}
}
