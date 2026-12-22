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

	// 6. 关闭 AI 后人工译文仍可读
	if err := repo.KV.SetKV("ai_content_translation_enabled", false); err != nil {
		t.Fatalf("disable translation: %v", err)
	}
	if written, err := repo.ContentTranslation.Upsert(anonCtx, &model.ContentTranslation{TargetType: constant.TargetTypePage, TargetID: page.ID, TargetLang: "en", Title: "late AI"}, nil); err != nil || written {
		t.Fatalf("AI overwrote manual translation: %v %v", written, err)
	}
	pubOff, svcerr := s.GetPublic(anonCtx, constant.TargetTypePage, page.ID, "en")
	if svcerr != nil || pubOff.Translation == nil || !pubOff.Translation.IsManual || len(pubOff.AvailableLanguages) != 1 || pubOff.CanTrigger {
		t.Fatalf("expected manual translation when AI disabled, got: %+v, err=%v", pubOff, svcerr)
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

func TestManualMetadataTranslationsWithoutAI(t *testing.T) {
	author, admin, _, post, _ := setupEditTest(t)
	if err := repo.KV.SetKV("ai_content_translation_enabled", false); err != nil {
		t.Fatal(err)
	}
	s := NewContentTranslateService()
	ctx := context.Background()
	for _, kind := range []string{model.PageKindFolder, model.PageKindLink, model.PageKindHTML} {
		page := model.Page{UserID: post.UserID, PageBase: model.PageBase{Title: "导航", Slug: "nav-" + kind, Kind: kind, Description: "原简介"}}
		if err := repo.GetDB().Create(&page).Error; err != nil {
			t.Fatal(err)
		}
		req := &dto.SaveContentTranslationReq{ID: page.ID, TargetLang: "en", Title: "Explore", Content: "unexpected"}
		if _, e := s.SaveManual(author, constant.TargetTypePageMeta, req); e == nil {
			t.Fatal("metadata accepted body")
		}
		req.Content = ""
		editor := author
		if kind == model.PageKindHTML {
			if _, e := s.SaveManual(author, constant.TargetTypePageMeta, req); e == nil {
				t.Fatal("non-admin changed HTML metadata")
			}
			editor = admin
		}
		if _, e := s.SaveManual(editor, constant.TargetTypePageMeta, req); e != nil {
			t.Fatal(e)
		}
		pub, e := s.GetPublic(ctx, constant.TargetTypePage, page.ID, "en")
		if e != nil || pub.CanTrigger || pub.Translation == nil || pub.Translation.Title != "Explore" {
			t.Fatalf("%s: %+v %v", kind, pub, e)
		}
		orig := &dto.PageDto{ID: page.ID, Language: "en", PageBaseDto: dto.PageBaseDto{Kind: kind, Title: page.Title, Description: page.Description}}
		got := ApplyPageListTranslations(ctx, []*dto.PageDto{orig}, "en")[0]
		if got.Title != "Explore" || !got.TitleTranslated || got.Description != page.Description || orig.Title != page.Title {
			t.Fatalf("navigation: %+v", got)
		}
		if _, err := repo.ContentTranslation.Upsert(ctx, &model.ContentTranslation{TargetType: constant.TargetTypePageMeta, TargetID: page.ID, Title: "AI", TargetLang: "ja"}, nil); err != nil {
			t.Fatal(err)
		}
		pub, e = s.GetPublic(ctx, constant.TargetTypePage, page.ID, "ja")
		if e != nil || pub.Translation != nil || len(pub.AvailableLanguages) != 1 || pub.AvailableLanguages[0] != "en" {
			t.Fatalf("AI visibility: %+v %v", pub, e)
		}
	}
	labelID, e := NewLabelService().CreateLabel(admin, &dto.CreateLabelReq{LabelBase: dto.LabelBase{Name: "标签", Slug: "manual-label"}})
	if e != nil {
		t.Fatal(e)
	}
	catID, e := NewCategoryService().CreateCategory(admin, &dto.CategoryDto{Name: "分类", Slug: "manual-category"})
	if e != nil {
		t.Fatal(e)
	}
	for kind, id := range map[string]uint{constant.TargetTypeLabel: labelID, constant.TargetTypeCategory: catID} {
		req := &dto.SaveContentTranslationReq{ID: id, TargetLang: "en", Title: "Notes"}
		if kind == constant.TargetTypeCategory {
			req.Description = "Articles"
		}
		if _, e := s.SaveManual(author, kind, req); e == nil {
			t.Fatal("non-admin saved taxonomy")
		}
		if _, e := s.SaveManual(admin, kind, req); e != nil {
			t.Fatal(e)
		}
		if _, err := repo.ContentTranslation.Upsert(ctx, &model.ContentTranslation{TargetType: kind, TargetID: id, Title: "AI", TargetLang: "en"}, nil); err != nil {
			t.Fatal(err)
		}
		list, e := s.ListForEdit(admin, kind, id)
		if e != nil || len(list.Translations) != 1 || !list.Translations[0].IsManual || list.AIAvailable {
			t.Fatalf("list: %+v %v", list, e)
		}
		if kind == constant.TargetTypeCategory {
			got := ApplyCategoryListTranslations(ctx, []dto.CategoryDto{{ID: id, Name: "分类", Slug: "manual-category"}}, "en")[0]
			if got.Name != "Notes" || got.Description != "Articles" || got.Slug != "manual-category" {
				t.Fatal(got)
			}
		} else {
			got := ApplyLabelListTranslations(ctx, []dto.LabelDto{{ID: id, LabelBase: dto.LabelBase{Name: "标签"}}}, "en")[0]
			if got.Name != "Notes" {
				t.Fatal(got)
			}
		}
		if e := s.DeleteForEdit(author, kind, id, "en"); e == nil {
			t.Fatal("non-admin deleted taxonomy")
		}
		if e := s.DeleteForEdit(admin, kind, id, "en"); e != nil {
			t.Fatal(e)
		}
		if row, err := repo.ContentTranslation.Get(ctx, kind, id, "en"); err != nil || row != nil {
			t.Fatalf("delete: %+v %v", row, err)
		}
	}
}

func TestPageTranslationScopeAndConcurrentRewrite(t *testing.T) {
	author, _, _, post, _ := setupEditTest(t)
	s := NewContentTranslateService()
	page := model.Page{UserID: post.UserID, PageBase: model.PageBase{Title: "原文", Slug: "scope-switch", Kind: model.PageKindContent}}
	if err := repo.GetDB().Create(&page).Error; err != nil {
		t.Fatal(err)
	}
	req := &dto.SaveContentTranslationReq{ID: page.ID, TargetLang: "en", Title: "Title", Content: "<p>Original</p>"}
	if _, e := s.SaveManual(author, constant.TargetTypePage, req); e != nil {
		t.Fatal(e)
	}
	old, err := repo.ContentTranslation.Get(author, constant.TargetTypePage, page.ID, "en")
	if err != nil || old == nil {
		t.Fatal(err)
	}
	rewritten := *old
	rewritten.ID = 0
	rewritten.Content = "<p>AI</p>"
	rewritten.IsManual = false
	if ok, err := repo.ContentTranslation.Upsert(author, &rewritten, old); err != nil || !ok {
		t.Fatalf("rewrite: %v %v", ok, err)
	}
	previous, err := repo.ContentTranslation.Get(author, constant.TargetTypePage, page.ID, "en")
	if err != nil || previous == nil || previous.IsManual {
		t.Fatal("rewrite failed")
	}
	if _, e := s.SaveManual(author, constant.TargetTypePage, req); e != nil {
		t.Fatal(e)
	}
	if ok, err := repo.ContentTranslation.Upsert(author, &rewritten, previous); err != nil || ok {
		t.Fatalf("stale rewrite: %v %v", ok, err)
	}
	change := func(kind string) {
		if err := repo.GetDB().Model(&page).Update("kind", kind).Error; err != nil {
			t.Fatal(err)
		}
	}
	change(model.PageKindFolder)
	req.Content = ""
	if _, e := s.SaveManual(author, constant.TargetTypePageMeta, req); e != nil {
		t.Fatal(e)
	}
	change(model.PageKindContent)
	if _, e := s.SaveManual(author, constant.TargetTypePageMeta, req); e == nil {
		t.Fatal("stale metadata form accepted")
	}
	if e := s.DeleteForEdit(author, constant.TargetTypePageMeta, page.ID, "en"); e == nil {
		t.Fatal("stale delete accepted")
	}
	list, e := s.ListForEdit(author, constant.TargetTypePage, page.ID)
	if e != nil || len(list.Translations) != 1 || list.Translations[0].Content != "<p>Original</p>" {
		t.Fatalf("lost original: %+v %v", list, e)
	}
}
