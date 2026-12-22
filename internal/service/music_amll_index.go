package service

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/sirupsen/logrus"
	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/repo"
	"github.com/snowykami/neo-blog/pkg/cache"
	"github.com/snowykami/neo-blog/pkg/errs"
	"github.com/snowykami/neo-blog/pkg/sharedstate"
	"golang.org/x/sync/singleflight"
)

// AMLL TTML DB 多副本索引与不可变 raw-lyrics 缓存：
// - 词库仓库的 raw-lyrics/ 目录保留同一首歌的多份不同作者投稿（命名 <timestamp>-<authorId>-<rand>.ttml，内容永久不可变），
//   而 ncm-lyrics/{id}.ttml 与 qq-lyrics/{mid}.ttml 仅保留时间戳最新的一份副本。
// - 本文件维护基于 metadata/raw-lyrics-index.jsonl 的轻量索引（通过 sharedstate + Notify 跨多副本实例同步），
//   以及按 raw-lyrics 文件名寻址的两级缓存（cache.Tiered），供管理员发现、预览并在同曲多版本间固定全站歌词版本。

const (
	amllIndexVersionPath = "raw-lyrics/version.json"
	amllIndexJSONLPath   = "metadata/raw-lyrics-index.jsonl"
	amllIndexMaxBytes    = 16 << 20
	amllIndexTimeout     = 20 * time.Second
	amllIndexStateTTL    = 7 * 24 * time.Hour

	amllIndexDataKey       = "music:amll:index:data"
	amllIndexNotifyChannel = "music:amll:index"

	// 单个歌曲最多并发摘要解析的 AMLL 副本数，避免极端情况下扇出过多请求
	amllVariantSummaryLimit = 8
)

var (
	// 严格校验 raw-lyrics 文件名（<timestamp>-<authorId>-<rand>.ttml），杜绝路径穿越与非法路径注入
	amllRawFileRe = regexp.MustCompile(`^[0-9]+-[0-9]+-[A-Za-z0-9_-]+\.ttml$`)

	// AMLL 官方搜索 API（索引未预热或镜像拉取失败时的按需兜底），测试时可替换
	amllSearchAPIBase = "https://api.amll.dev/v1/lyrics/search"

	// raw-lyrics 文件内容缓存（按文件名寻址，内容不可变，走 L1 LRU + L2 Redis 并自动跨副本失效）
	musicRawTTMLCache = cache.NewTiered("music:ttml-raw", 500, 16<<20)

	// 进程内只读索引快照，通过 sharedstate.Notify 在多副本间保持同步
	amllIndexAtom  atomic.Pointer[amllIndexSnapshot]
	amllIndexGroup singleflight.Group
)

// amllVariantRecord 轻量索引中的单条 raw-lyrics 投稿元数据
type amllVariantRecord struct {
	File      string   `json:"f"`
	Author    string   `json:"a,omitempty"`
	Artists   []string `json:"r,omitempty"`
	CreatedAt int64    `json:"t"`
}

// amllIndexSnapshot 内存与共享状态中的紧凑索引快照：按网易云 ID、QQ mid 与文件名索引全部 raw-lyrics 投稿
type amllIndexSnapshot struct {
	ByNCM  map[string][]amllVariantRecord `json:"n"`
	ByQQ   map[string][]amllVariantRecord `json:"q"`
	ByFile map[string]amllVariantRecord   `json:"-"`
	Commit string                         `json:"c"`
}

func (s *amllIndexSnapshot) buildFileLookup() {
	if s == nil {
		return
	}
	byFile := make(map[string]amllVariantRecord, len(s.ByNCM))
	for _, list := range s.ByNCM {
		for _, item := range list {
			if _, exists := byFile[item.File]; !exists {
				byFile[item.File] = item
			}
		}
	}
	for _, list := range s.ByQQ {
		for _, item := range list {
			if _, exists := byFile[item.File]; !exists {
				byFile[item.File] = item
			}
		}
	}
	s.ByFile = byFile
}

// IsValidAMLLRawFile 校验文件名是否为合法的 AMLL raw-lyrics 文件名
func IsValidAMLLRawFile(file string) bool {
	return len(file) <= 128 && amllRawFileRe.MatchString(file)
}

// parseAMLLRawTimestamp 解析 raw-lyrics 文件名前缀中的毫秒时间戳
func parseAMLLRawTimestamp(file string) int64 {
	prefix, _, ok := strings.Cut(file, "-")
	if !ok {
		return 0
	}
	ts, err := strconv.ParseInt(prefix, 10, 64)
	if err != nil || ts < 0 {
		return 0
	}
	return ts
}

// ListenAMLLIndexChanges 订阅其他实例的 AMLL 索引更新广播，保持多副本本地只读快照同步
func ListenAMLLIndexChanges() {
	sharedstate.OnNotify(amllIndexNotifyChannel, func(_ string) {
		amllIndexAtom.Store(loadAMLLIndexFromSharedState())
	})
}

// SyncAMLLIndex 检查上游 version.json 的 commit，若已变化则拉取 raw-lyrics-index.jsonl、重建索引并同步到共享状态与全部实例
func SyncAMLLIndex(ctx context.Context) error {
	_, err, _ := amllIndexGroup.Do("sync", func() (any, error) {
		ctx, cancel := context.WithTimeout(ctx, amllIndexTimeout)
		defer cancel()
		release, err := sharedstate.Lock(ctx, amllIndexNotifyChannel, amllIndexTimeout)
		if err != nil {
			return nil, err
		}
		defer release()
		stored := loadAMLLIndexFromSharedState()
		// 同一镜像读取版本和正文，避免把滞后镜像的旧索引标成新版本。
		lastErr := errors.New("no amll mirrors configured")
		for i := len(musicTTMLMirrors) - 1; i >= 0; i-- {
			mirror := musicTTMLMirrors[i]
			attempt, stop := context.WithTimeout(ctx, 6*time.Second)
			commit, versionErr := fetchAMLLIndexCommit(attempt, mirror)
			if versionErr == nil && commit != "" && stored != nil && stored.Commit == commit {
				stop()
				amllIndexAtom.Store(stored)
				return stored, nil
			}
			raw, err := fetchURLBytes(attempt, mirror+"/"+amllIndexJSONLPath, amllIndexMaxBytes)
			stop()
			if err != nil {
				lastErr = err
				continue
			}
			snap, err := parseAMLLIndexJSONL(raw, commit)
			if err != nil {
				lastErr = err
				continue
			}
			if err := saveAMLLIndexToSharedState(snap); err != nil {
				return nil, err
			}
			amllIndexAtom.Store(snap)
			sharedstate.Notify(amllIndexNotifyChannel, snap.Commit)
			logrus.Infof("amll multi-variant index synced: commit=%s ncm=%d qq=%d", snap.Commit, len(snap.ByNCM), len(snap.ByQQ))
			return snap, nil
		}
		return nil, lastErr
	})
	return err
}

// getAMLLIndex 获取当前可用的 AMLL 多副本索引（进程内存 -> 共享状态 -> 按需同步）
func getAMLLIndex(ctx context.Context) *amllIndexSnapshot {
	if snap := amllIndexAtom.Load(); snap != nil {
		return snap
	}
	if snap := loadAMLLIndexFromSharedState(); snap != nil {
		amllIndexAtom.Store(snap)
		return snap
	}
	if err := SyncAMLLIndex(ctx); err != nil {
		logrus.Debugf("on-demand amll index sync failed: %v", err)
		return nil
	}
	return amllIndexAtom.Load()
}

// amllVariantAuthor 按文件名从已加载的索引中反查投稿作者（未加载或未收录时返回空）
func amllVariantAuthor(file string) string {
	snap := amllIndexAtom.Load()
	if snap == nil {
		snap = loadAMLLIndexFromSharedState()
		if snap != nil {
			amllIndexAtom.Store(snap)
		}
	}
	if snap == nil {
		return ""
	}
	return snap.ByFile[file].Author
}

// parseAMLLIndexJSONL 解析 AMLL 仓库的 metadata/raw-lyrics-index.jsonl 为紧凑快照
func parseAMLLIndexJSONL(data []byte, commit string) (*amllIndexSnapshot, error) {
	byNCM := map[string][]amllVariantRecord{}
	byQQ := map[string][]amllVariantRecord{}

	scanner := bufio.NewScanner(bytes.NewReader(data))
	scanner.Buffer(make([]byte, 0, 64<<10), 2<<20)

	type rawLine struct {
		RawLyricFile string              `json:"rawLyricFile"`
		Metadata     [][]json.RawMessage `json:"metadata"`
	}

	parsedCount := 0
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		var item rawLine
		if json.Unmarshal(line, &item) != nil || !IsValidAMLLRawFile(item.RawLyricFile) {
			continue
		}
		var ncmIDs, qqIDs, artists []string
		author := ""
		for _, pair := range item.Metadata {
			if len(pair) < 2 {
				continue
			}
			var key string
			var vals []string
			if json.Unmarshal(pair[0], &key) != nil || json.Unmarshal(pair[1], &vals) != nil {
				continue
			}
			switch key {
			case "ncmMusicId":
				ncmIDs = append(ncmIDs, vals...)
			case "qqMusicId":
				qqIDs = append(qqIDs, vals...)
			case "artists":
				artists = append(artists, vals...)
			case "ttmlAuthorGithubLogin":
				if author == "" && len(vals) > 0 {
					author = strings.TrimSpace(vals[0])
				}
			}
		}
		if len(ncmIDs) == 0 && len(qqIDs) == 0 {
			continue
		}
		rec := amllVariantRecord{
			File:      item.RawLyricFile,
			Author:    author,
			Artists:   dedupStrings(artists),
			CreatedAt: parseAMLLRawTimestamp(item.RawLyricFile),
		}
		for _, id := range dedupStrings(ncmIDs) {
			byNCM[id] = append(byNCM[id], rec)
		}
		for _, mid := range dedupStrings(qqIDs) {
			byQQ[mid] = append(byQQ[mid], rec)
		}
		parsedCount++
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	if parsedCount == 0 {
		return nil, errors.New("empty amll index")
	}

	sortVariants := func(m map[string][]amllVariantRecord) {
		for k, list := range m {
			sort.SliceStable(list, func(i, j int) bool {
				if list[i].CreatedAt != list[j].CreatedAt {
					return list[i].CreatedAt > list[j].CreatedAt
				}
				return list[i].File > list[j].File
			})
			m[k] = list
		}
	}
	sortVariants(byNCM)
	sortVariants(byQQ)

	snap := &amllIndexSnapshot{
		Commit: commit,
		ByNCM:  byNCM,
		ByQQ:   byQQ,
	}
	snap.buildFileLookup()
	return snap, nil
}

func dedupStrings(in []string) []string {
	if len(in) == 0 {
		return nil
	}
	seen := make(map[string]bool, len(in))
	out := make([]string, 0, len(in))
	for _, s := range in {
		s = strings.TrimSpace(s)
		if s == "" || seen[s] {
			continue
		}
		seen[s] = true
		out = append(out, s)
	}
	return out
}

func saveAMLLIndexToSharedState(snap *amllIndexSnapshot) error {
	rawJSON, err := json.Marshal(snap)
	if err != nil {
		return err
	}
	var buf bytes.Buffer
	gz, err := gzip.NewWriterLevel(&buf, gzip.BestSpeed)
	if err != nil {
		return err
	}
	if _, err := gz.Write(rawJSON); err != nil {
		_ = gz.Close()
		return err
	}
	if err := gz.Close(); err != nil {
		return err
	}
	encoded := base64.StdEncoding.EncodeToString(buf.Bytes())
	return sharedstate.Current().Set(amllIndexDataKey, encoded, amllIndexStateTTL)
}

func loadAMLLIndexFromSharedState() *amllIndexSnapshot {
	encoded, ok, err := sharedstate.Current().Get(amllIndexDataKey)
	if err != nil || !ok || encoded == "" {
		return nil
	}
	compressed, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return nil
	}
	gz, err := gzip.NewReader(bytes.NewReader(compressed))
	if err != nil {
		return nil
	}
	defer gz.Close()
	rawJSON, err := io.ReadAll(io.LimitReader(gz, amllIndexMaxBytes))
	if err != nil {
		return nil
	}
	var snap amllIndexSnapshot
	if json.Unmarshal(rawJSON, &snap) != nil || (len(snap.ByNCM) == 0 && len(snap.ByQQ) == 0) {
		return nil
	}
	snap.buildFileLookup()
	return &snap
}

func fetchAMLLIndexCommit(ctx context.Context, mirror string) (string, error) {
	data, err := fetchURLBytes(ctx, mirror+"/"+amllIndexVersionPath, 16<<10)
	if err != nil {
		return "", err
	}
	var info struct {
		Commit string `json:"commit"`
	}
	if err := json.Unmarshal(data, &info); err != nil {
		return "", err
	}
	return strings.TrimSpace(info.Commit), nil
}

func fetchURLBytes(ctx context.Context, u string, maxBytes int64) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "neo-blog")
	resp, err := musicTTMLClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, errors.New(resp.Status)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > maxBytes {
		return nil, errors.New("response exceeds size limit")
	}
	return data, nil
}

// probeRawTTML 拉取 AMLL TTML DB 中指定 raw-lyrics/{file} 副本；内容永久不可变，命中两级缓存直接返回
func probeRawTTML(ctx context.Context, file string) *ttmlProbe {
	if !IsValidAMLLRawFile(file) {
		return &ttmlProbe{miss: true}
	}
	cached, ok := cache.GetJSON[musicTTMLCacheEntry](musicRawTTMLCache, file)
	if ok && !lyricForced(ctx) {
		if cached.TTML == "" {
			if time.Now().Unix() < cached.MissUntil && !lyricRefreshing(ctx) {
				return &ttmlProbe{miss: true}
			}
		} else {
			// raw-lyrics 文件内容不可变，无需按 24h 复核
			return &ttmlProbe{ttml: cached.TTML}
		}
	}

	urls := amllTTMLURLs("raw-lyrics/" + file)
	value, _, _ := musicTTMLGroup.Do("raw:"+file, func() (any, error) {
		probe := fetchTTMLURLs(context.WithoutCancel(ctx), urls)
		switch {
		case probe == nil:
		case probe.ttml != "":
			cache.SetJSON(musicRawTTMLCache, file, ttmlCacheEntryOf(probe.ttml), musicTTMLHitTTL)
		case probe.miss:
			cache.SetJSON(musicRawTTMLCache, file, musicTTMLCacheEntry{MissUntil: time.Now().Add(musicTTMLMissTTL).Unix()}, musicTTMLMissTTL)
		}
		return probe, nil
	})
	probe, _ := value.(*ttmlProbe)
	if probe == nil && ok && cached.TTML != "" {
		return &ttmlProbe{ttml: cached.TTML}
	}
	return probe
}

// summarizeTTMLVariant 对单份 TTML 正文做轻量解析，产出供管理员对比选择的摘要
func summarizeTTMLVariant(raw string) *dto.MusicTTMLVariantSummaryDto {
	parsed := parseTTMLLyrics(raw)
	if len(parsed.Lines) == 0 {
		return nil
	}
	agents := len(parsed.Agents)
	if agents == 0 {
		agents = 1
	}
	hasBg := false
	for _, line := range parsed.Lines {
		if line.Background != nil {
			hasBg = true
			break
		}
	}
	return &dto.MusicTTMLVariantSummaryDto{
		Lines:           len(parsed.Lines),
		Agents:          agents,
		HasBg:           hasBg,
		HasTranslation:  parsed.HasTranslation,
		HasRomanization: parsed.HasRomanization,
		WordTimed:       parsed.WordTimed,
	}
}

// fallbackSearchAMLLVariants 共享索引不可用时，按歌曲名调用官方 api.amll.dev/v1/lyrics/search 兜底检索多副本
func (s *MusicService) fallbackSearchAMLLVariants(ctx context.Context, id int64, qqMID string) []dto.MusicTTMLVariantDto {
	if amllSearchAPIBase == "" {
		return nil
	}
	song, svcerr := s.GetSong(ctx, id)
	if svcerr != nil || song == nil || strings.TrimSpace(song.Name) == "" {
		return nil
	}
	endpoint := amllSearchAPIBase + "?q=" + url.QueryEscape(song.Name)
	searchCtx, cancel := context.WithTimeout(ctx, musicTTMLTimeout)
	defer cancel()
	data, err := fetchURLBytes(searchCtx, endpoint, 512<<10)
	if err != nil {
		logrus.Debugf("amll search api fallback failed: %v", err)
		return nil
	}
	var resp struct {
		Status int `json:"status"`
		Data   struct {
			Items []struct {
				Filename        string   `json:"filename"`
				CreatedAt       int64    `json:"createdAt"`
				ArtistNames     []string `json:"artistNames"`
				NcmMusicIDs     []string `json:"ncmMusicIds"`
				QQMusicIDs      []string `json:"qqMusicIds"`
				AuthorUsernames []string `json:"authorUsernames"`
			} `json:"items"`
		} `json:"data"`
	}
	if json.Unmarshal(data, &resp) != nil || resp.Status != http.StatusOK {
		return nil
	}
	ncmStr := strconv.FormatInt(id, 10)
	var out []dto.MusicTTMLVariantDto
	seen := map[string]bool{}
	for _, item := range resp.Data.Items {
		if !IsValidAMLLRawFile(item.Filename) || seen[item.Filename] {
			continue
		}
		platform := ""
		for _, nid := range item.NcmMusicIDs {
			if nid == ncmStr {
				platform = "ncm"
				break
			}
		}
		if platform == "" && qqMID != "" {
			for _, qid := range item.QQMusicIDs {
				if qid == qqMID {
					platform = "qq"
					break
				}
			}
		}
		if platform == "" {
			continue
		}
		seen[item.Filename] = true
		author := ""
		if len(item.AuthorUsernames) > 0 {
			author = strings.TrimSpace(item.AuthorUsernames[0])
		}
		createdAt := item.CreatedAt
		if createdAt == 0 {
			createdAt = parseAMLLRawTimestamp(item.Filename)
		}
		out = append(out, dto.MusicTTMLVariantDto{
			File:      item.Filename,
			CreatedAt: createdAt,
			Author:    author,
			Artists:   dedupStrings(item.ArtistNames),
			Platform:  platform,
		})
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].CreatedAt != out[j].CreatedAt {
			return out[i].CreatedAt > out[j].CreatedAt
		}
		return out[i].File > out[j].File
	})
	if len(out) > 0 {
		// 默认优先网易云对应的投稿，只有没匹配到时才取 QQ。
		selected := 0
		for i, item := range out {
			if item.Platform == "ncm" {
				selected = i
				break
			}
		}
		out[selected].IsDefault = true
	}
	return out
}

// GetTTMLVariants 列出某首歌在 AMLL TTML DB 中的全部可选副本与当前固定状态（仅管理员接口调用）
func (s *MusicService) GetTTMLVariants(ctx context.Context, id int64) (*dto.MusicTTMLVariantsDto, *errs.ServiceError) {
	if id <= 0 {
		return nil, errs.NewBadRequest("invalid_request_parameters")
	}
	var setting model.LyricSongSetting
	if err := repo.GetDB().WithContext(ctx).Where("song_id = ?", id).Limit(1).Find(&setting).Error; err != nil {
		return nil, errs.Internal("failed_to_get_target", err)
	}
	variants := s.songTTMLVariants(ctx, id)

	// 若当前已固定了某个不在列表中的合法副本（如上游删改），仍补一条让管理员可见并可取消
	if setting.PinnedTTMLFile != "" && IsValidAMLLRawFile(setting.PinnedTTMLFile) {
		found := false
		for _, v := range variants {
			if v.File == setting.PinnedTTMLFile {
				found = true
				break
			}
		}
		if !found {
			variants = append(variants, dto.MusicTTMLVariantDto{
				File:      setting.PinnedTTMLFile,
				CreatedAt: parseAMLLRawTimestamp(setting.PinnedTTMLFile),
				Author:    amllVariantAuthor(setting.PinnedTTMLFile),
				Platform:  "ncm",
			})
		}
	}

	// 多于 1 个副本或已固定副本时并发补齐轻量内容摘要（行数、声部数、是否含背景人声与翻译），便于管理员对比选择
	if len(variants) > 1 || setting.PinnedTTMLFile != "" {
		limit := min(len(variants), amllVariantSummaryLimit)
		var wg sync.WaitGroup
		for i := range limit {
			wg.Add(1)
			go func(idx int) {
				defer wg.Done()
				if probe := probeRawTTML(ctx, variants[idx].File); probe != nil && probe.ttml != "" {
					variants[idx].Summary = summarizeTTMLVariant(probe.ttml)
				}
			}(i)
		}
		wg.Wait()
	}

	if variants == nil {
		variants = []dto.MusicTTMLVariantDto{}
	}
	return &dto.MusicTTMLVariantsDto{
		PinnedFile: setting.PinnedTTMLFile,
		Variants:   variants,
	}, nil
}

func (s *MusicService) songTTMLVariants(ctx context.Context, id int64) []dto.MusicTTMLVariantDto {
	qqMID := ""
	if qq, _ := s.cachedQQLyric(ctx, id); qq != nil {
		qqMID = qq.SongMID
	}

	var variants []dto.MusicTTMLVariantDto
	if snap := getAMLLIndex(ctx); snap != nil {
		ncmKey := strconv.FormatInt(id, 10)
		seen := map[string]bool{}
		for i, rec := range snap.ByNCM[ncmKey] {
			seen[rec.File] = true
			variants = append(variants, dto.MusicTTMLVariantDto{
				File:      rec.File,
				CreatedAt: rec.CreatedAt,
				Author:    rec.Author,
				Artists:   rec.Artists,
				Platform:  "ncm",
				IsDefault: i == 0,
			})
		}
		if qqMID != "" {
			hasNCM := len(variants) > 0
			for i, rec := range snap.ByQQ[qqMID] {
				if seen[rec.File] {
					continue
				}
				seen[rec.File] = true
				variants = append(variants, dto.MusicTTMLVariantDto{
					File:      rec.File,
					CreatedAt: rec.CreatedAt,
					Author:    rec.Author,
					Artists:   rec.Artists,
					Platform:  "qq",
					IsDefault: !hasNCM && i == 0,
				})
			}
		}
	} else {
		variants = s.fallbackSearchAMLLVariants(ctx, id, qqMID)
	}

	return variants
}
