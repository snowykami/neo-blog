package dto

import "time"

type PageBaseDto struct {
	DraftContent *string `json:"draft_content"`
	ParentID     *uint   `json:"parent_id"` // 所属导航文件夹 ID（仅一层；nil 表示顶层）
	Title        string  `json:"title"`
	Slug         string  `json:"slug"`
	Description  string  `json:"description"`
	Cover        string  `json:"cover"`
	Content      string  `json:"content"`
	Type         string  `json:"type"`
	Icon         string  `json:"icon"`     // 页面导航图标（Lucide 图标键名，none 表示不显示图标，空字符串表示使用默认图标）
	Layout       string  `json:"layout"`   // 前台版式：reading 阅读（正文 + 目录侧边栏）/ wide 宽屏
	Kind         string  `json:"kind"`     // 页面类型：content 正文页面 / link 链接页面 / html HTML页面 / folder 导航文件夹
	LinkURL      string  `json:"link_url"` // 链接页面的地址：站内路径（/ 开头）或 http(s) 站外地址
	// HTML 页面的显示尺寸：fill 占满导航栏以下的视口 / ratio 固定宽高比 / height 固定高度
	HTMLSizeMode    string `json:"html_size_mode"`
	HTMLAspectRatio string `json:"html_aspect_ratio"` // 固定宽高比，如 16:9
	NavOrder        int    `json:"nav_order"`
	HTMLHeight      int    `json:"html_height"` // 固定高度（px）
	IsPrivate       bool   `json:"is_private"`
	ShowInNav       bool   `json:"show_in_nav"`
	OpenInNewTab    bool   `json:"open_in_new_tab"`
	Fullscreen      bool   `json:"fullscreen"` // 全屏页面：顶栏收起为手势条
}

type PageDto struct {
	CreatedAt  time.Time          `json:"created_at"`
	UpdatedAt  time.Time          `json:"updated_at"`
	HTMLBundle *PageHTMLBundleDto `json:"html_bundle,omitempty"` // HTML 页面当前生效的版本，仅单页详情返回，未上传时为空
	Language   string             `json:"language,omitempty"`
	User       UserDto            `json:"user"`
	PageBaseDto
	ID     uint `json:"id"`
	UserID uint `json:"user_id"`
	// 草稿版本号，只随草稿一起返回给作者与管理员；保存正文时作为 base_draft_version 传回
	DraftVersion    uint64 `json:"draft_version,omitempty"`
	TitleTranslated bool   `json:"title_translated,omitempty"`
	HasDraft        bool   `json:"has_draft,omitempty"`
	LanguageManual  bool   `json:"language_manual,omitempty"`
}

type CreateOrUpdatePageReq struct {
	// MCP 基于读取时的页面类型和公开状态鉴权，保存时校验同一快照。
	ExpectedUpdatedAt *time.Time `json:"-" form:"-" query:"-"`
	// 以下字段覆盖 PageBaseDto 同名字段，用指针区分“未传”与“零值”，避免只保存草稿时把私密、导航设置重置
	IsPrivate    *bool   `json:"is_private"`
	ShowInNav    *bool   `json:"show_in_nav"`
	OpenInNewTab *bool   `json:"open_in_new_tab"`
	NavOrder     *int    `json:"nav_order"`
	Icon         *string `json:"icon"`
	Layout       *string `json:"layout"`
	Kind         *string `json:"kind"`
	LinkURL      *string `json:"link_url"`
	Fullscreen   *bool   `json:"fullscreen"`
	// 所属导航文件夹 ID：未传（nil）保持原值，传 0 移回顶层，传正整数挂到对应 folder 页面下
	ParentID *uint `json:"parent_id"`
	// HTML 页面的显示尺寸
	HTMLSizeMode    *string `json:"html_size_mode"`
	HTMLAspectRatio *string `json:"html_aspect_ratio"`
	HTMLHeight      *int    `json:"html_height"`
	// 摘要、封面传空字符串表示清空，未传则保持原值
	Description *string `json:"description"`
	Cover       *string `json:"cover"`
	// 本次修改所基于的草稿版本号：保存正文时与当前版本不一致（期间有其他写入）则拒绝，未传时不校验
	BaseDraftVersion *uint64 `json:"base_draft_version"`
	// 编辑会话ID，保存正文时校验，见 EditSessionService
	EditSessionID string `header:"X-Edit-Session" json:"-"`
	PageBaseDto
	ID uint `path:"id" json:"id"`
}

type ListPageReq struct {
	Query string `query:"query"`
	Kind  string `query:"kind"`
	Lang  string `query:"lang" json:"-"` // 可选：目标展示语言，存在对应译文时叠加标题与简介（不进入原文列表缓存键）
	PaginationParams
	UserID    uint `query:"user_id"`
	NoContent bool `query:"no_content" default:"false"`
	OnlyNav   bool `query:"only_nav" default:"false"`
}

type ReorderPageNavReq struct {
	IDs []uint `json:"ids"`
}

// PageHTMLBundleDto HTML 页面当前生效版本的访问信息
type PageHTMLBundleDto struct {
	Entry           string `json:"entry"`
	URL             string `json:"url"` // 入口文件地址：默认为站内相对路径，配置了独立源时为该源下的绝对地址
	Version         int    `json:"version"`
	AllowSameOrigin bool   `json:"allow_same_origin"` // 由独立的无 Cookie 源托管时为 true，iframe 可以放开 allow-same-origin
}

type PageHTMLFileDto struct {
	Path     string `json:"path"`
	MimeType string `json:"mime_type"`
	Size     int64  `json:"size"`
}

// PageHTMLVersionDto HTML 页面的一个版本（仅管理员可见）
type PageHTMLVersionDto struct {
	CreatedAt  time.Time         `json:"created_at"`
	Entry      string            `json:"entry"`
	SourceName string            `json:"source_name"`
	URL        string            `json:"url"` // 入口文件地址，用于预览
	Files      []PageHTMLFileDto `json:"files"`
	ID         uint              `json:"id"`
	Version    int               `json:"version"`
	TotalSize  int64             `json:"total_size"`
	Active     bool              `json:"active"` // 是否为页面当前生效的版本
	// 由独立的无 Cookie 源托管时为 true，预览 iframe 可以放开 allow-same-origin
	AllowSameOrigin bool `json:"allow_same_origin"`
}

type UploadPageHTMLReq struct {
	Entry  string `form:"entry"` // 可选：指定入口文件，不传时自动选择 index.html
	PageID uint   `path:"id"`
}

type ListPageHTMLVersionsReq struct {
	PageID uint `path:"id"`
}

// ServePageHTMLReq 访问 HTML 页面的静态文件：/page-html/{页面ID}/{版本标识}/{文件路径}
type ServePageHTMLReq struct {
	Key    string `path:"key"`
	Path   string `path:"path"`
	PageID uint   `path:"page_id"`
}

// UpdatePageHTMLVersionReq 修改版本的入口文件，或切换为页面当前生效的版本
type UpdatePageHTMLVersionReq struct {
	Entry     *string `json:"entry"`
	Active    *bool   `json:"active"`
	PageID    uint    `path:"id"`
	VersionID uint    `path:"vid"`
}
