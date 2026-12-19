package service

import (
	"context"
	"errors"
	"net/http"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/llmclient"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/repo"
	"github.com/snowykami/neo-blog/internal/tools"
)

func TestLyricTextLines(t *testing.T) {
	raw := "{\"t\":0,\"c\":[{\"tx\":\"作词: \"}]}\n" +
		"[ti:歌]\n" +
		"[00:01.00][00:30.00]你好\n" +
		"[1000,1000](1000,500,0)再(1500,500,0)见\n" +
		"[2000,800]晴(2000,400)天(2400,400)\n" +
		"[00:03.00]\n" +
		"[00:00.00]no_lyric"
	want := []string{"你好", "再见", "晴天"}
	if got := lyricTextLines(raw); !reflect.DeepEqual(got, want) {
		t.Fatalf("lines = %q, want %q", got, want)
	}
}

func TestSanitizeLyricAnnotations(t *testing.T) {
	lines := []string{"图书馆邻座女孩偏怦然心动", "Say I love you", "图书馆邻座女孩偏怦然心动", "作词：某人"}
	raw := "```json\n" + `{"theme":"暗恋","direction":"粉色为主","font":"song","lines":[
		{"i":0,"mood":"bright","chorus":true,"phrases":[{"text":"怦然心动","effect":"glow","color":"pink"},{"text":"不存在的词","effect":"swell"},{"text":"女孩","effect":"bogus","color":"#ff0000","font":"kai","styles":["bold","blink","bold"]},{"text":"图书馆","effect":"wave","font":"comic"},{"text":"邻座","effect":"wave"}]},
		{"i":1,"mood":"angry","chorus_start":true,"scene":"petals","scene_color":"pink","phrases":[{"text":"I LOVE you!","effect":"shake","color":"starry-blue","styles":["strike","underline"]}]},
		{"i":2,"phrases":[{"text":"怦然心动","effect":"swell"}]},
		{"i":9,"phrases":[{"text":"x","effect":"swell"}]},
		{"i":3,"mood":"","scene":"tornado","phrases":[]}
	]}` + "\n```"
	got, err := sanitizeLyricAnnotations(lines, nil, raw)
	if err != nil {
		t.Fatal(err)
	}
	want := lyricAnnotationData{Font: "song", Lines: []dto.MusicLyricAnnotationLine{
		// 同一文本的两行独立保留；不在原文中的短语丢弃；未知特效改为 swell、旧版颜色名映射到新色板、未知颜色丢弃；
		// 未知字体与字形丢弃、重复的字形去重；每行最多 3 个短语，重复的短语不再加入
		{Occurrence: new(0), Text: lines[0], Mood: "bright", Chorus: true, Phrases: []dto.MusicLyricAnnotationPhrase{
			{Text: "怦然心动", Effect: "glow", Color: "cherry-blossom"},
			{Text: "女孩", Effect: "swell", Font: "kai", Styles: []string{"bold"}},
			{Text: "图书馆", Effect: "wave"},
		}},
		// 忽略大小写与标点匹配原文；未知情绪丢弃；副歌起点同时是副歌行；未知场景（第 4 行的 tornado）丢弃，该行没有其他标注而被去掉
		{Occurrence: new(0), Text: lines[1], Chorus: true, ChorusStart: true, Scene: "petals", SceneColor: "cherry-blossom", Phrases: []dto.MusicLyricAnnotationPhrase{
			// 删除线已去掉，旧输出中的 strike 丢弃
			{Text: "I LOVE you!", Effect: "shake", Color: "starry-blue", Styles: []string{"underline"}},
		}},
		{Occurrence: new(1), Text: lines[2], Phrases: []dto.MusicLyricAnnotationPhrase{{Text: "怦然心动", Effect: "swell"}}},
	}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("annotations = %+v\nwant %+v", got, want)
	}
	if _, err := sanitizeLyricAnnotations(lines, nil, "抱歉，我无法完成"); err == nil {
		t.Fatal("non-json response should fail")
	}
}

func TestParseLyricAnnotationData(t *testing.T) {
	// 旧版记录只有 lines 数组
	legacy := parseLyricAnnotationData(`[{"text":"晴天","phrases":[]}]`)
	if legacy.Font != "" || len(legacy.Lines) != 1 || legacy.Lines[0].Text != "晴天" {
		t.Fatalf("legacy = %+v", legacy)
	}
	current := parseLyricAnnotationData(`{"font":"kai","lines":[{"text":"晴天","phrases":[]}]}`)
	if current.Font != "kai" || len(current.Lines) != 1 {
		t.Fatalf("current = %+v", current)
	}
	if broken := parseLyricAnnotationData("oops"); broken.Lines == nil || len(broken.Lines) != 0 {
		t.Fatalf("broken = %+v", broken)
	}
}

func TestLyricAnnotationJob(t *testing.T) {
	setupEditTest(t)
	originalDelay := lyricAnnotationPlanRetryDelay
	lyricAnnotationPlanRetryDelay = 0
	t.Cleanup(func() { lyricAnnotationPlanRetryDelay = originalDelay })
	var calls atomic.Int32
	reply := `{"lines":[{"i":0,"phrases":[{"text":"心动","effect":"swell"}]}]}`
	var fail atomic.Bool
	var lastUser atomic.Value
	done := make(chan struct{}, 4)
	service := &lyricAnnotationService{
		limiter:     &llmclient.Limiter{},
		concurrency: func() int { return 1 },
		// 只数全曲规划的请求（每次生成一次）；逐段标注返回同样的短语
		complete: func(_ context.Context, _ tools.AIConfig, system, user string) (string, error) {
			if system == lyricAnnotationText.PlanPrompt {
				lastUser.Store(user)
				calls.Add(1)
			}
			if fail.Load() {
				return "", errors.New("boom")
			}
			return reply, nil
		},
		done: func() { done <- struct{}{} },
		// 热评只在生成时拉取，并写进用户消息
		hotComments: func(context.Context, int64) []lyricAnnotationComment {
			return []lyricAnnotationComment{{Content: "听哭了", Liked: 42}}
		},
	}
	wait := func() {
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Fatal("annotation job did not finish")
		}
	}
	cfg := tools.AIConfig{Model: "test"}
	info := lyricAnnotationInfo{Title: "歌"}

	got, svcerr := service.get(1, []string{"怦然心动"}, info, cfg)
	if svcerr != nil || got.Status != lyricAnnotationStatusPending {
		t.Fatalf("first call = %+v, %v", got, svcerr)
	}
	wait()
	if user, _ := lastUser.Load().(string); !strings.Contains(user, "听哭了 (42 likes)") || !strings.Contains(user, "Title: 歌") {
		t.Fatalf("user prompt = %q", user)
	}
	got, svcerr = service.get(1, []string{"怦然心动"}, info, cfg)
	if svcerr != nil || got.Status != lyricAnnotationStatusReady || len(got.Lines) != 1 || got.Lines[0].Phrases[0].Text != "心动" {
		t.Fatalf("ready = %+v, %v", got, svcerr)
	}
	// 结果已保存且无自动过期：即使创建时间很久以前，未手动刷新前始终直接命中，不再调用模型
	repo.GetDB().Model(&model.LyricAnnotation{}).Where("song_id = ?", 1).Update("created_at", time.Now().Add(-365*24*time.Hour))
	if got, svcerr = service.get(1, []string{"怦然心动"}, info, cfg); svcerr != nil || got.Status != lyricAnnotationStatusReady || got.Stale || calls.Load() != 1 {
		t.Fatalf("permanent annotation should stay valid without regenerating: %+v, err=%v, calls=%d", got, svcerr, calls.Load())
	}

	// 管理员手动刷新：立即开始重新生成，生成期间返回旧结果且标记 Stale
	if got = service.refresh(1, []string{"怦然心动"}, info, cfg); got.Status != lyricAnnotationStatusPending {
		t.Fatalf("refresh = %+v", got)
	}
	wait()
	if got, _ = service.get(1, []string{"怦然心动"}, info, cfg); got.Status != lyricAnnotationStatusReady || got.Stale || calls.Load() != 2 {
		t.Fatalf("refreshed = %+v, model called %d times", got, calls.Load())
	}
	var count int64
	repo.GetDB().Model(&model.LyricAnnotation{}).Where("song_id = ?", 1).Count(&count)
	if count != 1 {
		t.Fatalf("regenerated annotation should overwrite the old record, got %d records", count)
	}

	// 歌词文本变化后重新标注；失败后一段时间内不重试
	fail.Store(true)
	if got, _ = service.get(1, []string{"怦然心动", "新的一行"}, info, cfg); got.Status != lyricAnnotationStatusPending {
		t.Fatalf("changed lyric should start a new job, got %+v", got)
	}
	wait()
	if _, svcerr = service.get(1, []string{"怦然心动", "新的一行"}, info, cfg); svcerr == nil || svcerr.Code != http.StatusNotFound {
		t.Fatalf("failed job should not retry immediately, got %v", svcerr)
	}
	// 失败的那次生成会把全曲规划重试 lyricAnnotationPlanRetries 次
	if calls.Load() != int32(3+lyricAnnotationPlanRetries) {
		t.Fatalf("model called %d times", calls.Load())
	}
}

func TestLyricAnnotationPrompt(t *testing.T) {
	locale := lyricAnnotationText
	for name, prompt := range map[string]string{"plan": locale.PlanPrompt, "lines": locale.LinesPrompt} {
		if strings.Contains(prompt, "{{") {
			t.Fatalf("%s: list placeholder not replaced", name)
		}
		// 两步都要能取色、选字体与特效（规划的意象也要定 effect 与 color）
		for _, color := range lyricAnnotationPalette {
			if color.Hint == "" || !strings.Contains(prompt, color.Key+": "+color.Hint) {
				t.Fatalf("%s: prompt missing color %s", name, color.Key)
			}
		}
		for _, font := range lyricAnnotationFontList {
			if font.Hint == "" || !strings.Contains(prompt, font.Key+": "+font.Hint) {
				t.Fatalf("%s: prompt missing font %s", name, font.Key)
			}
		}
		for effect := range lyricAnnotationEffects {
			if !strings.Contains(prompt, effect) {
				t.Fatalf("%s: prompt missing effect %s", name, effect)
			}
		}
		// 导语与时刻的文字要求用中文
		if !strings.Contains(prompt, "Simplified Chinese") {
			t.Fatalf("%s: prompt must ask for chinese text", name)
		}
	}
	// 场景只在规划中使用
	for _, scene := range lyricAnnotationSceneList {
		if scene.Hint == "" || !strings.Contains(locale.PlanPrompt, scene.Key+": "+scene.Hint) {
			t.Fatalf("plan prompt missing scene %s", scene.Key)
		}
	}
	if !strings.Contains(locale.PlanPrompt, "imagery") || !strings.Contains(locale.LinesPrompt, "styles") || !strings.Contains(locale.LinesPrompt, "Held notes first") {
		t.Fatal("task-specific instructions missing")
	}
	if !strings.Contains(locale.PlanPrompt, "pick at most one song-wide font") || !strings.Contains(locale.LinesPrompt, "Keep one unified font across the song") {
		t.Fatal("unified font instructions missing")
	}
	if len(lyricAnnotationScenes) != len(lyricAnnotationSceneList) {
		t.Fatal("duplicate scene keys")
	}
	if len(lyricAnnotationColors) != len(lyricAnnotationPalette) {
		t.Fatal("duplicate color keys in palette")
	}
	for legacy, mapped := range lyricAnnotationLegacyColors {
		if !lyricAnnotationColors[mapped] || lyricAnnotationColors[legacy] {
			t.Fatalf("legacy color %s maps to %s", legacy, mapped)
		}
	}
	// 已下线的旧内置场景（如 bokeh）在读取存量标注时自动清空，不阻断已有数据读取与再次保存
	parsed := parseLyricAnnotationData(`{"lines":[{"text":"a","scene":"bokeh","scene_color":"rose","scene_lines":4},{"text":"b","scene":"sparkles","scene_color":"rose","scene_lines":4},{"text":"c","scene":"custom:star","scene_color":"gold","scene_lines":3}]}`)
	if parsed.Lines[0].Scene != "" || parsed.Lines[0].SceneColor != "" || parsed.Lines[0].SceneLines != 0 {
		t.Fatalf("legacy bokeh should be stripped, got %+v", parsed.Lines[0])
	}
	if parsed.Lines[1].Scene != "sparkles" || parsed.Lines[2].Scene != "custom:star" {
		t.Fatalf("valid scenes should be kept, got %+v %+v", parsed.Lines[1], parsed.Lines[2])
	}
}

func TestSanitizeLyricIntroAndOutro(t *testing.T) {
	comments := []lyricAnnotationComment{{Content: "哈哈哈", Liked: 9}, {Content: "那年夏天我们都在", Liked: 5}}
	raw := `{"intro":"  「在离别的街口，\n风替我们说了再见」 ","outro_comment":2,"lines":[]}`
	got, err := sanitizeLyricAnnotations([]string{"晴天"}, comments, raw)
	if err != nil {
		t.Fatal(err)
	}
	if got.Intro != "在离别的街口， 风替我们说了再见" {
		t.Fatalf("intro = %q", got.Intro)
	}
	if got.Outro == nil || got.Outro.Content != "那年夏天我们都在" || got.Outro.Liked != 5 {
		t.Fatalf("outro = %+v", got.Outro)
	}
	// 编号超出范围（或没有热评）时不展示；过长的导语截断
	long := strings.Repeat("长", lyricAnnotationMaxIntroRunes+5)
	got, _ = sanitizeLyricAnnotations([]string{"晴天"}, nil, `{"intro":"`+long+`","outro_comment":1,"lines":[]}`)
	if got.Outro != nil || len([]rune(got.Intro)) != lyricAnnotationMaxIntroRunes+1 {
		t.Fatalf("got = %+v", got)
	}
}

func TestSanitizeLyricMoments(t *testing.T) {
	lines := []string{"前奏", "副歌", "主歌", "副歌", "结尾", "尾声", "再见"}
	comments := []lyricAnnotationComment{{Content: "评论一", Liked: 30}, {Content: "评论二", Liked: 20}, {Content: "评论三", Liked: 10}}
	raw := `{"outro_comment":3,"moments":[
		{"i":3,"comment":1},
		{"i":1,"comment":1,"text":"热评用过了就用旁白"},
		{"i":3,"text":"同一行只放一个"},
		{"i":4,"comment":3},
		{"i":9,"text":"行号不存在"},
		{"i":5,"comment":2},
		{"i":6,"text":"「旁白」"},
		{"i":0,"text":"第五个"},
		{"i":2,"text":"超出 5 个"}
	],"lines":[]}`
	got, err := sanitizeLyricAnnotations(lines, comments, raw)
	if err != nil {
		t.Fatal(err)
	}
	// 按行号排序、最多 5 个；第二次出现的「副歌」记为 occurrence 1；与尾奏相同的热评不再使用，第 4 行没有旁白而被跳过
	want := []dto.MusicLyricAnnotationMoment{
		{Text: "前奏", Content: "第五个", Source: "ai"},
		{Text: "副歌", Occurrence: 0, Content: "热评用过了就用旁白", Source: "ai"},
		{Text: "副歌", Occurrence: 1, Content: "评论一", Source: "comment", Liked: 30},
		{Text: "尾声", Content: "评论二", Source: "comment", Liked: 20},
		{Text: "再见", Content: "旁白", Source: "ai"},
	}
	if !reflect.DeepEqual(got.Moments, want) {
		t.Fatalf("moments = %+v\nwant %+v", got.Moments, want)
	}
}

func TestSanitizeLyricAnnotationsConsistency(t *testing.T) {
	lines := []string{"樱花飘落", "我们说再见", "樱花又开了", "说再见吧", "光芒万丈", "光芒四射", "光芒依旧", "光芒不灭"}
	raw := `{"imagery":[{"text":"樱花","effect":"glow","color":"cherry-blossom"}],"lines":[
		{"i":0,"phrases":[{"text":"樱花","effect":"swell","color":"rose"}]},
		{"i":1,"phrases":[{"text":"再见","effect":"dissolve"}]},
		{"i":2,"phrases":[{"text":"樱花","effect":"wave"}]},
		{"i":3,"phrases":[{"text":"再见","effect":"shake","color":"crimson"}]},
		{"i":4,"phrases":[{"text":"光芒万丈","effect":"shimmer"}]},
		{"i":5,"phrases":[{"text":"光芒四射","effect":"shimmer"}]},
		{"i":6,"phrases":[{"text":"光芒依旧","effect":"shimmer"}]},
		{"i":7,"phrases":[{"text":"光芒不灭","effect":"shimmer"}]}]}`
	got, err := sanitizeLyricAnnotations(lines, nil, raw)
	if err != nil {
		t.Fatal(err)
	}
	effect := func(text string) (string, string) {
		for _, line := range got.Lines {
			for _, phrase := range line.Phrases {
				if phrase.Text == text {
					return phrase.Effect, phrase.Color
				}
			}
		}
		return "", ""
	}
	// 规划的意象优先；同一短语与第一次出现时一致
	if e, c := effect("樱花"); e != "glow" || c != "cherry-blossom" {
		t.Errorf("imagery = %s %s", e, c)
	}
	for _, line := range got.Lines {
		for _, phrase := range line.Phrases {
			if phrase.Text == "再见" && (phrase.Effect != "dissolve" || phrase.Color != "") {
				t.Errorf("repeated phrase = %+v", phrase)
			}
		}
	}
	// 流光全曲最多 3 处，第 4 处换成 glow
	if e, _ := effect("光芒不灭"); e != "glow" {
		t.Errorf("fourth shimmer = %s", e)
	}
	if e, _ := effect("光芒依旧"); e != "shimmer" {
		t.Errorf("third shimmer = %s", e)
	}
}

func TestLegacyLyricAnnotationPaceIgnored(t *testing.T) {
	lines := []string{"心跳加速", "慢慢地说"}
	// 模型或旧版数据库记录含有已废弃的 pace 字段时，反序列化与校验都不报错且忽略该字段
	raw := `{"pace":"slow","lines":[
		{"i":0,"phrases":[{"text":"心跳","effect":"heartbeat","pace":"fast"}]},
		{"i":1,"phrases":[{"text":"慢慢","effect":"glow","pace":"slow"}]}]}`
	got, err := sanitizeLyricAnnotations(lines, nil, raw)
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Lines) != 2 || got.Lines[0].Phrases[0].Effect != "heartbeat" {
		t.Fatalf("unexpected sanitized lines = %+v", got.Lines)
	}

	legacyDB := `{"font":"song","pace":"medium","lines":[{"text":"心跳加速","phrases":[{"text":"心跳","effect":"heartbeat","pace":"slow"}]}]}`
	parsed := parseLyricAnnotationData(legacyDB)
	if parsed.Font != "song" || len(parsed.Lines) != 1 || parsed.Lines[0].Phrases[0].Text != "心跳" {
		t.Fatalf("unexpected legacy db parse = %+v", parsed)
	}
}

func TestSanitizeLyricAnnotationsSpotlight(t *testing.T) {
	lines := []string{"副歌", "主歌", "副歌", "尾声", "点题", "结尾"}
	// 按行号记下这一句的第几次出现（同一句重复时只放大选中的那几次），重复与越界的丢弃，不同的句子最多 3 句
	got, err := sanitizeLyricAnnotations(lines, nil, `{"spotlights":[2,2,0,9,4,3,5],"accent":" #FFB37A ","lines":[]}`)
	if err != nil {
		t.Fatal(err)
	}
	want := []dto.MusicLyricAnnotationSpotlight{{Text: "副歌", Occurrence: 1}, {Text: "副歌", Occurrence: 0}, {Text: "点题", Occurrence: 0}, {Text: "尾声", Occurrence: 0}}
	if !reflect.DeepEqual(got.Spotlights, want) {
		t.Fatalf("spotlights = %v", got.Spotlights)
	}
	// 合计最多 lyricAnnotationMaxSpotlightLines 处
	many := []string{"副歌", "副歌", "副歌", "副歌", "副歌", "副歌", "副歌", "副歌"}
	if got, _ := sanitizeLyricAnnotations(many, nil, `{"spotlights":[0,1,2,3,4,5,6,7],"lines":[]}`); len(got.Spotlights) != lyricAnnotationMaxSpotlightLines {
		t.Fatalf("spotlights over limit: %v", got.Spotlights)
	}
	if got.Accent != "#ffb37a" {
		t.Fatalf("accent = %q", got.Accent)
	}
	for _, raw := range []string{`{"spotlights":[9],"accent":"orange","lines":[]}`, `{"spotlights":null,"accent":"#fff","lines":[]}`, `{"lines":[]}`} {
		if got, _ := sanitizeLyricAnnotations(lines, nil, raw); got.Spotlights != nil || got.Accent != "" {
			t.Fatalf("%s: spotlights = %v, accent = %q", raw, got.Spotlights, got.Accent)
		}
	}
	// 旧版：只记句子的展开为每一次出现（旧版的效果），更早的单句保留原来那一次；新版直接使用
	if spots := parseLyricAnnotationData(`{"spotlights":["副歌"],"lines":[]}`).spotlightsFor(lines); !reflect.DeepEqual(spots, []dto.MusicLyricAnnotationSpotlight{{Text: "副歌", Occurrence: 0}, {Text: "副歌", Occurrence: 1}}) {
		t.Fatalf("legacy texts = %v", spots)
	}
	repeated := []string{"副歌", "副歌", "副歌", "副歌", "副歌", "副歌", "副歌", "副歌"}
	if spots := parseLyricAnnotationData(`{"spotlights":["副歌"],"lines":[]}`).spotlightsFor(repeated); len(spots) != lyricAnnotationMaxSpotlightLines {
		t.Fatalf("legacy texts should be capped: %v", spots)
	}
	if spots := parseLyricAnnotationData(`{"spotlight":{"text":"副歌","occurrence":1},"lines":[]}`).spotlightsFor(lines); !reflect.DeepEqual(spots, []dto.MusicLyricAnnotationSpotlight{{Text: "副歌", Occurrence: 1}}) {
		t.Fatalf("legacy single = %v", spots)
	}
	if spots := parseLyricAnnotationData(`{"spotlight_lines":[{"text":"尾声","occurrence":0}],"lines":[]}`).spotlightsFor(lines); !reflect.DeepEqual(spots, []dto.MusicLyricAnnotationSpotlight{{Text: "尾声", Occurrence: 0}}) {
		t.Fatalf("spotlight lines = %v", spots)
	}
}

func TestSanitizeLyricAnnotationsShatter(t *testing.T) {
	lines := []string{"心碎了", "梦碎了", "玻璃碎了", "誓言碎了"}
	raw := `{"lines":[
		{"i":0,"phrases":[{"text":"心碎了","effect":"shatter"}]},
		{"i":1,"phrases":[{"text":"梦碎了","effect":"shatter"}]},
		{"i":2,"phrases":[{"text":"玻璃碎了","effect":"shatter"}]},
		{"i":3,"phrases":[{"text":"誓言碎了","effect":"shatter"}]}]}`
	got, err := sanitizeLyricAnnotations(lines, nil, raw)
	if err != nil {
		t.Fatal(err)
	}
	var effects []string
	for _, line := range got.Lines {
		for _, phrase := range line.Phrases {
			effects = append(effects, phrase.Effect)
		}
	}
	// 破碎全曲最多 3 处，第 4 处换成同样有冲击感的 shake
	if want := []string{"shatter", "shatter", "shatter", "shake"}; !reflect.DeepEqual(effects, want) {
		t.Fatalf("effects = %v, want %v", effects, want)
	}
}

func TestSanitizeLyricAnnotationsSceneLines(t *testing.T) {
	lines := []string{"第一行", "第二行", "第三行", "第四行", "第五行"}
	// scene_until 换算成持续行数（含开始行）；早于开始行或没有给出时为 0（播放器按默认行数）；上限 lyricAnnotationMaxSceneLines
	got, err := sanitizeLyricAnnotations(lines, nil, `{"lines":[
		{"i":0,"scene":"rain","scene_until":2},
		{"i":1,"scene":"snow","scene_until":0},
		{"i":2,"scene":"stars","scene_until":99},
		{"i":3,"scene":"petals"},
		{"i":4,"mood":"sad","scene_until":4}
	]}`)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]int{"第一行": 3, "第二行": 0, "第三行": lyricAnnotationMaxSceneLines, "第四行": 0, "第五行": 0}
	for _, line := range got.Lines {
		if line.SceneLines != want[line.Text] {
			t.Fatalf("%s: scene_lines = %d, want %d", line.Text, line.SceneLines, want[line.Text])
		}
	}
}

func TestParseLyricAnnotationDataNormalizesLegacy(t *testing.T) {
	// 旧版颜色名映射到新色板，已取消的删除线字形去掉（否则编辑器读回后保存会被校验拒绝）
	data := parseLyricAnnotationData(`{"lines":[{"text":"再见","scene":"rain","scene_color":"pink","phrases":[
		{"text":"再见","effect":"glow","color":"red","styles":["strike","bold"]},
		{"text":"见","effect":"glow","styles":["strike"]}
	]}]}`)
	line := data.Lines[0]
	if line.SceneColor != "cherry-blossom" || line.Phrases[0].Color != "crimson" {
		t.Fatalf("colors not normalized: %+v", line)
	}
	if !reflect.DeepEqual(line.Phrases[0].Styles, []string{"bold"}) || line.Phrases[1].Styles != nil {
		t.Fatalf("styles not normalized: %+v", line.Phrases)
	}
}

func TestSanitizeLyricAnnotationsSingers(t *testing.T) {
	lines := []string{"我先唱", "我接着唱"}
	// 支持对象格式 {"v1":{"name":"","color":"sky"}}，映射旧版颜色、忽略全空与非法项、名称过长截断并按 id 排序
	raw := `{"singers":{
		"v2":{"name":"  「周深」  ","color":"pink"},
		"v1":{"name":"","color":"sky"},
		"v3":{"name":"` + strings.Repeat("名", 30) + `","color":"unknown"},
		"empty":{"name":"","color":"neon"},
		"bad id!":{"name":"bad","color":"gold"}
	},"lines":[]}`
	got, err := sanitizeLyricAnnotations(lines, nil, raw)
	if err != nil {
		t.Fatal(err)
	}
	want := []dto.MusicLyricAnnotationSinger{
		{ID: "v1", Color: "sky"},
		{ID: "v2", Name: "周深", Color: "cherry-blossom"},
		{ID: "v3", Name: strings.Repeat("名", lyricAnnotationMaxSingerRunes)},
	}
	if !reflect.DeepEqual(got.Singers, want) {
		t.Fatalf("singers = %+v\nwant %+v", got.Singers, want)
	}

	// 数组格式同样支持
	arrRaw := `{"singers":[{"id":"v2","name":"乙","color":"rose"},{"id":"v1","name":"甲","color":"ocean"}],"lines":[]}`
	gotArr, err := sanitizeLyricAnnotations(lines, nil, arrRaw)
	if err != nil {
		t.Fatal(err)
	}
	wantArr := []dto.MusicLyricAnnotationSinger{
		{ID: "v1", Name: "甲", Color: "ocean"},
		{ID: "v2", Name: "乙", Color: "rose"},
	}
	if !reflect.DeepEqual(gotArr.Singers, wantArr) {
		t.Fatalf("array singers = %+v\nwant %+v", gotArr.Singers, wantArr)
	}

	// parseLyricAnnotationData 同样会归一化旧版颜色名并过滤空项
	parsed := parseLyricAnnotationData(`{"singers":[{"id":"v1","color":"blue"},{"id":"v2","color":"invalid"}],"lines":[]}`)
	if wantParsed := []dto.MusicLyricAnnotationSinger{{ID: "v1", Color: "ocean"}}; !reflect.DeepEqual(parsed.Singers, wantParsed) {
		t.Fatalf("parsed legacy singers = %+v", parsed.Singers)
	}
}

func TestSanitizeLyricAnnotationsFontUnity(t *testing.T) {
	lines := []string{"第一句信笺", "第二句低语", "第三句机械", "第四句结尾", "第五句点题"}
	raw := `{"font":"song","lines":[
		{"i":0,"phrases":[{"text":"信笺","effect":"glow","font":"song"}]},
		{"i":1,"phrases":[{"text":"低语","effect":"glow","font":"kai"}]},
		{"i":2,"phrases":[{"text":"机械","effect":"glow","font":"mono"}]},
		{"i":3,"phrases":[{"text":"结尾","effect":"glow","font":"kai"}]},
		{"i":4,"phrases":[{"text":"点题","effect":"glow","font":"kai"}]}
	]}`
	got, err := sanitizeLyricAnnotations(lines, nil, raw)
	if err != nil {
		t.Fatal(err)
	}
	// 短语字体与全曲字体 song 相同时省略；只允许第一种不同的强调字体 kai，且总数上限为 3；第二种不同字体 mono 丢弃
	wantFonts := []string{"", "kai", "", "kai", "kai"}
	var gotFonts []string
	for _, line := range got.Lines {
		for _, phrase := range line.Phrases {
			gotFonts = append(gotFonts, phrase.Font)
		}
	}
	if !reflect.DeepEqual(gotFonts, wantFonts) {
		t.Fatalf("fonts = %q, want %q", gotFonts, wantFonts)
	}
}

func TestLyricAnnotationMotionAndPace(t *testing.T) {
	locale := lyricAnnotationText
	for _, m := range lyricAnnotationMotionList {
		if m.Hint == "" || !strings.Contains(locale.PlanPrompt, m.Key+": "+m.Hint) {
			t.Fatalf("plan prompt missing motion %s", m.Key)
		}
	}

	lines := []string{"一二三四五六", "七八九十十一", "十二三十四五", "十六七八九十", "二十一二三四", "二十五六七八"}
	for _, preset := range []string{"plush", "flow", "bouncy", "crisp", "gentle", "cascade"} {
		got, err := sanitizeLyricAnnotations(lines, nil, `{"motion":"`+preset+`","lines":[]}`)
		if err != nil || got.Motion != preset {
			t.Fatalf("motion %s = %q, err = %v", preset, got.Motion, err)
		}
		if edited, ok := sanitizeEditedLyricAnnotations(lines, &dto.MusicLyricAnnotationsEditReq{Motion: preset}, nil); !ok || edited.Motion != preset {
			t.Fatalf("edited motion %s = %q, ok = %v", preset, edited.Motion, ok)
		}
	}
	gotInvalid, err := sanitizeLyricAnnotations(lines, nil, `{"motion":"unknown_preset","lines":[]}`)
	if err != nil || gotInvalid.Motion != "" {
		t.Fatalf("invalid motion should clear, got %q, err = %v", gotInvalid.Motion, err)
	}
	if _, ok := sanitizeEditedLyricAnnotations(lines, &dto.MusicLyricAnnotationsEditReq{Motion: "bad"}, nil); ok {
		t.Fatal("expected invalid edited motion to fail")
	}

	// 验证预处理句子推进时速计算与提示词注入（快歌 vs 慢歌）
	fastInfo := lyricAnnotationInfo{
		Title:  "FastDenpa",
		Source: "ttml-custom",
		Timed: []lyricTimedLine{
			{Start: 1000, End: 2100, Text: "だんだん堕ちてく天国地獄"},
			{Start: 2200, End: 3300, Text: "答えなんてどこにもないのに"},
			{Start: 3400, End: 4500, Text: "クラクラしちゃうねもう一回"},
			{Start: 4600, End: 5700, Text: "息もできないスピードで"},
			{Start: 5800, End: 6900, Text: "きらめく星屑を追い越して"},
			{Start: 7000, End: 8100, Text: "さあ最後のステップを踏もう"},
		},
	}
	fastPace := lyricPaceSummaryOf(fastInfo)
	if !fastPace.Valid || !strings.Contains(fastPace.RangeHint, "fast") {
		t.Fatalf("expected fast pace summary, got %+v", fastPace)
	}
	prompt := buildLyricAnnotationPrompt(fastInfo, lines)
	if !strings.Contains(prompt, "Line progression pace: median 1.20s/line") {
		t.Fatalf("expected Line progression pace in prompt, got:\n%s", prompt)
	}

	slowInfo := lyricAnnotationInfo{
		Title:  "SlowBallad",
		Source: "ttml-custom",
		Timed: []lyricTimedLine{
			{Start: 1000, End: 5200, Text: "月光静静洒在窗台"},
			{Start: 6000, End: 10200, Text: "风吹过旧年的海"},
			{Start: 11200, End: 15500, Text: "慢慢等雪落下来"},
			{Start: 16500, End: 20800, Text: "故事还没讲完"},
			{Start: 21800, End: 26000, Text: "晚安远方的人"},
		},
	}
	slowPace := lyricPaceSummaryOf(slowInfo)
	if !slowPace.Valid || !strings.Contains(slowPace.RangeHint, "slow") {
		t.Fatalf("expected slow pace summary, got %+v", slowPace)
	}
}
