package storage

import (
	"fmt"
	"maps"
	"sync"
	"sync/atomic"

	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/storage/local"
	"github.com/snowykami/neo-blog/internal/storage/s3"
	"github.com/snowykami/neo-blog/internal/storage/webdav"
	"github.com/snowykami/neo-blog/pkg/storageprovider"
)

// MirrorBinding 绑定在主存储上的从存储（备份存储）快照
type MirrorBinding struct {
	ID           uint
	PrimaryID    uint
	Provider     storageprovider.StorageProvider
	SyncDelete   bool
	ReadFallback bool
}

var (
	providers        = make(map[uint]storageprovider.StorageProvider)
	mirrorsByPrimary = make(map[uint][]MirrorBinding)
	mirrorOfByID     = make(map[uint]uint)
	providersMu      sync.RWMutex
	providersVersion atomic.Uint64
)

// ProvidersVersion 当前存储提供者快照的版本号，每次替换时自增（供正则缓存等按版本失效）
func ProvidersVersion() uint64 {
	return providersVersion.Load()
}

// SupportedProviderTypes 已实现的存储类型
var SupportedProviderTypes = []string{"local", "webdav", "s3"}

func GetStorageProvider(id uint) (storageprovider.StorageProvider, bool) {
	providersMu.RLock()
	defer providersMu.RUnlock()
	provider, ok := providers[id]
	return provider, ok
}

// ListStorageProviders 已注册存储提供者的快照
func ListStorageProviders() map[uint]storageprovider.StorageProvider {
	providersMu.RLock()
	defer providersMu.RUnlock()
	return maps.Clone(providers)
}

// ReplaceStorageProviders 整体替换已注册的存储提供者，已删除的提供者不会残留
func ReplaceStorageProviders(next map[uint]storageprovider.StorageProvider) {
	providersMu.Lock()
	providers = next
	providersVersion.Add(1)
	providersMu.Unlock()
}

// ReplaceStorageMirrors 整体替换主从存储映射关系
func ReplaceStorageMirrors(next map[uint][]MirrorBinding) {
	byID := make(map[uint]uint)
	cloned := make(map[uint][]MirrorBinding, len(next))
	for primaryID, list := range next {
		if len(list) == 0 {
			continue
		}
		cp := make([]MirrorBinding, len(list))
		copy(cp, list)
		cloned[primaryID] = cp
		for _, m := range cp {
			byID[m.ID] = primaryID
		}
	}
	providersMu.Lock()
	mirrorsByPrimary = cloned
	mirrorOfByID = byID
	providersMu.Unlock()
}

// GetMirrors 获取绑定在指定主存储上的所有从存储快照
func GetMirrors(primaryID uint) []MirrorBinding {
	providersMu.RLock()
	defer providersMu.RUnlock()
	list := mirrorsByPrimary[primaryID]
	if len(list) == 0 {
		return nil
	}
	cp := make([]MirrorBinding, len(list))
	copy(cp, list)
	return cp
}

// IsMirrorProvider 判断指定存储提供者是否为从存储
func IsMirrorProvider(id uint) bool {
	providersMu.RLock()
	defer providersMu.RUnlock()
	_, ok := mirrorOfByID[id]
	return ok
}

// GetMirrorPrimaryID 返回从存储绑定的主存储 ID（不是从存储返回 0）
func GetMirrorPrimaryID(id uint) uint {
	providersMu.RLock()
	defer providersMu.RUnlock()
	return mirrorOfByID[id]
}

func NewStorageProvider(providerConfig model.StorageProviderModelAndDto) (storageprovider.StorageProvider, error) {
	switch providerConfig.Type {
	case "local":
		return local.NewLocalStorageProvider(providerConfig)
	case "webdav":
		return webdav.NewWebDAVStorageProvider(providerConfig)
	case "s3":
		return s3.NewS3StorageProvider(providerConfig)
	default:
		return nil, fmt.Errorf("unsupported storage provider type: %s", providerConfig.Type)
	}
}

func GetDefaultStorageProvider() (storageprovider.StorageProvider, bool) {
	providersMu.RLock()
	defer providersMu.RUnlock()
	for _, provider := range providers {
		if provider != nil {
			if provider.IsDefault() {
				return provider, true
			}
		}
	}
	return nil, false
}

func GetDefaultStorageProviderID() uint {
	providersMu.RLock()
	defer providersMu.RUnlock()
	for id, provider := range providers {
		if provider != nil {
			if provider.IsDefault() {
				return id
			}
		}
	}
	return 0
}
