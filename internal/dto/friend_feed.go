package dto

import "time"

// FriendFeedFriendDto 朋友圈条目附带的友链展示摘要
type FriendFeedFriendDto struct {
	ID             uint   `json:"id"`
	Name           string `json:"name"`
	URL            string `json:"url"`
	AvatarURL      string `json:"avatar_url"`
	ColorKey       string `json:"color_key"`
	GroupID        uint   `json:"group_id"`
	GroupName      string `json:"group_name"`
	GroupPresetKey string `json:"group_preset_key"`
}

// FriendFeedItemDto 前台朋友圈单条文章缓存 DTO
type FriendFeedItemDto struct {
	ID          uint                `json:"id"`
	Title       string              `json:"title"`
	Link        string              `json:"link"`
	Summary     string              `json:"summary"`
	Author      string              `json:"author"`
	Cover       string              `json:"cover"`
	PublishedAt time.Time           `json:"published_at"`
	Friend      FriendFeedFriendDto `json:"friend"`
}

// FriendFeedGroupDto 前台朋友圈可筛选的公开友链分组摘要
type FriendFeedGroupDto struct {
	ID        uint   `json:"id"`
	PresetKey string `json:"preset_key"`
	Name      string `json:"name"`
	Slug      string `json:"slug"`
	ItemCount int64  `json:"item_count"`
}

// FriendFeedActiveFriendDto 侧边栏活跃友链榜条目
type FriendFeedActiveFriendDto struct {
	ID           uint       `json:"id"`
	Name         string     `json:"name"`
	URL          string     `json:"url"`
	AvatarURL    string     `json:"avatar_url"`
	ColorKey     string     `json:"color_key"`
	ItemCount    int64      `json:"item_count"`
	LatestPostAt *time.Time `json:"latest_post_at"`
}

// FriendFeedStatsDto 前台朋友圈聚合统计
type FriendFeedStatsDto struct {
	TotalItems    int64      `json:"total_items"`
	ActiveFriends int64      `json:"active_friends"`
	Updated7d     int64      `json:"updated7d"`
	LastSyncedAt  *time.Time `json:"last_synced_at"`
}

// FriendFeedPublicResp 前台朋友圈 Feed 流游标分页响应
type FriendFeedPublicResp struct {
	Enabled           bool                        `json:"enabled"`
	RetentionDays     int                         `json:"retention_days"`
	MaxArticleAgeDays int                         `json:"max_article_age_days"`
	Stats             FriendFeedStatsDto          `json:"stats"`
	Groups            []FriendFeedGroupDto        `json:"groups"`
	ActiveFriends     []FriendFeedActiveFriendDto `json:"active_friends"`
	Items             []FriendFeedItemDto         `json:"items"`
	NextCursor        string                      `json:"next_cursor"`
	HasMore           bool                        `json:"has_more"`
}

// FriendFeedSettingsDto 朋友圈抓取与缓存配置
type FriendFeedSettingsDto struct {
	Enabled           bool `json:"enabled"`
	RetentionDays     int  `json:"retention_days"`
	MaxArticleAgeDays int  `json:"max_article_age_days"`
	MaxPerLink        int  `json:"max_per_link"`
	SyncIntervalHours int  `json:"sync_interval_hours"`
}

// FriendFeedSettingsUpdateReq 后台更新朋友圈配置请求
type FriendFeedSettingsUpdateReq struct {
	Enabled           bool `json:"enabled"`
	RetentionDays     int  `json:"retention_days"`
	MaxArticleAgeDays int  `json:"max_article_age_days"`
	MaxPerLink        int  `json:"max_per_link"`
	SyncIntervalHours int  `json:"sync_interval_hours"`
}

// FriendFeedAdminItemDto 后台查看的朋友圈缓存条目
type FriendFeedAdminItemDto struct {
	ID           uint                `json:"id"`
	FriendLinkID uint                `json:"friend_link_id"`
	Title        string              `json:"title"`
	Link         string              `json:"link"`
	Summary      string              `json:"summary"`
	Author       string              `json:"author"`
	Cover        string              `json:"cover"`
	PublishedAt  time.Time           `json:"published_at"`
	ExpiresAt    time.Time           `json:"expires_at"`
	FetchedAt    time.Time           `json:"fetched_at"`
	Hidden       bool                `json:"hidden"`
	Friend       FriendFeedFriendDto `json:"friend"`
}

// FriendFeedAdminListResp 后台朋友圈条目分页列表
type FriendFeedAdminListResp struct {
	Items []FriendFeedAdminItemDto `json:"items"`
	Total int64                    `json:"total"`
	Page  int                      `json:"page"`
	Size  int                      `json:"size"`
}

// FriendFeedItemHiddenReq 后台切换单条条目可见性请求
type FriendFeedItemHiddenReq struct {
	Hidden bool `json:"hidden"`
}

// FriendFeedSyncSummaryDto 手动触发单源或全量同步的结果摘要
type FriendFeedSyncSummaryDto struct {
	TotalLinks    int `json:"total_links"`
	SyncedLinks   int `json:"synced_links"`
	NotModified   int `json:"not_modified"`
	FailedLinks   int `json:"failed_links"`
	UpsertedItems int `json:"upserted_items"`
	PurgedItems   int `json:"purged_items"`
}
