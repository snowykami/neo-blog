package cache

import (
	"os"
	"strconv"
	"sync"

	"github.com/sirupsen/logrus"
	"github.com/snowykami/neo-blog/pkg/sharedstate"
)

// fileCacheEvictChannel 文件被删除时通知其他实例清除各自的文件缓存（消息为文件 ID；空消息表示可能错过了通知，全部清空）
const fileCacheEvictChannel = "file_cache_evict"

var (
	// FileCache 全局文件缓存实例
	FileCache           *LRUCache
	fileCacheMu         sync.RWMutex
	fileCacheListenOnce sync.Once
)

func newFileCacheFromEnv() (*LRUCache, int, int) {
	maxCacheFile := 100 // 默认值
	if envValue := os.Getenv("MAX_CACHE_FILE"); envValue != "" {
		if val, err := strconv.Atoi(envValue); err == nil && val > 0 {
			maxCacheFile = val
		} else {
			logrus.Warnf("Invalid MAX_CACHE_FILE value: %s, using default: %d", envValue, maxCacheFile)
		}
	}

	maxCacheSizeMB := 100 // 默认100MB
	if envValue := os.Getenv("MAX_CACHE_SIZE_MB"); envValue != "" {
		if val, err := strconv.Atoi(envValue); err == nil && val > 0 {
			maxCacheSizeMB = val
		} else {
			logrus.Warnf("Invalid MAX_CACHE_SIZE_MB value: %s, using default: %d", envValue, maxCacheSizeMB)
		}
	}

	maxCacheBytes := int64(maxCacheSizeMB) * 1024 * 1024
	return NewLRUCacheWithSize(maxCacheFile, maxCacheBytes), maxCacheFile, maxCacheSizeMB
}

// InitFileCache 初始化文件缓存（启动时与测试重置用）
// 从环境变量 MAX_CACHE_FILE 读取缓存大小，默认为 100
// 从环境变量 MAX_CACHE_SIZE_MB 读取最大缓存字节数（MB），默认为 100MB
func InitFileCache() {
	c, maxCacheFile, maxCacheSizeMB := newFileCacheFromEnv()
	fileCacheMu.Lock()
	FileCache = c
	fileCacheMu.Unlock()
	fileCacheListenOnce.Do(listenFileCacheEvictions)
	logrus.Infof("File cache initialized with capacity: %d files, max size: %d MB", maxCacheFile, maxCacheSizeMB)
}

// GetFileCache 获取文件缓存实例（双重检查锁保证懒初始化并发安全，不覆写已创建实例）
func GetFileCache() *LRUCache {
	fileCacheMu.RLock()
	c := FileCache
	fileCacheMu.RUnlock()
	if c != nil {
		return c
	}

	fileCacheMu.Lock()
	if FileCache == nil {
		created, maxCacheFile, maxCacheSizeMB := newFileCacheFromEnv()
		FileCache = created
		c = created
		fileCacheMu.Unlock()
		fileCacheListenOnce.Do(listenFileCacheEvictions)
		logrus.Infof("File cache initialized with capacity: %d files, max size: %d MB", maxCacheFile, maxCacheSizeMB)
		return c
	}
	c = FileCache
	fileCacheMu.Unlock()
	return c
}

// EvictFile 从本实例与其他实例的文件缓存中移除文件（文件被删除后，其他实例不能再从内存里返回它）
func EvictFile(id uint) {
	GetFileCache().Remove(id)
	sharedstate.Notify(fileCacheEvictChannel, strconv.FormatUint(uint64(id), 10))
}

// listenFileCacheEvictions 订阅其他实例的删除通知
func listenFileCacheEvictions() {
	sharedstate.OnNotify(fileCacheEvictChannel, func(message string) {
		id, err := strconv.ParseUint(message, 10, 64)
		if err != nil {
			GetFileCache().Clear()
			return
		}
		GetFileCache().Remove(uint(id))
	})
}
