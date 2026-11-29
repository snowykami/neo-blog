package sharedstate

import (
	"errors"
	"strconv"
	"strings"
	"sync"
	"time"
)

// memoryMaxItems 进程内存储的条目上限：满时先清理过期项，仍满则随机淘汰
const (
	memoryMaxItems       = 100000
	memoryMaxAvatarItems = 1024 // 单机内存模式下友链缩略图最多保留 1024 条（上限约 64 MiB），防止挤占业务内存
)

type memoryItem struct {
	expireAt time.Time // 零值表示不过期
	value    string
}

func (i memoryItem) expired(now time.Time) bool {
	return !i.expireAt.IsZero() && !now.Before(i.expireAt)
}

type memoryZSet struct {
	expireAt time.Time
	scores   map[string]float64
}

func (z memoryZSet) expired(now time.Time) bool {
	return !z.expireAt.IsZero() && !now.Before(z.expireAt)
}

// memoryStore 进程内存实现，只在本实例可见（单实例部署）；过期项在访问或写满时清理
type memoryStore struct {
	items map[string]memoryItem
	zsets map[string]memoryZSet
	mu    sync.Mutex
}

func newMemoryStore() *memoryStore {
	return &memoryStore{
		items: map[string]memoryItem{},
		zsets: map[string]memoryZSet{},
	}
}

func expireAt(now time.Time, ttl time.Duration) time.Time {
	if ttl <= 0 {
		return time.Time{}
	}
	return now.Add(ttl)
}

// getLocked 读取未过期的条目（调用方持有锁），过期的顺带删除
func (m *memoryStore) getLocked(key string, now time.Time) (memoryItem, bool) {
	item, ok := m.items[key]
	if !ok {
		return memoryItem{}, false
	}
	if item.expired(now) {
		delete(m.items, key)
		return memoryItem{}, false
	}
	return item, true
}

func isProtectedMemoryKey(key string) bool {
	return strings.HasPrefix(key, "lock:") ||
		strings.HasPrefix(key, "lease") ||
		strings.HasPrefix(key, "rate_limit:") ||
		strings.HasPrefix(key, "task_round:") ||
		strings.HasPrefix(key, "storage_migration:") ||
		strings.HasPrefix(key, "ai_summary:") ||
		strings.HasPrefix(key, "edit_session:") ||
		strings.HasPrefix(key, "post:view_")
}

func (m *memoryStore) putLocked(key string, item memoryItem, now time.Time) {
	if _, exists := m.items[key]; !exists && strings.HasPrefix(key, "friend_avatar:") {
		avatarCount := 0
		for k, v := range m.items {
			if strings.HasPrefix(k, "friend_avatar:") {
				if v.expired(now) {
					delete(m.items, k)
				} else {
					avatarCount++
				}
			}
		}
		for k := range m.items {
			if avatarCount < memoryMaxAvatarItems {
				break
			}
			if strings.HasPrefix(k, "friend_avatar:") {
				delete(m.items, k)
				avatarCount--
			}
		}
	}
	if _, exists := m.items[key]; !exists && len(m.items) >= memoryMaxItems {
		for k, v := range m.items {
			if v.expired(now) {
				delete(m.items, k)
			}
		}
		// 先淘汰大体积友链头像缓存，再淘汰普通缓存，绝不误删锁、租约与限流计数
		for k := range m.items {
			if len(m.items) < memoryMaxItems {
				break
			}
			if strings.HasPrefix(k, "friend_avatar:") {
				delete(m.items, k)
			}
		}
		// 优先淘汰非锁/租约的普通缓存，防止写满时误删互斥锁、限流计数与任务令牌
		for k := range m.items {
			if len(m.items) < memoryMaxItems {
				break
			}
			if !isProtectedMemoryKey(k) {
				delete(m.items, k)
			}
		}
		for k := range m.items {
			if len(m.items) < memoryMaxItems {
				break
			}
			delete(m.items, k)
		}
	}
	delete(m.zsets, key)
	m.items[key] = item
}

func (m *memoryStore) Get(key string) (string, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	item, ok := m.getLocked(key, time.Now())
	return item.value, ok, nil
}

func (m *memoryStore) GetMany(keys ...string) (map[string]string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now()
	result := make(map[string]string, len(keys))
	for _, key := range keys {
		if item, ok := m.getLocked(key, now); ok {
			result[key] = item.value
		}
	}
	return result, nil
}

func (m *memoryStore) Set(key, value string, ttl time.Duration) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now()
	m.putLocked(key, memoryItem{value: value, expireAt: expireAt(now, ttl)}, now)
	return nil
}

func (m *memoryStore) SetNX(key, value string, ttl time.Duration) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now()
	if _, ok := m.getLocked(key, now); ok {
		return false, nil
	}
	if _, ok := m.getZSetLocked(key, now); ok {
		return false, nil
	}
	m.putLocked(key, memoryItem{value: value, expireAt: expireAt(now, ttl)}, now)
	return true, nil
}

func (m *memoryStore) Take(key string) (string, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	item, ok := m.getLocked(key, time.Now())
	if ok {
		delete(m.items, key)
	}
	return item.value, ok, nil
}

func (m *memoryStore) CompareAndDelete(key, value string) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	item, ok := m.getLocked(key, time.Now())
	if !ok || item.value != value {
		return false, nil
	}
	delete(m.items, key)
	return true, nil
}

func (m *memoryStore) Extend(key, value string, ttl time.Duration) (bool, error) {
	if ttl <= 0 {
		return false, nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now()
	item, ok := m.getLocked(key, now)
	if !ok || item.value != value {
		return false, nil
	}
	item.expireAt = expireAt(now, ttl)
	m.items[key] = item
	return true, nil
}

func (m *memoryStore) Delete(keys ...string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, key := range keys {
		delete(m.items, key)
		delete(m.zsets, key)
	}
	return nil
}

func (m *memoryStore) getZSetLocked(key string, now time.Time) (memoryZSet, bool) {
	zs, ok := m.zsets[key]
	if !ok {
		return memoryZSet{}, false
	}
	if zs.expired(now) {
		delete(m.zsets, key)
		return memoryZSet{}, false
	}
	return zs, true
}

func (m *memoryStore) ensureZSetCapLocked(now time.Time) {
	if len(m.zsets) < 4096 {
		return
	}
	for k, v := range m.zsets {
		if v.expired(now) {
			delete(m.zsets, k)
		}
	}
	for k := range m.zsets {
		if len(m.zsets) < 4096 {
			break
		}
		delete(m.zsets, k)
	}
}

func (m *memoryStore) ZAdd(key string, ttl time.Duration, members ...ZMember) error {
	if len(members) == 0 {
		return nil
	}
	if err := validateZMembers(members); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now()
	if _, isStr := m.getLocked(key, now); isStr {
		return errors.New("WRONGTYPE Operation against a key holding the wrong kind of value")
	}
	zs, ok := m.getZSetLocked(key, now)
	if !ok {
		m.ensureZSetCapLocked(now)
		zs = memoryZSet{scores: make(map[string]float64, len(members))}
	}
	for _, item := range members {
		zs.scores[item.Member] = item.Score
	}
	if ttl > 0 {
		zs.expireAt = expireAt(now, ttl)
	}
	m.zsets[key] = zs
	return nil
}

func (m *memoryStore) ZRem(key string, members ...string) error {
	if len(members) == 0 {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now()
	if _, isStr := m.getLocked(key, now); isStr {
		return errors.New("WRONGTYPE Operation against a key holding the wrong kind of value")
	}
	zs, ok := m.getZSetLocked(key, now)
	if !ok {
		return nil
	}
	for _, member := range members {
		delete(zs.scores, member)
	}
	if len(zs.scores) == 0 {
		delete(m.zsets, key)
		return nil
	}
	m.zsets[key] = zs
	return nil
}

func (m *memoryStore) ZReplace(key string, ttl time.Duration, members ...ZMember) error {
	if err := validateZMembers(members); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.items, key)
	if len(members) == 0 {
		delete(m.zsets, key)
		return nil
	}
	now := time.Now()
	if _, exists := m.zsets[key]; !exists {
		m.ensureZSetCapLocked(now)
	}
	scores := make(map[string]float64, len(members))
	for _, item := range members {
		scores[item.Member] = item.Score
	}
	m.zsets[key] = memoryZSet{
		expireAt: expireAt(now, ttl),
		scores:   scores,
	}
	return nil
}

func (m *memoryStore) ZRevRangeWithScores(key string, start, stop int64) ([]ZMember, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now()
	if _, isStr := m.getLocked(key, now); isStr {
		return nil, false, errors.New("WRONGTYPE Operation against a key holding the wrong kind of value")
	}
	zs, ok := m.getZSetLocked(key, now)
	if !ok {
		return nil, false, nil
	}
	list := make([]ZMember, 0, len(zs.scores))
	for member, score := range zs.scores {
		list = append(list, ZMember{Member: member, Score: score})
	}
	sortZMembersDesc(list)
	return sliceZRange(list, start, stop), true, nil
}

func (m *memoryStore) Incr(key string, ttl time.Duration) (int64, error) {
	return m.IncrBy(key, 1, ttl)
}

func (m *memoryStore) IncrBy(key string, delta int64, ttl time.Duration) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now()
	if item, ok := m.getLocked(key, now); ok {
		count, err := strconv.ParseInt(item.value, 10, 64)
		if err != nil {
			return 0, err
		}
		next := count + delta
		item.value = strconv.FormatInt(next, 10)
		m.items[key] = item
		return next, nil
	}
	m.putLocked(key, memoryItem{value: strconv.FormatInt(delta, 10), expireAt: expireAt(now, ttl)}, now)
	return delta, nil
}

func (m *memoryStore) GetByPrefix(prefix string) (map[string]string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now()
	result := map[string]string{}
	for key := range m.items {
		if !strings.HasPrefix(key, prefix) {
			continue
		}
		if item, ok := m.getLocked(key, now); ok {
			result[key] = item.value
		}
	}
	return result, nil
}

// Publish 单实例没有其他实例需要通知
func (m *memoryStore) Publish(string, string) error {
	return nil
}

func (m *memoryStore) Close() error {
	return nil
}
