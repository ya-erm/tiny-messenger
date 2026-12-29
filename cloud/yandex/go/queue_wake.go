package main

import (
	"context"
	"encoding/hex"
	"log"
	"net/http"
	"strconv"
	"time"
)

// A wake carries no events, credentials or queue address. The two front
// doors terminate on the same replica through different network paths.
func wakeInbox(ctx context.Context, client *http.Client, secret string, origins []string) bool {
	if len(secret) < 32 {
		return false
	}
	ctx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel()
	token := strconv.FormatInt(time.Now().Unix(), 10) + "." + randomHex(16)
	token += "." + hex.EncodeToString(hmacBytes([]byte(secret), "tm/ymq/v1/vps-1/"+token))
	results := make(chan bool, len(origins))
	for _, origin := range origins {
		go func() {
			ok := false
			defer func() { results <- ok }()
			req, err := http.NewRequestWithContext(ctx, "POST", origin+"/api/internal/replication/wake", nil)
			if err != nil {
				return
			}
			req.Header.Set("X-TM-Wake", token)
			response, err := client.Do(req)
			if err == nil {
				response.Body.Close()
				ok = response.StatusCode == http.StatusNoContent && response.Header.Get("X-TM-Awake") == "1"
			}
		}()
	}
	for range origins {
		select {
		case ok := <-results:
			if ok {
				return true
			}
		case <-ctx.Done():
			return false
		}
	}
	return false
}

func publishInbox(ctx context.Context, config, target M, frames []M) {
	key := s(config, "wakeKey")
	if s(target, "installationId") == "vps-1" && len(key) >= 32 {
		// Start the receive while YMQ is accepting the batch. Only the YMQ
		// response can advance the cursor. Join the wake before invocation exit.
		done := make(chan bool, 1)
		go func() {
			done <- wakeInbox(ctx, storageHTTP, key, []string{"https://ch-1.api.tm.ya-erm.ru", "https://ch-3.api.tm.ya-erm.ru"})
		}()
		defer func() {
			if !<-done && !deliverMQTT(ctx, target, M{"kind": "wake"}, time.Second) {
				log.Print("replication inbox wake unconfirmed")
			}
		}()
	}
	publishFrames(ctx, config, s(target, "address"), frames)
}
