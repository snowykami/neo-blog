package dto

import "time"

// FriendGroupPublicDto 前台与公开接口返回的友链分组（不含内部巡检配置）
type FriendGroupPublicDto struct {
	PresetKey   string                `json:"preset_key"`
	Name        string                `json:"name"`
	Slug        string                `json:"slug"`
	Description string                `json:"description"`
	Links       []FriendLinkPublicDto `json:"links"`
	ID          uint                  `json:"id"`
	SortOrder   int                   `json:"sort_order"`
}

// FriendGroupAdminDto 后台管理分组 DTO
type FriendGroupAdminDto struct {
	CreatedAt         time.Time `json:"created_at"`
	UpdatedAt         time.Time `json:"updated_at"`
	PresetKey         string    `json:"preset_key"`
	Name              string    `json:"name"`
	Slug              string    `json:"slug"`
	Description       string    `json:"description"`
	ID                uint      `json:"id"`
	SortOrder         int       `json:"sort_order"`
	LinkCount         int64     `json:"link_count"`
	IsPublic          bool      `json:"is_public"`
	SkipBacklinkCheck bool      `json:"skip_backlink_check"`
}

// FriendTechItem 友链站点探测识别出的单项技术栈标签
type FriendTechItem struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Category string `json:"category"`
}

// FriendLinkPublicDto 前台公开展示的友链（物理隔离审核备注、反链状态、提交人等内部字段）
type FriendLinkPublicDto struct {
	LastPostAt   *time.Time       `json:"last_post_at"`
	Name         string           `json:"name"`
	URL          string           `json:"url"`
	Avatar       string           `json:"avatar"`
	AvatarURL    string           `json:"avatar_url"`
	Description  string           `json:"description"`
	ColorKey     string           `json:"color_key"`
	RSSURL       string           `json:"rss_url"`
	HealthStatus string           `json:"health_status"`
	TechStack    []FriendTechItem `json:"tech_stack"`
	ID           uint             `json:"id"`
	GroupID      uint             `json:"group_id"`
	SortOrder    int              `json:"sort_order"`
	LatencyMs    int              `json:"latency_ms"`
}

// FriendLinkMineDto 登录用户查看名下友链 DTO（可见本人审核状态与反馈原因，不含后台反链内部标记）
type FriendLinkMineDto struct {
	CreatedAt    time.Time        `json:"created_at"`
	UpdatedAt    time.Time        `json:"updated_at"`
	LastPostAt   *time.Time       `json:"last_post_at"`
	Name         string           `json:"name"`
	URL          string           `json:"url"`
	Avatar       string           `json:"avatar"`
	AvatarURL    string           `json:"avatar_url"`
	Description  string           `json:"description"`
	ColorKey     string           `json:"color_key"`
	RSSURL       string           `json:"rss_url"`
	BacklinkURL  string           `json:"backlink_url"`
	Status       string           `json:"status"`
	ReviewNote   string           `json:"review_note"`
	HealthStatus string           `json:"health_status"`
	TechStack    []FriendTechItem `json:"tech_stack"`
	ID           uint             `json:"id"`
	GroupID      uint             `json:"group_id"`
	LatencyMs    int              `json:"latency_ms"`
}

// FriendLinkAdminDto 管理员后台查看的全量友链 DTO
type FriendLinkAdminDto struct {
	CreatedAt         time.Time        `json:"created_at"`
	UpdatedAt         time.Time        `json:"updated_at"`
	User              *PublicUserDto   `json:"user,omitempty"`
	LastCheckedAt     *time.Time       `json:"last_checked_at"`
	LastPostAt        *time.Time       `json:"last_post_at"`
	FeedLastFetchedAt *time.Time       `json:"feed_last_fetched_at"`
	Name              string           `json:"name"`
	URL               string           `json:"url"`
	Avatar            string           `json:"avatar"`
	AvatarURL         string           `json:"avatar_url"`
	Description       string           `json:"description"`
	ColorKey          string           `json:"color_key"`
	RSSURL            string           `json:"rss_url"`
	BacklinkURL       string           `json:"backlink_url"`
	Status            string           `json:"status"`
	ReviewNote        string           `json:"review_note"`
	HealthStatus      string           `json:"health_status"`
	BacklinkStatus    string           `json:"backlink_status"`
	FeedLastError     string           `json:"feed_last_error"`
	TechStack         []FriendTechItem `json:"tech_stack"`
	ID                uint             `json:"id"`
	UserID            uint             `json:"user_id"`
	GroupID           uint             `json:"group_id"`
	SortOrder         int              `json:"sort_order"`
	LatencyMs         int              `json:"latency_ms"`
	FailCount         int              `json:"fail_count"`
	FeedFailCount     int              `json:"feed_fail_count"`
	FeedEnabled       bool             `json:"feed_enabled"`
}

// FriendSiteCardDto 本站友链名片信息（供博友一键复制）
type FriendSiteCardDto struct {
	Name        string `json:"name"`
	URL         string `json:"url"`
	Avatar      string `json:"avatar"`
	Description string `json:"description"`
}

// PublicFriendsResp 前台 / 跨站开放接口返回结构
type PublicFriendsResp struct {
	SiteInfo FriendSiteCardDto      `json:"site_info"`
	SortMode string                 `json:"sort_mode"`
	Groups   []FriendGroupPublicDto `json:"groups"`
}

// MyFriendLinksResp 当前登录用户的友链列表与当日剩余配额
type MyFriendLinksResp struct {
	Links             []FriendLinkMineDto `json:"links"`
	QuotaLimit        int                 `json:"quota_limit"`
	AutofillRemaining int                 `json:"autofill_remaining"`
	AutofillLimit     int                 `json:"autofill_limit"`
	AIReviewRemaining int                 `json:"ai_review_remaining"`
	AIReviewLimit     int                 `json:"ai_review_limit"`
}

// FriendAutofillReq AI 自动填表请求
type FriendAutofillReq struct {
	URL string `json:"url"`
}

// FriendAutofillResp AI 自动填表结果
type FriendAutofillResp struct {
	Name              string `json:"name"`
	URL               string `json:"url"`
	Avatar            string `json:"avatar"`
	Description       string `json:"description"`
	ColorKey          string `json:"color_key"`
	RSSURL            string `json:"rss_url"`
	BacklinkURL       string `json:"backlink_url"`
	AutofillRemaining int    `json:"autofill_remaining"`
}

// UpsertMyFriendLinkReq 普通用户新增或修改名下友链请求
type UpsertMyFriendLinkReq struct {
	Name        string `json:"name"`
	URL         string `json:"url"`
	Avatar      string `json:"avatar"`
	Description string `json:"description"`
	ColorKey    string `json:"color_key"`
	RSSURL      string `json:"rss_url"`
	BacklinkURL string `json:"backlink_url"`
	GroupID     uint   `json:"group_id"`
}

// AdminUpsertFriendGroupReq 管理员新增或更新友链分组请求
type AdminUpsertFriendGroupReq struct {
	PresetKey         string `json:"preset_key"`
	Name              string `json:"name"`
	Slug              string `json:"slug"`
	Description       string `json:"description"`
	SortOrder         int    `json:"sort_order"`
	IsPublic          bool   `json:"is_public"`
	SkipBacklinkCheck bool   `json:"skip_backlink_check"`
}

// AdminReorderFriendGroupsReq 管理员批量调整分组顺序请求
type AdminReorderFriendGroupsReq struct {
	IDs []uint `json:"ids"`
}

// AdminListFriendLinksReq 后台筛选友链请求
type AdminListFriendLinksReq struct {
	Status   string `query:"status"`
	Keyword  string `query:"keyword"`
	Page     int    `query:"page"`
	PageSize int    `query:"page_size"`
	GroupID  uint   `query:"group_id"`
}

// AdminListFriendLinksResp 后台友链分页结果
type AdminListFriendLinksResp struct {
	Links              []FriendLinkAdminDto `json:"links"`
	Total              int64                `json:"total"`
	PendingReviewCount int64                `json:"pending_review_count"`
}

// AdminUpsertFriendLinkReq 管理员直接新增或完整编辑友链请求
type AdminUpsertFriendLinkReq struct {
	SortOrder   *int   `json:"sort_order,omitempty"`
	FeedEnabled *bool  `json:"feed_enabled,omitempty"`
	Name        string `json:"name"`
	URL         string `json:"url"`
	Avatar      string `json:"avatar"`
	Description string `json:"description"`
	ColorKey    string `json:"color_key"`
	RSSURL      string `json:"rss_url"`
	BacklinkURL string `json:"backlink_url"`
	Status      string `json:"status"`
	ReviewNote  string `json:"review_note"`
	GroupID     uint   `json:"group_id"`
}

// FriendGroupSortDto 后台友链可视化拖拽排序视图中的分组及组内有序友链
type FriendGroupSortDto struct {
	Links []FriendLinkAdminDto `json:"links"`
	Group FriendGroupAdminDto  `json:"group"`
}

// AdminFriendSortOverviewResp 后台友链排序工作台返回数据
type AdminFriendSortOverviewResp struct {
	SortMode string               `json:"sort_mode"`
	Groups   []FriendGroupSortDto `json:"groups"`
}

// AdminReorderFriendLinksReq 管理员拖拽调整指定分组内友链顺序请求
type AdminReorderFriendLinksReq struct {
	IDs     []uint `json:"ids"`
	GroupID uint   `json:"group_id"`
}

// AdminUpdateFriendSortModeReq 管理员切换友链默认展示排序模式请求
type AdminUpdateFriendSortModeReq struct {
	SortMode string `json:"sort_mode"`
}

// AdminReviewFriendLinkReq 管理员快捷审核友链请求
type AdminReviewFriendLinkReq struct {
	Status     string `json:"status"`
	GroupID    *uint  `json:"group_id"`
	ReviewNote string `json:"review_note"`
}

// AdminTransferFriendLinkReq 管理员转移友链归属用户请求（UserID=0 表示收回为站长托管）
type AdminTransferFriendLinkReq struct {
	UserID uint `json:"user_id"`
}

// FriendAdminSettingsDto 后台友链全局设置响应
type FriendAdminSettingsDto struct {
	BacklinkAliasHosts    []string `json:"backlink_alias_hosts"`
	MaxRedirects          int      `json:"max_redirects"`
	AllowRedirects        bool     `json:"allow_redirects"`
	AllowNonStandardPorts bool     `json:"allow_non_standard_ports"`
}

// AdminUpdateFriendSettingsReq 管理员更新友链全局设置请求
type AdminUpdateFriendSettingsReq struct {
	AllowRedirects        *bool    `json:"allow_redirects"`
	MaxRedirects          *int     `json:"max_redirects"`
	AllowNonStandardPorts *bool    `json:"allow_non_standard_ports"`
	BacklinkAliasHosts    []string `json:"backlink_alias_hosts"`
}

// FriendGraphSource 保留旧版地址列表，卡片仅包含页面上公开的站点信息。
type FriendGraphSource struct {
	URL     string              `json:"url"`
	Targets []string            `json:"targets"`
	Cards   []FriendSiteCardDto `json:"cards,omitempty"`
	ID      uint                `json:"id"`
}
