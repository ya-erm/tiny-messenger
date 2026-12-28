package main

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestMQTTEnvelope(t *testing.T) {
	key := make([]byte, 32)
	frame := M{"id": "private-content"}
	wire := sealFrame(key, "reply", "private-receipt", frame)
	if bytes.Contains(wire, []byte("private")) || bytes.Equal(wire, sealFrame(key, "reply", "private-receipt", frame)) {
		t.Fatal("payload leaked or nonce reused")
	}
	block, _ := aes.NewCipher(key)
	gcm, _ := cipher.NewGCM(block)
	open := func() ([]byte, error) { return gcm.Open(nil, wire[:12], wire[12:], []byte("tm/v1/vps-1")) }
	body, err := open()
	if err != nil || !equal(get(m(decode(string(body))), "frame"), frame) {
		t.Fatal("invalid frame")
	}
	wire[17] ^= 1
	if _, err := open(); err == nil {
		t.Fatal("accepted tampered payload")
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
