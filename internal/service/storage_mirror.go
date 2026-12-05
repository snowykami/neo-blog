package service

import (
	"context"
	"fmt"
	"sync"
	"time"

	"github.com/sirupsen/logrus"
	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/repo"
	"github.com/snowykami/neo-blog/internal/storage"
	"github.com/snowykami/neo-blog/pkg/errs"
	"github.com/snowykami/neo-blog/pkg/sharedstate"
	"github.com/snowykami/neo-blog/pkg/storageprovider"
	"github.com/snowykami/neo-blog/pkg/utils"
)

const (
	storageMirrorSyncActiveKey  = "storage_mirror_sync:active"
	storageMirrorSyncStatusKey  = "storage_mirror_sync:status"
	storageMirrorSyncCancelKey  = "storage_mirror_sync:cancel"
	storageMirrorSyncRequestKey = "storage_mirror_sync:request"
	storageMirrorSyncMaxResumes = 5
	storageMirrorSyncLease      = time.Minute
	storageMirrorSyncCancelTTL  = 24 * time.Hour
	storageMirrorSyncStatusTTL  = 7 * 24 * time.Hour
	storageMirrorSyncMaxErrors  = 20
	storageMirrorSyncSaveEvery  = time.Second
)

// mirrorAsyncSem 限制后台异步镜像并发数，避免突发批量上传打满内存与出向带宽
var mirrorAsyncSem = make(chan struct{}, 4)

// mirrorAsyncHook 测试可注入钩子，同步等待异步镜像任务完成
var mirrorAsyncAfterRun func()

// TriggerMirrorCopyAsync 异步把主存储上新写入的对象复制到所有绑定的从存储，不阻塞主请求；
// 若中途失败，最多指数退避重试 3 次，剩余差异由每日自动巡检或手动补齐兜底
func TriggerMirrorCopyAsync(primaryID uint, objectPath, contentType string) {
	mirrors := storage.GetMirrors(primaryID)
	if len(mirrors) == 0 {
		return
	}
	primary, ok := storage.GetStorageProvider(primaryID)
	if !ok {
		return
	}
	go func() {
		mirrorAsyncSem <- struct{}{}
		defer func() {
			<-mirrorAsyncSem
			if mirrorAsyncAfterRun != nil {
				mirrorAsyncAfterRun()
			}
		}()
		for _, m := range mirrors {
			copyMirrorWithRetry(primary, m, objectPath, contentType)
		}
	}()
}

func copyMirrorWithRetry(primary storageprovider.StorageProvider, mirror storage.MirrorBinding, objectPath, contentType string) {
	backoffs := []time.Duration{0, time.Second, 3 * time.Second}
	var lastErr error
	for attempt, wait := range backoffs {
		if wait > 0 {
			time.Sleep(wait)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		_, _, err := copyStorageObject(ctx, primary, mirror.Provider, objectPath, contentType)
		cancel()
		if err == nil {
			return
		}
		lastErr = err
		logrus.Warnf("异步镜像复制失败（primary=%d -> mirror=%d, path=%s, attempt=%d）: %v",
			mirror.PrimaryID, mirror.ID, objectPath, attempt+1, err)
	}
	logrus.Errorf("异步镜像复制重试耗尽（primary=%d -> mirror=%d, path=%s）: %v",
		mirror.PrimaryID, mirror.ID, objectPath, lastErr)
}

// TriggerMirrorDeleteAsync 主存储物理对象删除后，异步清理开启了 MirrorSyncDelete 的从存储副本
func TriggerMirrorDeleteAsync(primaryID uint, objectPath string) {
	mirrors := storage.GetMirrors(primaryID)
	if len(mirrors) == 0 {
		return
	}
	var toDelete []storage.MirrorBinding
	for _, m := range mirrors {
		if m.SyncDelete {
			toDelete = append(toDelete, m)
		}
	}
	if len(toDelete) == 0 {
		return
	}
	go func() {
		mirrorAsyncSem <- struct{}{}
		defer func() {
			<-mirrorAsyncSem
			if mirrorAsyncAfterRun != nil {
				mirrorAsyncAfterRun()
			}
		}()
		for _, m := range toDelete {
			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			if err := m.Provider.Delete(ctx, objectPath); err != nil {
				logrus.Warnf("同步删除从存储副本失败（mirror=%d, path=%s）: %v", m.ID, objectPath, err)
			}
			cancel()
		}
	}()
}

// OpenWithMirrorFallback 优先从主存储打开对象；失败时按顺序降级尝试开启了 ReadFallback 的从存储
func OpenWithMirrorFallback(ctx context.Context, primaryID uint, primary storageprovider.StorageProvider, objectPath string) (storageprovider.ReadableFile, bool, error) {
	rf, err := primary.Open(ctx, objectPath)
	if err == nil {
		return rf, false, nil
	}
	for _, m := range storage.GetMirrors(primaryID) {
		if !m.ReadFallback || m.Provider == nil {
			continue
		}
		fallbackFile, fbErr := m.Provider.Open(ctx, objectPath)
		if fbErr == nil {
			logrus.Warnf("主存储 %d 读取 %s 失败（%v），已降级从从存储 %d 读取", primaryID, objectPath, err, m.ID)
			return fallbackFile, true, nil
		}
	}
	return nil, false, err
}

// StatWithMirrorFallback 优先在主存储 Stat 对象；失败时降级尝试开启了 ReadFallback 的从存储，并返回实际命中的提供者
func StatWithMirrorFallback(ctx context.Context, primaryID uint, primary storageprovider.StorageProvider, objectPath string) (storageprovider.FileInfo, storageprovider.StorageProvider, bool, error) {
	info, err := primary.Stat(ctx, objectPath)
	if err == nil {
		return info, primary, false, nil
	}
	for _, m := range storage.GetMirrors(primaryID) {
		if !m.ReadFallback || m.Provider == nil {
			continue
		}
		fbInfo, fbErr := m.Provider.Stat(ctx, objectPath)
		if fbErr == nil {
			logrus.Warnf("主存储 %d Stat %s 失败（%v），已降级从从存储 %d 读取", primaryID, objectPath, err, m.ID)
			return fbInfo, m.Provider, true, nil
		}
	}
	return nil, nil, false, err
}

type storageMirrorSyncRequest struct {
	dto.StorageMirrorSyncReq
	Resumes int `json:"resumes"`
}

// StartStorageMirrorSync 手动触发指定从存储的全量补齐同步（跳过目标已存在且大小一致的对象）
func StartStorageMirrorSync(req *dto.StorageMirrorSyncReq) (*dto.StorageMirrorSyncStatus, *errs.ServiceError) {
	return startStorageMirrorSync(req, 0)
}

// ResumeStorageMirrorSync 继续因实例退出而中断的镜像全量补齐任务
func ResumeStorageMirrorSync() {
	var status dto.StorageMirrorSyncStatus
	if found, err := sharedstate.GetJSON(storageMirrorSyncStatusKey, &status); err != nil || !found || status.State != StorageMigrationRunning {
		return
	}
	if _, active, err := sharedstate.Current().Get(storageMirrorSyncActiveKey); err != nil || active {
		return
	}
	var req storageMirrorSyncRequest
	if found, err := sharedstate.GetJSON(storageMirrorSyncRequestKey, &req); err != nil || !found {
		return
	}
	if req.Resumes >= storageMirrorSyncMaxResumes {
		now := time.Now()
		status.State, status.FinishedAt, status.UpdatedAt = StorageMigrationFailed, &now, now
		status.Errors = append(status.Errors, "interrupted too many times, please start it again")
		_ = sharedstate.SetJSON(storageMirrorSyncStatusKey, status, storageMirrorSyncStatusTTL)
		_ = sharedstate.Current().Delete(storageMirrorSyncRequestKey)
		return
	}
	if _, svcerr := startStorageMirrorSync(&req.StorageMirrorSyncReq, req.Resumes+1); svcerr != nil {
		logrus.Warnf("继续中断的从存储补齐任务失败: %v", svcerr)
		return
	}
	logrus.Infof("已继续中断的从存储补齐任务（第 %d 次）", req.Resumes+1)
}

// RunDailyStorageMirrorSync 每日自动巡检补齐所有从存储的遗漏对象（多副本下由 runPeriodically 保证每轮单实例执行）
func RunDailyStorageMirrorSync() {
	if repo.GetDB() == nil {
		return
	}
	mirrors, err := repo.File.ListMirrorProviders()
	if err != nil {
		logrus.Warnf("每日存储备份巡检读取从存储列表失败: %v", err)
		return
	}
	if len(mirrors) == 0 {
		return
	}
	for _, m := range mirrors {
		if !m.IsMirror() {
			continue
		}
		primaryID := *m.MirrorOfID
		primary, okPrimary := storage.GetStorageProvider(primaryID)
		mirrorProv, okMirror := storage.GetStorageProvider(m.ID)
		if !okPrimary || !okMirror {
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
		copied, skipped, failed := reconcileMirrorObjects(ctx, primaryID, primary, mirrorProv)
		cancel()
		if copied > 0 || failed > 0 {
			logrus.Infof("每日存储备份巡检完成（primary=%d -> mirror=%d %s）: 补齐=%d, 跳过=%d, 失败=%d",
				primaryID, m.ID, m.Name, copied, skipped, failed)
		}
	}
}

func reconcileMirrorObjects(ctx context.Context, primaryID uint, primary, mirror storageprovider.StorageProvider) (copied, skipped, failed int) {
	objects, err := repo.File.ListStorageObjects(primaryID, nil)
	if err != nil {
		logrus.Warnf("巡检列出主存储 %d 文件对象失败: %v", primaryID, err)
		return 0, 0, 1
	}
	for _, obj := range objects {
		if ctx.Err() != nil {
			return
		}
		wasCopied, _, copyErr := copyStorageObject(ctx, primary, mirror, fileStoragePath(obj.Hash), utils.ServedContentType(obj.MimeType))
		if copyErr != nil {
			failed++
			logrus.Warnf("巡检补齐文件失败（primary=%d, hash=%s）: %v", primaryID, obj.Hash, copyErr)
		} else if wasCopied {
			copied++
		} else {
			skipped++
		}
	}
	versions, err := repo.PageHTML.ListByProvider(primaryID)
	if err != nil {
		logrus.Warnf("巡检列出主存储 %d HTML 页面版本失败: %v", primaryID, err)
		return copied, skipped, failed + 1
	}
	for i := range versions {
		if ctx.Err() != nil {
			return
		}
		for _, f := range versions[i].Files {
			wasCopied, _, copyErr := copyStorageObject(ctx, primary, mirror, pageHTMLStoragePath(versions[i].PageID, versions[i].Key, f.Path), "")
			if copyErr != nil {
				failed++
				logrus.Warnf("巡检补齐 HTML 页面文件失败（page=%d, v=%d, file=%s）: %v", versions[i].PageID, versions[i].Version, f.Path, copyErr)
			} else if wasCopied {
				copied++
			} else {
				skipped++
			}
		}
	}
	return copied, skipped, failed
}

func startStorageMirrorSync(req *dto.StorageMirrorSyncReq, resumes int) (*dto.StorageMirrorSyncStatus, *errs.ServiceError) {
	if req == nil || req.MirrorProviderID == 0 {
		return nil, errs.NewBadRequest("invalid_storage_mirror")
	}
	mirrorModel, err := repo.File.GetStorageProvider(req.MirrorProviderID)
	if err != nil {
		return nil, errs.FromDB(err, "storage_provider", "failed_to_get_target")
	}
	if !mirrorModel.IsMirror() {
		return nil, errs.NewBadRequest("invalid_storage_mirror")
	}
	primaryID := *mirrorModel.MirrorOfID
	primary, ok := storage.GetStorageProvider(primaryID)
	if !ok {
		return nil, errs.NewBadRequest("storage_provider_not_found").WithField("primary_id", primaryID)
	}
	mirror, ok := storage.GetStorageProvider(mirrorModel.ID)
	if !ok {
		return nil, errs.NewBadRequest("storage_provider_not_found").WithField("mirror_provider_id", mirrorModel.ID)
	}

	lease, err := sharedstate.AcquireLease(storageMirrorSyncActiveKey, storageMirrorSyncLease)
	if err != nil {
		return nil, errs.Internal("failed_to_start_storage_mirror_sync", err)
	}
	if lease == nil {
		return nil, errs.NewConflict("storage_mirror_sync_running")
	}

	now := time.Now()
	status := dto.StorageMirrorSyncStatus{
		StartedAt: now,
		UpdatedAt: now,
		State:     StorageMigrationRunning,
		Phase:     "files",
		PrimaryID: primaryID,
		MirrorID:  mirrorModel.ID,
	}
	_ = sharedstate.Current().Delete(storageMirrorSyncCancelKey)
	if err := sharedstate.SetJSON(storageMirrorSyncStatusKey, status, storageMirrorSyncStatusTTL); err != nil {
		lease.Release()
		return nil, errs.Internal("failed_to_start_storage_mirror_sync", err)
	}
	if err := sharedstate.SetJSON(storageMirrorSyncRequestKey, storageMirrorSyncRequest{
		StorageMirrorSyncReq: *req,
		Resumes:              resumes,
	}, storageMirrorSyncStatusTTL); err != nil {
		logrus.Warnf("保存从存储补齐任务参数失败: %v", err)
	}

	task := &storageMirrorSyncTask{
		status:  status,
		primary: primary,
		mirror:  mirror,
		lease:   lease,
	}
	go task.run()
	return &status, nil
}

// GetStorageMirrorSyncStatus 获取最近一次从存储补齐同步的进度
func GetStorageMirrorSyncStatus() (*dto.StorageMirrorSyncStatus, *errs.ServiceError) {
	var status dto.StorageMirrorSyncStatus
	found, err := sharedstate.GetJSON(storageMirrorSyncStatusKey, &status)
	if err != nil {
		return nil, errs.Internal("failed_to_get_target", err).WithResource("storage_mirror_sync")
	}
	if !found {
		return nil, nil
	}
	if status.State == StorageMigrationRunning {
		if _, active, err := sharedstate.Current().Get(storageMirrorSyncActiveKey); err == nil && !active {
			status.State = StorageMigrationInterrupted
		}
	}
	return &status, nil
}

// CancelStorageMirrorSync 请求取消运行中的从存储补齐同步任务
func CancelStorageMirrorSync() *errs.ServiceError {
	if _, active, err := sharedstate.Current().Get(storageMirrorSyncActiveKey); err != nil {
		return errs.Internal("failed_to_cancel_storage_mirror_sync", err)
	} else if !active {
		return errs.NewBadRequest("storage_mirror_sync_not_running")
	}
	if err := sharedstate.Current().Set(storageMirrorSyncCancelKey, "1", storageMirrorSyncCancelTTL); err != nil {
		return errs.Internal("failed_to_cancel_storage_mirror_sync", err)
	}
	return nil
}

type storageMirrorSyncTask struct {
	mu       sync.Mutex
	status   dto.StorageMirrorSyncStatus
	primary  storageprovider.StorageProvider
	mirror   storageprovider.StorageProvider
	lease    *sharedstate.Lease
	lastSave time.Time
}

func (m *storageMirrorSyncTask) held() bool {
	return m.lease == nil || m.lease.Held()
}

func (m *storageMirrorSyncTask) update(fn func(*dto.StorageMirrorSyncStatus)) {
	m.mu.Lock()
	fn(&m.status)
	m.status.UpdatedAt = time.Now()
	shouldSave := time.Since(m.lastSave) >= storageMirrorSyncSaveEvery
	snapshot := m.status
	if shouldSave {
		m.lastSave = time.Now()
	}
	m.mu.Unlock()
	if shouldSave && m.held() {
		_ = sharedstate.SetJSON(storageMirrorSyncStatusKey, snapshot, storageMirrorSyncStatusTTL)
	}
}

func (m *storageMirrorSyncTask) addError(format string, args ...any) {
	msg := fmt.Sprintf(format, args...)
	logrus.Warn("从存储补齐: ", msg)
	m.update(func(s *dto.StorageMirrorSyncStatus) {
		s.Errors = append(s.Errors, msg)
		if len(s.Errors) > storageMirrorSyncMaxErrors {
			s.Errors = s.Errors[len(s.Errors)-storageMirrorSyncMaxErrors:]
		}
	})
}

func (m *storageMirrorSyncTask) canceled() bool {
	_, ok, err := sharedstate.Current().Get(storageMirrorSyncCancelKey)
	return err == nil && ok
}

func (m *storageMirrorSyncTask) finish(state string) {
	if !m.held() {
		return
	}
	now := time.Now()
	m.mu.Lock()
	m.status.State = state
	m.status.FinishedAt = &now
	m.status.UpdatedAt = now
	snapshot := m.status
	m.mu.Unlock()
	_ = sharedstate.SetJSON(storageMirrorSyncStatusKey, snapshot, storageMirrorSyncStatusTTL)
	_ = sharedstate.Current().Delete(storageMirrorSyncRequestKey)
}

func (m *storageMirrorSyncTask) run() {
	ctx, cancel := context.WithCancel(context.Background())
	if m.lease != nil {
		go func() {
			select {
			case <-ctx.Done():
			case <-m.lease.Lost():
				logrus.Warn("从存储补齐任务租约失效，中止本实例执行")
				cancel()
			}
		}()
	}
	defer func() {
		cancel()
		stillHeld := m.held()
		if r := recover(); r != nil {
			logrus.Errorf("从存储补齐任务异常退出: %v", r)
			if stillHeld {
				m.addError("panic: %v", r)
				m.finish(StorageMigrationFailed)
			}
		}
		if stillHeld {
			_ = sharedstate.Current().Delete(storageMirrorSyncCancelKey)
		}
		if m.lease != nil {
			m.lease.Release()
		}
	}()

	objects, err := repo.File.ListStorageObjects(m.status.PrimaryID, nil)
	if err != nil {
		m.addError("list files: %v", err)
		m.finish(StorageMigrationFailed)
		return
	}
	var totalBytes int64
	for _, o := range objects {
		totalBytes += o.Size
	}
	m.update(func(s *dto.StorageMirrorSyncStatus) {
		s.Phase = "files"
		s.Objects = len(objects)
		s.TotalBytes = totalBytes
	})

	for _, obj := range objects {
		if !m.held() {
			return
		}
		if m.canceled() {
			m.finish(StorageMigrationCanceled)
			return
		}
		copied, size, err := copyStorageObject(ctx, m.primary, m.mirror, fileStoragePath(obj.Hash), utils.ServedContentType(obj.MimeType))
		if err != nil {
			m.addError("file %s: %v", obj.Hash, err)
		}
		m.update(func(s *dto.StorageMirrorSyncStatus) {
			s.Done++
			s.Bytes += size
			if err != nil {
				s.Failed++
			} else if copied {
				s.Copied++
			} else {
				s.Skipped++
			}
		})
	}

	versions, err := repo.PageHTML.ListByProvider(m.status.PrimaryID)
	if err != nil {
		m.addError("list page html versions: %v", err)
		m.finish(StorageMigrationFailed)
		return
	}
	m.update(func(s *dto.StorageMirrorSyncStatus) {
		s.Phase = "pages"
		s.PageHTMLVersions = len(versions)
	})
	for i := range versions {
		if !m.held() {
			return
		}
		if m.canceled() {
			m.finish(StorageMigrationCanceled)
			return
		}
		if err := m.copyPageHTMLVersion(ctx, &versions[i]); err != nil {
			m.addError("page %d version %d: %v", versions[i].PageID, versions[i].Version, err)
			m.update(func(s *dto.StorageMirrorSyncStatus) {
				s.PageHTMLDone++
				s.Failed++
			})
		} else {
			m.update(func(s *dto.StorageMirrorSyncStatus) {
				s.PageHTMLDone++
			})
		}
	}

	m.mu.Lock()
	failed := m.status.Failed
	m.mu.Unlock()
	m.finish(utils.Ternary(failed > 0, StorageMigrationFailed, StorageMigrationDone))
}

func (m *storageMirrorSyncTask) copyPageHTMLVersion(ctx context.Context, version *model.PageHTMLVersion) error {
	for _, f := range version.Files {
		if _, _, err := copyStorageObject(ctx, m.primary, m.mirror, pageHTMLStoragePath(version.PageID, version.Key, f.Path), ""); err != nil {
			return fmt.Errorf("%s: %w", f.Path, err)
		}
	}
	return nil
}
