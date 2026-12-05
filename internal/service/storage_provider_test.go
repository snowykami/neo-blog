package service

import (
	"context"
	"os"
	"testing"

	"github.com/snowykami/neo-blog/internal/model"
)

func TestTestStorageProviderLocalSuccessAndCleanup(t *testing.T) {
	dir := t.TempDir()
	resp, svcerr := TestStorageProvider(context.Background(), &model.StorageProviderModelAndDto{
		Name: "local-test",
		Type: "local",
		StorageProviderConfig: model.StorageProviderConfig{
			BaseDir: dir,
		},
	})
	if svcerr != nil {
		t.Fatalf("expected local storage test to succeed, got error: %v (detail=%s)", svcerr.Message, svcerr.Detail)
	}
	if resp == nil || resp.Type != "local" {
		t.Fatalf("unexpected response: %+v", resp)
	}
	// 确认探测文件已清理，不留残留
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("read temp dir: %v", err)
	}
	if len(entries) != 0 {
		t.Fatalf("expected probe file to be cleaned up, found %d entries", len(entries))
	}
}

func TestTestStorageProviderValidationErrors(t *testing.T) {
	if _, svcerr := TestStorageProvider(context.Background(), &model.StorageProviderModelAndDto{
		Type: "unknown",
	}); svcerr == nil || svcerr.Message != "invalid_storage_provider" {
		t.Fatalf("expected invalid_storage_provider, got %+v", svcerr)
	}

	if _, svcerr := TestStorageProvider(context.Background(), &model.StorageProviderModelAndDto{
		Type: "local",
	}); svcerr == nil || svcerr.Message != "storage_provider_test_failed" {
		t.Fatalf("expected storage_provider_test_failed for empty base_dir, got %+v", svcerr)
	}

	if _, svcerr := TestStorageProvider(context.Background(), &model.StorageProviderModelAndDto{
		Type: "s3",
	}); svcerr == nil || svcerr.Message != "storage_provider_test_failed" {
		t.Fatalf("expected storage_provider_test_failed for missing s3 bucket, got %+v", svcerr)
	}
}
