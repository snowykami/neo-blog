package v1

import (
	"context"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/service"
	"github.com/snowykami/neo-blog/pkg/resps"
)

type contentTranslationType struct {
	service *service.ContentTranslateService
}

// ContentTranslation 文章 / 独立页面多语言译文，targetType 由路由决定（post / page）
var ContentTranslation = &contentTranslationType{service: service.NewContentTranslateService()}

// GetPublic 前台获取指定语言的缓存译文（不触发 AI 调用）
func (ct *contentTranslationType) GetPublic(targetType string) app.HandlerFunc {
	return func(ctx context.Context, c *app.RequestContext) {
		var req dto.ContentTranslationTargetReq
		if err := c.BindAndValidate(&req); err != nil || req.ID == 0 || req.TargetLang == "" {
			resps.BadRequest(c, resps.ErrParamInvalid)
			return
		}
		resp, svcerr := ct.service.GetPublic(ctx, targetType, req.ID, req.TargetLang)
		if svcerr != nil {
			resps.Error(c, svcerr)
			return
		}
		resps.Ok(c, resps.Success, resp)
	}
}

// TriggerPublic 前台按需触发 AI 翻译（受匿名开关与限流控制）
func (ct *contentTranslationType) TriggerPublic(targetType string) app.HandlerFunc {
	return func(ctx context.Context, c *app.RequestContext) {
		var req dto.ContentTranslationTargetReq
		if err := c.BindAndValidate(&req); err != nil || req.ID == 0 || req.TargetLang == "" {
			resps.BadRequest(c, resps.ErrParamInvalid)
			return
		}
		resp, svcerr := ct.service.TriggerPublic(ctx, targetType, req.ID, req.TargetLang, c.ClientIP())
		if svcerr != nil {
			resps.Error(c, svcerr)
			return
		}
		resps.Ok(c, resps.Success, resp)
	}
}

// ListForEdit 后台编辑器获取某文章 / 页面的全部语言译文
func (ct *contentTranslationType) ListForEdit(targetType string) app.HandlerFunc {
	return func(ctx context.Context, c *app.RequestContext) {
		var req struct {
			ID uint `path:"id"`
		}
		if err := c.BindAndValidate(&req); err != nil || req.ID == 0 {
			resps.BadRequest(c, resps.ErrParamInvalid)
			return
		}
		resp, svcerr := ct.service.ListForEdit(ctx, targetType, req.ID)
		if svcerr != nil {
			resps.Error(c, svcerr)
			return
		}
		resps.Ok(c, resps.Success, resp)
	}
}

// GenerateForEdit 后台编辑器 AI 生成 / 重翻指定语言译文
func (ct *contentTranslationType) GenerateForEdit(targetType string) app.HandlerFunc {
	return func(ctx context.Context, c *app.RequestContext) {
		var req dto.TriggerContentTranslationReq
		if err := c.BindAndValidate(&req); err != nil || req.ID == 0 || req.TargetLang == "" {
			resps.BadRequest(c, resps.ErrParamInvalid)
			return
		}
		resp, svcerr := ct.service.GenerateForEdit(ctx, targetType, req.ID, req.TargetLang, req.Force)
		if svcerr != nil {
			resps.Error(c, svcerr)
			return
		}
		resps.Ok(c, resps.Success, resp)
	}
}

// SaveManual 后台编辑器手动保存 / 精修指定语言译文
func (ct *contentTranslationType) SaveManual(targetType string) app.HandlerFunc {
	return func(ctx context.Context, c *app.RequestContext) {
		var req dto.SaveContentTranslationReq
		if err := c.BindAndValidate(&req); err != nil || req.ID == 0 || req.TargetLang == "" {
			resps.BadRequest(c, resps.ErrParamInvalid)
			return
		}
		resp, svcerr := ct.service.SaveManual(ctx, targetType, &req)
		if svcerr != nil {
			resps.Error(c, svcerr)
			return
		}
		resps.Ok(c, resps.Success, resp)
	}
}

// DeleteForEdit 后台编辑器删除指定语言译文
func (ct *contentTranslationType) DeleteForEdit(targetType string) app.HandlerFunc {
	return func(ctx context.Context, c *app.RequestContext) {
		var req dto.ContentTranslationTargetReq
		if err := c.BindAndValidate(&req); err != nil || req.ID == 0 || req.TargetLang == "" {
			resps.BadRequest(c, resps.ErrParamInvalid)
			return
		}
		if svcerr := ct.service.DeleteForEdit(ctx, targetType, req.ID, req.TargetLang); svcerr != nil {
			resps.Error(c, svcerr)
			return
		}
		resps.Ok(c, resps.Success, nil)
	}
}

// UpdateSourceLanguage 后台编辑器设置原文语言（空字符串恢复自动检测）
func (ct *contentTranslationType) UpdateSourceLanguage(targetType string) app.HandlerFunc {
	return func(ctx context.Context, c *app.RequestContext) {
		var req dto.UpdateSourceLanguageReq
		if err := c.BindAndValidate(&req); err != nil || req.ID == 0 {
			resps.BadRequest(c, resps.ErrParamInvalid)
			return
		}
		lang, manual, svcerr := ct.service.UpdateSourceLanguage(ctx, targetType, req.ID, req.Language)
		if svcerr != nil {
			resps.Error(c, svcerr)
			return
		}
		resps.Ok(c, resps.Success, map[string]any{
			"source_language":        lang,
			"source_language_manual": manual,
		})
	}
}

// TranslateAllTaxonomyForAdmin 管理员一键批量翻译全站标签与分类到指定语言
func (ct *contentTranslationType) TranslateAllTaxonomyForAdmin(ctx context.Context, c *app.RequestContext) {
	var req dto.TaxonomyTranslateBatchReq
	if err := c.BindAndValidate(&req); err != nil || req.TargetLang == "" {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	resp, svcerr := ct.service.TranslateAllTaxonomyForAdmin(ctx, req.TargetLang, req.Force)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, resp)
}
