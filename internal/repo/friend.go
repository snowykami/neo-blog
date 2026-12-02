package repo

import (
	"context"
	"strings"

	"github.com/snowykami/neo-blog/internal/model"
	"gorm.io/gorm"
)

type friendRepo struct{}

var Friend = &friendRepo{}

// ListGroups 列出友链分组，按 sort_order 升序、id 升序
func (r *friendRepo) ListGroups(publicOnly bool, slug string) ([]model.FriendGroup, error) {
	var groups []model.FriendGroup
	q := GetDB().Model(&model.FriendGroup{})
	if publicOnly {
		q = q.Where("is_public = ?", true)
	}
	if slug != "" {
		q = q.Where("slug = ?", slug)
	}
	err := q.Order("sort_order ASC, id ASC").Find(&groups).Error
	return groups, err
}

func (r *friendRepo) GetGroup(id uint) (*model.FriendGroup, error) {
	var group model.FriendGroup
	err := GetDB().First(&group, id).Error
	return &group, err
}

func (r *friendRepo) GetGroupBySlug(slug string) (*model.FriendGroup, error) {
	var group model.FriendGroup
	err := GetDB().Where("slug = ?", slug).First(&group).Error
	return &group, err
}

func (r *friendRepo) CreateGroup(group *model.FriendGroup) error {
	err := GetDB().Select("*").Create(group).Error
	if err == nil {
		TouchCacheTags(CacheTagFriends)
	}
	return err
}

func (r *friendRepo) SaveGroup(group *model.FriendGroup) error {
	err := GetDB().Save(group).Error
	if err == nil {
		TouchCacheTags(CacheTagFriends)
	}
	return err
}

func (r *friendRepo) DeleteGroup(id uint) error {
	err := GetDB().Delete(&model.FriendGroup{}, id).Error
	if err == nil {
		TouchCacheTags(CacheTagFriends)
	}
	return err
}

func (r *friendRepo) ReorderGroups(ids []uint) error {
	err := GetDB().Transaction(func(tx *gorm.DB) error {
		for i, id := range ids {
			if err := tx.Model(&model.FriendGroup{}).Where("id = ?", id).UpdateColumn("sort_order", (i+1)*10).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err == nil {
		TouchCacheTags(CacheTagFriends)
	}
	return err
}

func (r *friendRepo) CountLinksByGroup() (map[uint]int64, error) {
	type row struct {
		GroupID uint
		Count   int64
	}
	var rows []row
	err := GetDB().Model(&model.FriendLink{}).
		Select("group_id, COUNT(*) as count").
		Group("group_id").
		Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	res := make(map[uint]int64, len(rows))
	for _, item := range rows {
		res[item.GroupID] = item.Count
	}
	return res, nil
}

func (r *friendRepo) CountLinksInGroup(groupID uint) (int64, error) {
	var count int64
	err := GetDB().Model(&model.FriendLink{}).Where("group_id = ?", groupID).Count(&count).Error
	return count, err
}

// ListApprovedByGroupIDs 按分组 ID 集合查询所有已通过审核的友链（基础顺序保持 sort_order ASC, id ASC；activity 模式在 service 层按分组 ZSet 排行榜编排，此处同步提供数据库层兜底排序）
func (r *friendRepo) ListApprovedByGroupIDs(groupIDs []uint, sortMode string) ([]model.FriendLink, error) {
	if len(groupIDs) == 0 {
		return []model.FriendLink{}, nil
	}
	orderExpr := "sort_order ASC, id ASC"
	if sortMode == model.FriendSortModeActivity {
		orderExpr = "CASE WHEN last_post_at IS NULL THEN 1 ELSE 0 END ASC, last_post_at DESC, sort_order ASC, id ASC"
	}
	var links []model.FriendLink
	err := GetDB().Model(&model.FriendLink{}).
		Where("group_id IN ? AND status = ?", groupIDs, model.FriendStatusApproved).
		Order(orderExpr).
		Find(&links).Error
	return links, err
}

// ListLinksForSort 查询后台拖拽排序工作台所需的全部非驳回友链（严格按前台一致的 sort_order ASC, id ASC 排列）
func (r *friendRepo) ListLinksForSort() ([]model.FriendLink, error) {
	var links []model.FriendLink
	err := GetDB().Model(&model.FriendLink{}).
		Preload("User").
		Where("status IN ?", []string{model.FriendStatusApproved, model.FriendStatusPreApproved, model.FriendStatusPending}).
		Order("sort_order ASC, id ASC").
		Find(&links).Error
	return links, err
}

// ListGroupLinkIDsOrdered 按当前展示顺序返回指定分组下全部友链 ID（含已驳回记录，用于重排时校验归属并保持尾部顺序稳定）
func (r *friendRepo) ListGroupLinkIDsOrdered(groupID uint) ([]uint, error) {
	var ids []uint
	err := GetDB().Model(&model.FriendLink{}).
		Where("group_id = ?", groupID).
		Order("sort_order ASC, id ASC").
		Pluck("id", &ids).Error
	return ids, err
}

// NextLinkSortOrder 计算指定分组内新增或迁入友链的末尾排序权重（取当前非负最大 sort_order + 10，防溢出）
func (r *friendRepo) NextLinkSortOrder(groupID uint) (int, error) {
	var maxOrder int
	err := GetDB().Model(&model.FriendLink{}).
		Where("group_id = ?", groupID).
		Select("COALESCE(MAX(sort_order), 0)").
		Scan(&maxOrder).Error
	if err != nil {
		return 0, err
	}
	if maxOrder < 0 {
		maxOrder = 0
	}
	if maxOrder > 1_000_000_000 {
		return maxOrder, nil
	}
	return maxOrder + 10, nil
}

// ReorderLinksInGroup 在单事务中按给定顺序重写指定分组内友链的 sort_order（保留原有 updated_at）
func (r *friendRepo) ReorderLinksInGroup(groupID uint, orderedIDs []uint) error {
	err := GetDB().Transaction(func(tx *gorm.DB) error {
		for i, id := range orderedIDs {
			if err := tx.Model(&model.FriendLink{}).
				Where("id = ? AND group_id = ?", id, groupID).
				UpdateColumn("sort_order", (i+1)*10).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err == nil {
		TouchCacheTags(CacheTagFriends)
	}
	return err
}

func (r *friendRepo) ListByUser(userID uint) ([]model.FriendLink, error) {
	var links []model.FriendLink
	err := GetDB().Where("user_id = ?", userID).Order("id DESC").Find(&links).Error
	return links, err
}

func (r *friendRepo) CountByUser(userID uint) (int64, error) {
	var count int64
	err := GetDB().Model(&model.FriendLink{}).Where("user_id = ?", userID).Count(&count).Error
	return count, err
}

func (r *friendRepo) GetLink(id uint) (*model.FriendLink, error) {
	var link model.FriendLink
	err := GetDB().Preload("User").First(&link, id).Error
	return &link, err
}

func (r *friendRepo) GetByNormalizedHost(host string) (*model.FriendLink, error) {
	var link model.FriendLink
	err := GetDB().Where("normalized_host = ?", host).First(&link).Error
	return &link, err
}

// ListActiveSiteURLs 查询当前非驳回状态的全部友链站点 URL（排除指定 ID），用于校验重定向或回链地址是否借用其他已登记友链站点
func (r *friendRepo) ListActiveSiteURLs(excludeID uint) ([]string, error) {
	var urls []string
	q := GetDB().Model(&model.FriendLink{}).Where("status != ?", model.FriendStatusRejected)
	if excludeID > 0 {
		q = q.Where("id != ?", excludeID)
	}
	err := q.Pluck("url", &urls).Error
	return urls, err
}

func (r *friendRepo) CreateLink(link *model.FriendLink) error {
	// 使用 Select("*") 避免 FeedEnabled=false 等布尔零值被 GORM default:true 跳过
	err := GetDB().Select("*").Create(link).Error
	if err == nil {
		TouchCacheTags(CacheTagFriends)
	}
	return err
}

func (r *friendRepo) SaveLink(link *model.FriendLink) error {
	err := GetDB().Omit("User").Save(link).Error
	if err == nil {
		TouchCacheTags(CacheTagFriends)
	}
	return err
}

func (r *friendRepo) UpdateLinkColumns(id uint, updates map[string]any) error {
	err := GetDB().Model(&model.FriendLink{}).Where("id = ?", id).Updates(updates).Error
	if err == nil {
		TouchCacheTags(CacheTagFriends)
	}
	return err
}

// UpdateLinkProbeColumns 仅在目标友链地址、回链配置、RSS 地址、审核状态与所属分组均未并发变更时写回拨测结果（使用 UpdateColumns 避免污染 updated_at）
func (r *friendRepo) UpdateLinkProbeColumns(
	id uint,
	expectedURL string,
	expectedBacklinkURL string,
	expectedRSSURL string,
	expectedStatus string,
	expectedGroupID uint,
	updates map[string]any,
) (bool, error) {
	tx := GetDB().Model(&model.FriendLink{}).
		Where(
			"id = ? AND url = ? AND backlink_url = ? AND rss_url = ? AND status = ? AND group_id = ?",
			id,
			expectedURL,
			expectedBacklinkURL,
			expectedRSSURL,
			expectedStatus,
			expectedGroupID,
		).
		UpdateColumns(updates)
	if tx.Error == nil && tx.RowsAffected > 0 {
		TouchCacheTags(CacheTagFriends)
	}
	return tx.RowsAffected > 0, tx.Error
}

// BackfillEmptyRSSURL 仅当友链地址未变且 rss_url 仍为空时原子回填自动探测到的 RSS 地址，绝不覆盖用户或管理员手动填写的值
func (r *friendRepo) BackfillEmptyRSSURL(id uint, expectedURL string, discoveredRSS string) (bool, error) {
	if strings.TrimSpace(discoveredRSS) == "" {
		return false, nil
	}
	tx := GetDB().Model(&model.FriendLink{}).
		Where("id = ? AND url = ? AND rss_url = ''", id, expectedURL).
		UpdateColumn("rss_url", discoveredRSS)
	if tx.Error == nil && tx.RowsAffected > 0 {
		TouchCacheTags(CacheTagFriends)
	}
	return tx.RowsAffected > 0, tx.Error
}

// BackfillEmptyBacklinkURL 仅当友链地址未变且 backlink_url 仍为空时原子回填自动探测并验证通过的回链页面地址
func (r *friendRepo) BackfillEmptyBacklinkURL(id uint, expectedURL string, discoveredBacklink string) (bool, error) {
	if strings.TrimSpace(discoveredBacklink) == "" {
		return false, nil
	}
	tx := GetDB().Model(&model.FriendLink{}).
		Where("id = ? AND url = ? AND backlink_url = ''", id, expectedURL).
		UpdateColumn("backlink_url", discoveredBacklink)
	return tx.RowsAffected > 0, tx.Error
}

func (r *friendRepo) DeleteLink(id uint) error {
	err := GetDB().Delete(&model.FriendLink{}, id).Error
	if err == nil {
		_, _ = FriendFeed.DeleteByLinkID(context.Background(), id)
		TouchCacheTags(CacheTagFriends)
	}
	return err
}

func (r *friendRepo) CountPendingReviews() (int64, error) {
	var count int64
	err := GetDB().Model(&model.FriendLink{}).
		Where("status IN ?", []string{model.FriendStatusPending, model.FriendStatusPreApproved}).
		Count(&count).Error
	return count, err
}

func (r *friendRepo) ListAdminLinks(page, pageSize int, status string, groupID uint, keyword string) ([]model.FriendLink, int64, error) {
	q := GetDB().Model(&model.FriendLink{})
	if status != "" && status != "all" {
		q = q.Where("status = ?", status)
	}
	if groupID > 0 {
		q = q.Where("group_id = ?", groupID)
	}
	if kw := strings.TrimSpace(keyword); kw != "" {
		like := "%" + kw + "%"
		q = q.Where("name LIKE ? OR url LIKE ? OR description LIKE ? OR rss_url LIKE ?", like, like, like, like)
	}
	var total int64
	if err := q.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	var links []model.FriendLink
	offset := (page - 1) * pageSize
	err := q.Preload("User").
		Order("CASE status WHEN 'pre_approved' THEN 0 WHEN 'pending' THEN 1 WHEN 'approved' THEN 2 ELSE 3 END ASC, sort_order ASC, id DESC").
		Offset(offset).
		Limit(pageSize).
		Find(&links).Error
	return links, total, err
}

func (r *friendRepo) ListAllForProbe(onlyApproved bool) ([]model.FriendLink, error) {
	var links []model.FriendLink
	q := GetDB().Model(&model.FriendLink{})
	if onlyApproved {
		q = q.Where("status = ?", model.FriendStatusApproved)
	} else {
		q = q.Where("status IN ?", []string{model.FriendStatusApproved, model.FriendStatusPreApproved})
	}
	err := q.Order("id ASC").Find(&links).Error
	return links, err
}

func (r *friendRepo) ListPendingLinks(limit int) ([]model.FriendLink, error) {
	var links []model.FriendLink
	err := GetDB().Where("status = ?", model.FriendStatusPending).
		Order("id ASC").
		Limit(limit).
		Find(&links).Error
	return links, err
}

// CommitPendingReview 仅在记录仍处于 pending 时原子写入 AI 初审结论，确保不覆盖管理员中途人工裁决
func (r *friendRepo) CommitPendingReview(id uint, nextStatus string, note string) (bool, error) {
	tx := GetDB().Model(&model.FriendLink{}).
		Where("id = ? AND status = ?", id, model.FriendStatusPending).
		Updates(map[string]any{
			"status":      nextStatus,
			"review_note": note,
		})
	if tx.Error != nil {
		return false, tx.Error
	}
	if tx.RowsAffected > 0 {
		TouchCacheTags(CacheTagFriends)
		return true, nil
	}
	return false, nil
}

// seedDefaultFriendGroups 首次启动且表中无任何分组时初始化默认预设分组
func seedDefaultFriendGroups() error {
	var count int64
	if err := GetDB().Model(&model.FriendGroup{}).Count(&count).Error; err != nil || count > 0 {
		return err
	}
	groups := make([]model.FriendGroup, len(model.DefaultFriendGroups))
	copy(groups, model.DefaultFriendGroups)
	return GetDB().Create(&groups).Error
}
