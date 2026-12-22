package repo

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/pkg/constant"
	"github.com/snowykami/neo-blog/pkg/errs"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type pageRepo struct{ expectedUpdatedAt *time.Time }

func (p pageRepo) IfUnchanged(at *time.Time) *pageRepo {
	p.expectedUpdatedAt = at
	return &p
}

var Page = &pageRepo{}

// 页面的增删改都让前端带 pages 标签的缓存失效（见 cache_tag.go）

func (p *pageRepo) CreatePage(page *model.Page) error {
	defer TouchCacheTags(CacheTagPages)
	return GetDB().Create(page).Error
}

// DeletePage 软删除页面，同时清理评论、点赞与相关通知，并释放 slug 以便新页面复用；返回被删通知的收件人（同 DeletePost）
func (p *pageRepo) DeletePage(id uint) ([]uint, error) {
	defer TouchCacheTags(CacheTagPages)
	var notified []uint
	err := GetDB().Transaction(func(tx *gorm.DB) error {
		if err := tx.Model(&model.Page{}).Where("id = ?", id).
			UpdateColumn("slug", gorm.Expr("? || slug", fmt.Sprintf("deleted-%d-", id))).Error; err != nil {
			return err
		}
		// 删除文件夹时将其下子页面自动移回顶层，避免误删或产生孤儿引用
		if err := tx.Model(&model.Page{}).Where("parent_id = ?", id).Update("parent_id", nil).Error; err != nil {
			return err
		}
		var err error
		if notified, err = deleteTargetComments(tx, constant.TargetTypePage, id); err != nil {
			return err
		}
		return tx.Where("id = ?", id).Delete(&model.Page{}).Error
	})
	if err != nil {
		return nil, err
	}
	return notified, nil
}

// GetPageMeta 只读取权限判断需要的字段
func (p *pageRepo) GetPageMeta(id uint) (*PostMeta, error) {
	var meta PostMeta
	if err := GetDB().Model(&model.Page{}).Select("id, user_id, is_private").Where("id = ?", id).Take(&meta).Error; err != nil {
		return nil, err
	}
	return &meta, nil
}

// GetPublicPageContent 公开正文页面的 HTML 内容，供外链预览白名单提取使用；私密、非正文类型或不存在时返回 gorm.ErrRecordNotFound
func (p *pageRepo) GetPublicPageContent(id uint) (string, error) {
	var row struct {
		Kind    string
		Content string
	}
	if err := GetDB().Model(&model.Page{}).Select("kind", "content").
		Where("id = ? AND is_private = ?", id, false).Take(&row).Error; err != nil {
		return "", err
	}
	if model.NormalizePageKind(row.Kind) != model.PageKindContent {
		return "", gorm.ErrRecordNotFound
	}
	return row.Content, nil
}

// GetPageByID 按 id 查询页面，内部流程使用，避免纯数字 slug 遮蔽同数字 id 的页面
func (p *pageRepo) GetPageByID(id uint) (*model.Page, error) {
	var page model.Page
	if err := GetDB().Preload(clause.Associations).First(&page, id).Error; err != nil {
		return nil, err
	}
	return &page, nil
}

func (p *pageRepo) GetPageBySlugOrID(slugOrID string) (*model.Page, error) {
	return p.getPageBySlugOrID(slugOrID, false)
}

// GetPublicPageBySlugOrID 前台读取页面，不加载 draft_content 以减少大字段 I/O
func (p *pageRepo) GetPublicPageBySlugOrID(slugOrID string) (*model.Page, error) {
	return p.getPageBySlugOrID(slugOrID, true)
}

func (p *pageRepo) getPageBySlugOrID(slugOrID string, omitDraft bool) (*model.Page, error) {
	var page model.Page
	query := func() *gorm.DB {
		q := GetDB().Preload(clause.Associations)
		if omitDraft {
			q = q.Omit("draft_content")
		}
		return q
	}

	var err error
	if id, ok := parsePositiveNumericID(slugOrID); ok {
		err = query().First(&page, id).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			err = query().Where("slug = ?", slugOrID).First(&page).Error
		}
	} else {
		err = query().Where("slug = ?", slugOrID).First(&page).Error
	}
	if err != nil {
		return nil, err
	}
	return &page, nil
}

// SetHTMLVersion 切换 HTML 页面当前生效的版本
func (p *pageRepo) SetHTMLVersion(pageID, versionID uint) error {
	defer TouchCacheTags(CacheTagPages)
	return GetDB().Model(&model.Page{}).Where("id = ?", pageID).Update("html_version_id", versionID).Error
}

// SavePage 更新已有页面的元信息：只写入 columns 中的列（数据库列名）；
// 当 detachChildren 为 true 时（文件夹改为非文件夹），在同一事务内将其下子页面的 parent_id 置空，避免产生孤儿嵌套
func (p *pageRepo) SavePage(page *model.Page, columns []string, detachChildren ...bool) error {
	if page.ID == 0 {
		return errs.NewBadRequest("id_cannot_be_empty_or_zero")
	}
	shouldDetach := len(detachChildren) > 0 && detachChildren[0]
	var err error
	if shouldDetach {
		err = GetDB().Transaction(func(tx *gorm.DB) error {
			if err := p.updatePageTx(tx, page, columns); err != nil {
				return err
			}
			return tx.Model(&model.Page{}).Where("parent_id = ?", page.ID).Update("parent_id", nil).Error
		})
	} else {
		err = p.updatePageTx(GetDB(), page, columns)
	}
	if err == nil && (shouldDetach || touchesPublicColumns(columns, false)) {
		TouchCacheTags(CacheTagPages)
	}
	return err
}

// SavePageWithDraftVersion 保存页面并把草稿版本号从 expected 加一（写入正文时使用），版本号已不是 expected 时返回 ErrDraftVersionConflict；
// 当 detachChildren 为 true 时在同一事务内解绑原文件夹子页面
func (p *pageRepo) SavePageWithDraftVersion(page *model.Page, expected uint64, columns []string, detachChildren ...bool) error {
	if page.ID == 0 {
		return errs.NewBadRequest("id_cannot_be_empty_or_zero")
	}
	shouldDetach := len(detachChildren) > 0 && detachChildren[0]
	err := GetDB().Transaction(func(tx *gorm.DB) error {
		if err := bumpDraftVersion(tx, &model.Page{}, page.ID, expected); err != nil {
			return err
		}
		page.DraftVersion = expected + 1
		if err := p.updatePageTx(tx, page, columns); err != nil {
			return err
		}
		if shouldDetach {
			return tx.Model(&model.Page{}).Where("parent_id = ?", page.ID).Update("parent_id", nil).Error
		}
		return nil
	})
	if err == nil && (shouldDetach || touchesPublicColumns(columns, false)) {
		TouchCacheTags(CacheTagPages)
	}
	return err
}

// updatePageTx 按列更新页面
func (p *pageRepo) updatePageTx(tx *gorm.DB, page *model.Page, columns []string) error {
	if len(columns) == 0 {
		return nil
	}
	selected, omitted := savedColumns(columns, false)
	if slices.Contains(columns, "content") || slices.Contains(columns, "draft_content") {
		selected = append(selected, "has_draft")
	}
	if (slices.Contains(columns, "content") || slices.Contains(columns, "title")) && !page.LanguageManual && page.Language == "" {
		selected = append(selected, "language")
	}
	q := tx.Model(page).Omit(omitted...).Select(selected)
	if p.expectedUpdatedAt != nil {
		q = q.Where("updated_at = ?", *p.expectedUpdatedAt)
	}
	result := q.Updates(page)
	if result.Error == nil && p.expectedUpdatedAt != nil && result.RowsAffected == 0 {
		return ErrDraftVersionConflict
	}
	return result.Error
}

// ListPages includePrivate 为 false 时只列公开页面（前台）；为 true 时是后台管理视图，含私密页面，按 req.UserID 限定作者
func (p *pageRepo) ListPages(includePrivate bool, req *dto.ListPageReq, query []string) ([]model.Page, int64, error) {
	return p.ListPagesContext(context.Background(), includePrivate, req, query)
}

// ListPagesContext 带上下文与慢查询超时保护的页面列表查询
func (p *pageRepo) ListPagesContext(ctx context.Context, includePrivate bool, req *dto.ListPageReq, query []string) ([]model.Page, int64, error) {
	dbSession, cancel := WithTimeout(ctx, DefaultHeavyQueryTimeout)
	defer cancel()

	q := dbSession.Model(&model.Page{}).Preload(clause.Associations)

	if req.UserID > 0 {
		q = q.Where("user_id = ?", req.UserID)
	}
	if req.OnlyNav {
		q = q.Where("show_in_nav = ?", true)
	}
	if req.Kind != "" {
		q = q.Where("kind = ?", model.NormalizePageKind(req.Kind))
	}
	if !includePrivate {
		q = q.Where("is_private = ?", false)
	}
	for _, item := range query {
		if item != "" {
			q = q.Where("title LIKE ? OR content LIKE ? OR description LIKE ?", "%"+item+"%", "%"+item+"%", "%"+item+"%")
		}
	}
	if req.NoContent {
		q = q.Omit("content", "draft_content")
	} else {
		q = q.Omit("draft_content")
	}

	req.OrderBy = AllowedOrderBy(req.OrderBy, constant.OrderByEnumPage, constant.OrderByCreatedAt)
	return PaginateQuery[model.Page](q, req.Page, req.Size, req.OrderBy, req.Desc)
}

// ListPublicContentsWithComponents 公开页面（不含私密与草稿）中带内容组件的正文，用于找出页面引用的网易云歌曲（见 service/music_whitelist.go）
func (p *pageRepo) ListPublicContentsWithComponents() ([]string, error) {
	var contents []string
	err := GetDB().Model(&model.Page{}).Where("is_private = ? AND content LIKE ?", false, "%data-component%").Pluck("content", &contents).Error
	return contents, err
}

// MaxNavOrder 返回当前已展示在导航栏中的最大排序值，便于新启用的页面默认追加在末尾
func (p *pageRepo) MaxNavOrder() (int, error) {
	var maxOrder int
	err := GetDB().Model(&model.Page{}).Select("COALESCE(MAX(nav_order), 0)").Scan(&maxOrder).Error
	return maxOrder, err
}

// GetPagesMetaByIDs 批量读取页面归属信息，用于批量排序前的权限校验
func (p *pageRepo) GetPagesMetaByIDs(ids []uint) ([]PostMeta, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	var metas []PostMeta
	if err := GetDB().Model(&model.Page{}).Select("id, user_id, is_private").Where("id IN ?", ids).Find(&metas).Error; err != nil {
		return nil, err
	}
	return metas, nil
}

var ErrNavigationChanged = errors.New("navigation entries changed")

// ReorderNavPages 按传入 ID 顺序批量重排导航顺序（10, 20, 30...）并刷新页面缓存标签
func (p *pageRepo) ReorderNavPages(ids []uint, requireComplete bool) error {
	if len(ids) == 0 {
		return nil
	}
	err := GetDB().Transaction(func(tx *gorm.DB) error {
		// MCP 提交完整顺序，避免漏项与新序号冲突。后台编辑者仍可仅调整自己的页面。
		if requireComplete {
			var current []uint
			if err := tx.Model(&model.Page{}).Clauses(clause.Locking{Strength: "UPDATE"}).Where("show_in_nav = ?", true).Order("id").Pluck("id", &current).Error; err != nil {
				return err
			}
			expected := slices.Clone(ids)
			slices.Sort(expected)
			if !slices.Equal(current, expected) {
				return ErrNavigationChanged
			}
		}
		for idx, id := range ids {
			if err := tx.Model(&model.Page{}).Where("id = ?", id).UpdateColumn("nav_order", (idx+1)*10).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err == nil {
		TouchCacheTags(CacheTagPages)
	}
	return err
}
