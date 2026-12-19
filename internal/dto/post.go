package dto

import "time"

// PostBackgroundDto 文章专属背景：整段留空（image 与 veil_color 都为空）时沿用全站背景。
// 字段含义与站点配置的 PageBackground 一致，前端可以直接交给背景层使用。
type PostBackgroundDto struct {
	Image     string  `json:"image"`      // 背景图地址
	VeilColor string  `json:"veil_color"` // 蒙版颜色，空表示跟随主题
	Blur      float64 `json:"blur"`       // 高斯模糊，0-40 px
	Opacity   float64 `json:"opacity"`    // 图片不透明度，0-1
	Veil      float64 `json:"veil"`       // 蒙版不透明度，0-1；无背景图时即纯色背景的不透明度
}

type PostBaseDto struct {
	Slug         *string           `json:"slug"`
	DraftContent *string           `json:"draft_content"`
	Category     *CategoryDto      `json:"category"`
	CategoryID   *uint             `json:"category_id"`
	Title        string            `json:"title"`
	Description  string            `json:"description"`
	Cover        string            `json:"cover"`
	Content      string            `json:"content"`
	ContentTheme string            `json:"content_theme"` // 文章内容主题（正文排版），空表示跟随站点默认
	Type         string            `json:"type"`
	Labels       []LabelDto        `json:"labels"`
	LabelIds     []uint            `json:"label_ids"`
	Background   PostBackgroundDto `json:"background"`
	IsPrivate    bool              `json:"is_private"`
	IsDraft      bool              `json:"is_draft"`
}

type PostDto struct {
	CreatedAt   time.Time  `json:"created_at"`
	UpdatedAt   time.Time  `json:"updated_at"` // 更新时间
	PinnedAt    *time.Time `json:"pinned_at"`
	PinnedUntil *time.Time `json:"pinned_until"`
	AISummaryAt *time.Time `json:"ai_summary_at,omitempty"` // 摘要生成时间
	// Excerpt 已发布正文的纯文本摘要（最多 200 字，截断时带省略号）：列表不返回正文，摘要与 meta description 用它
	Excerpt string `json:"excerpt"`
	// 搜索命中增强（仅在前台关键词检索命中 Meilisearch 时返回）：裁剪后的命中上下文片段与实际命中的原文词
	SearchSnippet   string          `json:"search_snippet,omitempty"`
	AISummaryStatus string          `json:"ai_summary_status,omitempty"` // 生成任务状态：running / failed
	AISummaryError  string          `json:"ai_summary_error,omitempty"`  // 最近一次生成失败的原因
	Language        string          `json:"language,omitempty"`          // 文章原文语言代码（zh / zh-tw / en / ja / ko）
	Collaborators   []PublicUserDto `json:"collaborators"`               // 协作者列表（仅公开字段）
	HighlightTerms  []string        `json:"highlight_terms,omitempty"`
	User            UserDto         `json:"user"` // 发布者信息
	PostBaseDto
	ID           uint   `json:"id"`            // 帖子ID
	UserID       uint   `json:"user_id"`       // 发布者的用户ID
	LikeCount    uint64 `json:"like_count"`    // 点赞数
	CommentCount uint64 `json:"comment_count"` // 评论数
	ViewCount    uint64 `json:"view_count"`    // 浏览数
	Heat         uint64 `json:"heat"`          // 热度
	// 草稿版本号，只随草稿一起返回给作者与管理员；保存正文时作为 base_draft_version 传回
	DraftVersion uint64 `json:"draft_version,omitempty"`
	HasDraft     bool   `json:"has_draft,omitempty"` // 后台列表提示是否存在未发布的草稿改动
	IsLiked      bool   `json:"is_liked"`            // 当前用户是否点赞
	// 置顶到首页：Pinned 为此刻是否置顶（已置顶且未到期）；PinnedUntil 为空表示不自动取消
	Pinned bool `json:"pinned"`
	// AI 摘要相关
	DescriptionByAI bool `json:"description_by_ai"`         // 当前摘要由 AI 生成且未被修改
	AISummaryStale  bool `json:"ai_summary_stale"`          // 正文在生成摘要后有更新，建议重新生成
	LanguageManual  bool `json:"language_manual,omitempty"` // 是否由作者手动指定原文语言
}

// PostStatsDto 文章的计数：前台页面缓存的是快照，浏览器进入文章页后用它补上最新值
type PostStatsDto struct {
	ViewCount    uint64 `json:"view_count"`
	LikeCount    uint64 `json:"like_count"`
	CommentCount uint64 `json:"comment_count"`
}

// AISummaryStatusDto AI 摘要生成任务状态
type AISummaryStatusDto struct {
	GeneratedAt *time.Time `json:"generated_at,omitempty"`
	Status      string     `json:"status"` // idle / queued / running / succeeded / failed
	Error       string     `json:"error,omitempty"`
	Description string     `json:"description,omitempty"`
	// VisionFallback 开启了识图但模型拒收图片（或已知不支持），本次按纯文本生成
	VisionFallback bool `json:"vision_fallback,omitempty"`
	Stale          bool `json:"stale"`
	Configured     bool `json:"configured"` // 是否已在全局配置中配置 AI
}

// BatchAISummaryReq 全站 AI 摘要
type BatchAISummaryReq struct {
	OverwriteManual bool `json:"overwrite_manual"` // 是否覆盖手动填写的描述，默认跳过
}

// BatchAISummaryResultDto 全站 AI 摘要的入队结果
type BatchAISummaryResultDto struct {
	Queued          int `json:"queued"`             // 本次加入队列的文章数
	SkippedUpToDate int `json:"skipped_up_to_date"` // 摘要已是最新
	SkippedManual   int `json:"skipped_manual"`     // 描述为手动填写
	SkippedEmpty    int `json:"skipped_empty"`      // 正文为空
	SkippedRunning  int `json:"skipped_running"`    // 已有任务在排队或生成中
}

type CreateOrUpdatePostReq struct {
	// 以下字段覆盖 PostBaseDto 同名字段，用指针区分“未传”与“零值”，避免只保存草稿时把私密重置
	IsPrivate *bool `json:"is_private"`
	// 摘要、封面传空字符串表示清空，未传则保持原值
	Description *string `json:"description"`
	Cover       *string `json:"cover"`
	// 封面传空字符串表示清空；背景整段覆盖，未传（nil）表示不修改
	Background *PostBackgroundDto `json:"background"`
	// 内容主题传空字符串表示跟随站点默认，未传则保持原值
	ContentTheme *string `json:"content_theme"`
	// 本次修改所基于的草稿版本号：保存正文时与当前版本不一致（期间有其他写入）则拒绝，未传时不校验
	BaseDraftVersion *uint64 `json:"base_draft_version"`
	// 编辑会话ID，保存正文时校验，见 EditSessionService
	EditSessionID string `header:"X-Edit-Session" json:"-"`
	PostBaseDto
	ID uint `path:"id" json:"id"` // 文章ID，更新时需要
}

// ContentSaveResult 保存文章 / 页面的结果，DraftVersion 为保存后的草稿版本号
type ContentSaveResult struct {
	ID           uint   `json:"id"`
	DraftVersion uint64 `json:"draft_version"`
}

type ListPostReq struct {
	Query    string `query:"query"` // 搜索查询
	Label    string `query:"label"`
	Category string `query:"category"`
	Lang     string `query:"lang" json:"-"` // 可选：目标展示语言，存在对应译文时叠加标题、简介与摘要（不进入原文列表缓存键）
	PaginationParams
	UserID    uint `query:"user_id"`                    // 用户ID，管理员可查看指定用户的文章
	NoContent bool `query:"no_content" default:"false"` // 是否不返回内容，用于只需要列表时
	// WithPinned 首页列表：没有任何筛选时另外返回置顶文章，并从列表中排除它们（置顶不占分页名额、不重复出现）；有筛选时忽略
	WithPinned bool `query:"with_pinned"`
}

// HomeListing 是否为首页的默认列表（请求了置顶且没有搜索、标签、分类、作者筛选），只有这时置顶才生效
func (r *ListPostReq) HomeListing() bool {
	return r.WithPinned && r.Query == "" && r.Label == "" && r.Category == "" && r.UserID == 0
}

type ListPostResp struct {
	OrderBy string    `json:"order_by"` // 排序方式
	Posts   []PostDto `json:"posts"`
	Total   uint64    `json:"total"` // 总数
	Desc    bool      `json:"desc"`
}

// PostCardReq 正文「文章引用」卡片的批量查询，ids 为逗号分隔的文章 ID
// 一篇正文可能引用多篇文章，前端合并成一次请求，避免每张卡片各取一次
type PostCardReq struct {
	IDs  string `query:"ids"`  // 文章 ID，逗号分隔
	Lang string `query:"lang"` // 可选：目标展示语言，存在对应译文时叠加标题与简介
}

// PostCardDto 正文「文章引用」卡片所需的数据：不含正文、草稿与背景，
// 避免为了一张卡片读出整篇文章；不可见或已删除的文章不会出现在结果里
type PostCardDto struct {
	CreatedAt   time.Time    `json:"created_at"`
	UpdatedAt   time.Time    `json:"updated_at"`
	Slug        *string      `json:"slug"`
	Category    *CategoryDto `json:"category"`
	Title       string       `json:"title"`
	Description string       `json:"description"`
	Cover       string       `json:"cover"`
	Type        string       `json:"type"`
	User        UserDto      `json:"user"`
	ID          uint         `json:"id"`
	LikeCount   uint64       `json:"like_count"`
	ViewCount   uint64       `json:"view_count"`
}

// SetPostPinReq 置顶到首页或取消置顶（仅管理员）
type SetPostPinReq struct {
	PinnedUntil *time.Time `json:"pinned_until"` // 到期时间，空表示不自动取消；只在置顶时使用
	ID          uint       `path:"id" json:"-"`
	Pinned      bool       `json:"pinned"`
}

// BatchDeletePostReq 批量删除文章
type BatchDeletePostReq struct {
	IDs []uint `json:"ids"`
}

// BatchPostVisibilityReq 批量设置文章私密/公开状态
type BatchPostVisibilityReq struct {
	IDs       []uint `json:"ids"`
	IsPrivate bool   `json:"is_private"`
}

// PostNeighborItemDto 文章底部的上下篇与相关阅读卡片项（仅含公开展示字段，不含正文与草稿）
type PostNeighborItemDto struct {
	CreatedAt   time.Time    `json:"created_at"`
	Slug        *string      `json:"slug"`
	Category    *CategoryDto `json:"category"`
	Title       string       `json:"title"`
	Description string       `json:"description"`
	Excerpt     string       `json:"excerpt"`
	Cover       string       `json:"cover"`
	ID          uint         `json:"id"`
}

// PostNeighborsResp 文章底部的连续阅读响应：上一篇、下一篇与相关推荐
type PostNeighborsResp struct {
	Prev    *PostNeighborItemDto  `json:"prev"`
	Next    *PostNeighborItemDto  `json:"next"`
	Related []PostNeighborItemDto `json:"related"`
}

// RandomPostSlotsReq 随机三槽漫游查询参数
type RandomPostSlotsReq struct {
	// Exclude 逗号分隔的本次会话已抽文章 ID（防连续撞车，最多取前 100 个）
	Exclude string `query:"exclude"`
	// Mode 抽选模式：all（热门 + 考古 + 邂逅三槽策展，默认）/ vintage（只抽较早文章）/ popular（只抽高热度文章）
	Mode string `query:"mode"`
	// Category 可选分类 slug，限定在该分类内抽选
	Category string `query:"category"`
	// Lang 可选展示语言，存在对应译文时叠加标题、简介与摘要
	Lang string `query:"lang"`
}

// RandomPostSlotItemDto 随机三槽漫游单槽卡片：不含正文与草稿，仅含前台展示所需的精简公开字段
type RandomPostSlotItemDto struct {
	CreatedAt    time.Time    `json:"created_at"`
	Slug         *string      `json:"slug"`
	Category     *CategoryDto `json:"category"`
	Slot         string       `json:"slot"` // popular（读者常翻） / vintage（尘封考古） / serendipity（意外邂逅）
	Title        string       `json:"title"`
	Description  string       `json:"description"`
	Excerpt      string       `json:"excerpt"`
	Cover        string       `json:"cover"`
	Labels       []LabelDto   `json:"labels"`
	ID           uint         `json:"id"`
	ViewCount    uint64       `json:"view_count"`
	LikeCount    uint64       `json:"like_count"`
	CommentCount uint64       `json:"comment_count"`
	ReadMinutes  int          `json:"read_minutes"`
}

// RandomPostSlotsResp 随机三槽漫游响应
type RandomPostSlotsResp struct {
	Picks      []RandomPostSlotItemDto `json:"picks"`
	ReelTitles []string                `json:"reel_titles"` // 站内真实公开文章标题（供老虎机滚轮飞掠）
	ReelIDs    []uint                  `json:"-"`           // 内部对齐 reel_titles 的文章 ID，用于叠加多语言译文
	Total      uint64                  `json:"total"`       // 当前筛选池内的公开文章总数
	RoundReset bool                    `json:"round_reset"` // 排除已看后不足一轮而触发重置洗牌时为 true
}
