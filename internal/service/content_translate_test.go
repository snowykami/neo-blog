package service

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/repo"
	"github.com/snowykami/neo-blog/internal/tools"
	"github.com/snowykami/neo-blog/pkg/constant"
)

func TestHTMLTranslatableNodesSkipsCodeMathAndComponents(t *testing.T) {
	src := `<p>你好 <strong>世界</strong>，使用 <code>fmt.Println("hi")</code> 很方便。</p>` +
		`<pre><code>const x = "不要翻译我"</code></pre>` +
		`<span class="katex">E=mc^2</span>` +
		`<div data-component="callout" data-props='{"title":"keep"}'><p>组件内部</p></div>` +
		`<p>第二段文字</p>`

	roots, nodes, err := parseHTMLTranslatableNodes(src)
	if err != nil {
		t.Fatalf("parseHTMLTranslatableNodes failed: %v", err)
	}
	if len(nodes) != 5 {
		t.Fatalf("expected 5 translatable text nodes, got %d", len(nodes))
	}
	for _, n := range nodes {
		lead, core, trail := splitEdgeWhitespace(n.Data)
		n.Data = lead + "[EN:" + core + "]" + trail
	}
	out, err := renderHTMLFragment(roots)
	if err != nil {
		t.Fatalf("renderHTMLFragment failed: %v", err)
	}
	if !strings.Contains(out, `<code>fmt.Println(&#34;hi&#34;)</code>`) && !strings.Contains(out, `<code>fmt.Println("hi")</code>`) {
		t.Fatalf("inline code should remain untouched, got: %s", out)
	}
	if !strings.Contains(out, `<pre><code>const x = &#34;不要翻译我&#34;</code></pre>`) && !strings.Contains(out, `<pre><code>const x = "不要翻译我"</code></pre>`) {
		t.Fatalf("pre/code block should remain untouched, got: %s", out)
	}
	if !strings.Contains(out, `<span class="katex">E=mc^2</span>`) {
		t.Fatalf("katex node should remain untouched, got: %s", out)
	}
	if !strings.Contains(out, `data-component="callout"`) || !strings.Contains(out, `<p>组件内部</p></div>`) {
		t.Fatalf("custom component should remain untouched, got: %s", out)
	}
	if !strings.Contains(out, `[EN:你好] <strong>[EN:世界]</strong>`) {
		t.Fatalf("leading/trailing whitespace around inline tags should be preserved, got: %s", out)
	}
}

func TestContentTranslateHashStaleAnonymousAndManualProtection(t *testing.T) {
	authorCtx, adminCtx, _, samplePost, _ := setupEditTest(t)
	configureTestAI(t)
	if err := repo.KV.SetKV("ai_content_translation_enabled", true); err != nil {
		t.Fatalf("set kv: %v", err)
	}
	if err := repo.KV.SetKV("ai_content_translation_allow_anonymous", false); err != nil {
		t.Fatalf("set kv: %v", err)
	}
	_ = authorCtx

	page := model.Page{
		UserID: samplePost.UserID,
		PageBase: model.PageBase{
			Title:       "隐私政策",
			Slug:        "privacy-policy-test",
			Description: "本站隐私说明",
			Content:     "<p>我们尊重您的隐私。</p>",
			Kind:        model.PageKindContent,
		},
	}
	if err := repo.GetDB().Create(&page).Error; err != nil {
		t.Fatalf("create page: %v", err)
	}

	s := NewContentTranslateService()
	origComplete := s.complete
	calls := 0
	s.complete = func(ctx context.Context, cfg tools.AIConfig, system, user string) (string, error) {
		calls++
		idx := strings.Index(user, "[")
		var items []translateBatchItem
		if err := json.Unmarshal([]byte(user[idx:]), &items); err != nil {
			return "", err
		}
		out := translateBatchResponse{SourceLang: "zh", Items: make([]translateBatchItem, 0, len(items))}
		for _, it := range items {
			out.Items = append(out.Items, translateBatchItem{Index: it.Index, Text: "EN:" + it.Text})
		}
		b, _ := json.Marshal(out)
		return string(b), nil
	}
	defer func() { s.complete = origComplete }()

	anonCtx := context.Background()

	// 1. 匿名翻译默认关闭，未登录访客触发应被拒绝
	if _, svcerr := s.TriggerPublic(anonCtx, constant.TargetTypePage, page.ID, "en", "198.51.100.1"); svcerr == nil || svcerr.Message != "anonymous_translation_disabled" {
		t.Fatalf("expected anonymous_translation_disabled, got: %v", svcerr)
	}

	// 2. 开启匿名翻译后，未登录访客可触发并落库缓存
	if err := repo.KV.SetKV("ai_content_translation_allow_anonymous", true); err != nil {
		t.Fatalf("enable anon: %v", err)
	}
	res, svcerr := s.TriggerPublic(anonCtx, constant.TargetTypePage, page.ID, "en-US", "198.51.100.1")
	if svcerr != nil {
		t.Fatalf("TriggerPublic failed: %v", svcerr)
	}
	if res.TargetLang != "en" || res.Title != "EN:隐私政策" || !strings.Contains(res.Content, "EN:我们尊重您的隐私。") || res.IsStale {
		t.Fatalf("unexpected translation result: %+v", res)
	}
	if calls != 1 {
		t.Fatalf("expected 1 LLM call, got %d", calls)
	}

	// 3. 再次请求命中缓存，不增加模型调用
	if _, svcerr := s.TriggerPublic(anonCtx, constant.TargetTypePage, page.ID, "en", "198.51.100.1"); svcerr != nil {
		t.Fatalf("cached TriggerPublic failed: %v", svcerr)
	}
	if calls != 1 {
		t.Fatalf("expected cache hit without LLM call, got %d calls", calls)
	}

	// 4. 修改原文后，GetPublic 返回 is_stale=true（不删除旧译文）
	if err := repo.GetDB().Model(&page).Update("content", "<p>我们更新了隐私说明。</p>").Error; err != nil {
		t.Fatalf("update page content: %v", err)
	}
	pub, svcerr := s.GetPublic(anonCtx, constant.TargetTypePage, page.ID, "en")
	if svcerr != nil || pub.Translation == nil || !pub.Translation.IsStale {
		t.Fatalf("expected stale translation after source update, got: %+v, err=%v", pub, svcerr)
	}

	// 5. 管理员人工精修译文后，即便原文再变动，前台按需触发也不得覆盖人工译文
	saved, svcerr := s.SaveManual(adminCtx, constant.TargetTypePage, &dto.SaveContentTranslationReq{
		ID:          page.ID,
		TargetLang:  "en",
		SourceLang:  "zh",
		Title:       "Privacy Policy (Official)",
		Description: "Official privacy notice",
		Content:     "<p>Hand-crafted policy.</p>",
	})
	if svcerr != nil || !saved.IsManual || saved.IsStale {
		t.Fatalf("unexpected SaveManual result: %+v, err=%v", saved, svcerr)
	}
	if err := repo.GetDB().Model(&page).Update("content", "<p>微调了一处措辞。</p>").Error; err != nil {
		t.Fatalf("update page again: %v", err)
	}
	afterManual, svcerr := s.TriggerPublic(anonCtx, constant.TargetTypePage, page.ID, "en", "198.51.100.2")
	if svcerr != nil {
		t.Fatalf("TriggerPublic after manual failed: %v", svcerr)
	}
	if afterManual.Title != "Privacy Policy (Official)" || !afterManual.IsManual || !afterManual.IsStale {
		t.Fatalf("manual translation should be preserved and marked stale, got: %+v", afterManual)
	}
	if calls != 1 {
		t.Fatalf("manual translation should not be overwritten by public trigger, got %d calls", calls)
	}

	// 6. 关闭总开关后，GetPublic 不再返回译文
	if err := repo.KV.SetKV("ai_content_translation_enabled", false); err != nil {
		t.Fatalf("disable translation: %v", err)
	}
	pubOff, svcerr := s.GetPublic(anonCtx, constant.TargetTypePage, page.ID, "en")
	if svcerr != nil || pubOff.Translation != nil || len(pubOff.AvailableLanguages) != 0 {
		t.Fatalf("expected empty public translation when disabled, got: %+v, err=%v", pubOff, svcerr)
	}
}

func TestParseContentTranslateBatchJSONAndSanitizeHTML(t *testing.T) {
	// 译文正文包含 </think> 且后续含 { 时，不应被误截断
	raw := `{"source_lang":"zh","items":[{"i":0,"t":"DeepSeek uses <think> and </think> tags."},{"i":1,"t":"JSON object {key: val} example."}]}`
	parsed, ok := parseContentTranslateBatchJSON(raw)
	if !ok || len(parsed.Items) != 2 {
		t.Fatalf("expected valid parse for </think> inside JSON, got ok=%v parsed=%+v", ok, parsed)
	}

	// 空 items 数组必须拒绝
	if _, ok := parseContentTranslateBatchJSON(`{"source_lang":"zh","items":[]}`); ok {
		t.Fatalf("empty items should be rejected")
	}

	// 服务端人工译文保存净化 XSS
	dirty := `<p>Hello</p><script>alert(1)</script><img src="x" onerror="alert(2)"><a href="javascript:alert(3)">click</a>`
	clean, err := sanitizeTranslationHTML(dirty)
	if err != nil {
		t.Fatalf("sanitizeTranslationHTML error: %v", err)
	}
	if strings.Contains(clean, "<script") || strings.Contains(clean, "onerror") || strings.Contains(clean, "javascript:") {
		t.Fatalf("unsafe HTML was not stripped: %s", clean)
	}
	if !strings.Contains(clean, "<p>Hello</p>") {
		t.Fatalf("safe paragraph should be preserved: %s", clean)
	}
}

func TestDetectContentLanguageAndBatchOverlay(t *testing.T) {
	if got := model.DetectContentLanguage("理解网络的分层模型", "<p>这是一篇中文技术文章。</p><pre><code>func main() {}</code></pre>"); got != "zh" {
		t.Fatalf("expected zh, got %q", got)
	}
	// 纯简体句含「什、以、因、所、有」不得误判为 zh-tw
	if got := model.DetectContentLanguage("为什么所有用户都可以拥有自己的空间", "<p>因为所以所有用户都可以拥有。</p>"); got != "zh" {
		t.Fatalf("expected zh for simplified sentence, got %q", got)
	}
	// 中文标题 + 全篇自定义组件/URL 链接不得误判为 en
	if got := model.DetectContentLanguage("台湾歌曲测试", `<div data-component="neteaseSong"><p><a href="https://music.163.com/#/song?id=12345">music.163.com/#/song?id=12345</a></p></div>`); got != "zh" {
		t.Fatalf("expected zh for chinese title with component urls, got %q", got)
	}
	if got := model.DetectContentLanguage("How to Fix Any Bug", "<p>Debugging is a systematic process for finding root causes.</p>"); got != "en" {
		t.Fatalf("expected en, got %q", got)
	}
	if got := model.DetectContentLanguage("日本語の記事", "<p>これはテストのための記事です。</p>"); got != "ja" {
		t.Fatalf("expected ja, got %q", got)
	}
	if got := model.DetectContentLanguage("한국어 테스트", "<p>이것은 테스트 게시글입니다.</p>"); got != "ko" {
		t.Fatalf("expected ko, got %q", got)
	}

	_, adminCtx, _, samplePost, _ := setupEditTest(t)
	configureTestAI(t)
	if err := repo.KV.SetKV("ai_content_translation_enabled", true); err != nil {
		t.Fatalf("set kv: %v", err)
	}
	s := NewContentTranslateService()

	// 手动指定原文语言为 en 后，rememberContentLanguage 不得覆盖
	lang, manual, svcerr := s.UpdateSourceLanguage(adminCtx, constant.TargetTypePost, samplePost.ID, "en")
	if svcerr != nil || lang != "en" || !manual {
		t.Fatalf("UpdateSourceLanguage failed: lang=%q manual=%v err=%v", lang, manual, svcerr)
	}
	rememberContentLanguage(constant.TargetTypePost, samplePost.ID, "zh")
	var reloaded model.Post
	if err := repo.GetDB().First(&reloaded, samplePost.ID).Error; err != nil {
		t.Fatalf("reload post: %v", err)
	}
	if reloaded.Language != "en" || !reloaded.LanguageManual {
		t.Fatalf("manual language should not be overwritten, got %q manual=%v", reloaded.Language, reloaded.LanguageManual)
	}

	// 保存一份英文译文并验证列表 / 上下篇 / 卡片批量叠加不污染原指针对象
	if _, svcerr := s.SaveManual(adminCtx, constant.TargetTypePost, &dto.SaveContentTranslationReq{
		ID:          samplePost.ID,
		TargetLang:  "en",
		SourceLang:  "zh",
		Title:       "Translated Title",
		Description: "Translated Desc",
		Content:     "<p>Translated excerpt body</p>",
	}); svcerr != nil {
		t.Fatalf("SaveManual failed: %v", svcerr)
	}

	orig := &dto.PostDto{ID: samplePost.ID, PostBaseDto: dto.PostBaseDto{Title: "原标题", Description: "原简介"}}
	overlaid := ApplyPostListTranslations(context.Background(), []*dto.PostDto{orig}, "en")
	if overlaid[0].Title != "Translated Title" || overlaid[0].Description != "Translated Desc" {
		t.Fatalf("expected overlaid post dto, got %+v", overlaid[0])
	}
	if orig.Title != "原标题" {
		t.Fatalf("original cached pointer should not be mutated")
	}

	neighbors := &dto.PostNeighborsResp{
		Prev:    &dto.PostNeighborItemDto{ID: samplePost.ID, Title: "原标题"},
		Related: []dto.PostNeighborItemDto{{ID: samplePost.ID, Title: "原标题"}},
	}
	overlaidN := ApplyPostNeighborsTranslations(context.Background(), neighbors, "en")
	if overlaidN.Prev.Title != "Translated Title" || overlaidN.Related[0].Title != "Translated Title" {
		t.Fatalf("expected overlaid neighbors, got %+v", overlaidN)
	}
	if neighbors.Prev.Title != "原标题" {
		t.Fatalf("original neighbors cache should not be mutated")
	}
}
