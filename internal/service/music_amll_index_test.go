package service

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/pkg/sharedstate"
)

const colorfulArrayV1DuetTTML = `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:amll="http://www.example.com/ns/amll" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" itunes:timing="Word"><head><metadata><ttm:agent type="person" xml:id="v1"/><ttm:agent type="other" xml:id="v2"/><amll:meta key="musicName" value="Colorful Array"/><amll:meta key="ncmMusicId" value="3330872139"/><amll:meta key="qqMusicId" value="002gms4n2lLtiI"/><amll:meta key="ttmlAuthorGithubLogin" value="dontknowhy"/></metadata></head><body dur="4:21.635"><div begin="6.900" end="4:21.635"><p begin="6.900" end="7.933" itunes:key="L1" ttm:agent="v2"><span begin="7.100" end="7.415">Hel</span><span begin="7.415" end="7.933">lo</span><span ttm:role="x-translation" xml:lang="zh-CN">你好</span></p><p begin="30.713" end="33.105" itunes:key="L2" ttm:agent="v1"><span begin="30.713" end="31.400">I'm</span> <span begin="31.400" end="33.105">here</span><span ttm:role="x-bg" begin="31.800" end="32.900"><span begin="31.800" end="32.900">(Free...)</span></span></p></div></body></tt>`

const colorfulArrayV2SoloTTML = `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:amll="http://www.example.com/ns/amll" xmlns:itunes="http://itunes.apple.com/lyric-ttml-extensions" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" itunes:timing="Word"><head><metadata><ttm:agent type="person" xml:id="v1"/><amll:meta key="musicName" value="Colorful Array"/><amll:meta key="ncmMusicId" value="3330872139"/><amll:meta key="qqMusicId" value="002gms4n2lLtiI"/><amll:meta key="ttmlAuthorGithubLogin" value="apoint123"/></metadata></head><body dur="4:21.705"><div begin="7.084" end="4:21.705"><p begin="7.084" end="10.811" itunes:key="L1" ttm:agent="v1"><span begin="7.084" end="8.018">Hello,</span> <span begin="8.514" end="10.811">today?</span><span ttm:role="x-bg" begin="9.000" end="10.500"><span begin="9.000" end="10.500">(Am I real?)</span><span ttm:role="x-translation" xml:lang="zh-CN">我是否存在？</span></span></p></div></body></tt>`

func resetAMLLIndexState(t *testing.T) {
	t.Helper()
	amllIndexAtom.Store(nil)
	musicRawTTMLCache.Clear()
	_ = sharedstate.Current().Delete(amllIndexDataKey)
	t.Cleanup(func() {
		amllIndexAtom.Store(nil)
		musicRawTTMLCache.Clear()
		_ = sharedstate.Current().Delete(amllIndexDataKey)
	})
}

func TestAMLLMultiVariantIndexAndPin(t *testing.T) {
	const (
		songID   = int64(3330872139)
		duetFile = "1769784694793-85813508-n2vWM5Jr.ttml"
		soloFile = "1771326376018-108002475-WqTEJiqP.ttml"
	)

	indexBody := strings.Join([]string{
		`{"metadata":[["artists",["Andrew Holmes","Neuro Sama","pb"]],["musicName",["Colorful Array"]],["ncmMusicId",["3330872139"]],["qqMusicId",["002gms4n2lLtiI"]],["ttmlAuthorGithubLogin",["dontknowhy"]]],"rawLyricFile":"` + duetFile + `"}`,
		`{"metadata":[["artists",["Neuro-sama"]],["musicName",["Colorful Array"]],["ncmMusicId",["3330872139"]],["qqMusicId",["002gms4n2lLtiI"]],["ttmlAuthorGithubLogin",["apoint123"]]],"rawLyricFile":"` + soloFile + `"}`,
	}, "\n")

	mirror := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/raw-lyrics/version.json":
			_, _ = w.Write([]byte(`{"commit":"abc12345","file_count":2}`))
		case "/metadata/raw-lyrics-index.jsonl":
			_, _ = w.Write([]byte(indexBody))
		case "/ncm-lyrics/3330872139.ttml":
			_, _ = w.Write([]byte(colorfulArrayV2SoloTTML))
		case "/raw-lyrics/" + duetFile:
			_, _ = w.Write([]byte(colorfulArrayV1DuetTTML))
		case "/raw-lyrics/" + soloFile:
			_, _ = w.Write([]byte(colorfulArrayV2SoloTTML))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(mirror.Close)

	custom := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(strings.Replace(testTTML, "hi", "custom-override", 1)))
	}))
	t.Cleanup(custom.Close)

	setupTTMLTest(t, custom.URL+"/", mirror.URL)
	resetAMLLIndexState(t)
	cached, _ := json.Marshal(musicQQCacheEntry{ExpiresAt: time.Now().Add(time.Hour).Unix()})
	musicQQCache.Put(uint(songID), cached, time.Hour)
	t.Cleanup(func() { musicQQCache.Clear() })

	// 1. 同步多副本索引，校验共享状态持久化与跨副本加载
	if err := SyncAMLLIndex(context.Background()); err != nil {
		t.Fatalf("SyncAMLLIndex failed: %v", err)
	}
	// 清空本地原子指针后应能直接从 sharedstate 恢复，模拟另一个多副本实例
	amllIndexAtom.Store(nil)
	restored := loadAMLLIndexFromSharedState()
	if restored == nil || restored.Commit != "abc12345" || len(restored.ByNCM["3330872139"]) != 2 {
		t.Fatalf("restored index = %+v", restored)
	}

	s := NewMusicService()
	// 2. 获取候选副本列表，按时间倒序排列（最新为默认），附带声部与背景摘要
	variantsResp, svcerr := s.GetTTMLVariants(context.Background(), songID)
	if svcerr != nil {
		t.Fatalf("GetTTMLVariants failed: %v", svcerr)
	}
	if len(variantsResp.Variants) != 2 {
		t.Fatalf("expected 2 variants, got %+v", variantsResp)
	}
	if variantsResp.Variants[0].File != soloFile || !variantsResp.Variants[0].IsDefault || variantsResp.Variants[0].Author != "apoint123" {
		t.Fatalf("first variant = %+v", variantsResp.Variants[0])
	}
	if variantsResp.Variants[0].Summary == nil || variantsResp.Variants[0].Summary.Agents != 1 || !variantsResp.Variants[0].Summary.HasBg || !variantsResp.Variants[0].Summary.HasTranslation {
		t.Fatalf("solo summary = %+v", variantsResp.Variants[0].Summary)
	}
	if variantsResp.Variants[1].File != duetFile || variantsResp.Variants[1].IsDefault || variantsResp.Variants[1].Author != "dontknowhy" {
		t.Fatalf("second variant = %+v", variantsResp.Variants[1])
	}
	if variantsResp.Variants[1].Summary == nil || variantsResp.Variants[1].Summary.Lines != 2 || variantsResp.Variants[1].Summary.Agents != 2 || !variantsResp.Variants[1].Summary.HasBg {
		t.Fatalf("duet summary = %+v", variantsResp.Variants[1].Summary)
	}

	// 3. 未固定副本时，全局自定义源优先（向后兼容 v1）
	gotDefault, svcerr := s.GetTTMLLyric(context.Background(), songID, "")
	if svcerr != nil || gotDefault.Source != musicTTMLSourceCustom {
		t.Fatalf("default auto should prefer custom source, got %+v, %v", gotDefault, svcerr)
	}

	// 4. 固定单曲 AMLL 副本后，优先于全局自定义源，并返回该副本文件内容与作者
	origFetch := lyricSourceFetch
	lyricSourceFetch = func(ms *MusicService, ctx context.Context, id int64, kind string) lyricSourceResult {
		if kind == "ttml" {
			return ms.fetchLyricSource(ctx, id, kind)
		}
		return lyricSourceResult{kind: kind, outcome: lyricOutcomeMiss}
	}
	t.Cleanup(func() { lyricSourceFetch = origFetch })

	version, svcerr := s.SaveLyricPin(context.Background(), songID, "ttml", duetFile)
	if svcerr != nil || version.Kind != "ttml" || version.Source != "ttml-amll" {
		t.Fatalf("SaveLyricPin duet = %+v, %v", version, svcerr)
	}
	settings, svcerr := s.GetLyricSettings(context.Background(), songID)
	if svcerr != nil || settings.Pin != "ttml" || settings.PinTTMLFile != duetFile {
		t.Fatalf("settings = %+v, %v", settings, svcerr)
	}
	gotPinned, svcerr := s.GetTTMLLyric(context.Background(), songID, "")
	if svcerr != nil || gotPinned.Source != musicTTMLSourceAMLL || gotPinned.File != duetFile || gotPinned.Author != "dontknowhy" || !strings.Contains(gotPinned.TTML, `ttm:agent="v2"`) {
		t.Fatalf("pinned ttml = %+v, %v", gotPinned, svcerr)
	}

	// 旧请求晚到或固定文件超时时，不能把默认版本或 QQ 附带的 TTML 写回快照。
	for _, result := range []lyricSourceResult{{data: gotDefault, outcome: lyricOutcomeHit}, {outcome: lyricOutcomeFailed}} {
		s.applyLyricVersion(context.Background(), songID, map[string]lyricSourceResult{
			"ttml": result,
			"qq":   {data: &dto.MusicQQLyricDto{TTML: colorfulArrayV2SoloTTML}, outcome: lyricOutcomeHit},
		}, true)
		snapshot, err := s.GetLyricCache(context.Background(), songID)
		if err != nil || snapshot.TTML == nil || snapshot.TTML.File != duetFile {
			t.Fatalf("stale snapshot: %+v, %v", snapshot, err)
		}
	}
	if _, err := s.SaveLyricPin(context.Background(), songID, "ttml", "111-222-other.ttml"); err == nil || err.Code != http.StatusBadRequest {
		t.Fatal("accepted unrelated file")
	}

	// 5. 拒绝非法文件名（防路径穿越）以及非 ttml 来源携带 ttml_file
	if _, svcerr := s.SaveLyricPin(context.Background(), songID, "ttml", "../secret.ttml"); svcerr == nil || svcerr.Code != http.StatusBadRequest {
		t.Fatalf("path traversal should be rejected, got %v", svcerr)
	}
	if _, svcerr := s.SaveLyricPin(context.Background(), songID, "ncm", duetFile); svcerr == nil || svcerr.Code != http.StatusBadRequest {
		t.Fatalf("ttml_file on non-ttml kind should be rejected, got %v", svcerr)
	}
	if _, svcerr := s.GetTTMLLyricFile(context.Background(), songID, "../etc/passwd"); svcerr == nil || svcerr.Code != http.StatusBadRequest {
		t.Fatalf("invalid raw file should be rejected, got %v", svcerr)
	}

	// 6. 取消固定后恢复默认行为
	if _, svcerr := s.SaveLyricPin(context.Background(), songID, ""); svcerr != nil {
		t.Fatalf("clear pin failed: %v", svcerr)
	}
	staleCtx := context.WithValue(context.Background(), lyricJobPinKey{}, duetFile)
	s.applyLyricVersion(staleCtx, songID, map[string]lyricSourceResult{
		"ttml": {outcome: lyricOutcomeFailed},
		"qq":   {data: &dto.MusicQQLyricDto{TTML: colorfulArrayV2SoloTTML}, outcome: lyricOutcomeHit},
	}, true)
	snapshot, err := s.GetLyricCache(context.Background(), songID)
	if err != nil || snapshot.TTML == nil || snapshot.TTML.Source != musicTTMLSourceCustom {
		t.Fatalf("stale job replaced default: %+v, %v", snapshot, err)
	}
	settings, _ = s.GetLyricSettings(context.Background(), songID)
	if settings.Pin != "" || settings.PinTTMLFile != "" {
		t.Fatalf("cleared settings = %+v", settings)
	}
}

func TestParseTTMLLyricsV1V2Compatibility(t *testing.T) {
	// 1. Colorful Array 双声部（v2 type="other" 先于 v1 type="person" 出场）
	duet := parseTTMLLyrics(colorfulArrayV1DuetTTML)
	if len(duet.Lines) != 2 || len(duet.Agents) != 2 {
		t.Fatalf("duet parsed = %+v", duet)
	}
	if duet.Agents[0].ID != "v1" || duet.Agents[1].ID != "v2" {
		t.Fatalf("agents order = %+v", duet.Agents)
	}
	if duet.Lines[0].Agent != "v2" || duet.Lines[0].Singer != lyricSingerSecond {
		t.Fatalf("first line should belong to secondary v2, got %+v", duet.Lines[0])
	}
	if duet.Lines[1].Agent != "v1" || duet.Lines[1].Singer != "" {
		t.Fatalf("second line should belong to primary v1, got %+v", duet.Lines[1])
	}

	// 2. 背景人声 x-bg 内部翻译计入 HasTranslation + 旧版 itunes-extensions 命名空间兼容
	solo := parseTTMLLyrics(colorfulArrayV2SoloTTML)
	if len(solo.Lines) != 1 || !solo.HasTranslation || solo.Lines[0].Background == nil {
		t.Fatalf("solo parsed = %+v", solo)
	}

	version := ttmlVersion(&dto.MusicLyricCacheDto{TTML: &dto.MusicTTMLDto{TTML: colorfulArrayV2SoloTTML}, Ncm: &dto.MusicLyricDto{Tlyric: &dto.MusicLyricPart{Lyric: "[00:07.084]主行译文"}}})
	if len(version.Translations) != 1 || version.Translations[0] != "主行译文" {
		t.Fatalf("missing main translation: %+v", version)
	}

	// 3. starry:extensions:v2 解析兼容
	payloadV2, _ := json.Marshal(map[string]any{
		"version": 2,
		"agents": []map[string]any{
			{"id": "v1", "kind": "person", "names": []map[string]any{{"text": "Neuro-sama", "kind": "full"}}, "color": "#ff66aa"},
			{"id": "v2", "kind": "person", "names": []map[string]any{{"text": "Evil Neuro", "kind": "full"}}, "color": "#44aaff"},
		},
		"lines": []map[string]any{
			{"key": "L1", "agentIDs": []string{"v2"}},
		},
	})
	ttmlWithV2Ext := `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:amll="http://www.example.com/ns/amll" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xmlns:ttm="http://www.w3.org/ns/ttml#metadata"><head><metadata><ttm:agent type="person" xml:id="v1"/><ttm:agent type="person" xml:id="v2"/><amll:meta key="starry:extensions:v2" value="` + base64.StdEncoding.EncodeToString(payloadV2) + `"/></metadata></head><body><div><p begin="1.000" end="2.000" itunes:key="L1" ttm:agent="v1"><span begin="1.000" end="2.000">Hello</span></p></div></body></tt>`
	root := parseTTMLTree(ttmlWithV2Ext)
	ext := readTTMLStarryExtensions(root)
	if ext == nil || len(ext.Agents) != 2 || ext.Agents[0].Name != "Neuro-sama" || ext.Agents[1].Name != "Evil Neuro" {
		t.Fatalf("starry extensions v2 = %+v", ext)
	}
	if line, ok := ext.LinesByKey["L1"]; !ok || line.AgentAttr != "v2" {
		t.Fatalf("starry extensions v2 line L1 = %+v", line)
	}
}
