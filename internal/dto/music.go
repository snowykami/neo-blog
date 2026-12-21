package dto

import "time"

// MusicTrackDto 音乐播放器歌单中的曲目（来自网易云歌单）
type MusicTrackDto struct {
	Name     string   `json:"name"`
	Album    string   `json:"album"`
	AlbumPic string   `json:"album_pic"`
	Audio    string   `json:"audio"` // 站内音频地址，请求时 302 跳转到网易云的临时播放地址
	Lyric    string   `json:"lyric"`
	Link     string   `json:"link"`
	Artists  []string `json:"artists"`
	Aliases  []string `json:"aliases"`
	ID       int64    `json:"id"`
	Duration int64    `json:"duration,omitempty"` // 时长（毫秒）
}

// MusicPlaylistTrackReq 页面加载恢复播放时只取一首：IDs 为候选歌曲 id，逗号分隔、按优先级排列
// （分享地址里的、本地存储的上次播放的），最多 3 个；可以为空（取歌单第一首）
type MusicPlaylistTrackReq struct {
	IDs string `query:"ids"`
}

// MusicSongDto 单曲信息（文章内的网易云单曲卡）；只含公开的元信息，不含播放地址
type MusicSongDto struct {
	Name     string   `json:"name"`
	Album    string   `json:"album"`
	AlbumPic string   `json:"album_pic"`
	Link     string   `json:"link"`
	Artists  []string `json:"artists"`
	ID       int64    `json:"id"`
	Duration int64    `json:"duration,omitempty"` // 时长（毫秒），用于在其他平台匹配同一首歌
	// 当前访客能否在站内播放（歌单、公开文章引用的歌曲，或登录的管理员与编辑，见 service/music_whitelist.go）；只在单曲接口返回时填写
	Playable bool `json:"playable"`
}

// MusicSearchSongDto 歌曲搜索结果（编辑器中为单曲卡选择歌曲）
type MusicSearchSongDto struct {
	Name       string   `json:"name"`
	Album      string   `json:"album"`
	AlbumPic   string   `json:"album_pic"`
	Artists    []string `json:"artists"`
	Aliases    []string `json:"aliases"`
	ID         int64    `json:"id"`
	Duration   int64    `json:"duration"`    // 时长（毫秒）
	InPlaylist bool     `json:"in_playlist"` // 是否在博客歌单内（可在站内播放）
}

// MusicLyricPart 一种歌词（原文 / 翻译 / 罗马音 / 逐字），与网易云接口的结构一致
type MusicLyricPart struct {
	Lyric   string `json:"lyric"`
	Version int    `json:"version"`
}

// MusicLyricDto 歌曲歌词
type MusicLyricDto struct {
	Lrc      *MusicLyricPart `json:"lrc"`
	Tlyric   *MusicLyricPart `json:"tlyric"`
	Romalrc  *MusicLyricPart `json:"romalrc"`
	Yrc      *MusicLyricPart `json:"yrc"`
	Ytlrc    *MusicLyricPart `json:"ytlrc"`
	Yromalrc *MusicLyricPart `json:"yromalrc"`
}

// MusicTTMLDto TTML 歌词：source 为 custom（自定义源）或 amll（AMLL TTML DB），name 为命中的自定义源在后台配置的名称（可能为空），
// file / author 为命中指定 AMLL raw-lyrics 副本时的文件名与作者（常规直取模式为空），ttml 为原文，由前端解析
type MusicTTMLDto struct {
	Source string `json:"source"`
	Name   string `json:"name,omitempty"`
	File   string `json:"file,omitempty"`
	Author string `json:"author,omitempty"`
	TTML   string `json:"ttml"`
}

// MusicTTMLVariantSummaryDto 单个 AMLL TTML 副本的轻量内容摘要，供管理员在多版本间对比选择
type MusicTTMLVariantSummaryDto struct {
	Lines           int  `json:"lines"`
	Agents          int  `json:"agents"`
	HasBg           bool `json:"has_bg,omitempty"`
	HasTranslation  bool `json:"has_translation,omitempty"`
	HasRomanization bool `json:"has_romanization,omitempty"`
	WordTimed       bool `json:"word_timed,omitempty"`
}

// MusicTTMLVariantDto AMLL TTML DB 中同一首歌的某一份 raw-lyrics 投稿副本
type MusicTTMLVariantDto struct {
	Summary   *MusicTTMLVariantSummaryDto `json:"summary,omitempty"`
	File      string                      `json:"file"`
	Author    string                      `json:"author,omitempty"`
	Platform  string                      `json:"platform"`
	Artists   []string                    `json:"artists,omitempty"`
	CreatedAt int64                       `json:"created_at"`
	IsDefault bool                        `json:"is_default,omitempty"`
}

// MusicTTMLVariantsDto 一首歌在 AMLL TTML DB 中的全部可选副本与当前固定副本
type MusicTTMLVariantsDto struct {
	PinnedFile string                `json:"pinned_file,omitempty"`
	Variants   []MusicTTMLVariantDto `json:"variants"`
}

// MusicQQLyricDto QQ 音乐歌词：按网易云歌曲的歌名、歌手、时长在 QQ 音乐匹配同一首歌。
// format 为 qrc（逐字）或 lrc（逐行）；lyric 为去掉 XML 外壳后的正文，translation 为 LRC，romanization 与正文同格式；
// ttml 为 AMLL TTML DB 按这首 QQ 歌曲收录的 TTML（没有时为空），均由前端解析
type MusicQQLyricDto struct {
	SongMID      string `json:"song_mid"`
	Format       string `json:"format"`
	Lyric        string `json:"lyric"`
	Translation  string `json:"translation"`
	Romanization string `json:"romanization"`
	TTML         string `json:"ttml,omitempty"`
}

// MusicKugouLyricDto 酷狗音乐歌词：hash 为匹配到的歌曲；后端已把 KRC 转换为与 QQ 音乐相同的格式——
// format 为 qrc（逐字）或 lrc，translation 为 LRC，romanization 为与正文逐字对齐的 QRC（均可能为空）
type MusicKugouLyricDto struct {
	Hash         string `json:"hash"`
	Format       string `json:"format"`
	Lyric        string `json:"lyric"`
	Translation  string `json:"translation"`
	Romanization string `json:"romanization"`
}

// MusicLyricAnnotationsDto 歌词标注：status 为 ready（已有结果）或 pending（生成中，稍后再取）。
// 标注只引用歌词文本（行文本 + 行内的短语），不含时间，由前端按文本匹配到歌词上。
// stale 为 true 时 lines 是旧结果（已过期或管理员刷新），后台正在重新生成，稍后再取可得到新结果
type MusicLyricAnnotationsDto struct {
	// 尾奏时显示的一条网易云热评（模型从热评中挑出最贴合歌曲的一条），可为空
	Outro  *MusicLyricAnnotationComment `json:"outro,omitempty"`
	Status string                       `json:"status"`
	// 歌曲主要演唱语言的标准 BCP-47 小写标签（如 zh-cn / zh-tw / yue / nan / lzh / ja / en / ko / fr / la / art / mul），由 AI 全曲规划识别
	SongLang string `json:"song_lang,omitempty"`
	// 全曲字体（字体表中的名称，见 service.lyricAnnotationFonts），为空时用站点默认字体
	Font string `json:"font,omitempty"`
	// 全曲歌词行滚动律动预设（见 service.lyricAnnotationMotions：flow / plush / bouncy / crisp / gentle / cascade），为空时默认走 flow
	Motion string `json:"motion,omitempty"`
	// 前奏时显示的一句导语（模型写给听众），可为空
	Intro string `json:"intro,omitempty"`
	// 这首歌的主题色（#rrggbb，由模型按歌曲自由选择）：歌词辉光与背景呼吸的默认颜色，为空时用封面主色
	Accent string `json:"accent,omitempty"`
	// 标注所属的全站歌词版本（具体来源，与前端 ResolvedLyrics.source 一致）：前端只在显示这一版本时叠加特效
	Source string `json:"source,omitempty"`
	// 歌词关键节点的「时刻」：在某句开唱时显示的热评或模型写的旁白（最多 5 条）
	Moments []MusicLyricAnnotationMoment `json:"moments,omitempty"`
	// 聚光灯：全曲最点题的 1～3 句中、选定的那几次出现（同一句重复时不一定每次都放大），唱到时移到中央放大、身后亮起暖光，可为空
	Spotlights []MusicLyricAnnotationSpotlight `json:"spotlights,omitempty"`
	Lines      []MusicLyricAnnotationLine      `json:"lines"`
	// 这首歌的自定义粒子（最多 2 种）：行的 scene 为 custom:<name> 时使用，见 MusicLyricSprite
	Sprites []MusicLyricSprite `json:"sprites,omitempty"`
	// 多演唱者曲目中各声部（TTML ttm:agent）的名称与代表色，由 AI 全曲规划一并产出，可为空
	Singers []MusicLyricAnnotationSinger `json:"singers,omitempty"`
	Stale   bool                         `json:"stale,omitempty"`
	// 管理员手动编辑过（不再因过期自动重新生成；播放器里手动重新生成前提示会覆盖编辑）
	Edited bool `json:"edited,omitempty"`
}

// MusicLyricAnnotationSinger 多演唱者曲目中一个声部（TTML ttm:agent）的视觉信息：
// id 与 TTML 的 agent id 一致（如 v1、v2）；name 为模型结合歌曲歌手与热评推断出的演唱者名称（不确定时为空，且前端优先采用 TTML 原生 ttm:name）；
// color 为语义化色板中的代表色名称
type MusicLyricAnnotationSinger struct {
	ID    string `json:"id"`
	Name  string `json:"name,omitempty"`
	Color string `json:"color,omitempty"`
}

// MusicLyricAnnotationMoment 一个「时刻」：在歌词 text 的第 occurrence 次出现（从 0 开始，副歌常有重复的行）开唱时显示；
// source 为 comment（网易云热评，liked 为点赞数）或 ai（模型写的旁白）
type MusicLyricAnnotationMoment struct {
	Text       string `json:"text"`
	Content    string `json:"content"`
	Source     string `json:"source"`
	Occurrence int    `json:"occurrence"`
	Liked      int64  `json:"liked,omitempty"`
}

// MusicLyricSprite 自定义粒子：歌词里有内置粒子场景表达不了的具体意象（玩偶、纸飞机、糖果）时，由模型从精选图标库中选一个图标，
// 或自己画一个简单剪影（24×24 的路径）；motion 为动作预设（fall / float / drift / sway / swirl / burst），size 为 s / m / l，
// color 为色板中的名称。路径只在粒子画布上用 Path2D 绘制，不作为 SVG 插入页面
type MusicLyricSprite struct {
	Name   string                 `json:"name"`
	Label  string                 `json:"label,omitempty"`
	Icon   string                 `json:"icon,omitempty"`
	Motion string                 `json:"motion"`
	Size   string                 `json:"size"`
	Color  string                 `json:"color"`
	Paths  []MusicLyricSpritePath `json:"paths"`
	Spin   bool                   `json:"spin,omitempty"`
}

// MusicLyricSpritePath 粒子的一条路径：d 为 SVG 路径数据（只含绝对坐标的 M L H V C Q A Z），paint 为 fill（主色填充）、
// light（浅色填充）、stroke（细线）或 line（图标库的线条，线宽较粗）
type MusicLyricSpritePath struct {
	D     string `json:"d"`
	Paint string `json:"paint"`
}

// MusicLyricAnnotationSpotlight 聚光灯的一处：歌词 text 的第 occurrence 次出现（从 0 开始，副歌常有重复的行）
type MusicLyricAnnotationSpotlight struct {
	Text       string `json:"text"`
	Occurrence int    `json:"occurrence"`
}

// MusicLyricAnnotationComment 一条网易云热评：内容与点赞数
type MusicLyricAnnotationComment struct {
	Content string `json:"content"`
	Liked   int64  `json:"liked"`
}

// MusicLyricAnnotationLine 一行的标注：mood 为情绪基调（calm / bright / sad / intense，可为空），chorus 为副歌行，chorus_start 为一段副歌的第一行，
// scene 为从这一行开始的全屏粒子场景（见 service.lyricAnnotationSceneList，可为空），scene_color 为场景的颜色主题（色板中的名称，为空时用场景默认色），
// scene_lines 为场景持续的歌词行数（含这一行，1～16；为 0 时由播放器按默认行数结束）。occurrence 从 0 开始，旧标注缺省时应用于所有同文行。
type MusicLyricAnnotationLine struct {
	Occurrence  *int                         `json:"occurrence,omitempty"`
	Text        string                       `json:"text"`
	Mood        string                       `json:"mood,omitempty"`
	Scene       string                       `json:"scene,omitempty"`
	SceneColor  string                       `json:"scene_color,omitempty"`
	Phrases     []MusicLyricAnnotationPhrase `json:"phrases"`
	SceneLines  int                          `json:"scene_lines,omitempty"`
	Chorus      bool                         `json:"chorus,omitempty"`
	ChorusStart bool                         `json:"chorus_start,omitempty"`
}

// MusicLyricAnnotationPhrase 行内要强调的短语（该行原文的连续片段）、特效类型（swell / glow / wave / shake / focus / dissolve / shatter / shimmer / heartbeat）
// 与可选的颜色（语义化色板中的名称，如 starry-blue、violet，见 service.lyricAnnotationPalette；为空时不上色）
type MusicLyricAnnotationPhrase struct {
	Text   string `json:"text"`
	Effect string `json:"effect"`
	Color  string `json:"color,omitempty"`
	// 短语字体（字体表中的名称）与字形（bold / italic / underline），均可为空
	Font   string   `json:"font,omitempty"`
	Styles []string `json:"styles,omitempty"`
}

// MusicTTMLReq 只取某一来源（手动切换时），为空时自动选择；file 为管理员按需预览指定的 AMLL raw-lyrics 副本文件名；refresh 同 MusicLyricReq
type MusicTTMLReq struct {
	Source  string `query:"source"`
	File    string `query:"file"`
	Refresh bool   `query:"refresh"`
}

// MusicLyricReq 网易云 / QQ 音乐歌词：refresh 为读者「重新获取歌词」，跳过缓存里已有的记录、重新向上游获取（管理员触发时强制复核，见 music_lyric_refresh.go）
type MusicLyricReq struct {
	Refresh bool `query:"refresh"`
}

// MusicSongAudioReq 播放地址：level 为试听用的较低音质（standard / higher），不高于后台设置的音质，为空时用后台设置
type MusicSongAudioReq struct {
	Level string `query:"level"`
}

// MusicSongAudioURLDto 歌曲的临时播放地址（网易云 CDN，支持 Range 与跨源读取，有效期数分钟）
type MusicSongAudioURLDto struct {
	URL string `json:"url"`
}

// NCMPlaylistsReq 获取网易云用户歌单；字段为空时使用已保存的配置，便于保存前先测试
type NCMPlaylistsReq struct {
	APIBaseURL string `json:"api_base_url"`
	Cookie     string `json:"cookie"`
}

// NCMAccountDto Cookie 对应的网易云账号
type NCMAccountDto struct {
	Nickname string `json:"nickname"`
	Avatar   string `json:"avatar"`
	UserID   int64  `json:"user_id"`
}

// NCMPlaylistDto 网易云歌单
type NCMPlaylistDto struct {
	Name       string `json:"name"`
	Cover      string `json:"cover"`
	ID         int64  `json:"id"`
	TrackCount int    `json:"track_count"`
	Subscribed bool   `json:"subscribed"` // 收藏的歌单（非自己创建）
}

// NCMPlaylistsDto 网易云账号与其歌单列表
type NCMPlaylistsDto struct {
	Account   NCMAccountDto    `json:"account"`
	Playlists []NCMPlaylistDto `json:"playlists"`
}

// MusicLyricCacheDto 歌词缓存快照：kind 为全站歌词版本的来源；ncm / ttml / qq 与各来源接口的返回相同（只含需要的来源，网易云歌词总会附带，供翻译借用与单行歌词）
type MusicLyricCacheDto struct {
	Ncm   *MusicLyricDto      `json:"ncm,omitempty"`
	TTML  *MusicTTMLDto       `json:"ttml,omitempty"`
	QQ    *MusicQQLyricDto    `json:"qq,omitempty"`
	Kugou *MusicKugouLyricDto `json:"kugou,omitempty"`
	Kind  string              `json:"kind"`
}

// MusicLyricVersionDto 全站歌词版本（后端选出，见 docs/music-player-spec.md 7.2o）：kind 为来源（ttml / ncm / qq / kugou），
// source 为具体来源（与前端 ResolvedLyrics.source 一致，如 ttml-amll、ncm-yrc）；没有歌词时都为空
type MusicLyricVersionDto struct {
	Kind   string `json:"kind"`
	Source string `json:"source"`
}

// MusicLyricStreamSourceDto 歌词流中一个来源的结果：data 与该来源接口的返回相同，没有歌词时为 null；
// failed 为获取失败（出错或超时，不代表没有歌词，前端之后可以重试）
type MusicLyricStreamSourceDto struct {
	Data   any    `json:"data"`
	Kind   string `json:"kind"`
	Failed bool   `json:"failed,omitempty"`
}

// MusicChorusDto 网易云标出的副歌 / 高潮片段（毫秒）
type MusicChorusDto struct {
	Start int64 `json:"start"`
	End   int64 `json:"end"`
}

// MusicLyricSettingsDto 一首歌的歌词人工设置：offsets 为各歌词来源（ResolvedLyrics.source）的整体偏移（毫秒，正数推迟、负数提前），没有设置的来源不出现；
// pin 为管理员选定的全站默认歌词来源（ttml / ncm / qq / kugou），没有时为空（按质量自动选择）；
// pin_ttml_file 为 pin == "ttml" 时可选固定的具体 AMLL raw-lyrics 副本文件名
type MusicLyricSettingsDto struct {
	Offsets     map[string]int `json:"offsets"`
	Pin         string         `json:"pin,omitempty"`
	PinTTMLFile string         `json:"pin_ttml_file,omitempty"`
}

// MusicLyricPinReq 管理员设置全站默认歌词来源，kind 为空时取消（恢复按质量自动选择）；
// ttml_file 仅在 kind == "ttml" 时有效，用于固定到指定的 AMLL raw-lyrics 副本
type MusicLyricPinReq struct {
	Kind     string `json:"kind"`
	TTMLFile string `json:"ttml_file,omitempty"`
}

// MusicLyricOffsetReq 管理员保存某一歌词来源的整体偏移（毫秒），为 0 时清除
type MusicLyricOffsetReq struct {
	Source   string `json:"source" vd:"len($)>0"`
	OffsetMs int    `json:"offset_ms"`
}

// MusicLyricAnnotationsEditReq 管理员手动编辑的歌词标注：只含可编辑的部分（全曲字体、滚动律动预设、导语、主题色、聚光灯与各行），时刻与尾奏热评保持原样
type MusicLyricAnnotationsEditReq struct {
	Font       string                          `json:"font"`
	Motion     string                          `json:"motion"`
	Intro      string                          `json:"intro"`
	Accent     string                          `json:"accent"`
	Spotlights []MusicLyricAnnotationSpotlight `json:"spotlights"`
	Lines      []MusicLyricAnnotationLine      `json:"lines"`
}

// MusicLyricAnnotationEditorDto 后台编辑一首歌的歌词标注所需的数据：lines 为送去标注的完整歌词（按顺序、含重复的行），
// annotation 为当前标注（还没有时为空）；edited_at 为手动编辑时间，generated_at / model 为最近一次 AI 生成的时间与模型，generating 为正在生成
// （生成期间不能保存）；orphaned 为这首歌已不在博客歌单、也没有被公开内容引用（读者无法播放，AI 不会再为它生成，仍可手动编辑）
type MusicLyricAnnotationEditorDto struct {
	Annotation  *MusicLyricAnnotationsDto `json:"annotation"`
	EditedAt    *time.Time                `json:"edited_at,omitempty"`
	GeneratedAt *time.Time                `json:"generated_at,omitempty"`
	Model       string                    `json:"model,omitempty"`
	Lines       []string                  `json:"lines"`
	Generating  bool                      `json:"generating"`
	Orphaned    bool                      `json:"orphaned,omitempty"`
}

// MusicLyricAnnotationListReq 后台歌词特效列表：分页（size 最大 100），q 按歌名、歌手或歌曲 ID 筛选
type MusicLyricAnnotationListReq struct {
	Query string `query:"q"`
	PaginationParams
}

// MusicLyricAnnotationListItemDto 后台歌词特效列表中的一首歌：track 为博客歌单中的曲目信息（不在歌单中时为空），
// summary 为已有标注的概况（还没有标注时为空）；orphaned 为已不在歌单、也没有被公开内容引用（读者无法播放，AI 不会再为它生成）
type MusicLyricAnnotationListItemDto struct {
	Track    *MusicTrackDto                  `json:"track,omitempty"`
	Summary  *MusicLyricAnnotationSummaryDto `json:"summary,omitempty"`
	SongID   int64                           `json:"song_id"`
	Orphaned bool                            `json:"orphaned,omitempty"`
}

// MusicLyricAnnotationSummaryDto 后台歌词特效列表中的一条：已有标注的歌曲、短语数与生成 / 编辑时间
type MusicLyricAnnotationSummaryDto struct {
	GeneratedAt time.Time  `json:"generated_at"`
	EditedAt    *time.Time `json:"edited_at,omitempty"`
	// 这首歌有手动编辑过、但属于旧歌词版本的标注（不再显示）时，最近一次编辑的时间
	OutdatedEditedAt *time.Time `json:"outdated_edited_at,omitempty"`
	Model            string     `json:"model,omitempty"`
	// 生成时全站歌词版本的具体来源（旧数据为空）
	Source  string `json:"source,omitempty"`
	SongID  int64  `json:"song_id"`
	Phrases int    `json:"phrases"`
	// 这份标注不属于当前的全站歌词版本（版本已更换，下次播放时按新版本重新生成）
	Outdated bool `json:"outdated,omitempty"`
}

// MusicLyricAnnotationBatchReq 后台批量操作歌词标注的歌曲（网易云歌曲 ID）：删除标注，或重新生成；
// 重新生成时 overwrite_edited 为 false 则跳过手动编辑过的标注
type MusicLyricAnnotationBatchReq struct {
	SongIDs         []int64 `json:"song_ids"`
	OverwriteEdited bool    `json:"overwrite_edited"`
}

// MusicLyricAnnotationBatchDeleteResp 批量删除的结果：删除了标注的歌曲数与记录数（同一首歌可能有多个歌词版本的标注）
type MusicLyricAnnotationBatchDeleteResp struct {
	Songs   int   `json:"songs"`
	Records int64 `json:"records"`
}

// 批量重新生成中一首歌的状态
const (
	MusicLyricAnnotationBatchPending = "pending"
	MusicLyricAnnotationBatchRunning = "running"
	MusicLyricAnnotationBatchDone    = "done"
	MusicLyricAnnotationBatchFailed  = "failed"
	MusicLyricAnnotationBatchSkipped = "skipped"
)

// 批量重新生成任务的状态
const (
	MusicLyricAnnotationBatchStateRunning  = "running"
	MusicLyricAnnotationBatchStateDone     = "done"
	MusicLyricAnnotationBatchStateCanceled = "canceled"
)

// MusicLyricAnnotationBatchItem 批量重新生成中的一首歌：状态，以及跳过或失败的原因（错误码，如 lyric_annotations_unavailable、edited）
type MusicLyricAnnotationBatchItem struct {
	Status string `json:"status"`
	Reason string `json:"reason,omitempty"`
	SongID int64  `json:"song_id"`
}

// MusicLyricAnnotationBatchStatus 批量重新生成的进度：保存在共享状态中（配置 Redis 时多副本看到的一致），任务结束后保留一段时间；
// interrupted 为执行的实例已退出、等待其他实例接手（读取时判断），canceling 为已请求取消、正在等进行中的歌曲结束
type MusicLyricAnnotationBatchStatus struct {
	StartedAt       time.Time                       `json:"started_at"`
	UpdatedAt       time.Time                       `json:"updated_at"`
	FinishedAt      *time.Time                      `json:"finished_at,omitempty"`
	ID              string                          `json:"id"`
	State           string                          `json:"state"`
	Items           []MusicLyricAnnotationBatchItem `json:"items"`
	Total           int                             `json:"total"`
	Done            int                             `json:"done"`
	Failed          int                             `json:"failed"`
	Skipped         int                             `json:"skipped"`
	OverwriteEdited bool                            `json:"overwrite_edited"`
	Interrupted     bool                            `json:"interrupted,omitempty"`
	Canceling       bool                            `json:"canceling,omitempty"`
}

// MusicLyricTranslationsReq 获取一首歌指定歌词来源与目标语言的 AI 歌词翻译：source 为空时取全站歌词版本
type MusicLyricTranslationsReq struct {
	Source string `query:"source"`
	Lang   string `query:"lang"`
}

// MusicLyricTranslationRefreshReq 管理员强制重新翻译指定歌词来源与目标语言
type MusicLyricTranslationRefreshReq struct {
	Source string `json:"source"`
	Lang   string `json:"lang"`
}

// MusicLyricTranslationLine 单行 AI 歌词翻译：按完整原词、同轨第 occurrence 次出现与是否背景人声对齐前端歌词行
type MusicLyricTranslationLine struct {
	Text        string `json:"text"`
	Translation string `json:"translation"`
	Occurrence  int    `json:"occurrence"`
	Bg          bool   `json:"bg,omitempty"`
}

// MusicLyricTranslationsDto AI 歌词翻译结果：status 为 ready 或 pending；native 为歌词源已包含目标语言原生翻译，
// same_language 为原词已是目标语言或模型判定全曲无需额外翻译
type MusicLyricTranslationsDto struct {
	Status       string                      `json:"status"`
	Source       string                      `json:"source,omitempty"`
	TargetLang   string                      `json:"target_lang,omitempty"`
	Lines        []MusicLyricTranslationLine `json:"lines"`
	Stale        bool                        `json:"stale,omitempty"`
	Native       bool                        `json:"native,omitempty"`
	SameLanguage bool                        `json:"same_language,omitempty"`
}

// MusicLyricTranslationLanguagesReq 查询指定歌曲和词源当前可用的歌词翻译语言状态
type MusicLyricTranslationLanguagesReq struct {
	Source string `query:"source"`
}

// MusicLyricTranslationLangStatusDto 单种目标语言的歌词翻译可用状态
type MusicLyricTranslationLangStatusDto struct {
	Lang         string `json:"lang"`
	HasAI        bool   `json:"has_ai"`
	HasNative    bool   `json:"has_native"`
	Generating   bool   `json:"generating"`
	SameLanguage bool   `json:"same_language"`
}

// MusicLyricTranslationLanguagesDto 歌曲所有支持目标语言的翻译可用状态列表
type MusicLyricTranslationLanguagesDto struct {
	Status    string                               `json:"status"`
	Source    string                               `json:"source,omitempty"`
	OrigLang  string                               `json:"orig_lang,omitempty"`
	SongLang  string                               `json:"song_lang,omitempty"`
	Languages []MusicLyricTranslationLangStatusDto `json:"languages"`
}

// MusicSongTranslationReq 获取一首歌歌名与歌手名的 AI 翻译
type MusicSongTranslationReq struct {
	Lang string `query:"lang"`
}

// MusicSongTranslationRefreshReq 管理员强制重新生成指定语言的歌名与歌手翻译
type MusicSongTranslationRefreshReq struct {
	Lang string `json:"lang"`
}

// MusicSongTranslationDto 歌曲标题与歌手名的多语言翻译结果（Title / Artists 按需为空字符串表示无需或保持原名）
type MusicSongTranslationDto struct {
	Status       string   `json:"status"`
	TargetLang   string   `json:"target_lang"`
	Title        string   `json:"title,omitempty"`
	Aliases      []string `json:"aliases,omitempty"`
	Artists      []string `json:"artists,omitempty"`
	Stale        bool     `json:"stale,omitempty"`
	SameLanguage bool     `json:"same_language,omitempty"`
}

// MusicLyricSingersReq 获取一首歌指定词源与目标语言的独立歌手分配：source 为空时取全站歌词版本
type MusicLyricSingersReq struct {
	Source string `query:"source"`
	Lang   string `query:"lang"`
}

// MusicLyricSingersRefreshReq 管理员强制重新生成指定词源与目标语言的歌手分配与译名
type MusicLyricSingersRefreshReq struct {
	Source        string `json:"source"`
	Lang          string `json:"lang"`
	TranslateOnly bool   `json:"translate_only,omitempty"`
}

// LyricSingerItem 一位演唱者或合唱组的基本信息
type LyricSingerItem struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Role    string   `json:"role,omitempty"` // "person" | "group"
	Color   string   `json:"color,omitempty"`
	Align   string   `json:"align,omitempty"` // "left" | "right" | "center"
	Members []string `json:"members,omitempty"`
}

// LyricSingerLine 单行演唱者归属（按原文、同轨第 occurrence 次出现与是否背景人声对齐）
type LyricSingerLine struct {
	Text       string `json:"text"`
	Agent      string `json:"agent"`
	Occurrence int    `json:"occurrence"`
	Bg         bool   `json:"bg,omitempty"`
}

// LyricSingerData 保存在数据库中的歌词多声部结构（Empty 为 true 表示独唱或无需标注；Manual 为管理员手动触发生成）
type LyricSingerData struct {
	Singers []LyricSingerItem `json:"singers,omitempty"`
	Lines   []LyricSingerLine `json:"lines,omitempty"`
	Empty   bool              `json:"empty,omitempty"`
	Manual  bool              `json:"manual,omitempty"`
}

// MusicLyricSingersDto 独立接口返回的歌词歌手分配及当前语言下的译名映射
type MusicLyricSingersDto struct {
	TranslatedNames    map[string]string `json:"translated_names,omitempty"`
	Status             string            `json:"status"`
	Source             string            `json:"source,omitempty"`
	Singers            []LyricSingerItem `json:"singers"`
	Lines              []LyricSingerLine `json:"lines"`
	Stale              bool              `json:"stale,omitempty"`
	Manual             bool              `json:"manual,omitempty"`
	TranslationPending bool              `json:"translation_pending,omitempty"`
}

// MusicLyricPronunciationsReq 获取一首歌指定词源的 AI 歌词读音：source 为空时取全站歌词版本
type MusicLyricPronunciationsReq struct {
	Source string `query:"source"`
}

// MusicLyricPronunciationsRefreshReq 管理员强制重新生成指定词源的 AI 歌词读音
type MusicLyricPronunciationsRefreshReq struct {
	Source string `json:"source"`
}

// MusicLyricPronunciationLine 单行歌词读音：按完整原词、同轨第 occurrence 次出现与是否背景人声对齐；
// Tokens 在逐字歌词上与可发音词元一一对应（与歌词行中每个含字母/数字的词对齐）
type MusicLyricPronunciationLine struct {
	Text          string   `json:"text"`
	Lang          string   `json:"lang"`
	Pronunciation string   `json:"pronunciation"`
	Tokens        []string `json:"tokens,omitempty"`
	Occurrence    int      `json:"occurrence"`
	Bg            bool     `json:"bg,omitempty"`
}

// MusicLyricPronunciationsDto AI 歌词读音结果：Partial 为分块生成中的首屏部分结果，CompleteUpstream 表示原歌词已完整自带音译
type MusicLyricPronunciationsDto struct {
	Status           string                        `json:"status"`
	Source           string                        `json:"source,omitempty"`
	Lang             string                        `json:"lang,omitempty"`
	Lines            []MusicLyricPronunciationLine `json:"lines"`
	Stale            bool                          `json:"stale,omitempty"`
	Partial          bool                          `json:"partial,omitempty"`
	CompleteUpstream bool                          `json:"complete_upstream,omitempty"`
}

// MusicRhythmBeatDto 检测到的单个节拍点（毫秒时间、平滑响度 dB 与起音强度）
type MusicRhythmBeatDto struct {
	T        float64 `json:"t"`
	Loud     float64 `json:"loud"`
	Strength float64 `json:"strength"`
}

// MusicRhythmAnalysisDto 音频节拍分析缓存载荷（与前端 RhythmAnalysis 对齐）：
// OnsetData 将全曲起音包络线性量化到 [0, OnsetMax] 的 uint8 后编码为标准 Base64
type MusicRhythmAnalysisDto struct {
	OnsetData     string               `json:"onset_data"`
	Beats         []MusicRhythmBeatDto `json:"beats"`
	Autocorr      []float64            `json:"autocorr"`
	AlgoVersion   int                  `json:"algo_version"`
	DurationMs    float64              `json:"duration_ms"`
	FrameMs       float64              `json:"frame_ms"`
	FrameOffsetMs float64              `json:"frame_offset_ms"`
	PeriodMs      float64              `json:"period_ms"`
	BasePeriodMs  float64              `json:"base_period_ms"`
	BPM           float64              `json:"bpm"`
	Confidence    float64              `json:"confidence"`
	LoudLow       float64              `json:"loud_low"`
	LoudHigh      float64              `json:"loud_high"`
	OnsetMax      float64              `json:"onset_max"`
}

// MusicSongRhythmDto 歌曲节拍分析结果响应（ready / pending / unavailable）
type MusicSongRhythmDto struct {
	Analysis *MusicRhythmAnalysisDto `json:"analysis,omitempty"`
	Status   string                  `json:"status"`
	Reason   string                  `json:"reason,omitempty"`
}

// MusicSongMVDto 歌曲 MV 信息与同步设置：mvid 为 0 或 available 为 false 表示无可用 MV；
// disabled 为管理员禁用该歌曲封面 MV；stream_url 为站内视频流 Range 代理地址
type MusicSongMVDto struct {
	StreamURL string `json:"stream_url"`
	MVID      int64  `json:"mvid"`
	OffsetMs  int    `json:"offset_ms"`
	Available bool   `json:"available"`
	Disabled  bool   `json:"disabled"`
}

// MusicMVSettingReq 管理员保存单曲 MV 时间轴偏移（毫秒）与禁用状态
type MusicMVSettingReq struct {
	OffsetMs int  `json:"offset_ms"`
	Disabled bool `json:"disabled"`
}

// MusicLyricMotionReq 获取一首歌指定词源的歌词上浮弹性（source 为空时取全站歌词版本，支持逐字与逐行 LRC）
type MusicLyricMotionReq struct {
	Source string `query:"source"`
}

// MusicLyricMotionRefreshReq 管理员单独重新生成指定词源的 AI 歌词上浮弹性
type MusicLyricMotionRefreshReq struct {
	Source string `json:"source"`
}

// MusicLyricMotionSaveReq 管理员手动设置一首歌指定词源的歌词上浮弹性预设（source 为空时取全站歌词版本）
type MusicLyricMotionSaveReq struct {
	Motion string `json:"motion" vd:"len($)>0"`
	Source string `json:"source"`
}

// MusicLyricMotionDto 独立查询/生成的歌词上浮弹性结果：
// status 为 ready 或 pending；即使处于 pending 首屏也立即携带按歌单时速标定出的启发式 motion 兜底，AI 完成后平滑切换
type MusicLyricMotionDto struct {
	Status string `json:"status"`
	Source string `json:"source,omitempty"`
	Motion string `json:"motion"`
	Stale  bool   `json:"stale,omitempty"`
	AI     bool   `json:"ai,omitempty"`
}
