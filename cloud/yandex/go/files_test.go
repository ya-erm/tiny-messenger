package main

import (
	"context"
	"strings"
	"testing"
)

type fakeFiles struct{ objects map[string]M }

func (f *fakeFiles) Upload(id, key string, size int64, contentType, expires string) M {
	return M{"url": "https://storage.example/upload", "method": "PUT", "headers": M{"Content-Type": contentType, "x-amz-meta-upload-id": id}, "expiresAt": expires}
}
func (f *fakeFiles) Download(_ context.Context, id, key, name, contentType string, preview bool) M {
	return M{"url": "https://storage.example/" + key, "expiresAt": now()}
}
func (f *fakeFiles) Head(ctx context.Context, id, key string) M { return clone(f.objects[key]) }
func (f *fakeFiles) Freeze(ctx context.Context, id, source, destination, etag, contentType string) {
	sourceObject := f.objects[source]
	if sourceObject == nil || s(sourceObject, "ETag") != etag {
		panicError("bad source")
	}
	f.objects[destination] = M{"ContentLength": sourceObject["ContentLength"], "ContentType": contentType, "ETag": "\"final\"", "Metadata": M{"upload-id": id, "source-etag": strings.Trim(etag, "\"")}}
}
func TestFilesLifecycleAccessAndThumbnail(t *testing.T) {
	t.Setenv("ATTACHMENTS_S3_BUCKET", "test-bucket")
	t.Setenv("ATTACHMENTS_S3_ACCESS_KEY_ID", "synthetic-access")
	t.Setenv("ATTACHMENTS_S3_SECRET_ACCESS_KEY", "synthetic-secret")
	ctx := context.Background()
	db := newMemoryDB()
	files := &fakeFiles{objects: map[string]M{}}
	sv := &Service{Database: db, ID: "test-cloud", Config: M{}, Storage: files}
	actor, peer, outsider := M{}, M{}, M{}
	for i, u := range []M{actor, peer, outsider} {
		u["id"] = "00000000-0000-4000-8000-00000000000" + formatInt(i+1)
		u["name"] = "Тест"
		u["createdAt"] = now()
		u["updatedAt"] = now()
		u["tokenHash"] = sha(formatInt(i))
		_, err := db.Transaction(ctx, false, func(tx Tx) any { tx.Put("users", s(u, "id"), u); return nil })
		if err != nil {
			t.Fatal(err)
		}
	}
	id := "00000000-0000-4000-8000-000000000011"
	body := M{"chatKind": "peer", "chatId": peer["id"], "size": 42, "name": "Картинка.png", "contentType": "image/png", "thumbnailSize": 12, "clientRequestId": id}
	created := sv.createFile(ctx, actor, body)
	if !b(get(created, "attachment"), "hasThumbnail") && get(created, "thumbnailUpload") == nil {
		t.Fatal("thumbnail URL absent")
	}
	if sv.createFile(ctx, actor, body)["attachment"] == nil {
		t.Fatal("upload retry failed")
	}
	settings := fileSettings()
	stage, key := settings.objectKey("staging", id), settings.objectKey("attachments", id)
	files.objects[stage] = M{"ContentLength": 42, "ContentType": "image/png", "ETag": "\"source\"", "Metadata": M{"upload-id": id}}
	files.objects[stage+thumbnailSuffix] = M{"ContentLength": 12, "ContentType": "image/webp", "ETag": "\"thumb\"", "Metadata": M{"upload-id": id + "-thumbnail"}}
	completed := sv.completeFile(ctx, actor, id)
	if !b(get(completed, "attachment"), "hasThumbnail") {
		t.Fatal("thumbnail not confirmed")
	}
	sv.completeFile(ctx, actor, id)
	_, err := caught(func() any { return sv.fileLink(ctx, peer, id, true, false) })
	if he, ok := err.(*HTTPError); !ok || he.Status != 404 {
		t.Fatal("unattached file became readable", err)
	}
	sv.createMessage(ctx, actor, M{"toUserId": peer["id"], "text": "Файл", "attachmentIds": A{id}, "clientRequestId": "00000000-0000-4000-8000-000000000012"}, false)
	if url := s(sv.fileLink(ctx, peer, id, true, false), "url"); !strings.HasSuffix(url, key) {
		t.Fatal("wrong final file link")
	}
	if url := s(sv.fileLink(ctx, peer, id, true, true), "url"); !strings.HasSuffix(url, key+thumbnailSuffix) {
		t.Fatal("wrong thumbnail link")
	}
	for _, action := range []func() any{func() any { return sv.fileLink(ctx, outsider, id, true, false) }, func() any { return sv.cancelFile(ctx, actor, id) }} {
		_, err := caught(action)
		if _, ok := err.(*HTTPError); !ok {
			t.Fatal("access/lifecycle not guarded", err)
		}
	}
	messageID := "00000000-0000-4000-8000-000000000012"
	// More replacements than the files-of scan limit must still leave one
	// readable file, even for an edit without a caption.
	for i := 0; i < 12; i++ {
		next := uuid()
		body["clientRequestId"] = next
		sv.createFile(ctx, actor, body)
		files.objects[settings.objectKey("staging", next)] = M{"ContentLength": 42, "ContentType": "image/png", "ETag": "\"source\"", "Metadata": M{"upload-id": next}}
		sv.completeFile(ctx, actor, next)
		edit := M{"text": "", "attachmentReplacements": M{id: next}}
		if i == 0 {
			_, err = caught(func() any { return sv.modifyMessage(ctx, peer, messageID, edit, "edit", false, nil) })
			if he, ok := err.(*HTTPError); !ok || he.Status != 403 {
				t.Fatal("recipient could replace a file", err)
			}
		}
		result := get(sv.modifyMessage(ctx, actor, messageID, edit, "edit", false, nil), "message")
		items := list(result, "attachments")
		if len(items) != 1 || m(items[0])["id"] != next || result["text"] != "" || !truth(result["editedAt"]) {
			t.Fatal("wrong edited message", result)
		}
		_, err = caught(func() any { return sv.fileLink(ctx, peer, id, true, false) })
		if he, ok := err.(*HTTPError); !ok || he.Status != 404 {
			t.Fatal("old attachment still readable", err)
		}
		id = next
		sv.fileLink(ctx, peer, id, true, false)
	}
	sv.modifyMessage(ctx, actor, messageID, M{"scope": "everyone"}, "delete", false, nil)
	_, err = caught(func() any { return sv.fileLink(ctx, peer, id, true, false) })
	if he, ok := err.(*HTTPError); !ok || he.Status != 404 {
		t.Fatal("deleted message attachment readable", err)
	}

	// A direct message originally sent without files stays in the native journal.
	textID, fileID := uuid(), uuid()
	body["clientRequestId"] = fileID
	sv.createFile(ctx, actor, body)
	files.objects[settings.objectKey("staging", fileID)] = M{"ContentLength": 42, "ContentType": "image/png", "ETag": "\"source\"", "Metadata": M{"upload-id": fileID}}
	sv.completeFile(ctx, actor, fileID)
	send := func(kind, at, text string, changes M) M {
		message := M{"id": textID, "kind": "text", "fromUserId": actor["id"], "toUserId": peer["id"], "text": text, "sentAt": "2026-01-01T00:00:00.000Z"}
		op := M{"type": kind, "operationId": uuid(), "protocolVersion": 1, "actorId": actor["id"], "deviceId": browserDevice, "occurredAt": at, "message": message}
		return sv.mutateWithFiles(ctx, actor, op, "", changes)
	}
	send("message.create", "2026-01-01T00:00:00.000Z", "Текст", nil)
	send("message.edit", "2026-01-01T00:00:01.000Z", "", M{"text": "", "addedAttachmentIds": A{fileID}})
	if view := sv.message(ctx, peer, textID); view["text"] != "" || len(list(view, "attachments")) != 1 {
		t.Fatal("missing file on native message", view)
	}
	sv.fileLink(ctx, peer, fileID, true, false)
	_, err = caught(func() any {
		return send("message.edit", "2026-01-01T00:00:02.000Z", "", M{"text": "", "attachmentReplacements": M{fileID: nil}})
	})
	if he, ok := err.(*HTTPError); !ok || he.Status != 422 {
		t.Fatal("empty message accepted", err)
	}
	send("message.edit", "2026-01-01T00:00:03.000Z", "Текст", M{"text": "Текст", "attachmentReplacements": M{fileID: nil}})
	if view := sv.message(ctx, peer, textID); view["text"] != "Текст" || len(list(view, "attachments")) != 0 {
		t.Fatal("file was not removed", view)
	}

	// Completed uploads occupy pending slots until the entire album is sent.
	albumID, ids := uuid(), A{}
	for i := 0; i < 10; i++ {
		next := uuid()
		body["clientRequestId"] = next
		sv.createFile(ctx, actor, body)
		files.objects[settings.objectKey("staging", next)] = M{"ContentLength": 42, "ContentType": "image/png", "ETag": "\"source\"", "Metadata": M{"upload-id": next}}
		sv.completeFile(ctx, actor, next)
		ids = append(ids, next)
	}
	sv.createMessage(ctx, actor, M{"toUserId": peer["id"], "text": "", "attachmentIds": ids, "clientRequestId": albumID}, false)
	if view := sv.message(ctx, peer, albumID); len(list(view, "attachments")) != 10 {
		t.Fatal("incomplete album", view)
	}
	_, err = caught(func() any {
		return sv.modifyMessage(ctx, actor, albumID, M{"text": "", "addedAttachmentIds": A{uuid()}}, "edit", false, nil)
	})
	if he, ok := err.(*HTTPError); !ok || he.Status != 422 {
		t.Fatal("expected attachment limit before upload lookup", err)
	}
}
