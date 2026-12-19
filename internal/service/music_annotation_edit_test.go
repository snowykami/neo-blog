package service

import (
	"context"
	"encoding/json"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/llmclient"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/repo"
	"github.com/snowykami/neo-blog/internal/tools"
	"github.com/snowykami/neo-blog/pkg/sharedstate"
)

func TestLyricOffset(t *testing.T) {
	setupTTMLDB(t)
	s := NewMusicService()
	ctx := context.Background()
	if svcerr := s.SaveLyricOffset(ctx, 7, "ncm-yrc", 300); svcerr != nil {
		t.Fatal(svcerr)
	}
	if svcerr := s.SaveLyricOffset(ctx, 7, "qq-qrc", -150); svcerr != nil {
		t.Fatal(svcerr)
	}
	// 再次保存覆盖同一来源
	if svcerr := s.SaveLyricOffset(ctx, 7, "ncm-yrc", 450); svcerr != nil {
		t.Fatal(svcerr)
	}
	got, svcerr := s.GetLyricSettings(ctx, 7)
	if svcerr != nil || !reflect.DeepEqual(got.Offsets, map[string]int{"ncm-yrc": 450, "qq-qrc": -150}) {
		t.Fatalf("offsets = %+v, %v", got, svcerr)
	}
	// 为 0 时清除；未知来源与超出范围的偏移不接受
	if svcerr := s.SaveLyricOffset(ctx, 7, "qq-qrc", 0); svcerr != nil {
		t.Fatal(svcerr)
	}
	if got, _ = s.GetLyricSettings(ctx, 7); !reflect.DeepEqual(got.Offsets, map[string]int{"ncm-yrc": 450}) {
		t.Fatalf("after clear = %+v", got.Offsets)
	}
	for _, bad := range []struct {
		source string
		offset int
	}{{"netease", 100}, {"ncm-yrc", lyricOffsetMaxMs + 1}, {"ncm-yrc", -lyricOffsetMaxMs - 1}} {
		if svcerr := s.SaveLyricOffset(ctx, 7, bad.source, bad.offset); svcerr == nil {
			t.Errorf("%s %d should be rejected", bad.source, bad.offset)
		}
	}
}

func TestLyricPin(t *testing.T) {
	setupTTMLDB(t)
	// 保存后会重新选择全站歌词版本：不请求上游
	stubLyricSources(t, nil)
	s := NewMusicService()
	ctx := context.Background()
	if got, _ := s.GetLyricSettings(ctx, 8); got.Pin != "" {
		t.Fatalf("pin = %q", got.Pin)
	}
	for _, kind := range []string{"qq", "ttml"} {
		if _, svcerr := s.SaveLyricPin(ctx, 8, kind); svcerr != nil {
			t.Fatal(svcerr)
		}
	}
	if got, _ := s.GetLyricSettings(ctx, 8); got.Pin != "ttml" {
		t.Fatalf("pin = %q", got.Pin)
	}
	// 为空时取消；未知来源不接受
	if _, svcerr := s.SaveLyricPin(ctx, 8, ""); svcerr != nil {
		t.Fatal(svcerr)
	}
	if got, _ := s.GetLyricSettings(ctx, 8); got.Pin != "" {
		t.Fatalf("pin after clear = %q", got.Pin)
	}
	if _, svcerr := s.SaveLyricPin(ctx, 8, "spotify"); svcerr == nil {
		t.Fatal("unknown kind should be rejected")
	}
}

func TestSanitizeEditedLyricAnnotations(t *testing.T) {
	lines := []string{"樱花飘落的季节", "我们说再见", "樱花飘落的季节"}
	req := &dto.MusicLyricAnnotationsEditReq{
		Font: "kai", Intro: "  春天的告别  ", Accent: "#FFB37A",
		Spotlights: []dto.MusicLyricAnnotationSpotlight{{Text: "樱花飘落的季节", Occurrence: 1}, {Text: "我们说再见"}},
		Lines: []dto.MusicLyricAnnotationLine{
			{Text: "樱花飘落的季节", ChorusStart: true, Scene: "petals", SceneColor: "pink", SceneLines: 4, Phrases: []dto.MusicLyricAnnotationPhrase{
				{Text: "樱花", Effect: "glow", Color: "cherry-blossom", Styles: []string{"bold", "bold"}},
				{Text: "季节", Effect: "shatter"},
			}},
			{Text: "我们说再见", Mood: "sad", Phrases: []dto.MusicLyricAnnotationPhrase{{Text: "再见", Effect: "dissolve"}}},
		},
	}
	data, ok := sanitizeEditedLyricAnnotations(lines, req, nil)
	if !ok {
		t.Fatal("valid annotation rejected")
	}
	want := lyricAnnotationData{
		Font: "kai", Intro: "春天的告别", Accent: "#ffb37a",
		Spotlights: []dto.MusicLyricAnnotationSpotlight{{Text: "樱花飘落的季节", Occurrence: 1}, {Text: "我们说再见"}},
		Lines: []dto.MusicLyricAnnotationLine{
			// 副歌起点也是副歌；旧版颜色名映射到新色板；重复的字形去掉
			{Text: "樱花飘落的季节", Chorus: true, ChorusStart: true, Scene: "petals", SceneColor: "cherry-blossom", SceneLines: 4, Phrases: []dto.MusicLyricAnnotationPhrase{
				{Text: "樱花", Effect: "glow", Color: "cherry-blossom", Styles: []string{"bold"}},
				{Text: "季节", Effect: "shatter"},
			}},
			{Text: "我们说再见", Mood: "sad", Phrases: []dto.MusicLyricAnnotationPhrase{{Text: "再见", Effect: "dissolve"}}},
		},
	}
	if !reflect.DeepEqual(data, want) {
		t.Fatalf("data = %+v\nwant %+v", data, want)
	}

	// 不合法的编辑整体拒绝（不静默修正）
	invalid := []func(r *dto.MusicLyricAnnotationsEditReq){
		func(r *dto.MusicLyricAnnotationsEditReq) { r.Lines[0].Phrases[0].Effect = "explode" },
		func(r *dto.MusicLyricAnnotationsEditReq) { r.Lines[0].Phrases[0].Text = "樱花雨" },
		func(r *dto.MusicLyricAnnotationsEditReq) { r.Lines[0].Phrases[1].Text = " 樱花 " },
		func(r *dto.MusicLyricAnnotationsEditReq) { r.Lines[1].Text = "不存在的一行" },
		func(r *dto.MusicLyricAnnotationsEditReq) { r.Lines[1].Text = "樱花飘落的季节" },
		func(r *dto.MusicLyricAnnotationsEditReq) { r.Lines[1].Mood = "angry" },
		func(r *dto.MusicLyricAnnotationsEditReq) { r.Lines[0].Phrases[0].Color = "neon" },
		func(r *dto.MusicLyricAnnotationsEditReq) {
			r.Spotlights[1] = dto.MusicLyricAnnotationSpotlight{Text: "不存在的一行"}
		},
		func(r *dto.MusicLyricAnnotationsEditReq) { r.Spotlights[1] = r.Spotlights[0] },
		// 「樱花飘落的季节」只出现两次
		func(r *dto.MusicLyricAnnotationsEditReq) { r.Spotlights[0].Occurrence = 2 },
		func(r *dto.MusicLyricAnnotationsEditReq) { r.Spotlights[0].Occurrence = -1 },
		func(r *dto.MusicLyricAnnotationsEditReq) {
			r.Spotlights = slices.Repeat(r.Spotlights, 4)
		},
		func(r *dto.MusicLyricAnnotationsEditReq) { r.Accent = "orange" },
		func(r *dto.MusicLyricAnnotationsEditReq) { r.Lines[0].SceneLines = lyricAnnotationMaxSceneLines + 1 },
		func(r *dto.MusicLyricAnnotationsEditReq) { r.Lines[0].SceneLines = -1 },
		func(r *dto.MusicLyricAnnotationsEditReq) { r.Font = "comic" },
		func(r *dto.MusicLyricAnnotationsEditReq) {
			r.Intro = string(make([]rune, lyricAnnotationMaxIntroRunes+1))
		},
	}
	for i, mutate := range invalid {
		copied := *req
		copied.Lines = []dto.MusicLyricAnnotationLine{req.Lines[0], req.Lines[1]}
		copied.Lines[0].Phrases = append([]dto.MusicLyricAnnotationPhrase{}, req.Lines[0].Phrases...)
		copied.Spotlights = slices.Clone(req.Spotlights)
		mutate(&copied)
		if _, ok := sanitizeEditedLyricAnnotations(lines, &copied, nil); ok {
			t.Errorf("case %d should be rejected", i)
		}
	}
}

func TestEditedLyricAnnotationLocked(t *testing.T) {
	setupEditTest(t)
	calls := 0
	done := make(chan struct{}, 2)
	service := &lyricAnnotationService{
		limiter:     &llmclient.Limiter{},
		concurrency: func() int { return 1 },
		complete: func(_ context.Context, _ tools.AIConfig, system, _ string) (string, error) {
			if system == lyricAnnotationText.PlanPrompt {
				calls++
			}
			return `{"lines":[{"i":0,"phrases":[{"text":"心动","effect":"swell"}]}]}`, nil
		},
		done: func() { done <- struct{}{} },
	}
	lines := []string{"怦然心动"}
	cfg := tools.AIConfig{Model: "test"}
	if _, svcerr := service.get(2, lines, lyricAnnotationInfo{}, cfg); svcerr != nil {
		t.Fatal(svcerr)
	}
	<-done
	// 手动编辑过：保持永久有效不自动重新生成
	edited := time.Now()
	repo.GetDB().Model(&model.LyricAnnotation{}).Where("song_id = ?", 2).Updates(map[string]any{"created_at": time.Now().Add(-365 * 24 * time.Hour), "edited_at": edited})
	if got, _ := service.get(2, lines, lyricAnnotationInfo{}, cfg); got.Stale || service.running(lyricAnnotationKeyOf(2, lines)) {
		t.Fatalf("edited annotation should not regenerate: %+v", got)
	}
	// 管理员手动刷新时覆盖，并清空编辑时间
	service.refresh(2, lines, lyricAnnotationInfo{}, cfg)
	<-done
	var record model.LyricAnnotation
	repo.GetDB().Where("song_id = ?", 2).First(&record)
	if record.EditedAt != nil || calls != 2 {
		t.Fatalf("refresh should overwrite edits: edited_at=%v calls=%d", record.EditedAt, calls)
	}
}

func lyricAnnotationKeyOf(id int64, lines []string) string {
	key, _ := lyricAnnotationKey(id, lines)
	return key
}

func TestSaveLyricAnnotationsPreservesSingers(t *testing.T) {
	setupTTMLDB(t)
	sharedstate.UseMemory()
	stubLyricSources(t, map[string]lyricSourceResult{
		"ncm": {data: &dto.MusicLyricDto{Lrc: lyricPart(pipaNCMLrc), Yrc: lyricPart(pipaNCMYrc)}, outcome: lyricOutcomeHit},
	})
	s := NewMusicService()
	ctx := context.Background()
	editor, svcerr := s.GetLyricAnnotationEditor(ctx, 13)
	if svcerr != nil || len(editor.Lines) == 0 {
		t.Fatalf("editor = %+v %v", editor, svcerr)
	}
	_, hash := lyricAnnotationKey(13, editor.Lines)
	singers := []dto.MusicLyricAnnotationSinger{
		{ID: "v1", Name: "甲", Color: "sky"},
		{ID: "v2", Name: "乙", Color: "cherry-blossom"},
	}
	raw, _ := json.Marshal(lyricAnnotationData{
		Lines:   []dto.MusicLyricAnnotationLine{},
		Singers: singers,
	})
	if err := repo.GetDB().Create(&model.LyricAnnotation{SongID: 13, LyricHash: hash, Data: string(raw), Model: "test"}).Error; err != nil {
		t.Fatal(err)
	}
	req := &dto.MusicLyricAnnotationsEditReq{
		Intro: "保留声部信息",
		Lines: []dto.MusicLyricAnnotationLine{{
			Text:    editor.Lines[0],
			Phrases: []dto.MusicLyricAnnotationPhrase{{Text: "浔阳江头", Effect: "glow"}},
		}},
	}
	saved, svcerr := s.SaveLyricAnnotations(ctx, 13, req)
	if svcerr != nil || saved.Annotation == nil {
		t.Fatalf("save = %+v %v", saved, svcerr)
	}
	if !reflect.DeepEqual(saved.Annotation.Singers, singers) {
		t.Fatalf("singers after edit = %+v, want %+v", saved.Annotation.Singers, singers)
	}
}

func TestEditRepeatedLyricOccurrences(t *testing.T) {
	lines := []string{"回家吧", "回家吧"}
	check := func(first, second *int, valid bool) {
		t.Helper()
		req := &dto.MusicLyricAnnotationsEditReq{Lines: []dto.MusicLyricAnnotationLine{
			{Text: lines[0], Occurrence: first, Scene: "rain"},
			{Text: lines[1], Occurrence: second, Scene: "snow"},
		}}
		data, ok := sanitizeEditedLyricAnnotations(lines, req, nil)
		if ok != valid {
			t.Fatalf("valid = %v, want %v", ok, valid)
		}
		if ok {
			raw, err := json.Marshal(data)
			if err != nil {
				t.Fatal(err)
			}
			got := parseLyricAnnotationData(string(raw)).Lines
			if len(got) != 2 || got[0].Occurrence == nil || *got[0].Occurrence != 0 || got[1].Occurrence == nil || *got[1].Occurrence != 1 || got[1].Scene != "snow" {
				t.Fatalf("round trip = %+v", got)
			}
		}
	}
	check(new(0), new(1), true)
	check(new(0), new(0), false)
	check(new(-1), new(1), false)
	check(new(0), new(2), false)
	check(nil, new(1), false)
	check(new(0), nil, false)
}
