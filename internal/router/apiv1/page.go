package apiv1

import (
	"github.com/cloudwego/hertz/pkg/route"
	controller "github.com/snowykami/neo-blog/internal/controller"
	"github.com/snowykami/neo-blog/internal/middleware"
	"github.com/snowykami/neo-blog/pkg/constant"
)

// page 页面API路由

func registerPageRoutes(group *route.RouterGroup) {
	postGroup := group.Group("/page").Use(middleware.UseAuth(true)).Use(middleware.UseRole(constant.RoleEditor))
	postGroupWithoutAuth := group.Group("/page").Use(middleware.UseAuth(false))
	{
		// 前台接口只返回公开页面，不认登录身份放开私密页面；私密页面与草稿只在下方的后台接口返回
		postGroupWithoutAuth.GET("/p/:slug_or_id", controller.Page.Get)
		postGroupWithoutAuth.GET("/list", controller.Page.List)
		postGroupWithoutAuth.GET("/p/:id/translations/:lang", controller.ContentTranslation.GetPublic(constant.TargetTypePage))
		postGroupWithoutAuth.POST("/p/:id/translations/:lang/translate", controller.ContentTranslation.TriggerPublic(constant.TargetTypePage))

		// 后台读取：编辑器与预览读取页面（含私密页面与草稿），作者本人的页面列表（含私密页面）；所有人的页面见 /admin/pages
		postGroup.GET("/p/:id/draft", controller.Page.GetForEdit)
		postGroup.GET("/mine", controller.Page.ListMine)

		postGroup.POST("/p", controller.Page.Create)
		postGroup.PUT("/p/:id", controller.Page.Update)
		postGroup.DELETE("/p/:id", controller.Page.Delete)
		postGroup.PUT("/nav-order", controller.Page.ReorderNav)
		// 编辑会话：同时只允许最新打开编辑页的会话保存正文
		postGroup.POST("/p/:id/edit-session", controller.EditSession.Acquire(constant.TargetTypePage))
		postGroup.GET("/p/:id/edit-session", controller.EditSession.Current(constant.TargetTypePage))
		// 编辑事件（SSE）：保存与会话变化时推送，编辑页据此合并外部 AI 工具的修改、尽快发现被接管
		postGroup.GET("/p/:id/edit-events", controller.EditSession.Events(constant.TargetTypePage))
		// 版本历史：列表、详情、恢复为草稿、删除（单个 / 批量）、放弃未发布的修改
		postGroup.GET("/p/:id/revisions", controller.Revision.List(constant.TargetTypePage))
		postGroup.GET("/p/:id/revisions/:rid", controller.Revision.Get(constant.TargetTypePage))
		postGroup.POST("/p/:id/revisions/:rid/restore", controller.Revision.Restore(constant.TargetTypePage))
		postGroup.DELETE("/p/:id/revisions/:rid", controller.Revision.Delete(constant.TargetTypePage))
		postGroup.POST("/p/:id/revisions/batch-delete", controller.Revision.BatchDelete(constant.TargetTypePage))
		postGroup.POST("/p/:id/discard-draft", controller.Revision.DiscardDraft(constant.TargetTypePage))
		// AI 写作：编辑器内帮写 / 润色（SSE 流式），以及一键生成候选标题
		postGroup.POST("/p/:id/ai-write", controller.AIWrite.Stream(constant.TargetTypePage))
		postGroup.POST("/p/:id/ai-titles", controller.AIWrite.Titles(constant.TargetTypePage))
		postGroup.GET("/p/:id/metadata-translations", controller.ContentTranslation.ListForEdit(constant.TargetTypePageMeta))
		postGroup.PUT("/p/:id/metadata-translations/:lang", controller.ContentTranslation.SaveManual(constant.TargetTypePageMeta))
		postGroup.DELETE("/p/:id/metadata-translations/:lang", controller.ContentTranslation.DeleteForEdit(constant.TargetTypePageMeta))
		// 多语言译文：列表、原文语言设置、AI 生成/重翻、人工精修保存、删除
		postGroup.GET("/p/:id/translations", controller.ContentTranslation.ListForEdit(constant.TargetTypePage))
		postGroup.PUT("/p/:id/translations/source-language", controller.ContentTranslation.UpdateSourceLanguage(constant.TargetTypePage))
		postGroup.POST("/p/:id/translations/:lang/ai", controller.ContentTranslation.GenerateForEdit(constant.TargetTypePage))
		postGroup.PUT("/p/:id/translations/:lang", controller.ContentTranslation.SaveManual(constant.TargetTypePage))
		postGroup.DELETE("/p/:id/translations/:lang", controller.ContentTranslation.DeleteForEdit(constant.TargetTypePage))
	}

	// HTML 页面：上传静态文件包与版本管理只开放给管理员
	htmlGroup := group.Group("/page/p/:id/html").Use(middleware.UseAuth(true), middleware.UseRole(constant.RoleAdmin))
	{
		htmlGroup.GET("/versions", controller.PageHTML.ListVersions)
		htmlGroup.POST("/versions", controller.PageHTML.Upload)
		htmlGroup.PUT("/versions/:vid", controller.PageHTML.UpdateVersion)
	}
	// HTML 页面的静态文件：不经过登录鉴权（沙箱中的不透明源不会携带 Cookie），凭路径中不可猜测的版本标识访问
	group.GET(constant.PageHTMLUriPrefix+"/:page_id/:key/*path", controller.PageHTML.Serve)
	group.HEAD(constant.PageHTMLUriPrefix+"/:page_id/:key/*path", controller.PageHTML.Serve)
}
