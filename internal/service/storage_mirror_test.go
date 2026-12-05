package service

import (
	"bytes"
	"context"
	"io"
	"testing"
	"time"

	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/storage"
	"github.com/snowykami/neo-blog/internal/storage/local"
	"github.com/snowykami/neo-blog/pkg/storageprovider"
)

func TestMirrorAsyncCopyFallbackAndDelete(t *testing.T) {
	primaryDir := t.TempDir()
	mirrorDir := t.TempDir()

	primary, err := local.NewLocalStorageProvider(model.StorageProviderModelAndDto{
		Name: "primary",
		Type: "local",
		StorageProviderConfig: model.StorageProviderConfig{
			BaseDir: primaryDir,
		},
	})
	if err != nil {
		t.Fatalf("new primary: %v", err)
	}
	mirror, err := local.NewLocalStorageProvider(model.StorageProviderModelAndDto{
		Name: "mirror",
		Type: "local",
		StorageProviderConfig: model.StorageProviderConfig{
			BaseDir: mirrorDir,
		},
	})
	if err != nil {
		t.Fatalf("new mirror: %v", err)
	}

	const primaryID uint = 101
	const mirrorID uint = 102
	storage.ReplaceStorageProviders(map[uint]storageprovider.StorageProvider{
		primaryID: primary,
		mirrorID:  mirror,
	})
	storage.ReplaceStorageMirrors(map[uint][]storage.MirrorBinding{
		primaryID: {
			{
				ID:           mirrorID,
				PrimaryID:    primaryID,
				Provider:     mirror,
				SyncDelete:   false,
				ReadFallback: true,
			},
		},
	})
	t.Cleanup(func() {
		storage.ReplaceStorageProviders(map[uint]storageprovider.StorageProvider{})
		storage.ReplaceStorageMirrors(map[uint][]storage.MirrorBinding{})
		mirrorAsyncAfterRun = nil
	})

	doneCh := make(chan struct{}, 2)
	mirrorAsyncAfterRun = func() {
		doneCh <- struct{}{}
	}

	ctx := context.Background()
	payload := []byte("hello-mirror-world")
	objectPath := "ab/abcdef"
	if err := primary.Save(ctx, objectPath, bytes.NewReader(payload)); err != nil {
		t.Fatalf("save primary: %v", err)
	}

	// 1. 异步镜像复制到从存储
	TriggerMirrorCopyAsync(primaryID, objectPath, "text/plain")
	select {
	case <-doneCh:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for async mirror copy")
	}
	if ok, err := mirror.Exists(ctx, objectPath); err != nil || !ok {
		t.Fatalf("expected object to exist in mirror, ok=%v err=%v", ok, err)
	}

	// 2. 删除主存储对象，SyncDelete=false 时从存储应保留，且读取应自动降级到从存储
	if err := primary.Delete(ctx, objectPath); err != nil {
		t.Fatalf("delete primary: %v", err)
	}
	TriggerMirrorDeleteAsync(primaryID, objectPath)

	rf, fellBack, err := OpenWithMirrorFallback(ctx, primaryID, primary, objectPath)
	if err != nil {
		t.Fatalf("expected fallback read to succeed, got: %v", err)
	}
	defer rf.Close()
	if !fellBack {
		t.Fatal("expected fellBack=true when primary object is missing")
	}
	got, err := io.ReadAll(rf)
	if err != nil || !bytes.Equal(got, payload) {
		t.Fatalf("fallback payload mismatch: got=%q err=%v", string(got), err)
	}

	// 3. 开启 SyncDelete=true 后再触发同步删除，从存储副本应被清理
	storage.ReplaceStorageMirrors(map[uint][]storage.MirrorBinding{
		primaryID: {
			{
				ID:           mirrorID,
				PrimaryID:    primaryID,
				Provider:     mirror,
				SyncDelete:   true,
				ReadFallback: true,
			},
		},
	})
	TriggerMirrorDeleteAsync(primaryID, objectPath)
	select {
	case <-doneCh:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for async mirror delete")
	}
	if ok, err := mirror.Exists(ctx, objectPath); err != nil || ok {
		t.Fatalf("expected object to be deleted from mirror when SyncDelete=true, ok=%v err=%v", ok, err)
	}
}
