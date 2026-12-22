package service

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/llmclient"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/repo"
	"github.com/snowykami/neo-blog/internal/tools"
	"github.com/snowykami/neo-blog/pkg/constant"
)

func mockTaxonomyComplete(_ context.Context, _ tools.AIConfig, _ string, user string) (string, error) {
	idx := strings.Index(user, "[")
	if idx < 0 {
		return `{"source_lang":"zh","items":[]}`, nil
	}
	var items []translateBatchItem
	_ = json.Unmarshal([]byte(user[idx:]), &items)
	out := make([]translateBatchItem, 0, len(items))
	for _, it := range items {
		out = append(out, translateBatchItem{
			Index: it.Index,
			Text:  "EN:" + it.Text,
		})
	}
	b, _ := json.Marshal(translateBatchResponse{SourceLang: "zh", Items: out})
	return string(b), nil
}

func TestTaxonomyTranslateAutoOnPostAndOverlayAndCleanup(t *testing.T) {
	authorCtx, adminCtx, _, samplePost, _ := setupEditTest(t)
	configureTestAI(t)
	if err := repo.KV.SetKV("ai_content_translation_enabled", true); err != nil {
		t.Fatalf("set kv: %v", err)
	}
	if err := repo.KV.SetKV("ai_content_translation_allow_anonymous", true); err != nil {
		t.Fatalf("set kv: %v", err)
	}

	// 创建分类与标签并绑定到测试文章
	catID, svcerr := NewCategoryService().CreateCategory(adminCtx, &dto.CategoryDto{
		Name:        "技术笔记",
		Description: "日常折腾记录",
		Slug:        "tech-notes",
	})
	if svcerr != nil {
		t.Fatalf("create category: %v", svcerr)
	}
	labelID, svcerr := NewLabelService().CreateLabel(adminCtx, &dto.CreateLabelReq{
		LabelBase: dto.LabelBase{Name: "前端优化", Slug: "frontend-opt"},
	})
	if svcerr != nil {
		t.Fatalf("create label: %v", svcerr)
	}
	if err := repo.GetDB().Model(&model.Post{}).Where("id = ?", samplePost.ID).Updates(map[string]any{
		"category_id": catID,
		"is_private":  false,
		"is_draft":    false,
	}).Error; err != nil {
		t.Fatalf("bind category: %v", err)
	}
	var lbl model.Label
	if err := repo.GetDB().First(&lbl, labelID).Error; err != nil {
		t.Fatalf("get label: %v", err)
	}
	if err := repo.GetDB().Model(&samplePost).Association("Labels").Replace(&lbl); err != nil {
		t.Fatalf("bind label: %v", err)
	}

	s := &ContentTranslateService{
		limiter:     llmclient.DefaultLimiter,
		complete:    mockTaxonomyComplete,
		concurrency: func() int { return 2 },
		anonLimit:   10,
		userLimit:   10,
	}

	// 1. 触发文章翻译时应顺带翻译关联标签与分类并返回译名
	tr, svcerr := s.TriggerPublic(context.Background(), constant.TargetTypePost, samplePost.ID, "en", "127.0.0.1")
	if svcerr != nil {
		t.Fatalf("TriggerPublic failed: %v", svcerr)
	}
	if tr.CategoryName != "EN:技术笔记" {
		t.Fatalf("expected translated category_name 'EN:技术笔记', got %q", tr.CategoryName)
	}
	if tr.LabelNames[labelID] != "EN:前端优化" {
		t.Fatalf("expected translated label name 'EN:前端优化', got %q", tr.LabelNames[labelID])
	}

	// 2. 列表叠加接口应浅拷贝替换 Name/Description 且保留 Slug 不变、不污染原 slice
	origLabels := []dto.LabelDto{{ID: labelID, LabelBase: dto.LabelBase{Name: "前端优化", Slug: "frontend-opt"}}}
	translatedLabels := ApplyLabelListTranslations(context.Background(), origLabels, "en")
	if translatedLabels[0].Name != "EN:前端优化" || translatedLabels[0].Slug != "frontend-opt" {
		t.Fatalf("unexpected translated label: %+v", translatedLabels[0])
	}
	if origLabels[0].Name != "前端优化" {
		t.Fatalf("ApplyLabelListTranslations mutated input slice")
	}

	origCats := []dto.CategoryDto{{ID: catID, Name: "技术笔记", Description: "日常折腾记录", Slug: "tech-notes"}}
	translatedCats := ApplyCategoryListTranslations(context.Background(), origCats, "en")
	if translatedCats[0].Name != "EN:技术笔记" || translatedCats[0].Description != "EN:日常折腾记录" || translatedCats[0].Slug != "tech-notes" {
		t.Fatalf("unexpected translated category: %+v", translatedCats[0])
	}
	if origCats[0].Name != "技术笔记" {
		t.Fatalf("ApplyCategoryListTranslations mutated input slice")
	}

	// 3. 管理员一键批量翻译：非管理员应被拒绝（403）；管理员跳过已翻译与人工译文
	if _, svcerr := s.TranslateAllTaxonomyForAdmin(authorCtx, "en", false); svcerr == nil || svcerr.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for non-admin, got %v", svcerr)
	}
	extraLabelID, svcerr := NewLabelService().CreateLabel(adminCtx, &dto.CreateLabelReq{
		LabelBase: dto.LabelBase{Name: "生活随笔", Slug: "life-notes"},
	})
	if svcerr != nil {
		t.Fatalf("create extra label: %v", svcerr)
	}
	batchResp, svcerr := s.TranslateAllTaxonomyForAdmin(adminCtx, "en", false)
	if svcerr != nil {
		t.Fatalf("TranslateAllTaxonomyForAdmin failed: %v", svcerr)
	}
	if batchResp.LabelsTranslated < 1 || batchResp.CategoriesTranslated != 0 || batchResp.Skipped < 2 {
		t.Fatalf("unexpected batch result: %+v", batchResp)
	}
	extraRow, err := repo.ContentTranslation.Get(context.Background(), constant.TargetTypeLabel, extraLabelID, "en")
	if err != nil || extraRow == nil || extraRow.Title != "EN:生活随笔" {
		t.Fatalf("expected extra label translation saved, got %+v, err=%v", extraRow, err)
	}

	// 批量重翻等待 AI 返回期间，管理员删除的译文不能被迟到的结果重建。
	s.complete = func(ctx context.Context, cfg tools.AIConfig, system, user string) (string, error) {
		if e := s.DeleteForEdit(adminCtx, constant.TargetTypeLabel, extraLabelID, "en"); e != nil {
			return "", e
		}
		return mockTaxonomyComplete(ctx, cfg, system, user)
	}
	if _, e := s.TranslateAllTaxonomyForAdmin(adminCtx, "en", true); e != nil {
		t.Fatal(e)
	}
	if row, err := repo.ContentTranslation.Get(adminCtx, constant.TargetTypeLabel, extraLabelID, "en"); err != nil || row != nil {
		t.Fatalf("deleted translation recreated: %+v %v", row, err)
	}

	// 3.5 重命名标签/分类后，旧的自动译文应因 SourceHash 不匹配而自动降级回当前原名，不再返回过期译名
	if _, svcerr := NewLabelService().UpdateLabel(adminCtx, &dto.UpdateLabelReq{
		ID:        labelID,
		LabelBase: dto.LabelBase{Name: "后端架构", Slug: "frontend-opt"},
	}); svcerr != nil {
		t.Fatalf("UpdateLabel failed: %v", svcerr)
	}
	renamedLabels := ApplyLabelListTranslations(context.Background(), []dto.LabelDto{{ID: labelID, LabelBase: dto.LabelBase{Name: "后端架构", Slug: "frontend-opt"}}}, "en")
	if renamedLabels[0].Name != "后端架构" {
		t.Fatalf("expected renamed label to fall back to current original name '后端架构', got %q", renamedLabels[0].Name)
	}

	// 4. 删除标签与分类时应级联清理孤儿译文
	if svcerr := NewLabelService().DeleteLabel(adminCtx, labelID); svcerr != nil {
		t.Fatalf("DeleteLabel failed: %v", svcerr)
	}
	if row, _ := repo.ContentTranslation.Get(context.Background(), constant.TargetTypeLabel, labelID, "en"); row != nil {
		t.Fatalf("expected label translation cleaned up after delete, still got %+v", row)
	}
	if svcerr := NewCategoryService().DeleteCategory(adminCtx, catID); svcerr != nil {
		t.Fatalf("DeleteCategory failed: %v", svcerr)
	}
	if row, _ := repo.ContentTranslation.Get(context.Background(), constant.TargetTypeCategory, catID, "en"); row != nil {
		t.Fatalf("expected category translation cleaned up after delete, still got %+v", row)
	}
}
