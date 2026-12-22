package apiv1

import (
	"github.com/cloudwego/hertz/pkg/route"
	controller "github.com/snowykami/neo-blog/internal/controller"
	"github.com/snowykami/neo-blog/internal/middleware"
	"github.com/snowykami/neo-blog/pkg/constant"
)

func registerMiscRoutes(group *route.RouterGroup) {
	miscController := controller.NewMiscController()
	miscGroupWithAdmin := group.Group("/misc").Use(middleware.UseAuth(true)).Use(middleware.UseRole(constant.RoleAdmin))
	miscGroup := group.Group("/misc").Use(middleware.UseAuth(false))
	{
		miscGroup.GET("/site-info", miscController.GetSiteInfo)           // 用于前端展示站点信息
		miscGroup.GET("/visitor-region", miscController.GetVisitorRegion) // 按访客 IP 返回粗粒度地区标记（中国大陆判断）
		miscGroup.GET("/public-config", miscController.GetPublicConfig) // 用于公开的键值对
		miscGroup.GET("/sitemap-data", miscController.GetSitemapData)   // 用于sitemap
		miscGroup.GET("/rss-data", miscController.GetRssData)           // 用于rss
		miscGroup.GET("/indexnow-key", miscController.GetIndexNowKey)   // 用于校验并返回站长配置的 IndexNow 验证文件内容
		// 前端服务端缓存的失效标签版本号：前端每个实例每隔几秒轮询一次，只暴露各类数据最近一次变化的版本
		miscGroup.GET("/cache-tags", miscController.GetCacheTags)
		miscGroup.GET("/bilibili/video", controller.GetBilibiliVideo)
		// 文章内 GitHub 仓库卡：只返回公开仓库信息，后端缓存
		miscGroup.GET("/github/repos/:owner/:repo", controller.Github.Repo)
		// 外链预览与链接卡片：访客按公开内容 URL 白名单访问，编辑者可直接预览
		miscGroup.GET("/link-preview", controller.LinkPreview.Get)
		// 文章内天气卡：接受经纬度 / 城市名；按访客 IP 估计城市、按坐标反查地名（均不保存）用于实时卡跟随访客所在地
		miscGroup.GET("/weather", controller.Weather.Current)
		miscGroup.GET("/weather/geo", controller.Weather.Geo)
		miscGroup.GET("/weather/reverse", controller.Weather.Reverse)
		miscGroup.GET("/weather/locate", controller.Weather.Locate)
		// 侧边栏 Misskey 动态小组件：只读后端定时刷新写入 sharedstate 的公开帖子缓存
		miscGroup.GET("/misskey/feed", miscController.GetMisskeyFeed)

		miscGroupWithAdmin.GET("/metrics", miscController.GetMetrics) // 仅管理员可见
	}
}
