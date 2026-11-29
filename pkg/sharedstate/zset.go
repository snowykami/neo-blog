package sharedstate

import (
	"cmp"
	"errors"
	"math"
	"slices"
	"strings"
	"time"
)

// ErrInvalidZScore 有序集合分数不能为 NaN 或 ±Inf
var ErrInvalidZScore = errors.New("sharedstate: zset score must be finite")

// ZMember 有序集合（ZSet）成员及其分数；分数相同时按 Member 字典序逆序排列（与 Redis ZREVRANGE 语义一致）
type ZMember struct {
	Member string  `json:"member"`
	Score  float64 `json:"score"`
}

func validateZMembers(members []ZMember) error {
	for i := range members {
		if math.IsNaN(members[i].Score) || math.IsInf(members[i].Score, 0) {
			return ErrInvalidZScore
		}
	}
	return nil
}

type zsetStore interface {
	ZAdd(key string, ttl time.Duration, members ...ZMember) error
	ZRem(key string, members ...string) error
	ZReplace(key string, ttl time.Duration, members ...ZMember) error
	ZRevRangeWithScores(key string, start, stop int64) ([]ZMember, bool, error)
}

func sortZMembersDesc(list []ZMember) {
	slices.SortFunc(list, func(a, b ZMember) int {
		if c := cmp.Compare(b.Score, a.Score); c != 0 {
			return c
		}
		return strings.Compare(b.Member, a.Member)
	})
}

func sliceZRange(sorted []ZMember, start, stop int64) []ZMember {
	n := int64(len(sorted))
	if n == 0 {
		return []ZMember{}
	}
	if start < 0 {
		start = n + start
	}
	if stop < 0 {
		stop = n + stop
	}
	if start < 0 {
		start = 0
	}
	if start >= n || stop < start {
		return []ZMember{}
	}
	if stop >= n {
		stop = n - 1
	}
	out := make([]ZMember, stop-start+1)
	copy(out, sorted[start:stop+1])
	return out
}

// ZAdd 向有序集合写入或更新成员分数；ttl > 0 时同步刷新该有序集合键的过期时间
func ZAdd(key string, ttl time.Duration, members ...ZMember) error {
	if len(members) == 0 {
		return nil
	}
	if err := validateZMembers(members); err != nil {
		return err
	}
	s := Current()
	if zs, ok := s.(zsetStore); ok {
		return zs.ZAdd(key, ttl, members...)
	}
	// 兼容测试中注入的仅实现基础键值接口的自定义桩 Store
	fallbackKey := "zset_fallback:" + key
	scores := map[string]float64{}
	_, _ = GetJSON(fallbackKey, &scores)
	for _, m := range members {
		scores[m.Member] = m.Score
	}
	return SetJSON(fallbackKey, scores, ttl)
}

// ZRem 从有序集合中移除一个或多个成员
func ZRem(key string, members ...string) error {
	if len(members) == 0 {
		return nil
	}
	s := Current()
	if zs, ok := s.(zsetStore); ok {
		return zs.ZRem(key, members...)
	}
	fallbackKey := "zset_fallback:" + key
	scores := map[string]float64{}
	hit, err := GetJSON(fallbackKey, &scores)
	if err != nil || !hit {
		return err
	}
	for _, m := range members {
		delete(scores, m)
	}
	if len(scores) == 0 {
		return s.Delete(fallbackKey)
	}
	return SetJSON(fallbackKey, scores, 0)
}

// ZReplace 原子替换整个有序集合的成员与分数（members 为空时删除该键）
func ZReplace(key string, ttl time.Duration, members ...ZMember) error {
	if err := validateZMembers(members); err != nil {
		return err
	}
	s := Current()
	if zs, ok := s.(zsetStore); ok {
		return zs.ZReplace(key, ttl, members...)
	}
	fallbackKey := "zset_fallback:" + key
	if len(members) == 0 {
		return s.Delete(fallbackKey)
	}
	scores := make(map[string]float64, len(members))
	for _, m := range members {
		scores[m.Member] = m.Score
	}
	return SetJSON(fallbackKey, scores, ttl)
}

// ZRevRangeWithScores 按分数从高到低读取区间 [start, stop]（支持负数下标如 0, -1），第二个返回值标识该 ZSet 键是否存在
func ZRevRangeWithScores(key string, start, stop int64) ([]ZMember, bool, error) {
	s := Current()
	if zs, ok := s.(zsetStore); ok {
		return zs.ZRevRangeWithScores(key, start, stop)
	}
	fallbackKey := "zset_fallback:" + key
	scores := map[string]float64{}
	hit, err := GetJSON(fallbackKey, &scores)
	if err != nil || !hit {
		return nil, false, err
	}
	list := make([]ZMember, 0, len(scores))
	for member, score := range scores {
		list = append(list, ZMember{Member: member, Score: score})
	}
	sortZMembersDesc(list)
	return sliceZRange(list, start, stop), true, nil
}

// ZRevRange 按分数从高到低仅返回成员名列表及键是否存在标记
func ZRevRange(key string, start, stop int64) ([]string, bool, error) {
	items, exists, err := ZRevRangeWithScores(key, start, stop)
	if err != nil || !exists {
		return nil, exists, err
	}
	out := make([]string, len(items))
	for i := range items {
		out[i] = items[i].Member
	}
	return out, true, nil
}
