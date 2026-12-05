package main

import "sort"

func parseChannelChecks(input M) M {
	if input == nil || !validUTC(input["at"]) || !contains([]string{"startup", "periodic", "resume", "settings", "manual", "failover"}, s(input, "reason")) || !isArray(input["results"]) || len(list(input, "results")) < 1 || len(list(input, "results")) > 5 {
		invalid("channel checks")
	}
	seen := map[string]bool{}
	results := A{}
	for _, v := range list(input, "results") {
		item := m(v)
		_, boolean := item["ok"].(bool)
		_, errString := item["error"].(string)
		validError := item["error"] == nil || errString && contains([]string{"network", "timeout", "http", "invalid-response"}, s(item, "error"))
		if item == nil || !own(item, "latencyMs") || !own(item, "status") || !own(item, "error") || !contains([]string{"default", "vps-1", "yandex-1", "vps-direct", "vps-2"}, s(item, "channel")) || seen[s(item, "channel")] || !boolean || !validUTC(item["at"]) || item["latencyMs"] != nil && (!safeInteger(item["latencyMs"]) || n(item["latencyMs"]) < 0 || n(item["latencyMs"]) > 120000) || item["status"] != nil && (!safeInteger(item["status"]) || n(item["status"]) < 100 || n(item["status"]) > 599) || !validError || !contains([]string{"primary", "gateway"}, s(item, "route")) || b(item, "ok") && (item["error"] != nil || item["latencyMs"] == nil) {
			invalid("channel check")
		}
		seen[s(item, "channel")] = true
		results = append(results, pick(item, "channel", "ok", "latencyMs", "status", "error", "route", "at"))
	}
	return M{"at": input["at"], "reason": input["reason"], "results": results}
}
func observationEnvelope(input M) M {
	event := parseObservation(input)
	if own(input, "checks") {
		event["checks"] = parseChannelChecks(get(input, "checks"))
	}
	return event
}
func mergeChannelChecks(previous, input, event M) (A, bool) {
	var history A
	if own(previous, "checkHistory") {
		history = append(A{}, list(previous, "checkHistory")...)
	}
	if !own(input, "checks") {
		return history, false
	}
	checks := parseChannelChecks(get(input, "checks"))
	index := -1
	var old M
	for i, v := range history {
		entry := m(v)
		if s(get(entry, "observation"), "id") == s(event, "id") {
			index = i
			old = entry
			break
		}
	}
	if old != nil && !equal(old["checks"], checks) {
		panicError("Channel checks ID conflict")
	}
	if old != nil {
		observation := get(old, "observation")
		if s(observation, "receivedAt")+"|"+s(observation, "installationId") <= s(event, "receivedAt")+"|"+s(event, "installationId") {
			return history, false
		}
	}
	value := M{"observation": event, "checks": checks}
	if index >= 0 {
		history[index] = value
	} else {
		history = append(history, value)
	}
	sort.SliceStable(history, func(i, j int) bool {
		a, b := m(history[i]), m(history[j])
		return s(get(a, "checks"), "at")+"|"+s(get(a, "observation"), "id") < s(get(b, "checks"), "at")+"|"+s(get(b, "observation"), "id")
	})
	if len(history) > 64 {
		history = history[len(history)-64:]
	}
	return history, true
}
