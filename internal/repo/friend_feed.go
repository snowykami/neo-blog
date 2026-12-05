package repo

import (
	"context"
	"database/sql/driver"
	"errors"
	"strings"
	"time"

	"github.com/snowykami/neo-blog/internal/model"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type friendFeedRepo struct{}

var FriendFeed = &friendFeedRepo{}

// FriendFeedItemWithLink 联表查询出的朋友圈条目与关联友链/分组信息
type FriendFeedItemWithLink struct {
	model.FriendFeedItem
	FriendName     string `gorm:"column:friend_name"`
	FriendURL      string `gorm:"column:friend_url"`
	FriendAvatar   string `gorm:"column:friend_avatar"`
	FriendColorKey string `gorm:"column:friend_color_key"`
	GroupID        uint   `gorm:"column:group_id"`
	GroupName      string `gorm:"column:group_name"`
	GroupPresetKey string `gorm:"column:group_preset_key"`
}

// FriendFeedPublicQuery 前台公开 Feed 游标分页查询参数
type FriendFeedPublicQuery struct {
	Now             time.Time
	MinPublishedAt  time.Time
	CursorPublished *time.Time
	CursorID        uint
	GroupID         uint
	LinkID          uint
	Keyword         string
	Limit           int
}

// FriendFeedGroupCount 分组维度条目计数
type FriendFeedGroupCount struct {
	ID        uint
	PresetKey string
	Name      string
	Slug      string
	ItemCount int64
}

// FriendFeedActiveFriendRow 近期活跃友链聚合行
type FriendFeedActiveFriendRow struct {
	ID           uint
	Name         string
	URL          string
	Avatar       string
	ColorKey     string
	ItemCount    int64
	LatestPostAt *time.Time
}

// nullableSQLTime 兼容 SQLite（MAX() 返回 string）与 Postgres（返回 time.Time）的聚合时间扫描器
type nullableSQLTime struct {
	Time *time.Time
}

func (n nullableSQLTime) Value() (driver.Value, error) {
	if n.Time == nil {
		return nil, nil
	}
	return *n.Time, nil
}

func (n *nullableSQLTime) Scan(value any) error {
	if value == nil {
		n.Time = nil
		return nil
	}
	switch v := value.(type) {
	case time.Time:
		ts := v.UTC()
		n.Time = &ts
		return nil
	case []byte:
		return n.parseString(string(v))
	case string:
		return n.parseString(v)
	default:
		n.Time = nil
		return nil
	}
}

func (n *nullableSQLTime) parseString(raw string) error {
	s := strings.TrimSpace(raw)
	if s == "" {
		n.Time = nil
		return nil
	}
	layouts := []string{
		time.RFC3339Nano,
		time.RFC3339,
		"2006-01-02 15:04:05.999999999-07:00",
		"2006-01-02 15:04:05.999999999+00:00",
		"2006-01-02 15:04:05.999999999",
		"2006-01-02 15:04:05-07:00",
		"2006-01-02 15:04:05",
	}
	for _, layout := range layouts {
		if t, err := time.Parse(layout, s); err == nil {
			ts := t.UTC()
			n.Time = &ts
			return nil
		}
	}
	n.Time = nil
	return nil
}

// ListExistingGuidHashes 批量查询指定友链下已存在的 guid_hash 集合（用于仅对新抓取条目执行 AI 合规审查）
func (r *friendFeedRepo) ListExistingGuidHashes(ctx context.Context, linkID uint, hashes []string) (map[string]struct{}, error) {
	result := make(map[string]struct{})
	if linkID == 0 || len(hashes) == 0 {
		return result, nil
	}
	var existing []string
	if err := DB(ctx).Model(&model.FriendFeedItem{}).
		Where("friend_link_id = ? AND guid_hash IN ?", linkID, hashes).
		Pluck("guid_hash", &existing).Error; err != nil {
		return nil, err
	}
	for _, h := range existing {
		result[h] = struct{}{}
	}
	return result, nil
}

// UpsertItems 按 (friend_link_id, guid_hash) 幂等写入或刷新条目，不覆盖管理员手动设置的 hidden 标记
func (r *friendFeedRepo) UpsertItems(ctx context.Context, items []model.FriendFeedItem) error {
	if len(items) == 0 {
		return nil
	}
	return DB(ctx).Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "friend_link_id"}, {Name: "guid_hash"}},
		DoUpdates: clause.AssignmentColumns([]string{
			"title", "link", "summary", "author", "cover",
			"published_at", "expires_at", "fetched_at", "updated_at",
		}),
	}).Create(&items).Error
}

// TrimLinkItems 保留单个友链最新的 maxKeep 条记录，超出的直接硬删除
func (r *friendFeedRepo) TrimLinkItems(ctx context.Context, linkID uint, maxKeep int) (int64, error) {
	if linkID == 0 || maxKeep <= 0 {
		return 0, nil
	}
	db := DB(ctx)
	var keepIDs []uint
	if err := db.Model(&model.FriendFeedItem{}).
		Select("id").
		Where("friend_link_id = ?", linkID).
		Order("published_at DESC, id DESC").
		Limit(maxKeep).
		Pluck("id", &keepIDs).Error; err != nil {
		return 0, err
	}
	if len(keepIDs) < maxKeep {
		return 0, nil
	}
	res := db.Where("friend_link_id = ? AND id NOT IN ?", linkID, keepIDs).Delete(&model.FriendFeedItem{})
	return res.RowsAffected, res.Error
}

// PurgeExpired 硬删除已过缓存有效期或发布时间早于门槛的文章条目
func (r *friendFeedRepo) PurgeExpired(ctx context.Context, now time.Time, minPublishedAt time.Time) (int64, error) {
	res := DB(ctx).Where("expires_at < ? OR published_at < ?", now, minPublishedAt).Delete(&model.FriendFeedItem{})
	return res.RowsAffected, res.Error
}

// DeleteByLinkID 硬删除指定友链的全部缓存条目
func (r *friendFeedRepo) DeleteByLinkID(ctx context.Context, linkID uint) (int64, error) {
	if linkID == 0 {
		return 0, nil
	}
	res := DB(ctx).Where("friend_link_id = ?", linkID).Delete(&model.FriendFeedItem{})
	return res.RowsAffected, res.Error
}

// UpdateLinkFeedState 原子更新友链的 RSS 同步元数据（带 rss_url 与 feed_enabled CAS 校验且使用 UpdateColumns 不污染 updated_at）
func (r *friendFeedRepo) UpdateLinkFeedState(ctx context.Context, linkID uint, expectedRSSURL, etag, lastModified string, fetchedAt time.Time, lastErr string, failCount int) (bool, error) {
	res := DB(ctx).Model(&model.FriendLink{}).
		Where("id = ? AND rss_url = ? AND feed_enabled = ?", linkID, expectedRSSURL, true).
		UpdateColumns(map[string]any{
			"feed_etag":            etag,
			"feed_last_modified":   lastModified,
			"feed_last_fetched_at": fetchedAt,
			"feed_last_error":      lastErr,
			"feed_fail_count":      failCount,
		})
	return res.RowsAffected > 0, res.Error
}

// RefreshLinkItemsExpiry 收到 304 Not Modified 时续期仍在最大发布年龄窗口内的条目缓存到期时间，避免低频友链 90 天后被误删
func (r *friendFeedRepo) RefreshLinkItemsExpiry(ctx context.Context, linkID uint, now, minPublishedAt, cacheExpireAt time.Time, maxArticleAgeDays int) (int64, error) {
	if linkID == 0 {
		return 0, nil
	}
	var items []model.FriendFeedItem
	if err := DB(ctx).
		Select("id, published_at, expires_at").
		Where("friend_link_id = ? AND published_at >= ?", linkID, minPublishedAt).
		Find(&items).Error; err != nil {
		return 0, err
	}
	var updated int64
	for _, it := range items {
		articleExpireAt := it.PublishedAt.AddDate(0, 0, maxArticleAgeDays)
		nextExpire := cacheExpireAt
		if articleExpireAt.Before(nextExpire) {
			nextExpire = articleExpireAt
		}
		if nextExpire.After(it.ExpiresAt) {
			res := DB(ctx).Model(&model.FriendFeedItem{}).
				Where("id = ?", it.ID).
				UpdateColumns(map[string]any{
					"expires_at": nextExpire,
					"fetched_at": now,
				})
			if res.Error != nil {
				return updated, res.Error
			}
			updated += res.RowsAffected
		}
	}
	return updated, nil
}

// ListSyncCandidateLinks 查询所有已审核、公开分组、开启朋友圈同步且配置了 rss_url 的友链
func (r *friendFeedRepo) ListSyncCandidateLinks(ctx context.Context) ([]model.FriendLink, error) {
	var links []model.FriendLink
	err := DB(ctx).Model(&model.FriendLink{}).
		Joins("JOIN friend_groups ON friend_groups.id = friend_links.group_id").
		Where("friend_groups.is_public = ? AND friend_links.status = ? AND friend_links.feed_enabled = ? AND friend_links.rss_url <> ''",
			true, model.FriendStatusApproved, true).
		Order("friend_links.id ASC").
		Find(&links).Error
	return links, err
}

func publicFeedBaseQuery(db *gorm.DB, now, minPublishedAt time.Time) *gorm.DB {
	return db.Table("friend_feed_items").
		Joins("JOIN friend_links ON friend_links.id = friend_feed_items.friend_link_id").
		Joins("JOIN friend_groups ON friend_groups.id = friend_links.group_id").
		Where("friend_groups.is_public = ? AND friend_links.status = ? AND friend_links.feed_enabled = ? AND friend_feed_items.hidden = ? AND friend_feed_items.expires_at >= ? AND friend_feed_items.published_at >= ?",
			true, model.FriendStatusApproved, true, false, now, minPublishedAt)
}

func escapeLikeKeyword(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `%`, `\%`)
	s = strings.ReplaceAll(s, `_`, `\_`)
	return "%" + s + "%"
}

// ListPublicFeed 游标分页查询公开朋友圈条目（多取 1 条用于判断 has_more）
func (r *friendFeedRepo) ListPublicFeed(ctx context.Context, q FriendFeedPublicQuery) ([]FriendFeedItemWithLink, error) {
	db, cancel := WithTimeout(ctx, DefaultHeavyQueryTimeout)
	defer cancel()
	db = publicFeedBaseQuery(db, q.Now, q.MinPublishedAt).
		Select("friend_feed_items.*, friend_links.name AS friend_name, friend_links.url AS friend_url, friend_links.avatar AS friend_avatar, friend_links.color_key AS friend_color_key, friend_groups.id AS group_id, friend_groups.name AS group_name, friend_groups.preset_key AS group_preset_key")

	if q.GroupID > 0 {
		db = db.Where("friend_links.group_id = ?", q.GroupID)
	}
	if q.LinkID > 0 {
		db = db.Where("friend_feed_items.friend_link_id = ?", q.LinkID)
	}
	if kw := strings.TrimSpace(q.Keyword); kw != "" {
		like := escapeLikeKeyword(kw)
		db = db.Where(`LOWER(friend_feed_items.title) LIKE ? ESCAPE '\' OR LOWER(friend_feed_items.summary) LIKE ? ESCAPE '\' OR LOWER(friend_links.name) LIKE ? ESCAPE '\'`, like, like, like)
	}
	if q.CursorPublished != nil && q.CursorID > 0 {
		db = db.Where("(friend_feed_items.published_at < ? OR (friend_feed_items.published_at = ? AND friend_feed_items.id < ?))",
			*q.CursorPublished, *q.CursorPublished, q.CursorID)
	}
	limit := q.Limit
	if limit <= 0 {
		limit = 20
	}
	var rows []FriendFeedItemWithLink
	err := db.Order("friend_feed_items.published_at DESC, friend_feed_items.id DESC").
		Limit(limit + 1).
		Scan(&rows).Error
	return rows, err
}

// GetPublicFeedStats 统计朋友圈公开总条数、活跃友链数、近 7 天更新数与最近同步时间
func (r *friendFeedRepo) GetPublicFeedStats(ctx context.Context, now, minPublishedAt time.Time) (totalItems, activeFriends, updated7d int64, lastSyncedAt *time.Time, err error) {
	db := DB(ctx)
	if err = publicFeedBaseQuery(db, now, minPublishedAt).Count(&totalItems).Error; err != nil {
		return
	}
	if err = publicFeedBaseQuery(db, now, minPublishedAt).Distinct("friend_feed_items.friend_link_id").Count(&activeFriends).Error; err != nil {
		return
	}
	if err = publicFeedBaseQuery(db, now, minPublishedAt).Where("friend_feed_items.published_at >= ?", now.AddDate(0, 0, -7)).Count(&updated7d).Error; err != nil {
		return
	}
	var row struct {
		MaxFetched nullableSQLTime
	}
	if scanErr := db.Model(&model.FriendLink{}).
		Select("MAX(feed_last_fetched_at) AS max_fetched").
		Joins("JOIN friend_groups ON friend_groups.id = friend_links.group_id").
		Where("friend_groups.is_public = ? AND friend_links.status = ? AND friend_links.feed_enabled = ?", true, model.FriendStatusApproved, true).
		Scan(&row).Error; scanErr == nil && row.MaxFetched.Time != nil && !row.MaxFetched.Time.IsZero() {
		ts := *row.MaxFetched.Time
		lastSyncedAt = &ts
	}
	return
}

// ListPublicFeedGroups 列出存在公开朋友圈条目的友链分组（按分组权重排序）
func (r *friendFeedRepo) ListPublicFeedGroups(ctx context.Context, now, minPublishedAt time.Time) ([]FriendFeedGroupCount, error) {
	var rows []FriendFeedGroupCount
	err := publicFeedBaseQuery(DB(ctx), now, minPublishedAt).
		Select("friend_groups.id, friend_groups.preset_key, friend_groups.name, friend_groups.slug, COUNT(friend_feed_items.id) AS item_count").
		Group("friend_groups.id, friend_groups.preset_key, friend_groups.name, friend_groups.slug, friend_groups.sort_order").
		Order("friend_groups.sort_order ASC, friend_groups.id ASC").
		Scan(&rows).Error
	return rows, err
}

// ListActiveFriends 列出近期最活跃的友链列表（按最新发文时间倒序）
func (r *friendFeedRepo) ListActiveFriends(ctx context.Context, now, minPublishedAt time.Time, limit int) ([]FriendFeedActiveFriendRow, error) {
	if limit <= 0 {
		limit = 12
	}
	var rawRows []struct {
		ID           uint
		Name         string
		URL          string
		Avatar       string
		ColorKey     string
		ItemCount    int64
		LatestPostAt nullableSQLTime
	}
	err := publicFeedBaseQuery(DB(ctx), now, minPublishedAt).
		Select("friend_links.id, friend_links.name, friend_links.url, friend_links.avatar, friend_links.color_key, COUNT(friend_feed_items.id) AS item_count, MAX(friend_feed_items.published_at) AS latest_post_at").
		Group("friend_links.id, friend_links.name, friend_links.url, friend_links.avatar, friend_links.color_key").
		Order("latest_post_at DESC, item_count DESC, friend_links.id ASC").
		Limit(limit).
		Scan(&rawRows).Error
	if err != nil {
		return nil, err
	}
	rows := make([]FriendFeedActiveFriendRow, 0, len(rawRows))
	for _, r := range rawRows {
		rows = append(rows, FriendFeedActiveFriendRow{
			ID:           r.ID,
			Name:         r.Name,
			URL:          r.URL,
			Avatar:       r.Avatar,
			ColorKey:     r.ColorKey,
			ItemCount:    r.ItemCount,
			LatestPostAt: r.LatestPostAt.Time,
		})
	}
	return rows, nil
}

// LatestPublicPublishedAt 返回公开朋友圈中最新一篇文章的发布时间（供 sitemap lastmod 使用）
func (r *friendFeedRepo) LatestPublicPublishedAt(ctx context.Context, now, minPublishedAt time.Time) (*time.Time, error) {
	var item model.FriendFeedItem
	err := publicFeedBaseQuery(DB(ctx), now, minPublishedAt).
		Select("friend_feed_items.published_at").
		Order("friend_feed_items.published_at DESC").
		First(&item).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	ts := item.PublishedAt
	return &ts, nil
}

// ListAdminFeedItems 后台分页查询全部朋友圈条目（含已隐藏条目）
func (r *friendFeedRepo) ListAdminFeedItems(ctx context.Context, page, size int, linkID uint, hiddenFilter string, keyword string) ([]FriendFeedItemWithLink, int64, error) {
	if page < 1 {
		page = 1
	}
	if size <= 0 || size > 100 {
		size = 20
	}
	base := DB(ctx).Table("friend_feed_items").
		Joins("JOIN friend_links ON friend_links.id = friend_feed_items.friend_link_id").
		Joins("LEFT JOIN friend_groups ON friend_groups.id = friend_links.group_id")

	if linkID > 0 {
		base = base.Where("friend_feed_items.friend_link_id = ?", linkID)
	}
	switch strings.ToLower(strings.TrimSpace(hiddenFilter)) {
	case "true", "1", "hidden":
		base = base.Where("friend_feed_items.hidden = ?", true)
	case "false", "0", "visible":
		base = base.Where("friend_feed_items.hidden = ?", false)
	}
	if kw := strings.TrimSpace(keyword); kw != "" {
		like := escapeLikeKeyword(kw)
		base = base.Where(`LOWER(friend_feed_items.title) LIKE ? ESCAPE '\' OR LOWER(friend_feed_items.summary) LIKE ? ESCAPE '\' OR LOWER(friend_links.name) LIKE ? ESCAPE '\'`, like, like, like)
	}

	var total int64
	if err := base.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	var rows []FriendFeedItemWithLink
	err := base.Select("friend_feed_items.*, friend_links.name AS friend_name, friend_links.url AS friend_url, friend_links.avatar AS friend_avatar, friend_links.color_key AS friend_color_key, COALESCE(friend_groups.id, 0) AS group_id, COALESCE(friend_groups.name, '') AS group_name, COALESCE(friend_groups.preset_key, '') AS group_preset_key").
		Order("friend_feed_items.published_at DESC, friend_feed_items.id DESC").
		Offset((page - 1) * size).
		Limit(size).
		Scan(&rows).Error
	return rows, total, err
}

// SetItemHidden 更新单条条目的隐藏标记
func (r *friendFeedRepo) SetItemHidden(ctx context.Context, id uint, hidden bool) (int64, error) {
	res := DB(ctx).Model(&model.FriendFeedItem{}).Where("id = ?", id).Update("hidden", hidden)
	return res.RowsAffected, res.Error
}

// DeleteItem 硬删除单条条目
func (r *friendFeedRepo) DeleteItem(ctx context.Context, id uint) (int64, error) {
	res := DB(ctx).Where("id = ?", id).Delete(&model.FriendFeedItem{})
	return res.RowsAffected, res.Error
}
