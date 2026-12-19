package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/llmclient"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/repo"
	"github.com/snowykami/neo-blog/internal/tools"
	"github.com/snowykami/neo-blog/pkg/errs"
)

func setupMusicTranslationEnv(t *testing.T, tracks []dto.MusicTrackDto) {
	t.Helper()
	setupTTMLDB(t)
	resetLyricSharedState(t)

	for k, v := range map[string]any{
		"ai_api_base_url":  "https://example.com/v1",
		"ai_api_key":       "sk-test",
		"ai_model":         "test-model",
		"ncm_api_base_url": "https://ncm.example.com",
		"ncm_playlist_id":  12345,
	} {
		if err := repo.KV.SetKV(k, v); err != nil {
			t.Fatalf("set kv %s: %v", k, err)
		}
	}

	cfg := tools.GetNCMConfig()
	key := cfg.BaseURL + "\n" + cfg.Cookie + "\n" + "12345"
	if cfg.PlaylistID != 12345 {
		t.Fatalf("unexpected playlist id %d", cfg.PlaylistID)
	}
	storePlaylist(key, tracks)
	invalidateArticleSongs()

	t.Cleanup(func() {
		musicState.Lock()
		musicState.key = ""
		musicState.tracks = nil
		musicState.fetchedAt = time.Time{}
		musicState.Unlock()
		invalidateArticleSongs()
	})
}

func stubLyricTranslationService(t *testing.T, fn func(system, user string) (string, error)) (*atomic.Int32, func()) {
	t.Helper()
	orig := lyricTranslations
	origRetry := lyricTranslationRetryDelay
	lyricTranslationRetryDelay = 0
	done := make(chan struct{}, 8)
	var calls atomic.Int32

	svc := &lyricTranslationService{
		limiter:     &llmclient.Limiter{},
		concurrency: func() int { return 1 },
		complete: func(_ context.Context, _ tools.AIConfig, system, user string) (string, error) {
			calls.Add(1)
			return fn(system, user)
		},
		done: func() { done <- struct{}{} },
	}
	lyricTranslations = svc
	t.Cleanup(func() {
		lyricTranslations = orig
		lyricTranslationRetryDelay = origRetry
	})
	wait := func() {
		t.Helper()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Fatal("lyric translation job did not finish")
		}
	}
	return &calls, wait
}

func TestLyricTranslationLanguageDetection(t *testing.T) {
	if got := normalizeLyricLangTag("zh-Hant-TW"); got != "zh-tw" {
		t.Fatalf("zh-Hant-TW = %q", got)
	}
	if got := normalizeLyricLangTag("zh_CN"); got != "zh" {
		t.Fatalf("zh_CN = %q", got)
	}
	if got := normalizeLyricLangTag("ja-Latn"); got != "" {
		t.Fatalf("ja-Latn = %q, want empty", got)
	}
	if got := detectLyricTextLang([]string{"今天天氣真好，我們一起出發吧", "這是一段繁體中文測試"}, "zh"); got != "zh-tw" {
		t.Fatalf("traditional tagged zh = %q, want zh-tw", got)
	}
	if got := detectLyricTextLang([]string{"Hello world, I know you are there", "When the night falls on the city"}, "zh"); got != "en" {
		t.Fatalf("mis-tagged english = %q, want en", got)
	}
	if got := detectLyricTextLang([]string{"夜に駆ける君と僕"}, ""); got != "ja" {
		t.Fatalf("japanese = %q", got)
	}
	if got := detectLyricTextLang([]string{"사랑해 너를 기억해"}, ""); got != "ko" {
		t.Fatalf("korean = %q", got)
	}
}

func TestClassifyLyricVocalLineAndPrefix(t *testing.T) {
	if _, skip := classifyLyricVocalLine("李荣浩："); !skip {
		t.Fatal("standalone cue with empty rest should be skipped")
	}
	if _, skip := classifyLyricVocalLine("女："); !skip {
		t.Fatal("standalone short colon cue with empty rest should be skipped")
	}
	if _, skip := classifyLyricVocalLine("[Chorus]"); !skip {
		t.Fatal("square bracket section header should be skipped")
	}
	if _, skip := classifyLyricVocalLine("作词：方文山"); !skip {
		t.Fatal("credit line should be skipped")
	}
	if _, skip := classifyLyricVocalLine("纯音乐，请欣赏"); !skip {
		t.Fatal("instrumental line should be skipped")
	}

	// 去硬编码后，非空前缀行原文保留送给 AI，由提示词负责剥离发言人前缀
	vocal, skip := classifyLyricVocalLine("李荣浩：如果有一天我回到从前")
	if skip || vocal != "李荣浩：如果有一天我回到从前" {
		t.Fatalf("inline cue line = (%q, %v)", vocal, skip)
	}
	vocal, skip = classifyLyricVocalLine("汪：我是米开朗基罗")
	if skip || vocal != "汪：我是米开朗基罗" {
		t.Fatalf("surname abbrev cue line = (%q, %v)", vocal, skip)
	}
	// 普通歌词中的冒号同样完整保留
	vocal, skip = classifyLyricVocalLine("她问我：你明天还会回来吗")
	if skip || vocal != "她问我：你明天还会回来吗" {
		t.Fatalf("ordinary colon lyric = (%q, %v)", vocal, skip)
	}

	// 若 AI 仍原样带出原文前缀，兜底应按前缀长度剥离；普通叙事冒号句不误剥
	if leaked := stripLeakedCuePrefix("李荣浩：年少有为", "李荣浩：年少有为", "李荣浩：If I were young"); leaked != "If I were young" {
		t.Fatalf("stripLeakedCuePrefix same cue = %q", leaked)
	}
	if kept := stripLeakedCuePrefix("她问我：你明天还会回来吗", "她问我：你明天还会回来吗", "She asked me: will you come back tomorrow"); kept != "She asked me: will you come back tomorrow" {
		t.Fatalf("stripLeakedCuePrefix narrative colon should stay intact = %q", kept)
	}

	sysPrompt := buildLyricTranslationSystemPrompt("en", false)
	if !strings.Contains(sysPrompt, "汪：我是米开朗基罗") || !strings.Contains(sysPrompt, "NEVER") {
		t.Fatalf("translation system prompt should instruct stripping speaker prefix like 汪：: %s", sysPrompt)
	}
}

func TestSongAlreadyInTargetLang(t *testing.T) {
	// 纯日语（仅含 Oh yeah 简短拟声词）对 ja 判定为同语言，对 zh 需要翻译
	pureJa := []string{"Oh yeah", "君の名前を呼んでいる", "夜空に星が流れる"}
	if !songAlreadyInTargetLang(pureJa, "ja") {
		t.Fatal("pure ja with interjection should count as ja")
	}
	if songAlreadyInTargetLang(pureJa, "zh") {
		t.Fatal("pure ja should not count as zh")
	}

	// 日英混唱交由 AI 逐行判断，不应被整首跳过
	bilingualJaEn := []string{
		"君の名前を呼んでいる",
		"夜空に星が流れる",
		"Underneath the silver moonlight we are dancing all night long",
		"Hold me closer until the morning light breaks across the sky",
	}
	if songAlreadyInTargetLang(bilingualJaEn, "ja") {
		t.Fatal("bilingual ja+en should not short-circuit for ja")
	}
	if songAlreadyInTargetLang(bilingualJaEn, "en") {
		t.Fatal("bilingual ja+en should not short-circuit for en")
	}
	if songAlreadyInTargetLang(bilingualJaEn, "zh") {
		t.Fatal("bilingual ja+en should not short-circuit for zh")
	}
}

func TestParseTTMLTranslationLinesMultiLang(t *testing.T) {
	raw := `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:tts="http://www.w3.org/ns/ttml#styling" xmlns:itunes="http://music.apple.com/lyric-ttml-internal">
<head><metadata><iTunesMetadata xmlns="http://music.apple.com/lyric-ttml-internal">
<translations>
  <translation xml:lang="zh-Hans"><text for="L1">第一句<span ttm:role="x-bg">（和声）</span></text></translation>
  <translation xml:lang="en-US"><text for="L1">First line<span ttm:role="x-bg">(bg)</span></text></translation>
</translations>
</iTunesMetadata></metadata></head>
<body><div>
<p begin="00:01.000" end="00:05.000" itunes:key="L1"><span begin="00:01.500" end="00:03.000"><span tts:ruby="container"><span tts:ruby="base">君</span><span tts:ruby="text">きみ</span></span>と</span><span ttm:role="x-bg"><span begin="00:01.000" end="00:01.400">ooh</span></span></p>
<p begin="00:06.000" end="00:08.000"><span ttm:role="x-bg"><span begin="00:06.000" end="00:08.000">yeah yeah</span></span></p>
</div></body></tt>`

	got := parseTTMLTranslationLines(raw)
	if len(got) != 3 {
		t.Fatalf("len = %d, got %+v", len(got), got)
	}
	// bgStarts(1000) < mainStarts(1500) 且 x-bg 在前时？在 XML 中 x-bg 在主句后，因此按 main 再 bg 排序；仅 x-bg 的段落提升为主唱 (Bg=false)
	var foundMain, foundBg, foundPromoted bool
	for _, item := range got {
		switch {
		case item.Text == "君と" && !item.Bg:
			foundMain = true
			if item.BuiltInByLang["zh"] != "第一句" || item.BuiltInByLang["en"] != "First line" {
				t.Fatalf("main translations = %+v", item.BuiltInByLang)
			}
		case item.Text == "ooh" && item.Bg:
			foundBg = true
			if item.BuiltInByLang["zh"] != "（和声）" || item.BuiltInByLang["en"] != "(bg)" {
				t.Fatalf("bg translations = %+v", item.BuiltInByLang)
			}
		case item.Text == "yeah yeah" && !item.Bg:
			foundPromoted = true
		}
	}
	if !foundMain || !foundBg || !foundPromoted {
		t.Fatalf("missing line: main=%v bg=%v promoted=%v (%+v)", foundMain, foundBg, foundPromoted, got)
	}
}

func TestGetLyricTranslationsNativeAndRetranslateZhTW(t *testing.T) {
	track := dto.MusicTrackDto{ID: 101, Name: "Test Song", Artists: []string{"Alice"}}
	setupMusicTranslationEnv(t, []dto.MusicTrackDto{track})

	ncmEn := "[00:05.00]I walk alone tonight\n[00:10.00]Under the neon lights\n"
	ncmZh := "[00:05.00]今晚我独自走着\n[00:10.00]在霓虹灯光之下\n"
	stubLyricSources(t, map[string]lyricSourceResult{
		"ncm": {
			data: &dto.MusicLyricDto{
				Lrc:    lyricPart(ncmEn),
				Tlyric: lyricPart(ncmZh),
			},
			outcome: lyricOutcomeHit,
		},
	})

	var gotSystem, gotUser string
	calls, wait := stubLyricTranslationService(t, func(system, user string) (string, error) {
		gotSystem, gotUser = system, user
		return `{"lines":[{"i":1,"t":"今夜我獨自漫步"},{"i":2,"t":"在霓虹燈影之下"}]}`, nil
	})

	s := NewMusicService()
	ctx := context.Background()

	// 英文歌已有简体中文翻译 -> zh 访问直接命中原生，不调用 AI
	zhRes, svcerr := s.GetLyricTranslations(ctx, 101, "ncm-lrc", "zh")
	if svcerr != nil || zhRes.Status != "ready" || !zhRes.Native || calls.Load() != 0 {
		t.Fatalf("zh native = %+v, err=%v, calls=%d", zhRes, svcerr, calls.Load())
	}

	// 同首歌用 zh-tw 访问 -> 识别为简体而非繁中，触发 AI 地道繁中重译，且带原文(en)与参考译文(zh)
	twRes, svcerr := s.GetLyricTranslations(ctx, 101, "ncm-lrc", "zh-tw")
	if svcerr != nil || twRes.Status != "pending" {
		t.Fatalf("zh-tw first = %+v, err=%v", twRes, svcerr)
	}
	wait()

	if !strings.Contains(gotSystem, "繁體中文") || !strings.Contains(gotUser, `"orig_lang":"en"`) || !strings.Contains(gotUser, `"ref_lang":"zh"`) || !strings.Contains(gotUser, `"ref":"今晚我独自走着"`) {
		t.Fatalf("unexpected prompt:\nsystem=%s\nuser=%s", gotSystem, gotUser)
	}

	twReady, svcerr := s.GetLyricTranslations(ctx, 101, "ncm-lrc", "zh-tw")
	if svcerr != nil || twReady.Status != "ready" || twReady.Native || len(twReady.Lines) != 2 || twReady.Lines[0].Translation != "今夜我獨自漫步" {
		t.Fatalf("zh-tw ready = %+v, err=%v", twReady, svcerr)
	}
	if calls.Load() != 1 {
		t.Fatalf("expected 1 LLM call, got %d", calls.Load())
	}
}

func TestGetLyricTranslationsMultiSourceAndBorrowedRefAndCues(t *testing.T) {
	track := dto.MusicTrackDto{ID: 202, Name: "Bilingual", Artists: []string{"李荣浩"}}
	setupMusicTranslationEnv(t, []dto.MusicTrackDto{track})

	ttml := `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata">
<body><div>
<p begin="00:01.000" end="00:02.000"><span begin="00:01.000" end="00:02.000">李荣浩：</span></p>
<p begin="00:03.000" end="00:06.000"><span begin="00:03.000" end="00:06.000">李荣浩：君の名前を呼ぶ</span></p>
<p begin="00:07.000" end="00:10.000"><span begin="00:07.000" end="00:10.000">Hold my hand tonight</span></p>
<p begin="00:11.000" end="00:14.000"><span begin="00:11.000" end="00:14.000">君の名前を呼ぶ</span></p>
</div></body></tt>`

	ncmOrig := "[00:03.00]君の名前を呼ぶ\n[00:07.00]Hold my hand tonight\n"
	ncmZh := "[00:03.00]呼唤你的名字\n[00:07.00]今晚握紧我的手\n"
	ncm := &dto.MusicLyricDto{
		Lrc:    lyricPart(ncmOrig),
		Tlyric: lyricPart(ncmZh),
	}

	stubLyricSources(t, map[string]lyricSourceResult{
		"ttml": {data: &dto.MusicTTMLDto{Source: musicTTMLSourceAMLL, TTML: ttml}, outcome: lyricOutcomeHit},
		"ncm":  {data: ncm, outcome: lyricOutcomeHit},
	})

	var gotUser atomic.Value
	calls, wait := stubLyricTranslationService(t, func(_, user string) (string, error) {
		gotUser.Store(user)
		// 只给日语行返回英文译文；Hold my hand tonight 返回空字符串保留不译
		return `{"lines":[{"i":1,"t":"李荣浩：Calling your name"},{"i":2,"t":""},{"i":3,"t":"Calling your name"}]}`, nil
	})

	s := NewMusicService()
	ctx := context.Background()

	// 非白名单歌曲公开请求返回 404
	if _, svcerr := s.GetLyricTranslations(ctx, 9999, "ttml-amll", "en"); svcerr == nil || svcerr.Code != http.StatusNotFound {
		t.Fatalf("non-whitelisted song = %v", svcerr)
	}

	// TTML-AMLL 自身无翻译 -> 从 NCM 借用中文作参考译文并送去翻成 en
	res, svcerr := s.GetLyricTranslations(ctx, 202, "ttml-amll", "en")
	if svcerr != nil || res.Status != "pending" {
		t.Fatalf("ttml pending = %+v, err=%v", res, svcerr)
	}
	wait()

	prompt := gotUser.Load().(string)
	if !strings.Contains(prompt, `"orig":"李荣浩：君の名前を呼ぶ"`) || strings.Contains(prompt, `"orig":"李荣浩："`) {
		t.Fatalf("prompt should skip standalone cue line and keep non-empty inline prefix line for AI: %s", prompt)
	}
	if !strings.Contains(prompt, `"ref":"呼唤你的名字"`) {
		t.Fatalf("prompt should include borrowed ref translation: %s", prompt)
	}

	ready, svcerr := s.GetLyricTranslations(ctx, 202, "ttml-amll", "en")
	if svcerr != nil || ready.Status != "ready" {
		t.Fatalf("ttml ready = %+v, err=%v", ready, svcerr)
	}
	// 行 1 ("李荣浩：") 跳过，行 2 返回带回漏出前缀的译文被剥离且保留 origText，行 3 返回空被略过，行 4 为第 0 次出现
	wantLines := []dto.MusicLyricTranslationLine{
		{Text: "李荣浩：君の名前を呼ぶ", Occurrence: 0, Translation: "Calling your name"},
		{Text: "君の名前を呼ぶ", Occurrence: 0, Translation: "Calling your name"},
	}
	if !reflect.DeepEqual(ready.Lines, wantLines) {
		t.Fatalf("lines = %+v\nwant %+v", ready.Lines, wantLines)
	}

	// 同首歌的 ncm-lrc 是独立词源，尚未翻译到 en，应触发单独任务
	ncmRes, svcerr := s.GetLyricTranslations(ctx, 202, "ncm-lrc", "en")
	if svcerr != nil || ncmRes.Status != "pending" {
		t.Fatalf("ncm-lrc should be cached separately from ttml-amll: %+v, err=%v", ncmRes, svcerr)
	}
	wait()
	if calls.Load() != 2 {
		t.Fatalf("expected 2 separate LLM calls, got %d", calls.Load())
	}
}

func TestRefreshLyricTranslationsBypassCooldownAndOverwrite(t *testing.T) {
	track := dto.MusicTrackDto{ID: 303, Name: "Moon", Artists: []string{"Bob"}}
	setupMusicTranslationEnv(t, []dto.MusicTrackDto{track})
	stubLyricSources(t, map[string]lyricSourceResult{
		"ncm": {
			data:    &dto.MusicLyricDto{Lrc: lyricPart("[00:01.00]Moonlight shines\n[00:05.00]Shadows fade away\n")},
			outcome: lyricOutcomeHit,
		},
	})

	var fail atomic.Bool
	fail.Store(true)
	calls, wait := stubLyricTranslationService(t, func(_, _ string) (string, error) {
		if fail.Load() {
			return "", errors.New("upstream timeout")
		}
		return `{"lines":[{"i":1,"t":"月光照耀"},{"i":2,"t":"影が消える"}]}`, nil
	})

	s := NewMusicService()
	ctx := context.Background()

	// 首次失败后进入冷却期，再访问返回 404 不重试
	if _, svcerr := s.GetLyricTranslations(ctx, 303, "ncm-lrc", "zh"); svcerr != nil {
		t.Fatalf("first get = %v", svcerr)
	}
	wait()
	if _, svcerr := s.GetLyricTranslations(ctx, 303, "ncm-lrc", "zh"); svcerr == nil || svcerr.Code != http.StatusNotFound {
		t.Fatalf("cooldown get = %v", svcerr)
	}

	// 管理员刷新绕过冷却期并覆盖写入结果
	fail.Store(false)
	admin := &model.User{Username: "admin", Email: "a@example.com", Password: "x", Role: "admin"}
	if err := repo.GetDB().Create(admin).Error; err != nil {
		t.Fatal(err)
	}
	adminCtx := context.WithValue(context.Background(), "user_id", admin.ID)
	refreshed, svcerr := s.RefreshLyricTranslations(adminCtx, 303, "ncm-lrc", "zh")
	if svcerr != nil || refreshed.Status != "pending" {
		t.Fatalf("refresh = %+v, err=%v", refreshed, svcerr)
	}
	wait()

	ready, svcerr := s.GetLyricTranslations(ctx, 303, "ncm-lrc", "zh")
	if svcerr != nil || ready.Status != "ready" || len(ready.Lines) != 2 || ready.Lines[0].Translation != "月光照耀" {
		t.Fatalf("after refresh = %+v, err=%v", ready, svcerr)
	}
	if calls.Load() < 3 {
		t.Fatalf("expected retries + refresh calls, got %d", calls.Load())
	}

	// 纯中文歌访问 zh 直接返回 SameLanguage=true，不调 LLM
	beforeCalls := calls.Load()
	zhSongTrack := dto.MusicTrackDto{ID: 304, Name: "晴天", Artists: []string{"周杰伦"}}
	setupMusicTranslationEnv(t, []dto.MusicTrackDto{zhSongTrack})
	stubLyricSources(t, map[string]lyricSourceResult{
		"ncm": {
			data:    &dto.MusicLyricDto{Lrc: lyricPart("[00:01.00]故事的小黄花\n[00:05.00]从出生那年就飘着\n")},
			outcome: lyricOutcomeHit,
		},
	})
	sameRes, svcerr := s.GetLyricTranslations(ctx, 304, "ncm-lrc", "zh")
	if svcerr != nil || sameRes.Status != "ready" || !sameRes.SameLanguage || calls.Load() != beforeCalls {
		t.Fatalf("same lang = %+v, err=%v", sameRes, svcerr)
	}

	// 验证序列化格式与预期字段
	raw, _ := json.Marshal(ready)
	if !strings.Contains(string(raw), `"target_lang":"zh"`) {
		t.Fatalf("unexpected dto json: %s", raw)
	}
}

func TestLyricTranslationZHHKAndMixedScatDetection(t *testing.T) {
	// zh-HK / zh-MO / zh-Hant-HK 与 zh-TW 分开规范化
	if got := normalizeLyricLangTag("zh-HK"); got != "zh-hk" {
		t.Fatalf("zh-HK = %q", got)
	}
	if got := normalizeLyricLangTag("zh-MO"); got != "zh-hk" {
		t.Fatalf("zh-MO = %q", got)
	}
	if got := normalizeLyricLangTag("zh-Hant-HK"); got != "zh-hk" {
		t.Fatalf("zh-Hant-HK = %q", got)
	}
	if got := normalizeLyricLangTag("zh-Hant"); got != "zh-tw" {
		t.Fatalf("zh-Hant = %q", got)
	}

	// 纯中文 + 纯英文拟声词/哼唱（如 Pico bala-ba-ba-ba）判定为已属中文，不触发 AI
	pureChineseWithScat := []string{
		"Pico bala-ba-ba-ba",
		"Bibo bala-ba-ba-ba",
		"Dido bala-ba-ba-ba",
		"Nino na-ra-na-na-na",
		"叮咚 叮叮咚咚",
		"收到总部命令",
	}
	if !songAlreadyInTargetLang(pureChineseWithScat, "zh") {
		t.Fatal("pure Chinese + scat song should be treated as already in target language")
	}

	// 混有日语 semantic 句 + 行内拟声词 -> 需要 AI 逐行判断是否翻译/保留
	mixedWithJapanese := []string{
		"人は猫dala-da-da-da",
		"Pico bala-ba-ba-ba",
		"絶対にそう ny-ny-nya-nya-nya",
		"叮咚 叮叮咚咚",
		"收到总部命令",
	}
	if songAlreadyInTargetLang(mixedWithJapanese, "zh") {
		t.Fatal("Chinese song mixing Japanese semantic lines should trigger AI translation")
	}

	// 单行实质性英文句亦应触发 AI，且虚词英文句不误判为拟声词
	if songAlreadyInTargetLang([]string{"今晚的夜色真温柔", "Tell me why you never say goodbye"}, "zh") {
		t.Fatal("Chinese song with 1 substantive English line should trigger AI translation")
	}
	for _, englishLine := range []string{"No I love you", "In my heart", "To you"} {
		if isShortInterjectionLatin(englishLine) {
			t.Fatalf("%q should not be treated as pure scat/interjection", englishLine)
		}
	}

	// zh-hk 与 zh-tw 各自独立缓存并发送对应地区繁体提示词
	track := dto.MusicTrackDto{ID: 405, Name: "Harbour", Artists: []string{"Chan"}}
	setupMusicTranslationEnv(t, []dto.MusicTrackDto{track})
	stubLyricSources(t, map[string]lyricSourceResult{
		"ncm": {
			data: &dto.MusicLyricDto{
				Lrc:    lyricPart("[00:01.00]I take a taxi home\n[00:05.00]Night falls softly\n"),
				Tlyric: lyricPart("[00:01.00]我搭出租车回家\n[00:05.00]夜色温柔降临\n"),
			},
			outcome: lyricOutcomeHit,
		},
	})

	var prompts []string
	calls, wait := stubLyricTranslationService(t, func(system, _ string) (string, error) {
		prompts = append(prompts, system)
		if strings.Contains(system, "zh-hk") {
			return `{"lines":[{"i":1,"t":"我搭的士歸家"},{"i":2,"t":"夜幕輕柔降臨"}]}`, nil
		}
		return `{"lines":[{"i":1,"t":"我搭計程車回家"},{"i":2,"t":"夜幕輕柔降臨"}]}`, nil
	})

	s := NewMusicService()
	ctx := context.Background()

	if res, svcerr := s.GetLyricTranslations(ctx, 405, "ncm-lrc", "zh-hk"); svcerr != nil || res.Status != "pending" {
		t.Fatalf("zh-hk pending = %+v, err=%v", res, svcerr)
	}
	wait()
	hkReady, svcerr := s.GetLyricTranslations(ctx, 405, "ncm-lrc", "zh-hk")
	if svcerr != nil || hkReady.Status != "ready" || hkReady.Lines[0].Translation != "我搭的士歸家" {
		t.Fatalf("zh-hk ready = %+v, err=%v", hkReady, svcerr)
	}

	if res, svcerr := s.GetLyricTranslations(ctx, 405, "ncm-lrc", "zh-tw"); svcerr != nil || res.Status != "pending" {
		t.Fatalf("zh-tw pending = %+v, err=%v", res, svcerr)
	}
	wait()
	twReady, svcerr := s.GetLyricTranslations(ctx, 405, "ncm-lrc", "zh-tw")
	if svcerr != nil || twReady.Status != "ready" || twReady.Lines[0].Translation != "我搭計程車回家" {
		t.Fatalf("zh-tw ready = %+v, err=%v", twReady, svcerr)
	}
	if calls.Load() != 2 || !strings.Contains(prompts[0], "香港澳門繁體書面語") || !strings.Contains(prompts[1], "台灣繁體中文") {
		t.Fatalf("unexpected calls=%d prompts=%q", calls.Load(), prompts)
	}
}

func TestLyricTranslationWholeSongStreamPartialAndStaleRefresh(t *testing.T) {
	track := dto.MusicTrackDto{ID: 406, Name: "Long Ballad", Artists: []string{"Singer"}}
	setupMusicTranslationEnv(t, []dto.MusicTrackDto{track})

	var lrcBuilder strings.Builder
	for i := 1; i <= 35; i++ {
		min := i / 60
		sec := i % 60
		fmt.Fprintf(&lrcBuilder, "[%02d:%02d.00]English lyric line number %d\n", min, sec, i)
	}
	stubLyricSources(t, map[string]lyricSourceResult{
		"ncm": {
			data:    &dto.MusicLyricDto{Lrc: lyricPart(lrcBuilder.String())},
			outcome: lyricOutcomeHit,
		},
	})

	orig := lyricTranslations
	origRetry := lyricTranslationRetryDelay
	lyricTranslationRetryDelay = 0
	doneCh := make(chan struct{}, 8)
	firstBatchEmitted := make(chan struct{}, 4)
	releaseTail := make(chan struct{})
	var blockRefresh atomic.Bool
	releaseRefresh := make(chan struct{})
	refreshStarted := make(chan struct{}, 4)

	buildNDJSON := func(from, to int, prefix string) string {
		var b strings.Builder
		for i := from; i <= to; i++ {
			row, _ := json.Marshal(map[string]any{"i": i, "t": fmt.Sprintf("%s%d", prefix, i)})
			b.Write(row)
			b.WriteByte('\n')
		}
		return b.String()
	}

	var calls atomic.Int32
	svc := &lyricTranslationService{
		name:        "test_tr_partial_" + t.Name(),
		limiter:     &llmclient.Limiter{},
		concurrency: func() int { return 3 },
		stream: func(_ context.Context, _ tools.AIConfig, _, user string, onChunk func(content string) error) error {
			calls.Add(1)
			if blockRefresh.Load() {
				select {
				case refreshStarted <- struct{}{}:
				default:
				}
				<-releaseRefresh
				return onChunk(buildNDJSON(1, 35, "新版译文"))
			}
			// 整篇一次性喂给大模型（包含第 1 行与第 35 行），不再拆块调用
			if !strings.Contains(user, `"i":1,`) || !strings.Contains(user, `"i":35,`) {
				t.Errorf("whole-song prompt should include lines 1..35 in single request: %s", user)
			}
			if err := onChunk(buildNDJSON(1, 24, "首屏译文")); err != nil {
				return err
			}
			select {
			case firstBatchEmitted <- struct{}{}:
			default:
			}
			<-releaseTail
			return onChunk(buildNDJSON(25, 35, "后续译文"))
		},
		done: func() { doneCh <- struct{}{} },
	}
	lyricTranslations = svc
	t.Cleanup(func() {
		lyricTranslations = orig
		lyricTranslationRetryDelay = origRetry
	})

	s := NewMusicService()
	ctx := context.Background()

	first, svcerr := s.GetLyricTranslations(ctx, 406, "ncm-lrc", "zh")
	if svcerr != nil || first.Status != "pending" {
		t.Fatalf("first get = %+v, err=%v", first, svcerr)
	}

	<-firstBatchEmitted
	var partial *dto.MusicLyricTranslationsDto
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		cur, err := s.GetLyricTranslations(ctx, 406, "ncm-lrc", "zh")
		if err == nil && cur.Status == "pending" && len(cur.Lines) == 24 {
			partial = cur
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if partial == nil || partial.Lines[0].Translation != "首屏译文1" {
		close(releaseTail)
		t.Fatalf("expected 24 partial translation lines while stream mid-flight, got %+v", partial)
	}

	close(releaseTail)
	<-doneCh

	ready, svcerr := s.GetLyricTranslations(ctx, 406, "ncm-lrc", "zh")
	if svcerr != nil || ready.Status != "ready" || ready.Stale || len(ready.Lines) != 35 || ready.Lines[34].Translation != "后续译文35" || calls.Load() != 1 {
		t.Fatalf("ready = %+v, err=%v, calls=%d", ready, svcerr, calls.Load())
	}

	// 已有缓存时管理员刷新：返回 ready + stale=true，且刷新完成前保持 stale=true
	admin := &model.User{Username: "admin_tr", Email: "atr@example.com", Password: "x", Role: "admin"}
	if err := repo.GetDB().Create(admin).Error; err != nil {
		t.Fatal(err)
	}
	adminCtx := context.WithValue(context.Background(), "user_id", admin.ID)
	blockRefresh.Store(true)
	refreshed, svcerr := s.RefreshLyricTranslations(adminCtx, 406, "ncm-lrc", "zh")
	if svcerr != nil || refreshed.Status != "ready" || !refreshed.Stale || len(refreshed.Lines) != 35 {
		close(releaseRefresh)
		t.Fatalf("refresh with cache = %+v, err=%v", refreshed, svcerr)
	}
	<-refreshStarted
	polling, svcerr := s.GetLyricTranslations(ctx, 406, "ncm-lrc", "zh")
	if svcerr != nil || polling.Status != "ready" || !polling.Stale {
		close(releaseRefresh)
		t.Fatalf("polling during refresh should set Stale=true, got %+v, err=%v", polling, svcerr)
	}
	close(releaseRefresh)
	<-doneCh
	settled, svcerr := s.GetLyricTranslations(ctx, 406, "ncm-lrc", "zh")
	if svcerr != nil || settled.Status != "ready" || settled.Stale || settled.Lines[0].Translation != "新版译文1" {
		t.Fatalf("after refresh completed, Stale should be false with new lines: %+v, err=%v", settled, svcerr)
	}
}

func TestDetectLangScriptCrossCheckAndWrongScriptRetry(t *testing.T) {
	// 显式标注错位时以实际文字脚本交叉校验为准
	if got := detectLyricTextLang([]string{"今晚的夜色真温柔", "我想牵着你的手散步"}, "ja"); got != "zh" {
		t.Fatalf("chinese lyrics mistagged as ja = %q, want zh", got)
	}
	if got := detectLyricTextLang([]string{"今夜の風がとても優しい", "君の手を繋いで歩きたい"}, "zh"); got != "ja" {
		t.Fatalf("japanese lyrics mistagged as zh = %q, want ja", got)
	}

	track := dto.MusicTrackDto{ID: 501, Name: "温柔夜色", Artists: []string{"陈奕迅"}}
	setupMusicTranslationEnv(t, []dto.MusicTrackDto{track})
	stubLyricSources(t, map[string]lyricSourceResult{
		"ncm": {
			data: &dto.MusicLyricDto{
				Lrc: lyricPart("[00:01.00]今晚的夜色真的好温柔\n[00:05.00]我想牵着你的手一起走\n"),
			},
			outcome: lyricOutcomeHit,
		},
	})

	calls, wait := stubLyricTranslationService(t, func(_, user string) (string, error) {
		if !strings.Contains(user, "CRITICAL RETRY NOTICE") {
			// 第 1 次故意误返回全中文，应触发脚本校验失败并重试
			return `{"lines":[{"i":1,"t":"今晚的夜色真的好温柔"},{"i":2,"t":"我想牵着你的手一起走"}]}`, nil
		}
		return `{"lines":[{"i":1,"t":"今夜の夜空は本当に優しい"},{"i":2,"t":"君の手を繋いで一緒に歩きたい"}]}`, nil
	})

	s := NewMusicService()
	ctx := context.Background()
	res, svcerr := s.GetLyricTranslations(ctx, 501, "ncm-lrc", "ja")
	if svcerr != nil || res.Status != "pending" {
		t.Fatalf("first get = %+v, err=%v", res, svcerr)
	}
	wait()

	ready, svcerr := s.GetLyricTranslations(ctx, 501, "ncm-lrc", "ja")
	if svcerr != nil || ready.Status != "ready" || len(ready.Lines) != 2 {
		t.Fatalf("ready = %+v, err=%v", ready, svcerr)
	}
	if ready.Lines[0].Translation != "今夜の夜空は本当に優しい" {
		t.Fatalf("retried ja translation = %q", ready.Lines[0].Translation)
	}
	if calls.Load() != 2 {
		t.Fatalf("expected retry after wrong script output (calls=2), got %d", calls.Load())
	}
}

func TestClassicalChineseAndHintCreditLines(t *testing.T) {
	pipaxing := []string{
		"浔阳江头夜送客",
		"枫叶荻花秋瑟瑟",
		"主人下马客在船",
		"举酒欲饮无管弦",
		"醉不成欢惨将别",
		"别时茫茫江浸月",
		"忽闻水上琵琶声",
		"主人忘归客不发",
	}
	if !songHasClassicalChinese(pipaxing) || songAlreadyInTargetLang(pipaxing, "zh") {
		t.Fatal("full classical poem should trigger vernacular translation under zh")
	}

	gufeng := []string{
		"恰似故人踏月归来",
		"与君共饮此杯中酒",
		"我们一起笑着奔向明天",
		"阳光洒在肩上",
	}
	if !songHasClassicalChinese(gufeng) || songAlreadyInTargetLang(gufeng, "zh") {
		t.Fatal("semi-classical gufeng lyrics should trigger classical mode")
	}

	modern := []string{
		"我好想你",
		"你在我身边",
		"阳光洒在肩上",
		"风吹过窗台",
	}
	if songHasClassicalChinese(modern) || !songAlreadyInTargetLang(modern, "zh") {
		t.Fatal("plain modern Chinese lyrics should stay in target lang")
	}

	// 验证古典诗词歌曲走 zh 白话翻译 + Hint 署名行保留冒号前缀且进入翻译输入
	track := dto.MusicTrackDto{ID: 502, Name: "琵琶行", Artists: []string{"奇然"}}
	setupMusicTranslationEnv(t, []dto.MusicTrackDto{track})
	stubLyricSources(t, map[string]lyricSourceResult{
		"ttml": {
			data: &dto.MusicTTMLDto{
				TTML: "<tt xmlns=\"http://www.w3.org/ns/ttml\"><body><div><p begin=\"00:01.000\" end=\"00:03.000\">作词：白居易</p><p begin=\"00:04.000\" end=\"00:07.000\">浔阳江头夜送客</p><p begin=\"00:08.000\" end=\"00:11.000\">枫叶荻花秋瑟瑟</p><p begin=\"00:12.000\" end=\"00:15.000\">主人下马客在船</p><p begin=\"00:16.000\" end=\"00:19.000\">忽闻水上琵琶声</p></div></body></tt>",
			},
			outcome: lyricOutcomeHit,
		},
	})

	var gotUser atomic.Value
	calls, wait := stubLyricTranslationService(t, func(_, user string) (string, error) {
		gotUser.Store(user)
		return `{"lines":[{"i":1,"t":"原作：白居易（唐）"},{"i":2,"t":"深夜在浔阳江边送别友人"},{"i":3,"t":"秋风吹过枫叶与芦荻沙沙作响"},{"i":4,"t":"主人下马与客人同上小船"},{"i":5,"t":"忽然听见江面上传来琵琶声"}]}`, nil
	})

	s := NewMusicService()
	ctx := context.Background()
	res, svcerr := s.GetLyricTranslations(ctx, 502, "ttml-amll", "zh")
	if svcerr != nil || res.Status != "pending" {
		t.Fatalf("first get = %+v, err=%v", res, svcerr)
	}
	wait()

	prompt := gotUser.Load().(string)
	if !strings.Contains(prompt, "作词：白居易") {
		t.Fatalf("hint credit line should be passed to LLM prompt: %s", prompt)
	}
	if !strings.Contains(prompt, `"hint":true`) {
		t.Fatalf("hint credit line should carry hint flag: %s", prompt)
	}
	if !strings.Contains(prompt, `"classical_mode":true`) {
		t.Fatalf("classical mode flag missing in prompt: %s", prompt)
	}
	ready, svcerr := s.GetLyricTranslations(ctx, 502, "ttml-amll", "zh")
	if svcerr != nil || ready.Status != "ready" || ready.SameLanguage || calls.Load() != 1 {
		t.Fatalf("ready = %+v, err=%v, calls=%d", ready, svcerr, calls.Load())
	}
	if len(ready.Lines) != 5 || ready.Lines[0].Translation != "原作：白居易（唐）" {
		t.Fatalf("hint translation should keep colon attribution intact: %+v", ready.Lines)
	}
}

func TestConlangRefBorrowingWithOffsetAndPromptRules(t *testing.T) {
	// 含偶发单字母词的拉丁字母造语（如 LaVI-Bavellabion）不得误判为 en
	conlangLines := []string{
		"LaVI-Bavellabion",
		"A kalima sora no mi",
		"Feli vanna doris",
	}
	if got := detectLyricTextLang(conlangLines, ""); got != "other" {
		t.Fatalf("conlang lines = %q, want other", got)
	}
	if songAlreadyInTargetLang(conlangLines, "en") {
		t.Fatal("conlang lines should not skip en translation")
	}

	// 验证 system prompt 包含造语参考、文化语境、跨句串句、特有名词规范及情感保留指令，且禁止额外注释
	sys := buildLyricTranslationSystemPrompt("en", true)
	for _, want := range []string{"LaVI-Bavellabion", "kawaii", "Genshin Impact", "春风吹不倒", "parenthetical"} {
		if !strings.Contains(sys, want) {
			t.Fatalf("system prompt missing %q", want)
		}
	}
	if !strings.Contains(sys, "Do not add parenthetical notes") || strings.Contains(sys, "kawaii (cute)") {
		t.Fatal("system prompt must keep explanations out of subtitles")
	}

	// 验证 TTML 造语歌词与 NCM 偏移 3 秒时仍能按原文归一化匹配借到中文参考译文，并在 en 下完成翻译
	track := dto.MusicTrackDto{ID: 503, Name: "LaVI-Bavellabion", Artists: []string{"Fictional"}}
	setupMusicTranslationEnv(t, []dto.MusicTrackDto{track})
	stubLyricSources(t, map[string]lyricSourceResult{
		"ttml": {
			data: &dto.MusicTTMLDto{
				Source: musicTTMLSourceAMLL,
				TTML:   `<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="00:05.000" end="00:08.000">LaVI-Bavellabion</p><p begin="00:11.000" end="00:14.000">Kala miya doris</p></div></body></tt>`,
			},
			outcome: lyricOutcomeHit,
		},
		"ncm": {
			data: &dto.MusicLyricDto{
				Lrc:    lyricPart("[00:02.00]LaVI-Bavellabion\n[00:08.00]Kala miya doris\n"),
				Tlyric: lyricPart("[00:02.00]圣光启迪万物\n[00:08.00]静候晨曦破晓\n"),
			},
			outcome: lyricOutcomeHit,
		},
	})

	var gotUser atomic.Value
	calls, wait := stubLyricTranslationService(t, func(_, user string) (string, error) {
		gotUser.Store(user)
		return `{"lines":[{"i":1,"t":"Sacred light awakens all things"},{"i":2,"t":"Awaiting the break of dawn"}]}`, nil
	})

	s := NewMusicService()
	ctx := context.Background()
	res, svcerr := s.GetLyricTranslations(ctx, 503, "ttml-amll", "en")
	if svcerr != nil || res.Status != "pending" {
		t.Fatalf("first get = %+v, err=%v", res, svcerr)
	}
	wait()

	prompt := gotUser.Load().(string)
	if !strings.Contains(prompt, `"ref":"圣光启迪万物"`) || !strings.Contains(prompt, `"ref":"静候晨曦破晓"`) {
		t.Fatalf("offset donor ref should be matched via text fallback: %s", prompt)
	}
	ready, svcerr := s.GetLyricTranslations(ctx, 503, "ttml-amll", "en")
	if svcerr != nil || ready.Status != "ready" || ready.SameLanguage || calls.Load() != 1 {
		t.Fatalf("ready = %+v, err=%v, calls=%d", ready, svcerr, calls.Load())
	}
	if len(ready.Lines) != 2 || ready.Lines[0].Translation != "Sacred light awakens all things" {
		t.Fatalf("unexpected translated conlang lines: %+v", ready.Lines)
	}
}

func TestStreamLyricTranslationsSingleProducerMultiConsumerAndReplay(t *testing.T) {
	track := dto.MusicTrackDto{ID: 504, Name: "Streamed Harmony", Artists: []string{"Artist"}}
	setupMusicTranslationEnv(t, []dto.MusicTrackDto{track})

	lrc := "[00:01.00]Line one\n[00:03.00]Line two\n[00:05.00]Line three\n[00:07.00]Line four\n"
	stubLyricSources(t, map[string]lyricSourceResult{
		"ncm": {
			data:    &dto.MusicLyricDto{Lrc: lyricPart(lrc)},
			outcome: lyricOutcomeHit,
		},
	})

	orig := lyricTranslations
	origRetry := lyricTranslationRetryDelay
	lyricTranslationRetryDelay = 0

	var calls atomic.Int32
	doneCh := make(chan struct{}, 4)
	firstTwoSent := make(chan struct{}, 1)
	releaseTail := make(chan struct{})

	svc := &lyricTranslationService{
		name:        "test_tr_stream_" + t.Name(),
		limiter:     &llmclient.Limiter{},
		concurrency: func() int { return 2 },
		stream: func(_ context.Context, _ tools.AIConfig, _, _ string, onChunk func(content string) error) error {
			calls.Add(1)
			// 刻意按半截 JSON 分片推送，验证 ndjsonLineScanner 对任意字节边界拆包的能力
			for _, chunk := range []string{
				"```json\n{\"i\":1,\"t\":\"译",
				"文一\"}\n{\"i\":2,\"t\":\"译文二\"}\n",
			} {
				if err := onChunk(chunk); err != nil {
					return err
				}
			}
			select {
			case firstTwoSent <- struct{}{}:
			default:
			}
			<-releaseTail
			return onChunk("{\"i\":3,\"t\":\"译文三\"}\n{\"i\":4,\"t\":\"译文四\"}\n```")
		},
		done: func() { doneCh <- struct{}{} },
	}
	lyricTranslations = svc
	t.Cleanup(func() {
		lyricTranslations = orig
		lyricTranslationRetryDelay = origRetry
	})

	type recordedEvent struct {
		name string
		raw  string
	}
	runClient := func(id int, onEvent func(name string, data any)) ([]recordedEvent, *errs.ServiceError) {
		var mu sync.Mutex
		var events []recordedEvent
		svcerr := NewMusicService().StreamLyricTranslations(
			context.Background(),
			504,
			"ncm-lrc",
			"zh",
			func() {},
			func(event string, data any) error {
				raw, _ := json.Marshal(data)
				mu.Lock()
				events = append(events, recordedEvent{name: event, raw: string(raw)})
				mu.Unlock()
				if onEvent != nil {
					onEvent(event, data)
				}
				return nil
			},
		)
		return events, svcerr
	}

	var client1Events, client2Events, client3Events []recordedEvent
	var client1Err, client2Err, client3Err *errs.ServiceError
	var client1Count, client2Count atomic.Int32
	bothGotTwo := make(chan struct{}, 1)
	countLines := func(counter *atomic.Int32, name string, data any) {
		switch name {
		case "line":
			counter.Add(1)
		case "replay":
			if lines, ok := data.([]dto.MusicLyricTranslationLine); ok {
				counter.Add(int32(len(lines)))
			}
		}
		if client1Count.Load() >= 2 && client2Count.Load() >= 2 {
			select {
			case bothGotTwo <- struct{}{}:
			default:
			}
		}
	}

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		client1Events, client1Err = runClient(1, func(name string, data any) {
			countLines(&client1Count, name, data)
		})
	}()
	go func() {
		defer wg.Done()
		client2Events, client2Err = runClient(2, func(name string, data any) {
			countLines(&client2Count, name, data)
		})
	}()

	<-firstTwoSent
	select {
	case <-bothGotTwo:
	case <-time.After(3 * time.Second):
		close(releaseTail)
		t.Fatal("initial clients did not receive first 2 lines in time")
	}

	// 中途加入第 3 个消费者：应先一次性收到 replay（前 2 行），再无缝收到第 3、4 行 line 事件
	client3Replayed := make(chan struct{}, 1)
	wg.Add(1)
	go func() {
		defer wg.Done()
		client3Events, client3Err = runClient(3, func(name string, _ any) {
			if name == "replay" {
				select {
				case client3Replayed <- struct{}{}:
				default:
				}
			}
		})
	}()

	select {
	case <-client3Replayed:
	case <-time.After(3 * time.Second):
		close(releaseTail)
		t.Fatal("late joiner did not receive replay event in time")
	}
	close(releaseTail)
	<-doneCh
	wg.Wait()

	if calls.Load() != 1 {
		t.Fatalf("expected single LLM call across 3 consumers, got %d", calls.Load())
	}
	for idx, err := range []*errs.ServiceError{client1Err, client2Err, client3Err} {
		if err != nil {
			t.Fatalf("client %d returned unexpected error: %v", idx+1, err)
		}
	}

	extractLines := func(events []recordedEvent) (replay []dto.MusicLyricTranslationLine, streamed []dto.MusicLyricTranslationLine, doneCount int) {
		for _, ev := range events {
			switch ev.name {
			case "replay":
				_ = json.Unmarshal([]byte(ev.raw), &replay)
			case "line":
				var line dto.MusicLyricTranslationLine
				_ = json.Unmarshal([]byte(ev.raw), &line)
				streamed = append(streamed, line)
			case "done":
				doneCount++
			}
		}
		return replay, streamed, doneCount
	}

	r1, s1, d1 := extractLines(client1Events)
	r2, s2, d2 := extractLines(client2Events)
	if len(r1)+len(s1) != 4 || d1 != 1 {
		t.Fatalf("client1 events mismatch: replay=%+v streamed=%+v done=%d", r1, s1, d1)
	}
	if len(r2)+len(s2) != 4 || d2 != 1 {
		t.Fatalf("client2 events mismatch: replay=%+v streamed=%+v done=%d", r2, s2, d2)
	}

	r3, s3, d3 := extractLines(client3Events)
	if len(r3) != 2 || len(s3) != 2 || d3 != 1 {
		t.Fatalf("client3 mid-stream joiner mismatch: replay=%+v streamed=%+v done=%d", r3, s3, d3)
	}
	if r3[0].Translation != "译文一" || r3[1].Translation != "译文二" || s3[0].Translation != "译文三" || s3[1].Translation != "译文四" {
		t.Fatalf("client3 order/content mismatch: replay=%+v streamed=%+v", r3, s3)
	}

	// 热读取路径直接命中 DB 缓存，不触发新流也不调 LLM
	cached, svcerr := NewMusicService().GetLyricTranslations(context.Background(), 504, "ncm-lrc", "zh")
	if svcerr != nil || cached.Status != "ready" || len(cached.Lines) != 4 || calls.Load() != 1 {
		t.Fatalf("post-stream cached get = %+v, err=%v, calls=%d", cached, svcerr, calls.Load())
	}
}

func TestStreamLyricTranslationsErrorCooldownAndLeaseRelease(t *testing.T) {
	track := dto.MusicTrackDto{ID: 505, Name: "Failed Stream", Artists: []string{"Artist"}}
	setupMusicTranslationEnv(t, []dto.MusicTrackDto{track})

	lrc := "[00:01.00]Line one\n[00:03.00]Line two\n"
	stubLyricSources(t, map[string]lyricSourceResult{
		"ncm": {
			data:    &dto.MusicLyricDto{Lrc: lyricPart(lrc)},
			outcome: lyricOutcomeHit,
		},
	})

	orig := lyricTranslations
	origRetry := lyricTranslationRetryDelay
	lyricTranslationRetryDelay = 0
	doneCh := make(chan struct{}, 2)

	svc := &lyricTranslationService{
		name:        "test_tr_err_" + t.Name(),
		limiter:     &llmclient.Limiter{},
		concurrency: func() int { return 1 },
		stream: func(_ context.Context, _ tools.AIConfig, _, _ string, _ func(content string) error) error {
			return errors.New("upstream 502")
		},
		done: func() { doneCh <- struct{}{} },
	}
	lyricTranslations = svc
	t.Cleanup(func() {
		lyricTranslations = orig
		lyricTranslationRetryDelay = origRetry
	})

	var eventNames []string
	var errMsg string
	svcerr := NewMusicService().StreamLyricTranslations(
		context.Background(),
		505,
		"ncm-lrc",
		"zh",
		func() {},
		func(event string, data any) error {
			eventNames = append(eventNames, event)
			if event == "error" {
				raw, _ := json.Marshal(data)
				var payload struct {
					Message string `json:"message"`
				}
				_ = json.Unmarshal(raw, &payload)
				errMsg = payload.Message
			}
			return nil
		},
	)
	if svcerr != nil {
		t.Fatalf("unexpected pre-stream error: %v", svcerr)
	}
	<-doneCh

	if len(eventNames) != 1 || eventNames[0] != "error" || !strings.Contains(errMsg, "upstream 502") {
		t.Fatalf("expected error SSE event with upstream 502, got events=%v msg=%q", eventNames, errMsg)
	}

	// 失败后租约已释放且冷却键生效，后续请求立即得到 404 lyric_translations_failed
	_, cooldownErr := NewMusicService().GetLyricTranslations(context.Background(), 505, "ncm-lrc", "zh")
	if cooldownErr == nil || cooldownErr.Code != http.StatusNotFound {
		t.Fatalf("expected cooldown 404 after stream failure, got %v", cooldownErr)
	}
}

func TestRefreshNativeTargetCreatesAIOverride(t *testing.T) {
	track := dto.MusicTrackDto{ID: 506, Name: "夜に駆ける", Artists: []string{"YOASOBI"}}
	setupMusicTranslationEnv(t, []dto.MusicTrackDto{track})

	lrc := "[00:01.00]沈むように溶けてゆくように\n[00:05.00]二人だけの空が広がる夜に\n"
	tlrc := "[00:01.00]如同沉没般渐渐融化\n[00:05.00]在只有两人的天空延展的夜晚\n"
	stubLyricSources(t, map[string]lyricSourceResult{
		"ncm": {
			data: &dto.MusicLyricDto{
				Lrc:    lyricPart(lrc),
				Tlyric: lyricPart(tlrc),
			},
			outcome: lyricOutcomeHit,
		},
	})

	orig := lyricTranslations
	origDir := lyricDirectors
	origRetry := lyricTranslationRetryDelay
	lyricTranslationRetryDelay = 0
	doneCh := make(chan struct{}, 2)
	var calls atomic.Int32
	var capturedUserPrompt string

	dirSvc := &lyricDirectorService{
		name:        "test_dir_override_" + t.Name(),
		limiter:     &llmclient.Limiter{},
		concurrency: func() int { return 1 },
		complete: func(_ context.Context, _ tools.AIConfig, _, _ string) (string, error) {
			return `{"genre":"jpop","mood":"urgent bittersweet","needs_reference_translation":false,"translation_directive":"Translate briskly from Japanese","visual_theme":"crimson night"}`, nil
		},
	}
	svc := &lyricTranslationService{
		name:        "test_tr_override_" + t.Name(),
		limiter:     &llmclient.Limiter{},
		director:    dirSvc,
		concurrency: func() int { return 1 },
		stream: func(_ context.Context, _ tools.AIConfig, _, user string, onChunk func(content string) error) error {
			calls.Add(1)
			capturedUserPrompt = user
			return onChunk("{\"i\":1,\"t\":\"宛如沉落般悄然消融\"}\n{\"i\":2,\"t\":\"唯独你我二人的夜空悄然铺展\"}\n")
		},
		done: func() { doneCh <- struct{}{} },
	}
	lyricDirectors = dirSvc
	lyricTranslations = svc
	t.Cleanup(func() {
		lyricDirectors = origDir
		lyricTranslations = orig
		lyricTranslationRetryDelay = origRetry
	})

	musicSvc := NewMusicService()

	// 1. 生成覆盖前，默认请求 GetLyricTranslations 与 StreamLyricTranslations 均直接返回 native=true 且 0 次 LLM 调用
	initial, svcerr := musicSvc.GetLyricTranslations(context.Background(), 506, "ncm-lrc", "zh")
	if svcerr != nil || initial.Status != "ready" || !initial.Native || len(initial.Lines) != 0 {
		t.Fatalf("expected initial native response, got %+v err=%v", initial, svcerr)
	}
	var initialEvents []string
	if svcerr := musicSvc.StreamLyricTranslations(context.Background(), 506, "ncm-lrc", "zh", func() {}, func(ev string, _ any) error {
		initialEvents = append(initialEvents, ev)
		return nil
	}); svcerr != nil {
		t.Fatalf("initial stream error: %v", svcerr)
	}
	if calls.Load() != 0 || !reflect.DeepEqual(initialEvents, []string{"done"}) {
		t.Fatalf("expected 0 LLM calls and only done event before override, got calls=%d events=%v", calls.Load(), initialEvents)
	}

	// 2. 管理员调用 RefreshLyricTranslations 强制生成 AI 中文覆盖译文；普通外语歌由 Stage 1 判定无需参考，不得把内置中文 ref 喂给 Stage 2
	refreshResp, svcerr := musicSvc.RefreshLyricTranslations(context.Background(), 506, "ncm-lrc", "zh")
	if svcerr != nil || refreshResp.Status != "pending" {
		t.Fatalf("expected pending refresh start, got %+v err=%v", refreshResp, svcerr)
	}
	<-doneCh

	if calls.Load() != 1 || strings.Contains(capturedUserPrompt, "如同沉没般渐渐融化") || strings.Contains(capturedUserPrompt, `"ref_lang"`) {
		t.Fatalf("expected 1 LLM call without same-lang native ref for normal lyrics, calls=%d prompt=%s", calls.Load(), capturedUserPrompt)
	}

	// 3. 覆盖生成后，GetLyricTranslations 与 StreamLyricTranslations 均优先返回 AI 覆盖译文（native=false）
	afterGet, svcerr := musicSvc.GetLyricTranslations(context.Background(), 506, "ncm-lrc", "zh")
	if svcerr != nil || afterGet.Status != "ready" || afterGet.Native || len(afterGet.Lines) != 2 {
		t.Fatalf("expected ready AI override, got %+v err=%v", afterGet, svcerr)
	}
	if afterGet.Lines[0].Translation != "宛如沉落般悄然消融" || afterGet.Lines[1].Translation != "唯独你我二人的夜空悄然铺展" {
		t.Fatalf("unexpected override lines: %+v", afterGet.Lines)
	}

	var replayed []dto.MusicLyricTranslationLine
	var doneNative bool
	if svcerr := musicSvc.StreamLyricTranslations(context.Background(), 506, "ncm-lrc", "zh", func() {}, func(ev string, data any) error {
		raw, _ := json.Marshal(data)
		if ev == "replay" {
			_ = json.Unmarshal(raw, &replayed)
		} else if ev == "done" {
			var meta musicLyricTranslationStreamDone
			_ = json.Unmarshal(raw, &meta)
			doneNative = meta.Native
		}
		return nil
	}); svcerr != nil {
		t.Fatalf("post-override stream error: %v", svcerr)
	}
	if doneNative || len(replayed) != 2 || replayed[0].Translation != "宛如沉落般悄然消融" {
		t.Fatalf("expected stream replay of AI override, doneNative=%v replayed=%+v", doneNative, replayed)
	}
}

func TestGetLyricTranslationLanguages(t *testing.T) {
	track := dto.MusicTrackDto{ID: 507, Name: "アイドル", Artists: []string{"YOASOBI"}}
	setupMusicTranslationEnv(t, []dto.MusicTrackDto{track})

	lrc := "[00:01.00]無敵の笑顔で荒らすメディア\n[00:05.00]知りたいその秘密ミステリアス\n"
	tlrc := "[00:01.00]以无敌的笑容席卷媒体\n[00:05.00]好想知道那个秘密真是神秘\n"
	stubLyricSources(t, map[string]lyricSourceResult{
		"ncm": {
			data: &dto.MusicLyricDto{
				Lrc:    lyricPart(lrc),
				Tlyric: lyricPart(tlrc),
			},
			outcome: lyricOutcomeHit,
		},
	})

	orig := lyricTranslations
	var llmCalls atomic.Int32
	doneCh := make(chan struct{}, 2)
	svc := &lyricTranslationService{
		name:        "test_tr_langs_" + t.Name(),
		limiter:     &llmclient.Limiter{},
		concurrency: func() int { return 1 },
		stream: func(_ context.Context, _ tools.AIConfig, _, _ string, onChunk func(content string) error) error {
			llmCalls.Add(1)
			return onChunk("{\"i\":1,\"t\":\"Sweeping the media with an invincible smile\"}\n{\"i\":2,\"t\":\"Longing to know that mysterious secret\"}\n")
		},
		done: func() { doneCh <- struct{}{} },
	}
	lyricTranslations = svc
	t.Cleanup(func() { lyricTranslations = orig })

	musicSvc := NewMusicService()

	// 1. 只读查询各语言状态：zh 含自带翻译，ja 为原曲同语种，其余均未翻译且绝不触发 LLM
	statusResp, svcerr := musicSvc.GetLyricTranslationLanguages(context.Background(), 507, "ncm-lrc")
	if svcerr != nil || statusResp.Status != "ready" || statusResp.Source != "ncm-lrc" {
		t.Fatalf("unexpected GetLyricTranslationLanguages result: %+v err=%v", statusResp, svcerr)
	}
	if llmCalls.Load() != 0 {
		t.Fatalf("expected 0 LLM calls on GetLyricTranslationLanguages, got %d", llmCalls.Load())
	}
	byLang := make(map[string]dto.MusicLyricTranslationLangStatusDto, len(statusResp.Languages))
	for _, item := range statusResp.Languages {
		byLang[item.Lang] = item
	}
	if !byLang["zh"].HasNative || byLang["zh"].HasAI || byLang["zh"].SameLanguage {
		t.Fatalf("unexpected zh status: %+v", byLang["zh"])
	}
	if !byLang["ja"].SameLanguage || byLang["ja"].HasAI || byLang["ja"].HasNative {
		t.Fatalf("unexpected ja status: %+v", byLang["ja"])
	}
	if byLang["en"].HasAI || byLang["en"].HasNative || byLang["en"].SameLanguage {
		t.Fatalf("unexpected en status: %+v", byLang["en"])
	}

	// 2. 生成 en 的 AI 翻译后，状态表立即体现 en.has_ai=true
	if _, svcerr := musicSvc.RefreshLyricTranslations(context.Background(), 507, "ncm-lrc", "en"); svcerr != nil {
		t.Fatalf("refresh en err: %v", svcerr)
	}
	<-doneCh

	afterResp, svcerr := musicSvc.GetLyricTranslationLanguages(context.Background(), 507, "ncm-lrc")
	if svcerr != nil {
		t.Fatalf("post-refresh status err: %v", svcerr)
	}
	byLangAfter := make(map[string]dto.MusicLyricTranslationLangStatusDto, len(afterResp.Languages))
	for _, item := range afterResp.Languages {
		byLangAfter[item.Lang] = item
	}
	if !byLangAfter["en"].HasAI || byLangAfter["en"].Generating {
		t.Fatalf("expected en has_ai=true and generating=false, got %+v", byLangAfter["en"])
	}
}

func TestVernacularRepairPreservesAcceptedAndSkippedLines(t *testing.T) {
	calls, _ := stubLyricTranslationService(t, func(_, user string) (string, error) {
		if !strings.Contains(user, "CRITICAL RETRY NOTICE") {
			return `{"lines":[{"i":1,"t":"月光照在江心"},{"i":2,"t":"此时无声胜有声"},{"i":3,"t":""},{"i":4,"t":""}]}`, nil
		}
		if !strings.Contains(user, "remaining indices [2,5]") {
			t.Fatalf("unexpected retry: %s", user)
		}
		return `{"lines":[{"i":1,"t":"不应覆盖"},{"i":2,"t":"这一刻的寂静更动人"},{"i":3,"t":"不应填充"},{"i":5,"t":"粗弦像急雨一样响"}]}`, nil
	})
	input := &lyricTranslationInput{Track: &dto.MusicTrackDto{Name: "琵琶行"}, TargetLang: "zh", ClassicalMode: true}
	for i, v := range []string{"唯见江心秋月白", "此时无声胜有声", "我好想你", "啊", "大弦嘈嘈如急雨"} {
		input.Tasks = append(input.Tasks, lyricTranslationLineTask{Index: i + 1, OrigText: v, VocalText: v})
	}
	out, err := lyricTranslations.generate(tools.AIConfig{}, input)
	if err != nil || calls.Load() != 2 || len(out) != 3 || out[0].Translation != "月光照在江心" || out[1].Text != "此时无声胜有声" || out[2].Text != "大弦嘈嘈如急雨" {
		t.Fatalf("repair = %+v err=%v calls=%d", out, err, calls.Load())
	}
}

func TestLyricSubtitleRefrainsAndGlossRepair(t *testing.T) {
	calls, _ := stubLyricTranslationService(t, func(_, user string) (string, error) {
		if strings.Contains(user, "CRITICAL RETRY NOTICE") {
			if !strings.Contains(user, "remaining indices [2,8]") {
				t.Fatalf("unexpected repair request: %s", user)
			}
			return `{"lines":[{"i":1,"t":"Already accepted"},{"i":2,"t":"The capital's young gallants showered me with silk."},{"i":8,"t":"A silver flask bursts."}]}`, nil
		}
		return `{"i":1,"t":"His blue robe is wet."}
{"i":2,"t":"Young men of Wuling (wealthy capital district) offered silk."}
{"i":3,"t":"His robe is soaked."}
{"i":4,"t":"His blue robe gleams.","context_change":true}
{"i":5,"t":"The robe is wet."}
{"i":6,"t":"(The river runs cold.)"}
{"i":8,"t":""}
{"i":9,"t":"A wet blue robe."}`, nil
	})
	input := &lyricTranslationInput{Track: &dto.MusicTrackDto{Name: "琵琶行"}, TargetLang: "en", ClassicalChinese: true}
	for i, v := range []string{"青衫湿", "五陵年少争缠头", "青衫湿", "青衫湿", "青衫湿", "（江水寒）", "青衫湿", "银瓶乍破水浆迸", "青衫湿"} {
		input.Tasks = append(input.Tasks, lyricTranslationLineTask{Index: i + 1, OrigText: v, VocalText: v, Occurrence: i})
	}
	input.Tasks[4].Bg = true
	input.Tasks[8].RefText = "一件湿透的青衫"
	out, err := lyricTranslations.generate(tools.AIConfig{}, input)
	if err != nil || calls.Load() != 2 || len(out) != len(input.Tasks) {
		t.Fatalf("translations = %+v err=%v calls=%d", out, err, calls.Load())
	}
	want := []string{"His blue robe is wet.", "The capital's young gallants showered me with silk.", "His blue robe is wet.", "His blue robe gleams.", "The robe is wet.", "(The river runs cold.)", "His blue robe is wet.", "A silver flask bursts.", "A wet blue robe."}
	for i, line := range out {
		if line.Translation != want[i] || line.Occurrence != i || line.Bg != input.Tasks[i].Bg {
			t.Errorf("line %d = %+v, want %s", i, line, want[i])
		}
	}
}

func TestLyricJapaneseSharedTitleAndEcho(t *testing.T) {
	calls, _ := stubLyricTranslationService(t, func(_, user string) (string, error) {
		if !strings.Contains(user, "CRITICAL RETRY NOTICE") {
			return `{"lines":[{"i":1,"t":"琵琶行"},{"i":2,"t":"青衫（官吏の衣）が濡れる"},{"i":3,"t":"川の水は冷たい"},{"i":4,"t":"歌いましょう"}]}`, nil
		}
		if !strings.Contains(user, "remaining indices [1,2,3]") {
			t.Fatalf("unexpected repair request: %s", user)
		}
		return `{"lines":[{"i":1,"t":"『琵琶行』"},{"i":2,"t":"青衫が涙に濡れる"},{"i":3,"t":"（川の水は冷たい）"}]}`, nil
	})
	input := &lyricTranslationInput{Track: &dto.MusicTrackDto{Name: "琵琶行"}, TargetLang: "ja", ClassicalChinese: true}
	for i, v := range []string{"琵琶行", "青衫湿", "(江水寒)", "[甲]唱一曲"} {
		input.Tasks = append(input.Tasks, lyricTranslationLineTask{Index: i + 1, OrigText: v, VocalText: v})
	}
	out, err := lyricTranslations.generate(tools.AIConfig{}, input)
	if err != nil || calls.Load() != 2 || len(out) != 4 || out[0].Translation != "『琵琶行』" || out[2].Translation != "（川の水は冷たい）" {
		t.Fatalf("translations = %+v err=%v calls=%d", out, err, calls.Load())
	}
}

func TestLyricTailRepeatCountInPrompt(t *testing.T) {
	input := &lyricTranslationInput{Track: &dto.MusicTrackDto{Name: "琵琶行"}, TargetLang: "ja"}
	tasks := []lyricTranslationLineTask{
		{Index: 1, VocalText: "（弦转急急急急急急急）"},
		{Index: 2, VocalText: "嘈嘈切切"},
		{Index: 3, VocalText: "Ohhhh!"},
		{Index: 4, VocalText: "(江水寒)"},
	}
	user := buildLyricTranslationUserPrompt(input, tasks)
	if !strings.Contains(user, `"tail_repeat_count":7`) || strings.Count(user, "tail_repeat_count") != 1 {
		t.Fatalf("unexpected repeat counts: %s", user)
	}
}
