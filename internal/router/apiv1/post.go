package apiv1

import (
	"github.com/cloudwego/hertz/pkg/route"
	controller "github.com/snowykami/neo-blog/internal/controller"
	"github.com/snowykami/neo-blog/internal/middleware"
	"github.com/snowykami/neo-blog/pkg/constant"
)

// post 文章API路由

func registerPostRoutes(group *route.RouterGroup) {
	postController := controller.NewPostController()
	postGroupWithAuth := group.Group("/post").Use(middleware.UseAuth(true)).Use(middleware.UseRole(constant.RoleEditor))
	postGroupPublic := group.Group("/post").Use(middleware.UseAuth(false))
	// 分类全站共享：改名与删除会影响其他作者的文章，只开放给管理员
	postGroupWithAdmin := group.Group("/post").Use(middleware.UseAuth(true)).Use(middleware.UseRole(constant.RoleAdmin))
	{
		// 前台接口只返回公开文章，不认登录身份放开私密文章；私密文章与草稿只在下方的后台接口返回
		postGroupPublic.GET("/p/:slug_or_id", postController.Get)         // 获取文章
		postGroupPublic.GET("/p/:id/stats", postController.GetStats)      // 文章的浏览量、点赞数、评论数（前台页面缓存的是快照，浏览器另取最新值）
		postGroupPublic.GET("/p/:id/neighbors", postController.Neighbors) // 文章的上一篇、下一篇与相关推荐
		postGroupPublic.GET("/p/:id/translations/:lang", controller.ContentTranslation.GetPublic(constant.TargetTypePost))
		postGroupPublic.POST("/p/:id/translations/:lang/translate", controller.ContentTranslation.TriggerPublic(constant.TargetTypePost))
		postGroupPublic.GET("/list", postController.List)                   // 获取文章列表
		postGroupPublic.GET("/cards", postController.GetPostCards)          // 批量获取正文「文章引用」卡片
		postGroupPublic.GET("/categories", postController.GetCategories)    // 获取文章分类列表
		postGroupPublic.GET("/random", postController.GetRandom)            // 获取随机文章（保留兼容）
		postGroupPublic.GET("/random/slots", postController.GetRandomSlots) // 获取随机三槽漫游卡片与滚轮标题
		// 需要鉴权且有编辑权限
		postGroupWithAuth.POST("/p", postController.Create)                          // 创建文章
		postGroupWithAuth.PUT("/p/:id", postController.Update)                       // 更新文章
		postGroupWithAuth.DELETE("/p/:id", postController.Delete)                    // 删除文章
		postGroupWithAuth.POST("/batch-delete", postController.BatchDelete)          // 批量删除文章
		postGroupWithAuth.PATCH("/batch-visibility", postController.BatchVisibility) // 批量切换私密/公开
		// 后台读取：编辑器与预览读取文章（含私密文章与草稿），作者本人的文章列表（含私密文章）
		postGroupWithAuth.GET("/p/:id/draft", postController.GetForEdit)
		postGroupWithAuth.GET("/mine", postController.ListMine)
		// 编辑会话：同时只允许最新打开编辑页的会话保存正文
		postGroupWithAuth.POST("/p/:id/edit-session", controller.EditSession.Acquire(constant.TargetTypePost))
		postGroupWithAuth.GET("/p/:id/edit-session", controller.EditSession.Current(constant.TargetTypePost))
		// 编辑事件（SSE）：保存与会话变化时推送，编辑页据此合并外部 AI 工具的修改、尽快发现被接管
		postGroupWithAuth.GET("/p/:id/edit-events", controller.EditSession.Events(constant.TargetTypePost))
		// 版本历史：列表、详情、恢复为草稿、删除（单个 / 批量）、放弃未发布的修改
		postGroupWithAuth.GET("/p/:id/revisions", controller.Revision.List(constant.TargetTypePost))
		postGroupWithAuth.GET("/p/:id/revisions/:rid", controller.Revision.Get(constant.TargetTypePost))
		postGroupWithAuth.POST("/p/:id/revisions/:rid/restore", controller.Revision.Restore(constant.TargetTypePost))
		postGroupWithAuth.DELETE("/p/:id/revisions/:rid", controller.Revision.Delete(constant.TargetTypePost))
		postGroupWithAuth.POST("/p/:id/revisions/batch-delete", controller.Revision.BatchDelete(constant.TargetTypePost))
		postGroupWithAuth.POST("/p/:id/discard-draft", controller.Revision.DiscardDraft(constant.TargetTypePost))
		// AI 摘要：后台生成任务，同一文章同时只能有一个任务
		postGroupWithAuth.POST("/p/:id/ai-summary", postController.TriggerAISummary)
		postGroupWithAuth.GET("/p/:id/ai-summary", postController.GetAISummaryStatus)
		postGroupWithAuth.POST("/ai-summary/batch", postController.BatchAISummary) // 全站 AI 摘要，仅管理员
		postGroupWithAuth.POST("/c", postController.CreateCategory)                // 创建文章分类（编辑者写文章时可新建）
		postGroupWithAdmin.PUT("/c/:id", postController.UpdateCategory)            // 更新文章分类，仅管理员
		postGroupWithAdmin.GET("/c/:id/translations", controller.ContentTranslation.ListForEdit(constant.TargetTypeCategory))
		postGroupWithAdmin.PUT("/c/:id/translations/:lang", controller.ContentTranslation.SaveManual(constant.TargetTypeCategory))
		postGroupWithAdmin.DELETE("/c/:id/translations/:lang", controller.ContentTranslation.DeleteForEdit(constant.TargetTypeCategory))
		postGroupWithAdmin.DELETE("/c/:id", postController.DeleteCategory) // 删除文章分类，仅管理员
		// AI 写作：编辑器内帮写 / 润色（SSE 流式），以及一键生成候选标题、推荐分类与标签
		postGroupWithAuth.POST("/p/:id/ai-write", controller.AIWrite.Stream(constant.TargetTypePost))
		postGroupWithAuth.POST("/p/:id/ai-titles", controller.AIWrite.Titles(constant.TargetTypePost))
		postGroupWithAuth.POST("/p/:id/ai-taxonomy", controller.AIWrite.Taxonomy)
		// 多语言译文：列表、原文语言设置、AI 生成/重翻、人工精修保存、删除
		postGroupWithAuth.GET("/p/:id/translations", controller.ContentTranslation.ListForEdit(constant.TargetTypePost))
		postGroupWithAuth.PUT("/p/:id/translations/source-language", controller.ContentTranslation.UpdateSourceLanguage(constant.TargetTypePost))
		postGroupWithAuth.POST("/p/:id/translations/:lang/ai", controller.ContentTranslation.GenerateForEdit(constant.TargetTypePost))
		postGroupWithAuth.PUT("/p/:id/translations/:lang", controller.ContentTranslation.SaveManual(constant.TargetTypePost))
		postGroupWithAuth.DELETE("/p/:id/translations/:lang", controller.ContentTranslation.DeleteForEdit(constant.TargetTypePost))
	}
}
