package service

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"slices"
	"strings"
	"time"

	"github.com/sirupsen/logrus"
	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/repo"
	"github.com/snowykami/neo-blog/internal/storage"
	"github.com/snowykami/neo-blog/pkg/errs"
)

// storageLocationChanged 存放位置是否变化：已有文件的存储改了位置，原有文件就找不到了；
// 名称、凭证、区域、端点、公开地址等不影响对象所在位置，可以随时修改
func storageLocationChanged(current, next *model.StorageProviderModelAndDto) bool {
	trim := func(s string) string { return strings.Trim(strings.TrimSpace(s), "/") }
	return current.Type != next.Type ||
		trim(current.BaseDir) != trim(next.BaseDir) ||
		trim(current.S3Bucket) != trim(next.S3Bucket) ||
		trim(current.S3Prefix) != trim(next.S3Prefix) ||
		trim(current.WebDAVEndpoint) != trim(next.WebDAVEndpoint)
}

// UpdateStorageProvider 修改存储提供者：迁移中的存储不能修改，有文件的存储不能修改存放位置；
// 修改公开地址前先把内容中旧地址的直链还原为稳定链接，之后接口按新地址返回直链
func UpdateStorageProvider(id uint, next *model.StorageProviderModelAndDto) *errs.ServiceError {
	if storageMigrationBusy(id) {
		return errs.NewConflict("storage_migration_running")
	}
	current, err := repo.File.GetStorageProvider(id)
	if err != nil {
		return errs.FromDB(err, "storage_provider", "failed_to_get_target")
	}
	// 编辑存储时未重新填写的敏感凭据沿用数据库原值，避免前端脱敏留空后覆盖为空字符串
	if next.S3SecretAccessKey == "" {
		next.S3SecretAccessKey = current.S3SecretAccessKey
	}
	if next.WebDAVPassword == "" {
		next.WebDAVPassword = current.WebDAVPassword
	}
	usage, err := repo.File.ProviderUsage(id)
	if err != nil {
		return errs.Internal("failed_to_check_target", err).WithResource("storage_provider")
	}
	if usage.InUse() && storageLocationChanged(&current, next) {
		return errs.NewBadRequest("storage_provider_location_locked")
	}
	if svcerr := validateMirrorBinding(id, next, &usage); svcerr != nil {
		return svcerr
	}
	if usage.Files > 0 {
		if svcerr := normalizeLinksBeforeURLChange(id, next); svcerr != nil {
			return svcerr
		}
	}
	return repo.File.UpdateStorageProvider(id, next)
}

// normalizeLinksBeforeURLChange 直链地址将要变化（或不再直连）时，把内容中按当前地址保存的直链还原为稳定链接
func normalizeLinksBeforeURLChange(id uint, next *model.StorageProviderModelAndDto) *errs.ServiceError {
	provider, ok := storage.GetStorageProvider(id)
	if !ok {
		return nil
	}
	old, ok := newDirectLinkMatcher(id, provider)
	if !ok {
		return nil
	}
	if nextProvider, err := storage.NewStorageProvider(*next); err == nil {
		if m, ok := newDirectLinkMatcher(id, nextProvider); ok && m.prefix == old.prefix {
			return nil
		}
	}
	changed, err := normalizeStoredFileLinks([]directLinkMatcher{old})
	if err != nil {
		return errs.Internal("failed_to_update_target", err).WithResource("storage_provider")
	}
	logrus.Infof("存储 %d 的公开地址变化，已把 %d 条记录中的直链还原为稳定链接", id, changed)
	return nil
}

// DeleteStorageProvider 删除存储提供者：迁移中、仍有文件或 HTML 页面的存储不能删除
func DeleteStorageProvider(id uint) *errs.ServiceError {
	if storageMigrationBusy(id) {
		return errs.NewConflict("storage_migration_running")
	}
	return repo.File.DeleteStorageProvider(id)
}

// CreateStorageProvider 创建存储提供者配置记录
func CreateStorageProvider(next *model.StorageProviderModelAndDto) *errs.ServiceError {
	if svcerr := validateMirrorBinding(0, next, nil); svcerr != nil {
		return svcerr
	}
	return repo.File.CreateStorageProvider(next)
}

// validateMirrorBinding 校验主从备份存储绑定关系（禁止自引用、链式嵌套、从存储设为默认、已有文件或已挂从存储的存储转为从存储）
func validateMirrorBinding(id uint, next *model.StorageProviderModelAndDto, usage *repo.StorageProviderUsage) *errs.ServiceError {
	if next.MirrorOfID != nil && *next.MirrorOfID == 0 {
		next.MirrorOfID = nil
	}
	if next.MirrorOfID == nil {
		return nil
	}
	primaryID := *next.MirrorOfID
	if id > 0 && primaryID == id {
		return errs.NewBadRequest("invalid_storage_mirror")
	}
	if next.IsDefault {
		return errs.NewBadRequest("mirror_provider_cannot_be_default")
	}
	target, err := repo.File.GetStorageProvider(primaryID)
	if err != nil {
		return errs.FromDB(err, "storage_provider", "failed_to_get_target")
	}
	if target.IsMirror() {
		return errs.NewBadRequest("invalid_storage_mirror")
	}
	if id > 0 {
		if usage != nil && usage.InUse() {
			return errs.NewBadRequest("storage_provider_in_use_cannot_mirror")
		}
		hasMirrors, err := repo.File.HasMirrors(id)
		if err != nil {
			return errs.Internal("failed_to_check_target", err).WithResource("storage_provider")
		}
		if hasMirrors {
			return errs.NewBadRequest("cannot_mirror_provider_with_mirrors")
		}
	}
	return nil
}

// ListStorageProviders 列出所有已脱敏的存储提供者及各存储的引用统计
func ListStorageProviders() ([]model.StorageProviderModelAndDto, any, *errs.ServiceError) {
	providers, err := repo.File.ListStorageProviders()
	if err != nil {
		return nil, nil, errs.Internal("failed_to_get_target", err).WithResource("storage_provider")
	}
	for i := range providers {
		providers[i].SanitizeSecrets()
	}
	usage, svcerr := ListStorageProviderUsage()
	if svcerr != nil {
		return nil, nil, svcerr
	}
	return providers, usage, nil
}

// ListStorageProviderUsage 各存储提供者存放的文件数、字节数与 HTML 页面版本数
func ListStorageProviderUsage() (map[uint]repo.StorageProviderUsage, *errs.ServiceError) {
	usage, err := repo.File.ListProviderUsage()
	if err != nil {
		return nil, errs.Internal("failed_to_get_target", err).WithResource("storage_provider")
	}
	return usage, nil
}

// TestStorageProvider 测试存储提供者是否连通且具备读写删凭据权限（不写入数据库、不改动已注册存储）
func TestStorageProvider(ctx context.Context, req *model.StorageProviderModelAndDto) (*dto.TestStorageProviderResp, *errs.ServiceError) {
	if req == nil || !slices.Contains(storage.SupportedProviderTypes, req.Type) {
		return nil, errs.NewBadRequest("invalid_storage_provider")
	}
	cfg := *req
	// 编辑已有存储或从列表触发测试时，未填写的敏感凭据沿用数据库原值
	if cfg.ID > 0 && (cfg.S3SecretAccessKey == "" || cfg.WebDAVPassword == "") {
		current, err := repo.File.GetStorageProvider(cfg.ID)
		if err != nil {
			return nil, errs.FromDB(err, "storage_provider", "failed_to_get_target")
		}
		if cfg.S3SecretAccessKey == "" {
			cfg.S3SecretAccessKey = current.S3SecretAccessKey
		}
		if cfg.WebDAVPassword == "" {
			cfg.WebDAVPassword = current.WebDAVPassword
		}
	}
	if cfg.Type == "local" && strings.TrimSpace(cfg.BaseDir) == "" {
		return nil, errs.NewBadRequest("storage_provider_test_failed").WithDetail("base_dir is required")
	}

	provider, err := storage.NewStorageProvider(cfg)
	if err != nil {
		return nil, errs.NewBadRequest("storage_provider_test_failed").WithDetail(err.Error())
	}

	tCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	var randBuf [8]byte
	if _, err := rand.Read(randBuf[:]); err != nil {
		return nil, errs.Internal("storage_provider_test_failed", err)
	}
	probePath := fmt.Sprintf(".neo-blog-probe-%s", hex.EncodeToString(randBuf[:]))
	probePayload := []byte("neo-blog-storage-probe")

	start := time.Now()
	if err := provider.Save(tCtx, probePath, bytes.NewReader(probePayload)); err != nil {
		return nil, errs.NewBadRequest("storage_provider_test_failed").WithDetail(fmt.Sprintf("write: %v", err))
	}

	cleanup := func() {
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cleanCancel()
		_ = provider.Delete(cleanCtx, probePath)
	}

	rf, err := provider.Open(tCtx, probePath)
	if err != nil {
		cleanup()
		return nil, errs.NewBadRequest("storage_provider_test_failed").WithDetail(fmt.Sprintf("read: %v", err))
	}
	got, readErr := io.ReadAll(rf)
	_ = rf.Close()
	if readErr != nil {
		cleanup()
		return nil, errs.NewBadRequest("storage_provider_test_failed").WithDetail(fmt.Sprintf("read: %v", readErr))
	}
	if !bytes.Equal(got, probePayload) {
		cleanup()
		return nil, errs.NewBadRequest("storage_provider_test_failed").WithDetail("read: probe content mismatch")
	}

	if err := provider.Delete(tCtx, probePath); err != nil {
		return nil, errs.NewBadRequest("storage_provider_test_failed").WithDetail(fmt.Sprintf("delete: %v", err))
	}

	return &dto.TestStorageProviderResp{
		Type:      cfg.Type,
		LatencyMs: time.Since(start).Milliseconds(),
	}, nil
}
