package v1

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/cloudwego/hertz/pkg/protocol/http1/resp"
	"github.com/snowykami/neo-blog/internal/ctxutils"
	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/service"
	"github.com/snowykami/neo-blog/pkg/resps"
)

type musicType struct {
	service *service.MusicService
}

// Music 悬浮音乐播放器的网易云歌单
var Music = &musicType{service: service.NewMusicService()}

// streamLyrics 歌词流的事件来源（测试时替换，只验证 SSE 的写出）
var streamLyrics = (*service.MusicService).StreamLyrics

// streamLyricTranslations 翻译流与读音流的事件来源（测试时替换，只验证 SSE 的写出与校验前错误响应）
var streamLyricTranslations = (*service.MusicService).StreamLyricTranslations
var streamLyricPronunciations = (*service.MusicService).StreamLyricPronunciations

// Playlist 博客歌单的曲目
func (m *musicType) Playlist(ctx context.Context, c *app.RequestContext) {
	tracks, version, svcerr := m.service.GetPlaylistWithVersion(ctx)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	// 歌单内容的指纹：前端缓存了歌单后用它判断要不要重新获取（不是 HTTP 缓存校验器，不支持 If-None-Match）
	if version != "" {
		c.Header("X-Playlist-Version", version)
	}
	resps.Ok(c, resps.Success, tracks)
}

// PlaylistVersion 歌单版本（内容指纹）：前端在本地有歌单时只取它（响应只有几十字节），一致就不再下载整份歌单
func (m *musicType) PlaylistVersion(ctx context.Context, c *app.RequestContext) {
	version, svcerr := m.service.GetPlaylistVersion(ctx)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, version)
}

// PlaylistTrack 页面加载恢复播放时只取一首（候选中第一首在歌单内的，否则为歌单第一首；歌单为空时为 null），完整歌单之后再取
func (m *musicType) PlaylistTrack(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicPlaylistTrackReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	ids, ok := parseMusicTrackIDs(req.IDs)
	if !ok {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	track, svcerr := m.service.GetPlaylistTrack(ctx, ids)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, track)
}

// parseMusicTrackIDs 解析逗号分隔的候选歌曲 id：只接受正整数，最多 service.MusicPlaylistTrackMaxCandidates 个，空串为没有候选
func parseMusicTrackIDs(raw string) ([]int64, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, true
	}
	parts := strings.Split(raw, ",")
	if len(parts) > service.MusicPlaylistTrackMaxCandidates {
		return nil, false
	}
	ids := make([]int64, 0, len(parts))
	for _, part := range parts {
		id, err := strconv.ParseInt(strings.TrimSpace(part), 10, 64)
		if err != nil || id <= 0 {
			return nil, false
		}
		ids = append(ids, id)
	}
	return ids, true
}

// Song 单曲公开信息（文章内的单曲卡）
func (m *musicType) Song(ctx context.Context, c *app.RequestContext) {
	id := ctxutils.GetIDParam(c).Int64
	song, svcerr := m.service.GetSong(ctx, id)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	// 单曲信息按歌曲缓存，能否播放随访客而定，返回前再填写
	result := *song
	result.Playable = m.service.SongPlayable(ctx, id)
	resps.Ok(c, resps.Success, result)
}

// Search 搜索网易云歌曲（编辑器中为单曲卡选择歌曲）
func (m *musicType) Search(ctx context.Context, c *app.RequestContext) {
	songs, svcerr := m.service.SearchSongs(ctx, c.Query("keywords"))
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, songs)
}

// SongAudio 跳转到歌曲的临时播放地址
func (m *musicType) SongAudio(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicSongAudioReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	songURL, svcerr := m.service.GetSongURL(ctx, ctxutils.GetIDParam(c).Int64, req.Level)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	// 播放地址会过期，不让浏览器缓存跳转
	c.Response.Header.Set("Cache-Control", "no-store")
	c.Redirect(http.StatusFound, []byte(songURL))
}

// SongAudioURL 以 JSON 返回歌曲的临时播放地址（与 SongAudio 的跳转目标相同、同样只对白名单内的歌曲开放）：
// 页面可以直接向 CDN 按字节范围只加载需要的片段。地址本身公开可得，允许任意来源（包括沙箱中的不透明源）读取，不携带凭据
func (m *musicType) SongAudioURL(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicSongAudioReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	c.Response.Header.Set("Access-Control-Allow-Origin", "*")
	c.Response.Header.Set("Cache-Control", "no-store")
	songURL, svcerr := m.service.GetSongURL(ctx, ctxutils.GetIDParam(c).Int64, req.Level)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, dto.MusicSongAudioURLDto{URL: songURL})
}

// SongLyric 歌曲歌词
func (m *musicType) SongLyric(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicLyricReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	id := ctxutils.GetIDParam(c).Int64
	if req.Refresh {
		ctx = service.WithLyricRefresh(ctx, "ncm", id)
	}
	lyric, svcerr := m.service.GetLyric(ctx, id)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, lyric)
}

// SongLyricStream 歌词流（SSE）：歌词缓存快照、各来源（到达即推送）与后端选出的全站歌词版本，最后推送 done。
// 参数无效时返回普通 JSON 错误；推送期间客户端断开不影响后台完成选择。各来源的接口保留，供歌词流不可用时使用
func (m *musicType) SongLyricStream(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicLyricReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	id := ctxutils.GetIDParam(c).Int64
	if id <= 0 {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	c.SetStatusCode(http.StatusOK)
	c.Response.Header.Set("Content-Type", "text/event-stream; charset=utf-8")
	// no-transform：反向代理与 CDN（以及 Next.js 的压缩）不压缩、不改写，事件逐条到达
	c.Response.Header.Set("Cache-Control", "no-cache, no-transform")
	// 关闭反向代理（Nginx / OpenResty 等）的响应缓冲
	c.Response.Header.Set("X-Accel-Buffering", "no")
	c.Response.HijackWriter(resp.NewChunkedBodyWriter(&c.Response, c.GetWriter()))
	streamLyrics(m.service, ctx, id, req.Refresh, func(event string, data any) error {
		payload, _ := json.Marshal(data)
		if _, err := c.Write([]byte("event: " + event + "\ndata: " + string(payload) + "\n\n")); err != nil {
			return err
		}
		return c.Flush()
	})
}

// SongTTMLLyric 歌曲的 TTML 歌词（自定义源 / AMLL TTML DB），没有时返回 404；指定 file 预览 AMLL 副本仅管理员可用
func (m *musicType) SongTTMLLyric(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicTTMLReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	id := ctxutils.GetIDParam(c).Int64
	if req.Refresh {
		ctx = service.WithLyricRefresh(ctx, "ttml", id)
	}
	if req.File != "" {
		if !ctxutils.IsAdmin(ctx) {
			resps.Forbidden(c, resps.ErrForbidden)
			return
		}
		lyric, svcerr := m.service.GetTTMLLyricFile(ctx, id, req.File)
		if svcerr != nil {
			resps.Error(c, svcerr)
			return
		}
		resps.Ok(c, resps.Success, lyric)
		return
	}
	lyric, svcerr := m.service.GetTTMLLyric(ctx, id, req.Source)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, lyric)
}

// SongTTMLVariants 歌曲在 AMLL TTML DB 中的全部可选副本与当前固定状态（仅管理员）
func (m *musicType) SongTTMLVariants(ctx context.Context, c *app.RequestContext) {
	result, svcerr := m.service.GetTTMLVariants(ctx, ctxutils.GetIDParam(c).Int64)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// SongQQLyric 在 QQ 音乐匹配同一首歌并返回它的歌词（逐字 QRC、翻译、音译，以及按 QQ 歌曲收录的 TTML），没有时返回 404
func (m *musicType) SongQQLyric(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicLyricReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	id := ctxutils.GetIDParam(c).Int64
	if req.Refresh {
		ctx = service.WithLyricRefresh(ctx, "qq", id)
	}
	lyric, svcerr := m.service.GetQQLyric(ctx, id)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, lyric)
}

// SongKugouLyric 在酷狗音乐匹配同一首歌并返回歌词（已转换为与 QQ 音乐相同的格式），没有时返回 404
func (m *musicType) SongKugouLyric(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicLyricReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	id := ctxutils.GetIDParam(c).Int64
	if req.Refresh {
		ctx = service.WithLyricRefresh(ctx, "kugou", id)
	}
	lyric, svcerr := m.service.GetKugouLyric(ctx, id)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, lyric)
}

// SongLyricAnnotations 歌词标注（强调的词句、特效类型、情绪基调）：只为博客歌单内的歌曲生成，生成中返回 status=pending
func (m *musicType) SongLyricAnnotations(ctx context.Context, c *app.RequestContext) {
	result, svcerr := m.service.GetLyricAnnotations(ctx, ctxutils.GetIDParam(c).Int64)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// RefreshLyricAnnotations 管理员手动重新生成一首歌的歌词标注，返回 status=pending，之后通过 SongLyricAnnotations 取结果
func (m *musicType) RefreshLyricAnnotations(ctx context.Context, c *app.RequestContext) {
	result, svcerr := m.service.RefreshLyricAnnotations(ctx, ctxutils.GetIDParam(c).Int64)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// SongLyricMotion 独立获取一首歌的歌词上浮弹性（兼顾逐字歌词、逐行 LRC 与关闭歌词特效的场景）
func (m *musicType) SongLyricMotion(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicLyricMotionReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	result, svcerr := m.service.GetLyricMotion(ctx, ctxutils.GetIDParam(c).Int64, req.Source)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// SaveLyricMotion 管理员手动保存一首歌指定词源的歌词上浮弹性预设
func (m *musicType) SaveLyricMotion(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicLyricMotionSaveReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	result, svcerr := m.service.SaveLyricMotion(ctx, ctxutils.GetIDParam(c).Int64, &req)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// RefreshLyricMotion 管理员单独重新生成一首歌指定词源的 AI 歌词上浮弹性
func (m *musicType) RefreshLyricMotion(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicLyricMotionRefreshReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	result, svcerr := m.service.RefreshLyricMotion(ctx, ctxutils.GetIDParam(c).Int64, req.Source)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

func prepareMusicSSE(c *app.RequestContext) (onReady func(), send func(event string, data any) error) {
	onReady = func() {
		c.SetStatusCode(http.StatusOK)
		c.Response.Header.Set("Content-Type", "text/event-stream; charset=utf-8")
		c.Response.Header.Set("Cache-Control", "no-cache, no-transform")
		c.Response.Header.Set("X-Accel-Buffering", "no")
		c.Response.HijackWriter(resp.NewChunkedBodyWriter(&c.Response, c.GetWriter()))
		_, _ = c.Write([]byte(": ok\n\n"))
		_ = c.Flush()
	}
	send = func(event string, data any) error {
		payload, err := json.Marshal(data)
		if err != nil {
			return err
		}
		if _, err := c.Write([]byte("event: " + event + "\ndata: " + string(payload) + "\n\n")); err != nil {
			return err
		}
		return c.Flush()
	}
	return onReady, send
}

// SongLyricTranslations 歌词多语言 AI 翻译（按词源与目标语言缓存，生成中返回 status=pending）
func (m *musicType) SongLyricTranslations(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicLyricTranslationsReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	result, svcerr := m.service.GetLyricTranslations(ctx, ctxutils.GetIDParam(c).Int64, req.Source, req.Lang)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// SongLyricTranslationsStream 歌词多语言 AI 翻译流式接口（SSE：replay + 逐行 line + done/error）
func (m *musicType) SongLyricTranslationsStream(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicLyricTranslationsReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	onReady, send := prepareMusicSSE(c)
	if svcerr := streamLyricTranslations(m.service, ctx, ctxutils.GetIDParam(c).Int64, req.Source, req.Lang, onReady, send); svcerr != nil {
		resps.Error(c, svcerr)
	}
}

// SongLyricTranslationLanguages 查询指定歌曲和词源下各支持语言的翻译可用状态（仅读库与运行状态，不触发 AI）
func (m *musicType) SongLyricTranslationLanguages(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicLyricTranslationLanguagesReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	result, svcerr := m.service.GetLyricTranslationLanguages(ctx, ctxutils.GetIDParam(c).Int64, req.Source)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// RefreshLyricTranslations 管理员手动重新生成一首歌指定词源和目标语言的歌词翻译
func (m *musicType) RefreshLyricTranslations(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicLyricTranslationRefreshReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	result, svcerr := m.service.RefreshLyricTranslations(ctx, ctxutils.GetIDParam(c).Int64, req.Source, req.Lang)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// SongTranslationMeta 歌曲标题与歌手名的多语言 AI 翻译（按歌曲 ID 与目标语言缓存，生成中返回 status=pending）
func (m *musicType) SongTranslationMeta(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicSongTranslationReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	result, svcerr := m.service.GetSongTranslationMeta(ctx, ctxutils.GetIDParam(c).Int64, req.Lang)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// RefreshSongTranslationMeta 管理员手动重新生成指定语言的歌名与歌手翻译
func (m *musicType) RefreshSongTranslationMeta(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicSongTranslationRefreshReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	result, svcerr := m.service.RefreshSongTranslationMeta(ctx, ctxutils.GetIDParam(c).Int64, req.Lang)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// SongLyricSingers 获取指定词源下独立的歌词演唱者分配及目标语言下的歌手译名
func (m *musicType) SongLyricSingers(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicLyricSingersReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	result, svcerr := m.service.GetLyricSingers(ctx, ctxutils.GetIDParam(c).Int64, req.Source, req.Lang)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// RefreshLyricSingers 管理员手动重新生成指定词源与目标语言的歌手分配及歌手译名
func (m *musicType) RefreshLyricSingers(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicLyricSingersRefreshReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	result, svcerr := m.service.RefreshLyricSingers(ctx, ctxutils.GetIDParam(c).Int64, req.Source, req.Lang, req.TranslateOnly)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// SongLyricPronunciations 获取指定词源的 AI 歌词读音（拼音 / 粤拼 / 注音 / IPA / 罗马音，按词源与词文本哈希缓存）
func (m *musicType) SongLyricPronunciations(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicLyricPronunciationsReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	result, svcerr := m.service.GetLyricPronunciations(ctx, ctxutils.GetIDParam(c).Int64, req.Source)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// SongLyricPronunciationsStream AI 歌词读音流式接口（SSE：replay + 逐行 line + done/error）
func (m *musicType) SongLyricPronunciationsStream(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicLyricPronunciationsReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	onReady, send := prepareMusicSSE(c)
	if svcerr := streamLyricPronunciations(m.service, ctx, ctxutils.GetIDParam(c).Int64, req.Source, onReady, send); svcerr != nil {
		resps.Error(c, svcerr)
	}
}

// RefreshLyricPronunciations 管理员手动重新生成指定词源的 AI 歌词读音
func (m *musicType) RefreshLyricPronunciations(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicLyricPronunciationsRefreshReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	result, svcerr := m.service.RefreshLyricPronunciations(ctx, ctxutils.GetIDParam(c).Int64, req.Source)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// ListLyricAnnotations 后台歌词特效列表（分页）：博客歌单中的歌曲与已有标注的歌曲，标注状态与生成 / 编辑时间（仅管理员）
func (m *musicType) ListLyricAnnotations(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicLyricAnnotationListReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	items, total, svcerr := m.service.ListLyricAnnotations(ctx, &req)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, map[string]any{"items": items, "total": total})
}

// BatchDeleteLyricAnnotations 批量删除歌词标注（仅管理员）：这些歌曲所有歌词版本的标注，含手动编辑过的
func (m *musicType) BatchDeleteLyricAnnotations(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicLyricAnnotationBatchReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	result, svcerr := m.service.DeleteLyricAnnotations(ctx, &req)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// StartLyricAnnotationBatch 开始批量重新生成歌词标注（仅管理员），返回初始进度
func (m *musicType) StartLyricAnnotationBatch(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicLyricAnnotationBatchReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	result, svcerr := m.service.StartLyricAnnotationBatch(ctx, &req)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// LyricAnnotationBatch 最近一次批量重新生成的进度（仅管理员），没有时 data 为 null
func (m *musicType) LyricAnnotationBatch(ctx context.Context, c *app.RequestContext) {
	result, svcerr := m.service.GetLyricAnnotationBatch(ctx)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// CancelLyricAnnotationBatch 取消批量重新生成（仅管理员）：进行中的歌曲生成完后结束
func (m *musicType) CancelLyricAnnotationBatch(ctx context.Context, c *app.RequestContext) {
	result, svcerr := m.service.CancelLyricAnnotationBatch(ctx)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// LyricAnnotationEditor 后台编辑一首歌的歌词标注所需的数据：完整歌词与当前标注（仅管理员）
func (m *musicType) LyricAnnotationEditor(ctx context.Context, c *app.RequestContext) {
	result, svcerr := m.service.GetLyricAnnotationEditor(ctx, ctxutils.GetIDParam(c).Int64)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// SaveLyricAnnotations 保存管理员手动编辑的歌词标注（仅管理员），返回保存后的编辑器数据
func (m *musicType) SaveLyricAnnotations(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicLyricAnnotationsEditReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	result, svcerr := m.service.SaveLyricAnnotations(ctx, ctxutils.GetIDParam(c).Int64, &req)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// SongLyricSettings 一首歌的歌词人工设置（各来源的整体偏移），所有人播放时使用
func (m *musicType) SongLyricSettings(ctx context.Context, c *app.RequestContext) {
	result, svcerr := m.service.GetLyricSettings(ctx, ctxutils.GetIDParam(c).Int64)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// SaveLyricPin 设置一首歌的全站默认歌词来源（仅管理员），kind 为空时取消；返回重新选出的全站歌词版本
func (m *musicType) SaveLyricPin(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicLyricPinReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	version, svcerr := m.service.SaveLyricPin(ctx, ctxutils.GetIDParam(c).Int64, req.Kind, req.TTMLFile)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, version)
}

// SaveLyricOffset 保存一首歌某一歌词来源的整体偏移（仅管理员）
func (m *musicType) SaveLyricOffset(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicLyricOffsetReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	if svcerr := m.service.SaveLyricOffset(ctx, ctxutils.GetIDParam(c).Int64, req.Source, req.OffsetMs); svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, nil)
}

// SongChorus 网易云标出的副歌 / 高潮片段（进度条标记）
func (m *musicType) SongChorus(ctx context.Context, c *app.RequestContext) {
	result, svcerr := m.service.GetSongChorus(ctx, ctxutils.GetIDParam(c).Int64)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// SongHotComment 歌曲精选网易云热评（切歌后独立返回，无需等待歌词特效与 AI 生成）
func (m *musicType) SongHotComment(ctx context.Context, c *app.RequestContext) {
	result, svcerr := m.service.GetSongHotComment(ctx, ctxutils.GetIDParam(c).Int64)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// SongLyricCache 一首歌的歌词缓存快照（最近一次选出的最佳歌词来源），供打开时立即显示
func (m *musicType) SongLyricCache(ctx context.Context, c *app.RequestContext) {
	result, svcerr := m.service.GetLyricCache(ctx, ctxutils.GetIDParam(c).Int64)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// ClearTTMLCache 清空 TTML 歌词缓存（含未命中负缓存，仅管理员）
func (m *musicType) ClearTTMLCache(_ context.Context, c *app.RequestContext) {
	m.service.ClearTTMLCache()
	resps.Ok(c, resps.Success, nil)
}

// NCMPlaylists 获取网易云账号的歌单，供后台选择博客歌单
func (m *musicType) NCMPlaylists(ctx context.Context, c *app.RequestContext) {
	var req dto.NCMPlaylistsReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	result, svcerr := m.service.ListNCMPlaylists(ctx, &req)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// SongRhythm 获取歌曲服务端节拍分析缓存（未命中且后端启用 ffmpeg 时后台自动生成）
func (m *musicType) SongRhythm(ctx context.Context, c *app.RequestContext) {
	result, svcerr := m.service.GetSongRhythm(ctx, ctxutils.GetIDParam(c).Int64)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// SaveSongRhythm 保存管理员前端分析并上传的节拍缓存（仅管理员）
func (m *musicType) SaveSongRhythm(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicRhythmAnalysisDto
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	result, svcerr := m.service.SaveSongRhythm(ctx, ctxutils.GetIDParam(c).Int64, &req)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// RefreshSongRhythm 清除并重新分析歌曲节拍缓存（仅管理员）
func (m *musicType) RefreshSongRhythm(ctx context.Context, c *app.RequestContext) {
	result, svcerr := m.service.RefreshSongRhythm(ctx, ctxutils.GetIDParam(c).Int64)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// SongMV 获取歌曲 MV 信息与同步设置（公开可读）
func (m *musicType) SongMV(ctx context.Context, c *app.RequestContext) {
	result, svcerr := m.service.GetSongMV(ctx, ctxutils.GetIDParam(c).Int64)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// SaveSongMVSetting 保存单曲 MV 时间轴偏移与禁用状态（仅管理员）
func (m *musicType) SaveSongMVSetting(ctx context.Context, c *app.RequestContext) {
	var req dto.MusicMVSettingReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	result, svcerr := m.service.SaveSongMVSetting(ctx, ctxutils.GetIDParam(c).Int64, &req)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, result)
}

// MVStream 代理网易云 MV 视频流并完整透传 Range / 206 Partial Content
func (m *musicType) MVStream(ctx context.Context, c *app.RequestContext) {
	mvid, err := strconv.ParseInt(strings.TrimSpace(c.Param("mvid")), 10, 64)
	if err != nil || mvid <= 0 {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	stream, svcerr := m.service.OpenMVStream(ctx, mvid, string(c.GetHeader("Range")))
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}

	c.Header("Cache-Control", "private, max-age=300")
	c.Header("X-Content-Type-Options", "nosniff")
	if stream.AcceptRanges != "" {
		c.Header("Accept-Ranges", stream.AcceptRanges)
	}
	if stream.ContentRange != "" {
		c.Header("Content-Range", stream.ContentRange)
	}
	if stream.StatusCode == http.StatusRequestedRangeNotSatisfiable {
		_ = stream.Body.Close()
		c.SetStatusCode(http.StatusRequestedRangeNotSatisfiable)
		return
	}
	bodySize := -1
	if stream.ContentLength >= 0 {
		c.Header("Content-Length", strconv.FormatInt(stream.ContentLength, 10))
		bodySize = int(stream.ContentLength)
	}
	c.SetStatusCode(stream.StatusCode)
	c.SetContentType(stream.ContentType)
	c.SetBodyStream(stream.Body, bodySize)
}
