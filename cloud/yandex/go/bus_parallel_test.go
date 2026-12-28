package main

import (
	"context"
	"sync"
	"testing"
	"time"
)

func parallelService() *Service {
	targets := A{M{"installationId": "vps-1"}, M{"installationId": "vps-2"}}
	return &Service{ID: "cloud", Database: newMemoryDB(), Config: M{"bus": M{"enabled": true, "targets": targets}}}
}

func TestParallelDeliveryIndependentCursors(t *testing.T) {
	for _, slow := range []string{"vps-1", "vps-2"} {
		t.Run(slow, func(t *testing.T) {
			ctx := context.Background()
			sv := parallelService()
			sv.transaction(ctx, false, func(tx Tx) any {
				appendReplication(tx, "event:1", M{"type": "test"})
				return nil
			})
			fast := "vps-1"
			if fast == slow {
				fast = "vps-2"
			}
			entered := make(chan struct{})
			release := make(chan struct{})
			var once sync.Once
			unblock := func() { once.Do(func() { close(release) }) }
			defer unblock()
			done := make(chan error, 1)
			go func() {
				_, err := caught(func() any {
					return sv.flushBusWith(ctx, func(_ context.Context, _, target M, _ []M) {
						if s(target, "installationId") == slow {
							close(entered)
							<-release
							panicError("unavailable")
						}
					})
				})
				done <- err
			}()
			select {
			case <-entered:
			case <-time.After(2 * time.Second):
				t.Fatal("slow delivery never started")
			}
			cursor := func(id string) string {
				return sv.transaction(ctx, true, func(tx Tx) any {
					return s(tx.Get("meta", "bus:published:"+id), "sequence")
				}).(string)
			}
			deadline := time.Now().Add(2 * time.Second)
			for cursor(fast) != "1" {
				if time.Now().After(deadline) {
					t.Fatal("fast recipient blocked behind slow recipient")
				}
				time.Sleep(time.Millisecond)
			}
			select {
			case <-done:
				t.Fatal("function returned before slow delivery finished")
			default:
			}
			unblock()
			if <-done == nil || cursor(slow) != "" {
				t.Fatal("failed recipient advanced or error was lost")
			}
			retried := make(chan string, 2)
			result := sv.flushBusWith(ctx, func(_ context.Context, _, target M, frames []M) {
				retried <- s(target, "installationId") + "/" + s(frames[0], "id")
			})
			if len(retried) != 1 || <-retried != slow+"/cloud:1:1" || n(result["published"]) != 1 || cursor(slow) != "1" {
				t.Fatal("retry must only replay the failed recipient's frame")
			}
		})
	}
}

func TestParallelTelemetryWaitsForBoth(t *testing.T) {
	ctx := context.Background()
	sv := parallelService()
	sv.transaction(ctx, false, func(tx Tx) any {
		tx.Put("telemetry-outbox", "u:d", M{"items": A{M{"id": "1", "userId": "u", "deviceId": "d"}}})
		return nil
	})
	second := make(chan struct{})
	_, err := caught(func() any {
		return sv.flushBusWith(ctx, func(_ context.Context, _, target M, _ []M) {
			if s(target, "installationId") == "vps-2" {
				close(second)
				return
			}
			select {
			case <-second:
				panicError("unavailable")
			case <-time.After(2 * time.Second):
				t.Error("telemetry delivery was serialized")
			}
		})
	})
	if err == nil {
		t.Fatal("partial delivery reported as success")
	}
	sent := make(chan string, 2)
	publish := func(_ context.Context, _, target M, _ []M) { sent <- s(target, "installationId") }
	result := sv.flushBusWith(ctx, publish)
	if len(sent) != 2 || <-sent == <-sent || n(result["published"]) != 1 {
		t.Fatal("unconfirmed telemetry did not survive for retry")
	}
	sv.flushBusWith(ctx, publish)
	if len(sent) != 0 {
		t.Fatal("confirmed telemetry was replayed")
	}
}
