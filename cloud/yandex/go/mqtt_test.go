package main

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

// Optional live test. Credentials are supplied only via stdin.
func TestLiveMQTTBackup(t *testing.T) {
	if os.Getenv("TM_TEST_MQTT_BACKUP") != "1" {
		t.Skip("requires a running receiver")
	}
	raw, err := io.ReadAll(os.Stdin)
	if err != nil || len(raw) == 0 {
		t.Fatal("cannot read MQTT configuration")
	}
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer srv.Close()
	prev := storageHTTP
	storageHTTP = srv.Client()
	defer func() { storageHTTP = prev }()
	target := M{"installationId": "vps-2", "direct": M{"url": srv.URL, "secret": strings.Repeat("x", 32)}, "mqtt": decode(string(raw))}
	publishTargetFrames(context.Background(), M{}, target, []M{{"kind": "probe"}})
}

func TestVPS2DirectFirstAndFailedBackup(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/ok" {
			io.WriteString(w, `{"ok":true,"data":{"processed":1}}`)
			return
		}
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer srv.Close()
	prev := storageHTTP
	storageHTTP = srv.Client()
	defer func() { storageHTTP = prev }()
	direct := M{"url": srv.URL + "/ok", "secret": strings.Repeat("x", 32)}
	target := M{"installationId": "vps-2", "direct": direct, "mqtt": M{"key": "invalid"}}
	frames := []M{{"id": "test"}}
	publishTargetFrames(context.Background(), M{}, target, frames)
	direct["url"] = srv.URL + "/unavailable"
	if _, err := caught(func() any {
		publishTargetFrames(context.Background(), M{}, target, frames)
		return nil
	}); err == nil {
		t.Fatal("delivery reported success with both routes unavailable")
	}
}

func TestMQTTEnvelope(t *testing.T) {
	key := make([]byte, 32)
	frame := M{"id": "private-content"}
	wire := sealFrame(key, "tm/v1/vps-1", "reply", "private-receipt", frame)
	if bytes.Contains(wire, []byte("private")) || bytes.Equal(wire, sealFrame(key, "tm/v1/vps-1", "reply", "private-receipt", frame)) {
		t.Fatal("payload leaked or nonce reused")
	}
	block, _ := aes.NewCipher(key)
	gcm, _ := cipher.NewGCM(block)
	open := func() ([]byte, error) { return gcm.Open(nil, wire[:12], wire[12:], []byte("tm/v1/vps-1")) }
	body, err := open()
	if err != nil || !equal(get(m(decode(string(body))), "frame"), frame) {
		t.Fatal("invalid frame")
	}
	if _, err := gcm.Open(nil, wire[:12], wire[12:], []byte("tm/v1/vps-2")); err == nil {
		t.Fatal("accepted a different destination")
	}
	wire[17] ^= 1
	if _, err := open(); err == nil {
		t.Fatal("accepted tampered payload")
	}
}

func TestMQTTBatchRequiresEveryReceipt(t *testing.T) {
	count := 0
	ok := retryMQTT(context.Background(), M{}, []M{{}, {}, {}}, func(ctx context.Context, target, frame M, budget time.Duration) bool {
		count++
		return count != 2
	})
	if ok || count != 2 {
		t.Fatal("partial delivery must remain retryable")
	}
}

func TestMQTTUnavailablePreservesQueuePayload(t *testing.T) {
	sent := make(chan string, 1)
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sent <- r.FormValue("SendMessageBatchRequestEntry.1.MessageBody")
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()
	prev := storageHTTP
	storageHTTP = srv.Client()
	defer func() { storageHTTP = prev }()
	frame := M{"id": "original-id", "kind": "events"}
	publishTargetFrames(context.Background(), M{"provider": "ymq", "endpoint": srv.URL},
		M{"installationId": "vps-1", "mqtt": M{"key": "invalid"}, "address": "test-queue"}, []M{frame})
	select {
	case body := <-sent:
		if !equal(decode(body), frame) {
			t.Fatal("fallback changed frame")
		}
	default:
		t.Fatal("missing fallback")
	}
}
