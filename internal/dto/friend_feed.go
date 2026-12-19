package dto

import "time"

// FriendFeedFriendDto 朋友圈条目附带的友链展示摘要
type FriendFeedFriendDto struct {
	Name           string `json:"name"`
	URL            string `json:"url"`
	AvatarURL      string `json:"avatar_url"`
	ColorKey       string `json:"color_key"`
	GroupName      string `json:"group_name"`
	GroupPresetKey string `json:"group_preset_key"`
	ID             uint   `json:"id"`
	GroupID        uint   `json:"group_id"`
}

// FriendFeedItemDto 前台朋友圈单条文章缓存 DTO
type FriendFeedItemDto struct {
	PublishedAt time.Time           `json:"published_at"`
	Title       string              `json:"title"`
	Link        string              `json:"link"`
	Summary     string              `json:"summary"`
	Author      string              `json:"author"`
	Cover       string              `json:"cover"`
	Friend      FriendFeedFriendDto `json:"friend"`
	ID          uint                `json:"id"`
}

// FriendFeedGroupDto 前台朋友圈可筛选的公开友链分组摘要
type FriendFeedGroupDto struct {
	PresetKey string `json:"preset_key"`
	Name      string `json:"name"`
	Slug      string `json:"slug"`
	ID        uint   `json:"id"`
	ItemCount int64  `json:"item_count"`
}

// FriendFeedActiveFriendDto 侧边栏活跃友链榜条目
type FriendFeedActiveFriendDto struct {
	LatestPostAt *time.Time `json:"latest_post_at"`
	Name         string     `json:"name"`
	URL          string     `json:"url"`
	AvatarURL    string     `json:"avatar_url"`
	ColorKey     string     `json:"color_key"`
	ID           uint       `json:"id"`
	ItemCount    int64      `json:"item_count"`
}

// FriendFeedStatsDto 前台朋友圈聚合统计
type FriendFeedStatsDto struct {
	LastSyncedAt  *time.Time `json:"last_synced_at"`
	TotalItems    int64      `json:"total_items"`
	ActiveFriends int64      `json:"active_friends"`
	Updated7d     int64      `json:"updated7d"`
}

// FriendFeedPublicResp 前台朋友圈 Feed 流游标分页响应
type FriendFeedPublicResp struct {
	NextCursor        string                      `json:"next_cursor"`
	Groups            []FriendFeedGroupDto        `json:"groups"`
	ActiveFriends     []FriendFeedActiveFriendDto `json:"active_friends"`
	Items             []FriendFeedItemDto         `json:"items"`
	Stats             FriendFeedStatsDto          `json:"stats"`
	RetentionDays     int                         `json:"retention_days"`
	MaxArticleAgeDays int                         `json:"max_article_age_days"`
	Enabled           bool                        `json:"enabled"`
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
	PublishedAt  time.Time           `json:"published_at"`
	ExpiresAt    time.Time           `json:"expires_at"`
	FetchedAt    time.Time           `json:"fetched_at"`
	Title        string              `json:"title"`
	Link         string              `json:"link"`
	Summary      string              `json:"summary"`
	Author       string              `json:"author"`
	Cover        string              `json:"cover"`
	Friend       FriendFeedFriendDto `json:"friend"`
	ID           uint                `json:"id"`
	FriendLinkID uint                `json:"friend_link_id"`
	Hidden       bool                `json:"hidden"`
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
