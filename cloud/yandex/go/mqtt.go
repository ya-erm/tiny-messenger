package main

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/tls"
	"encoding/hex"
	"log"
	"strings"
	"sync"
	"time"

	mqtt "github.com/eclipse/paho.mqtt.golang"
)

// Reuse only a subscribed connection. One process can serve multiple requests.
// A broker PUBACK alone never advances the replication cursor.
type mqttLink struct {
	client  mqtt.Client
	reply   string
	ready   chan struct{}
	waiting sync.Map
}

var links = struct {
	sync.Mutex
	current *mqttLink
	config  string
}{}

func randomHex(size int) string {
	buf := make([]byte, size)
	if _, err := rand.Read(buf); err != nil {
		panic(err)
	}
	return hex.EncodeToString(buf)
}

func acquireLink(cfg M) *mqttLink {
	links.Lock()
	defer links.Unlock()
	key := encode(pick(cfg, "host", "username", "password"))
	if l := links.current; l != nil && links.config == key {
		select {
		case <-l.ready:
			if l.client.IsConnectionOpen() {
				return l
			}
		default:
			return l
		}
	}
	if old := links.current; old != nil {
		go old.client.Disconnect(0)
	}
	id := "tm-" + randomHex(10)
	l := &mqttLink{reply: "tm/v1/ack/" + id, ready: make(chan struct{})}
	o := mqtt.NewClientOptions().AddBroker("ssl://" + s(cfg, "host") + ":8883").
		SetClientID(id).SetUsername(s(cfg, "username")).SetPassword(s(cfg, "password")).
		SetTLSConfig(&tls.Config{MinVersion: tls.VersionTLS12}).
		SetAutoReconnect(false).SetConnectTimeout(time.Second).SetWriteTimeout(time.Second).
		SetKeepAlive(30 * time.Second).SetPingTimeout(5 * time.Second)
	l.client = mqtt.NewClient(o)
	links.current, links.config = l, key
	go func() {
		defer close(l.ready)
		connect := l.client.Connect()
		if !connect.WaitTimeout(1500*time.Millisecond) || connect.Error() != nil {
			l.client.Disconnect(0)
			return
		}
		sub := l.client.Subscribe(l.reply, 1, func(_ mqtt.Client, msg mqtt.Message) {
			if msg.Retained() || len(msg.Payload()) != 64 {
				return
			}
			if ch, ok := l.waiting.LoadAndDelete(string(msg.Payload())); ok {
				close(ch.(chan struct{}))
			}
		})
		if !sub.WaitTimeout(time.Second) || sub.Error() != nil {
			l.client.Disconnect(0)
		}
	}()
	return l
}

func sealFrame(key []byte, topic, reply, receipt string, frame M) []byte {
	block, err := aes.NewCipher(key)
	if err != nil {
		panic(err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		panic(err)
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err = rand.Read(nonce); err != nil {
		panic(err)
	}
	body := encode(M{"reply": reply, "receipt": receipt, "expires": time.Now().Unix() + 15, "frame": frame})
	return gcm.Seal(nonce, nonce, []byte(body), []byte(topic))
}

func deliverMQTT(ctx context.Context, target, frame M, budget time.Duration) (ok bool) {
	defer func() {
		if recover() != nil {
			ok = false
		}
		if ok {
			log.Print("replication mqtt acknowledged")
		} else {
			log.Print("replication mqtt unconfirmed")
		}
	}()
	cfg := get(target, "mqtt")
	key, err := hex.DecodeString(s(cfg, "key"))
	host := s(cfg, "host")
	id := s(target, "installationId")
	if err != nil || len(key) != 32 || (id != "vps-1" && id != "vps-2") ||
		!strings.HasSuffix(host, ".emqxsl.com") || strings.ContainsAny(host, "/:@?#") ||
		s(cfg, "password") == "" || s(cfg, "username") == "" {
		return false
	}
	ctx, cancel := context.WithTimeout(ctx, budget)
	defer cancel()
	l := acquireLink(cfg)
	select {
	case <-ctx.Done():
		return false
	case <-l.ready:
	}
	if !l.client.IsConnectionOpen() {
		return false
	}
	receipt := randomHex(32)
	ack := make(chan struct{})
	l.waiting.Store(receipt, ack)
	defer l.waiting.Delete(receipt)
	topic := "tm/v1/" + id
	data := sealFrame(key, topic, l.reply, receipt, frame)
	go l.client.Publish(topic, 1, false, data)
	select {
	case <-ctx.Done():
		return false
	case <-ack:
		return true
	}
}
