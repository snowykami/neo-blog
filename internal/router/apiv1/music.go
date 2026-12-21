package apiv1

import (
	"github.com/cloudwego/hertz/pkg/route"
	controller "github.com/snowykami/neo-blog/internal/controller"
	"github.com/snowykami/neo-blog/internal/middleware"
	"github.com/snowykami/neo-blog/pkg/constant"
)

// registerMusicRoutes 悬浮音乐播放器：歌单、播放与歌词公开访问（播放仅限所选歌单）；读取网易云账号歌单仅管理员可用
// 单曲信息供文章内的单曲卡展示，只返回公开元信息、不使用 Cookie
func registerMusicRoutes(group *route.RouterGroup) {
	musicGroup := group.Group("/music").Use(middleware.UseAuth(false))
	musicGroupWithAdmin := group.Group("/music").Use(middleware.UseAuth(true)).Use(middleware.UseRole(constant.RoleAdmin))
	musicGroupWithEditor := group.Group("/music").Use(middleware.UseAuth(true)).Use(middleware.UseRole(constant.RoleEditor))
	{
		musicGroup.GET("/playlist", controller.Music.Playlist)
		// 歌单版本（内容指纹）：前端在本地缓存了歌单后只取它，一致就不再下载整份歌单
		musicGroup.GET("/playlist/version", controller.Music.PlaylistVersion)
		// 页面加载恢复播放时只取要恢复的那一首（只返回歌单内的曲目），完整歌单等读者开始播放、打开歌单或切歌时再取
		musicGroup.GET("/playlist/track", controller.Music.PlaylistTrack)
		musicGroup.GET("/song/:id", controller.Music.Song)
		musicGroup.GET("/song/:id/audio", controller.Music.SongAudio)
		// 同一播放地址以 JSON 返回（允许跨源读取），供需要按字节范围只加载片段的页面使用（如沙箱中的歌词特效演示页）
		musicGroup.GET("/song/:id/audio/url", controller.Music.SongAudioURL)
		musicGroup.GET("/song/:id/lyric", controller.Music.SongLyric)
		// 歌词流（SSE）：一次推送各来源与后端选出的全站歌词版本；下面各来源的接口保留，供歌词流不可用时使用
		musicGroup.GET("/song/:id/lyric/stream", controller.Music.SongLyricStream)
		musicGroup.GET("/song/:id/lyric/ttml", controller.Music.SongTTMLLyric)
		musicGroup.GET("/song/:id/lyric/qq", controller.Music.SongQQLyric)
		musicGroup.GET("/song/:id/lyric/kugou", controller.Music.SongKugouLyric)
		musicGroup.GET("/song/:id/lyric/annotations", controller.Music.SongLyricAnnotations)
		musicGroup.GET("/song/:id/lyric/motion", controller.Music.SongLyricMotion)
		musicGroup.GET("/song/:id/lyric/translations", controller.Music.SongLyricTranslations)
		musicGroup.GET("/song/:id/lyric/translations/stream", controller.Music.SongLyricTranslationsStream)
		musicGroup.GET("/song/:id/lyric/translations/available", controller.Music.SongLyricTranslationLanguages)
		musicGroup.GET("/song/:id/translation-meta", controller.Music.SongTranslationMeta)
		musicGroup.GET("/song/:id/lyric/singers", controller.Music.SongLyricSingers)
		musicGroup.GET("/song/:id/lyric/pronunciations", controller.Music.SongLyricPronunciations)
		musicGroup.GET("/song/:id/lyric/pronunciations/stream", controller.Music.SongLyricPronunciationsStream)
		musicGroup.GET("/song/:id/chorus", controller.Music.SongChorus)
		musicGroup.GET("/song/:id/hot-comment", controller.Music.SongHotComment)
		// 歌词缓存：全站歌词版本的快照，由后端选出版本后用自己获取的来源数据写入（歌词流会先推送它，这里供歌词流不可用时使用）
		musicGroup.GET("/song/:id/lyric/cache", controller.Music.SongLyricCache)
		// 歌词的人工设置（整体偏移）：所有人播放时都要用到，公开读取
		musicGroup.GET("/song/:id/lyric/settings", controller.Music.SongLyricSettings)
		// 歌曲节拍分析结果：所有人公开读取（后端开启 ffmpeg 时对白名单曲目自动触发后台分析）
		musicGroup.GET("/song/:id/rhythm", controller.Music.SongRhythm)
		// 歌曲封面 MV 信息与视频流 Range 代理：公开读取（仅白名单曲目开放流地址）
		musicGroup.GET("/song/:id/mv", controller.Music.SongMV)
		musicGroup.GET("/mv/:mvid/stream", controller.Music.MVStream)

		// 搜索歌曲只在编辑器中使用，限编辑者及以上，避免被当作公开的搜索代理
		musicGroupWithEditor.GET("/search", controller.Music.Search)

		// 手动重新生成歌词标注或歌词多语言翻译会消耗模型额度，仅管理员可用
		musicGroupWithAdmin.POST("/song/:id/lyric/annotations/refresh", controller.Music.RefreshLyricAnnotations)
		musicGroupWithAdmin.PUT("/song/:id/lyric/motion", controller.Music.SaveLyricMotion)
		musicGroupWithAdmin.POST("/song/:id/lyric/motion/refresh", controller.Music.RefreshLyricMotion)
		musicGroupWithAdmin.POST("/song/:id/lyric/translations/refresh", controller.Music.RefreshLyricTranslations)
		musicGroupWithAdmin.POST("/song/:id/translation-meta/refresh", controller.Music.RefreshSongTranslationMeta)
		musicGroupWithAdmin.POST("/song/:id/lyric/singers/refresh", controller.Music.RefreshLyricSingers)
		musicGroupWithAdmin.POST("/song/:id/lyric/pronunciations/refresh", controller.Music.RefreshLyricPronunciations)
		// 后台歌词特效页：列表、编辑器数据与保存手动编辑的标注，仅管理员可用
		musicGroupWithAdmin.GET("/lyric/annotations", controller.Music.ListLyricAnnotations)
		// 批量操作：删除标注、后台重新生成（进度保存在共享状态中，见 music_annotation_batch.go）
		musicGroupWithAdmin.POST("/lyric/annotations/batch-delete", controller.Music.BatchDeleteLyricAnnotations)
		musicGroupWithAdmin.POST("/lyric/annotations/batch-refresh", controller.Music.StartLyricAnnotationBatch)
		musicGroupWithAdmin.GET("/lyric/annotations/batch", controller.Music.LyricAnnotationBatch)
		musicGroupWithAdmin.POST("/lyric/annotations/batch/cancel", controller.Music.CancelLyricAnnotationBatch)
		musicGroupWithAdmin.GET("/song/:id/lyric/annotations/editor", controller.Music.LyricAnnotationEditor)
		musicGroupWithAdmin.PUT("/song/:id/lyric/annotations", controller.Music.SaveLyricAnnotations)
		// 歌词整体偏移对所有人生效，仅管理员可以调整
		musicGroupWithAdmin.PUT("/song/:id/lyric/offset", controller.Music.SaveLyricOffset)
		// 全站默认歌词来源：所有读者默认显示这一来源（并按它重新选出全站歌词版本、生成歌词特效），仅管理员可以设置
		musicGroupWithAdmin.PUT("/song/:id/lyric/pin", controller.Music.SaveLyricPin)
		// AMLL TTML DB 同曲多副本列表：供管理员在多份投稿间对比并固定全站版本
		musicGroupWithAdmin.GET("/song/:id/lyric/ttml/variants", controller.Music.SongTTMLVariants)
		// 手动清空自定义与 AMLL TTML 缓存（含 72 小时未命中负缓存），仅管理员可用
		musicGroupWithAdmin.POST("/lyric/ttml-cache/clear", controller.Music.ClearTTMLCache)
		// 请求体中含 Cookie，使用 POST 避免出现在地址中
		musicGroupWithAdmin.POST("/ncm/playlists", controller.Music.NCMPlaylists)
		// 歌曲节拍分析上传与强制重新分析（仅管理员，防止伪造拍点污染全站缓存）
		musicGroupWithAdmin.PUT("/song/:id/rhythm", controller.Music.SaveSongRhythm)
		musicGroupWithAdmin.POST("/song/:id/rhythm/refresh", controller.Music.RefreshSongRhythm)
		// 单曲 MV 同步偏移与禁用开关：对所有人生效，仅管理员可以调整
		musicGroupWithAdmin.PUT("/song/:id/mv/setting", controller.Music.SaveSongMVSetting)
	}
}
