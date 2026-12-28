package main

import (
	"context"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

func publishTargetFrames(ctx context.Context, config, target M, frames []M) {
	if direct := get(target, "direct"); direct != nil {
		_, err := caught(func() any {
			pushFrames(ctx, storageHTTP, direct, frames)
			return nil
		})
		if err == nil {
			return
		}
		if s(target, "address") == "" {
			if get(target, "mqtt") != nil && retryMQTT(ctx, target, frames, deliverMQTT) {
				return
			}
			panic(err)
		}
	}
	if s(target, "address") != "" && get(target, "mqtt") != nil && len(frames) == 1 {
		if deliverMQTT(ctx, target, frames[0], 100*time.Millisecond) {
			return
		}
	}
	publishFrames(ctx, config, s(target, "address"), frames)
}

// A failed or partial retry must leave the journal cursor unchanged.
func retryMQTT(ctx context.Context, target M, frames []M, send func(context.Context, M, M, time.Duration) bool) bool {
	bounded, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	for _, frame := range frames {
		if bounded.Err() != nil || !send(bounded, target, frame, 2*time.Second) {
			return false
		}
	}
	return len(frames) > 0
}

func pushFrames(ctx context.Context, client *http.Client, target M, frames []M) {
	endpoint, err := url.Parse(s(target, "url"))
	secret := s(target, "secret")
	if err != nil || endpoint.Scheme != "https" || endpoint.Hostname() == "" || endpoint.User != nil || endpoint.RawQuery != "" || endpoint.Fragment != "" || len(secret) < 32 {
		invalid("direct replication target")
	}
	// Budget a batch as a whole so a failed direct path leaves time for fallback.
	bounded, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	for _, frame := range frames {
		req, err := http.NewRequestWithContext(bounded, http.MethodPost, endpoint.String(), strings.NewReader(encode(frame)))
		if err != nil {
			panicError("Direct replication request failed")
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-TM-Replication-Key", secret)
		response, err := client.Do(req)
		if err != nil {
			panicError("Direct replication unavailable")
		}
		raw, readErr := io.ReadAll(io.LimitReader(response.Body, 4097))
		response.Body.Close()
		if readErr != nil || len(raw) > 4096 || response.StatusCode != http.StatusOK {
			panicError("Direct replication unavailable")
		}
		body := m(decode(string(raw)))
		if !b(body, "ok") || n(get(body, "data")["processed"]) != 1 {
			panicError("Direct replication not acknowledged")
		}
	}
}
