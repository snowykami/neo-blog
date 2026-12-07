package repo

import (
	"context"
	"errors"
	"math/rand/v2"
	"slices"
	"sort"
	"strconv"
	"time"

	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/pkg/constant"
	"github.com/snowykami/neo-blog/pkg/errs"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type postRepo struct{}

var Post = &postRepo{}

func (p *postRepo) CreatePost(post *model.Post) error {
	if err := GetDB().Create(post).Error; err != nil {
		return err
	}
	if post.IsPublic() {
		InvalidatePostCache()
	}
	return nil
}

// DeletePost 软删除文章，同时清理评论、点赞、相关通知和标签关联，并释放 slug 以便新文章复用；
// 返回被删通知的收件人，调用方在事务提交后推送，让他们的未读徽标随之更新
func (p *postRepo) DeletePost(id uint) ([]uint, error) {
	defer InvalidatePostCache()
	var notified []uint
	err := GetDB().Transaction(func(tx *gorm.DB) error {
		if err := tx.Model(&model.Post{}).Where("id = ?", id).UpdateColumn("slug", nil).Error; err != nil {
			return err
		}
		var err error
		if notified, err = deleteTargetComments(tx, constant.TargetTypePost, id); err != nil {
			return err
		}
		if err := tx.Unscoped().Where("target_type = ? AND target_id = ?", constant.TargetTypePost, id).Delete(&model.Like{}).Error; err != nil {
			return err
		}
		if err := tx.Table("post_labels").Where("post_id = ?", id).Delete(nil).Error; err != nil {
			return err
		}
		return tx.Where("id = ?", id).Delete(&model.Post{}).Error
	})
	if err != nil {
		return nil, err
	}
	return notified, nil
}

// helper: 批量查询 labels 对应的 post 数量（返回 map[labelID]count）
func fetchLabelPostCounts(db *gorm.DB, labelIDs []uint) (map[uint]int64, error) {
	counts := make([]struct {
		LabelID uint  `gorm:"column:label_id"`
		Cnt     int64 `gorm:"column:cnt"`
	}, 0)

	if len(labelIDs) == 0 {
		return map[uint]int64{}, nil
	}

	// 只统计未删除的公开文章
	if err := db.Table("post_labels").
		Select("post_labels.label_id, COUNT(post_labels.post_id) as cnt").
		Joins("JOIN posts ON posts.id = post_labels.post_id AND posts.deleted_at IS NULL AND posts.is_private = ? AND posts.is_draft = ?", false, false).
		Where("post_labels.label_id IN ?", labelIDs).
		Group("post_labels.label_id").
		Find(&counts).Error; err != nil {
		return nil, err
	}

	m := make(map[uint]int64, len(counts))
	for _, r := range counts {
		m[r.LabelID] = r.Cnt
	}
	// ensure zeros for missing ids
	for _, id := range labelIDs {
		if _, ok := m[id]; !ok {
			m[id] = 0
		}
	}
	return m, nil
}

// 把 labels 按照 global post count 排序（降序）
func sortLabelsByPostCount(db *gorm.DB, labels []model.Label) error {
	if len(labels) == 0 {
		return nil
	}
	ids := make([]uint, 0, len(labels))
	for _, l := range labels {
		ids = append(ids, l.ID)
	}
	countMap, err := fetchLabelPostCounts(db, ids)
	if err != nil {
		return err
	}
	sort.Slice(labels, func(i, j int) bool {
		ci := countMap[labels[i].ID]
		cj := countMap[labels[j].ID]
		if ci == cj {
			// 保持稳定顺序：按 ID 升序作为二次排序（可改）
			return labels[i].ID < labels[j].ID
		}
		return ci > cj
	})
	return nil
}

// PostMeta 文章的权限相关字段
type PostMeta struct {
	ID        uint
	UserID    uint
	IsPrivate bool
	IsDraft   bool
}

// IsPublic 文章是否已在前台公开发布（既非私密，也非尚未首次发布的草稿）
func (m PostMeta) IsPublic() bool {
	return !(m.IsPrivate || m.IsDraft)
}

// GetPostMeta 只读取权限判断需要的字段，供评论、点赞等流程使用，避免加载正文与关联
func (p *postRepo) GetPostMeta(id uint) (*PostMeta, error) {
	var meta PostMeta
	if err := GetDB().Model(&model.Post{}).Select("id, user_id, is_private, is_draft").Where("id = ?", id).Take(&meta).Error; err != nil {
		return nil, err
	}
	return &meta, nil
}

// GetPostByID 按 id 加载文章（含关联），不增加浏览量，供编辑、删除、评论等内部流程使用
// ListPostsForAISummary 全站 AI 摘要所需的字段（不含已删除文章）
func (p *postRepo) ListPostsForAISummary() ([]model.Post, error) {
	var posts []model.Post
	err := GetDB().Model(&model.Post{}).
		Select("id", "title", "content", "description", "content_hash", "ai_summary", "ai_summary_source_hash").
		Order("id ASC").
		Find(&posts).Error
	return posts, err
}

// GetPublicPostStats 公开文章的浏览量、点赞数、评论数：只读这三列；私密、未发布草稿或不存在的文章返回 gorm.ErrRecordNotFound
func (p *postRepo) GetPublicPostStats(id uint) (*dto.PostStatsDto, error) {
	var stats dto.PostStatsDto
	err := GetDB().Model(&model.Post{}).Select("view_count", "like_count", "comment_count").
		Where("id = ? AND is_private = ? AND is_draft = ?", id, false, false).Take(&stats).Error
	if err != nil {
		return nil, err
	}
	return &stats, nil
}

// GetPublicPostContentHash 公开文章的正文哈希：外链白名单命中缓存时不必读取整篇正文
func (p *postRepo) GetPublicPostContentHash(id uint) (string, error) {
	var row struct {
		ContentHash string
	}
	err := GetDB().Model(&model.Post{}).Select("content_hash").
		Where("id = ? AND is_private = ? AND is_draft = ?", id, false, false).Take(&row).Error
	if err != nil {
		return "", err
	}
	return row.ContentHash, nil
}

// GetPublicPostContent 公开文章的正文与哈希，供外链预览白名单提取使用；私密、未发布草稿或不存在时返回 gorm.ErrRecordNotFound
func (p *postRepo) GetPublicPostContent(id uint) (string, string, error) {
	var row struct {
		Content     string
		ContentHash string
	}
	err := GetDB().Model(&model.Post{}).Select("content", "content_hash").
		Where("id = ? AND is_private = ? AND is_draft = ?", id, false, false).Take(&row).Error
	if err != nil {
		return "", "", err
	}
	return row.Content, row.ContentHash, nil
}

func (p *postRepo) GetPostByID(id uint) (*model.Post, error) {
	var post model.Post
	if err := GetDB().Preload(clause.Associations).First(&post, id).Error; err != nil {
		return nil, err
	}
	// 与 GetPostBySlugOrID 保持一致：labels 按全局 post 数量排序
	if err := sortLabelsByPostCount(GetDB(), post.Labels); err != nil {
		return nil, err
	}
	return &post, nil
}

// RandomSlotPick 仓储层返回的单个随机槽位结果（带文章实体与槽位类型）
type RandomSlotPick struct {
	Slot string
	Post model.Post
}

// RandomSlotsResult 仓储层返回的随机三槽与滚轮标题素材
type RandomSlotsResult struct {
	Picks      []RandomSlotPick
	ReelIDs    []uint
	ReelTitles []string
	Total      uint64
	RoundReset bool
}

type randomPostIndexRow struct {
	CreatedAt time.Time
	Title     string
	ID        uint
	ViewCount uint64
	LikeCount uint64
	Heat      uint64
}

const (
	randomSlotMaxCount  = 3
	randomReelMaxTitles = 18
)

// GetRandomPublicPostSlots 随机策展最多 3 篇公开已发布文章（!is_private && !is_draft）以及最多 18 条真实公开标题供老虎机滚轮使用。
// 仅对最终选中的至多 3 篇文章读取详情与分类/标签关联，避免全表加载正文大字段。
func (p *postRepo) GetRandomPublicPostSlots(mode, categorySlug string, excludeIDs []uint) (*RandomSlotsResult, error) {
	q := GetDB().Model(&model.Post{}).
		Select("posts.id, posts.title, posts.created_at, posts.view_count, posts.like_count, posts.heat").
		Where("posts.is_private = ? AND posts.is_draft = ?", false, false)

	if categorySlug != "" {
		q = q.Joins("JOIN categories ON categories.id = posts.category_id AND categories.deleted_at IS NULL").
			Where("categories.slug = ?", categorySlug)
	}

	var rows []randomPostIndexRow
	if err := q.Find(&rows).Error; err != nil {
		return nil, err
	}

	res := &RandomSlotsResult{
		Total: uint64(len(rows)),
	}
	if len(rows) == 0 {
		return res, nil
	}

	// 抽取最多 18 条站内真实公开文章标题供老虎机滚轮飞掠
	reelPool := make([]randomPostIndexRow, len(rows))
	copy(reelPool, rows)
	rand.Shuffle(len(reelPool), func(i, j int) {
		reelPool[i], reelPool[j] = reelPool[j], reelPool[i]
	})
	reelCount := min(len(reelPool), randomReelMaxTitles)
	res.ReelIDs = make([]uint, 0, reelCount)
	res.ReelTitles = make([]string, 0, reelCount)
	for i := 0; i < reelCount; i++ {
		res.ReelIDs = append(res.ReelIDs, reelPool[i].ID)
		res.ReelTitles = append(res.ReelTitles, reelPool[i].Title)
	}

	// 过滤掉本次会话已抽过的 ID；若未看池为空则回退全池并标记重置
	excludeSet := make(map[uint]struct{}, len(excludeIDs))
	for _, id := range excludeIDs {
		excludeSet[id] = struct{}{}
	}
	fresh := make([]randomPostIndexRow, 0, len(rows))
	for _, r := range rows {
		if _, excluded := excludeSet[r.ID]; !excluded {
			fresh = append(fresh, r)
		}
	}
	roundReset := false
	if len(fresh) == 0 && len(excludeSet) > 0 {
		fresh = rows
		roundReset = true
	}

	desired := min(len(rows), randomSlotMaxCount)
	pickedIDs := make([]uint, 0, desired)
	pickedSlots := make([]string, 0, desired)
	used := make(map[uint]struct{}, desired)

	pickFromTop := func(pool []randomPostIndexRow, cmp func(a, b randomPostIndexRow) int, ratio float64, minSlice int, slot string) bool {
		cands := make([]randomPostIndexRow, 0, len(pool))
		for _, r := range pool {
			if _, ok := used[r.ID]; !ok {
				cands = append(cands, r)
			}
		}
		if len(cands) == 0 {
			return false
		}
		if cmp != nil {
			slices.SortFunc(cands, cmp)
			limit := max(minSlice, int(float64(len(cands))*ratio+0.999))
			if limit < len(cands) {
				cands = cands[:limit]
			}
		}
		chosen := cands[rand.IntN(len(cands))]
		used[chosen.ID] = struct{}{}
		pickedIDs = append(pickedIDs, chosen.ID)
		pickedSlots = append(pickedSlots, slot)
		return true
	}

	cmpPopular := func(a, b randomPostIndexRow) int {
		if a.Heat != b.Heat {
			if a.Heat > b.Heat {
				return -1
			}
			return 1
		}
		if a.LikeCount != b.LikeCount {
			if a.LikeCount > b.LikeCount {
				return -1
			}
			return 1
		}
		if a.ViewCount != b.ViewCount {
			if a.ViewCount > b.ViewCount {
				return -1
			}
			return 1
		}
		return b.CreatedAt.Compare(a.CreatedAt)
	}
	cmpVintage := func(a, b randomPostIndexRow) int {
		return a.CreatedAt.Compare(b.CreatedAt)
	}

	pickWithFallback := func(cmp func(a, b randomPostIndexRow) int, ratio float64, minSlice int, slot string) {
		if len(pickedIDs) >= desired {
			return
		}
		if pickFromTop(fresh, cmp, ratio, minSlice, slot) {
			return
		}
		if len(excludeSet) > 0 {
			roundReset = true
			pickFromTop(rows, cmp, ratio, minSlice, slot)
		}
	}

	switch mode {
	case "vintage":
		for i := 0; i < desired; i++ {
			pickWithFallback(cmpVintage, 0.5, 6, "vintage")
		}
	case "popular":
		for i := 0; i < desired; i++ {
			pickWithFallback(cmpPopular, 0.5, 6, "popular")
		}
	default:
		// 默认三槽互补策展：读者常翻 + 尘封考古 + 意外邂逅
		pickWithFallback(cmpPopular, 0.35, 6, "popular")
		pickWithFallback(cmpVintage, 0.4, 6, "vintage")
		pickWithFallback(nil, 1, 1, "serendipity")
	}

	if len(pickedIDs) == 0 {
		return res, nil
	}

	var posts []model.Post
	if err := GetDB().
		Omit("draft_content").
		Preload("Category").
		Preload("Labels").
		Where("id IN ? AND is_private = ? AND is_draft = ?", pickedIDs, false, false).
		Find(&posts).Error; err != nil {
		return nil, err
	}

	postMap := make(map[uint]model.Post, len(posts))
	for i := range posts {
		if err := sortLabelsByPostCount(GetDB(), posts[i].Labels); err != nil {
			return nil, err
		}
		postMap[posts[i].ID] = posts[i]
	}

	res.Picks = make([]RandomSlotPick, 0, len(pickedIDs))
	for i, id := range pickedIDs {
		if post, ok := postMap[id]; ok {
			res.Picks = append(res.Picks, RandomSlotPick{
				Slot: pickedSlots[i],
				Post: post,
			})
		}
	}
	res.RoundReset = roundReset
	return res, nil
}

// GetRandomPublicPost 随机返回一篇公开已发布文章（!is_private && !is_draft），并完整预加载作者、分类、标签与协作者关联
func (p *postRepo) GetRandomPublicPost() (*model.Post, error) {
	var ids []uint
	if err := GetDB().Model(&model.Post{}).
		Where("is_private = ? AND is_draft = ?", false, false).
		Order("RANDOM()").
		Limit(1).
		Pluck("id", &ids).Error; err != nil {
		return nil, err
	}
	if len(ids) == 0 {
		return nil, gorm.ErrRecordNotFound
	}
	var post model.Post
	if err := GetDB().Omit("draft_content").Preload(clause.Associations).First(&post, ids[0]).Error; err != nil {
		return nil, err
	}
	if err := sortLabelsByPostCount(GetDB(), post.Labels); err != nil {
		return nil, err
	}
	return &post, nil
}

// parsePositiveNumericID 仅当 s 完全由 ASCII 数字组成且能解析为正整数 ID 时返回 true，
// 避免全数字访问先按 slug 查询一次再按 ID 重查
func parsePositiveNumericID(s string) (uint, bool) {
	if s == "" {
		return 0, false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return 0, false
		}
	}
	id, err := strconv.ParseUint(s, 10, strconv.IntSize)
	if err != nil || id == 0 {
		return 0, false
	}
	return uint(id), true
}

func (p *postRepo) GetPostBySlugOrID(slugOrId string) (*model.Post, error) {
	return p.getPostBySlugOrID(slugOrId, false)
}

// GetPublicPostBySlugOrID 前台读取文章，不加载 draft_content 以减少大字段 I/O
func (p *postRepo) GetPublicPostBySlugOrID(slugOrId string) (*model.Post, error) {
	return p.getPostBySlugOrID(slugOrId, true)
}

func (p *postRepo) getPostBySlugOrID(slugOrId string, omitDraft bool) (*model.Post, error) {
	var post model.Post
	query := func() *gorm.DB {
		q := GetDB().Preload(clause.Associations)
		if omitDraft {
			q = q.Omit("draft_content")
		}
		return q
	}

	var err error
	if id, ok := parsePositiveNumericID(slugOrId); ok {
		// 纯数字优先按主键查询，未命中再回退到数字 slug
		err = query().First(&post, id).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			err = query().Where("slug = ?", slugOrId).First(&post).Error
		}
	} else {
		err = query().Where("slug = ?", slugOrId).First(&post).Error
	}
	if err != nil {
		return nil, err
	}

	// 如果有 labels，按全局 post 数量排序
	if len(post.Labels) > 0 {
		if err := sortLabelsByPostCount(GetDB(), post.Labels); err != nil {
			// 不致命，记录或返回错误视业务而定；这里选择返回错误以便上层感知
			return nil, err
		}
	}

	// 浏览量由访问上报去重后累加（见 IncreaseViewCount），读取文章不再写库
	return &post, nil
}

// SavePost 更新已有文章的元信息：只写入 columns 中的列（数据库列名），replaceLabels 为 true 时按 post.Labels 重写标签
// 不整行保存：post 是请求开始时读到的快照，整行写回会用旧值覆盖期间其他请求写入的正文、草稿、版本号与计数
func (p *postRepo) SavePost(post *model.Post, columns []string, replaceLabels bool) error {
	if post.ID == 0 {
		return errs.NewBadRequest("id_cannot_be_empty_or_zero")
	}
	err := GetDB().Transaction(func(tx *gorm.DB) error {
		return updatePostTx(tx, post, columns, replaceLabels)
	})
	invalidateAfterPostSave(err, columns, replaceLabels)
	return err
}

// SavePostWithDraftVersion 保存文章并把草稿版本号从 expected 加一（写入正文时使用），columns 与 replaceLabels 同 SavePost
// 版本号已不是 expected（读取之后有其他写入）时不保存，返回 ErrDraftVersionConflict；比较与加一在同一条语句中完成，多副本下同样可靠
func (p *postRepo) SavePostWithDraftVersion(post *model.Post, expected uint64, columns []string, replaceLabels bool) error {
	if post.ID == 0 {
		return errs.NewBadRequest("id_cannot_be_empty_or_zero")
	}
	err := GetDB().Transaction(func(tx *gorm.DB) error {
		if err := bumpDraftVersion(tx, &model.Post{}, post.ID, expected); err != nil {
			return err
		}
		post.DraftVersion = expected + 1
		return updatePostTx(tx, post, columns, replaceLabels)
	})
	invalidateAfterPostSave(err, columns, replaceLabels)
	return err
}

// draftOnlyContentColumns 只有后台编辑器和管理列表看得到的草稿状态列：前台的文章、页面接口与缓存都不含它们
var draftOnlyContentColumns = []string{"draft_content", "has_draft"}

// touchesPublicColumns 本次保存是否写入了前台可见的数据：改了标签，或写入了草稿之外的任何列。
// 按「草稿列白名单」反向判断：以后新增的列默认当作公开字段，宁可多失效一次也不让前台停在旧数据上
func touchesPublicColumns(columns []string, replaceLabels bool) bool {
	if replaceLabels {
		return true
	}
	for _, column := range columns {
		if !slices.Contains(draftOnlyContentColumns, column) {
			return true
		}
	}
	return false
}

// invalidateAfterPostSave 保存成功且写入了公开字段时才让文章缓存失效：编辑器自动保存草稿很频繁，
// 每次都清空全站文章缓存（含跨实例广播与前端缓存标签）会让写作期间首页、归档一直重新渲染；
// 保存失败（含草稿版本冲突）时库里没有变化，也不失效
func invalidateAfterPostSave(err error, columns []string, replaceLabels bool) {
	if err == nil && touchesPublicColumns(columns, replaceLabels) {
		InvalidatePostCache()
	}
}

// savedColumns 按列更新时要写入与排除的列：写入了前台可见的数据才刷新更新时间，只保存草稿时不改（前台显示的「更新于」是公开内容的修改时间）
// GORM 按列更新时即使没选 updated_at 也会自动写入，因此只存草稿时要显式排除；关联字段一律不随更新写入。
// 排除列要一次传给 Omit：多次调用 Omit 后一次会覆盖前一次
func savedColumns(columns []string, replaceLabels bool) (selected, omitted []string) {
	if touchesPublicColumns(columns, replaceLabels) {
		return append([]string{"updated_at"}, columns...), []string{clause.Associations}
	}
	return columns, []string{clause.Associations, "updated_at"}
}

// updatePostTx 按列更新文章；写入正文时一并写入正文哈希（由 BeforeSave 计算），只改标签时也刷新更新时间
func updatePostTx(tx *gorm.DB, post *model.Post, columns []string, replaceLabels bool) error {
	if len(columns) > 0 {
		selected, omitted := savedColumns(columns, replaceLabels)
		if slices.Contains(columns, "content") {
			selected = append(selected, "content_hash", "excerpt")
		}
		if slices.Contains(columns, "content") || slices.Contains(columns, "draft_content") {
			selected = append(selected, "has_draft")
		}
		if (slices.Contains(columns, "content") || slices.Contains(columns, "title")) && !post.LanguageManual && post.Language == "" {
			selected = append(selected, "language")
		}
		// 关联字段不随更新写入，否则已加载的 Category 会把清空的 category_id 写回去
		if err := tx.Model(post).Omit(omitted...).Select(selected).Updates(post).Error; err != nil {
			return err
		}
	} else if replaceLabels {
		// 只改标签：刷新更新时间
		if err := tx.Model(post).Omit(clause.Associations).Select("updated_at").Updates(post).Error; err != nil {
			return err
		}
	}
	if !replaceLabels {
		return nil
	}
	// 关联只会追加不会删除已移除的标签，需要显式 Replace
	return tx.Model(post).Association("Labels").Replace(post.Labels)
}

// ListPosts 列出文章；includePrivate 为 true 时包含私密文章，仅供后台管理（全站或限定 req.UserID 为本人），前台一律传 false
func (p *postRepo) ListPosts(includePrivate bool, query []string, req *dto.ListPostReq) ([]model.Post, int64, error) {
	return p.ListPostsContext(context.Background(), includePrivate, query, req)
}

// ListPostsContext 带上下文与慢查询超时保护的文章列表查询
func (p *postRepo) ListPostsContext(ctx context.Context, includePrivate bool, query []string, req *dto.ListPostReq) ([]model.Post, int64, error) {
	if !slices.Contains(constant.OrderByEnumPost, req.OrderBy) {
		return nil, 0, errs.NewBadRequest("invalid_request_parameters")
	}

	dbSession, cancel := WithTimeout(ctx, DefaultHeavyQueryTimeout)
	defer cancel()

	// 列表只需要作者、分类和标签，不加载协作者
	q := dbSession.Model(&model.Post{}).Preload("User").Preload("Category").Preload("Labels")
	if req.UserID > 0 {
		q = q.Where("posts.user_id = ?", req.UserID)
	}

	q = visiblePosts(q, includePrivate)
	// 首页默认列表：置顶文章另外返回，这里排除，置顶不占分页名额也不重复出现
	if req.HomeListing() {
		q = q.Where("NOT ("+activePinnedCondition+")", time.Now())
	}

	if req.Label != "" {
		var labelModel model.Label
		if err := dbSession.Where("name = ? OR slug = ?", req.Label, req.Label).First(&labelModel).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				// 标签不存在，直接返回空结果
				return []model.Post{}, 0, nil
			}
			return nil, 0, err
		}
		q = q.Joins("JOIN post_labels ON post_labels.post_id = posts.id").
			Where("post_labels.label_id = ?", labelModel.ID)
	}

	if req.Category != "" {
		var categoryModel model.Category
		if err := dbSession.Where("name = ? OR slug = ?", req.Category, req.Category).First(&categoryModel).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return []model.Post{}, 0, nil
			}
			return nil, 0, err
		}
		q = q.Where("category_id = ?", categoryModel.ID)
	}

	if len(query) > 0 {
		for _, q_item := range query {
			if q_item != "" {
				q = q.Where("title LIKE ? OR content LIKE ?",
					"%"+q_item+"%", "%"+q_item+"%")
			}
		}
	}

	var total int64
	if err := q.Count(&total).Error; err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, 0, err
	}

	// 列表不读取草稿和正文，摘要用保存时生成的纯文本摘要列（见 model.Post.Excerpt）
	columns := slices.Clone(postListColumns)
	if !req.NoContent {
		columns = append(columns, "posts.excerpt")
	}
	items, err := paginate[model.Post](q.Select(columns), req.Page, req.Size, "posts."+req.OrderBy, req.Desc)
	if err != nil {
		return nil, 0, err
	}
	return items, total, nil
}

// postListColumns 文章列表需要的字段：不读正文与草稿（摘要另读 posts.excerpt）
var postListColumns = []string{"posts.id", "posts.created_at", "posts.updated_at", "posts.deleted_at", "posts.user_id",
	"posts.category_id", "posts.cover", "posts.description", "posts.is_private", "posts.is_draft", "posts.has_draft", "posts.slug", "posts.title",
	"posts.type", "posts.pinned_at", "posts.pinned_until", "posts.like_count", "posts.comment_count", "posts.view_count", "posts.heat",
	"posts.content_hash", "posts.ai_summary", "posts.ai_summary_source_hash", "posts.ai_summary_at",
	"posts.language", "posts.language_manual"}

// postCardColumns 文章引用卡片需要的字段：不读正文、草稿与背景
var postCardColumns = []string{
	"posts.id", "posts.created_at", "posts.updated_at", "posts.user_id", "posts.category_id",
	"posts.cover", "posts.description", "posts.slug", "posts.title", "posts.type",
	"posts.like_count", "posts.view_count",
}

// ListPostCardsByIDs 按 id 批量读取文章引用卡片需要的数据（含作者与分类）
// 卡片出现在前台正文里，只返回公开文章，不看当前用户是谁；私密与已删除的文章不在结果里
func (p *postRepo) ListPostCardsByIDs(ids []uint) ([]model.Post, error) {
	if len(ids) == 0 {
		return []model.Post{}, nil
	}
	var posts []model.Post
	q := GetDB().Model(&model.Post{}).Select(postCardColumns).
		Preload("User").Preload("Category").
		Where("posts.id IN ?", ids)
	if err := visiblePosts(q, false).Find(&posts).Error; err != nil {
		return nil, err
	}
	return posts, nil
}

// ListPublicContentsWithComponents 公开文章（不含私密与草稿）中带内容组件的正文，用于找出文章引用的网易云歌曲（见 service/music_whitelist.go）
func (p *postRepo) ListPublicContentsWithComponents() ([]string, error) {
	var contents []string
	err := GetDB().Model(&model.Post{}).Where("is_private = ? AND is_draft = ? AND content LIKE ?", false, false, "%data-component%").Pluck("content", &contents).Error
	return contents, err
}

// ListCategories 全部文章分类，新的在前
func (p *postRepo) ListCategories() ([]model.Category, error) {
	var categories []model.Category
	err := GetDB().Order("id DESC").Find(&categories).Error
	return categories, err
}

// activePinnedCondition 此刻置顶在首页：已置顶且没有到期（参数为当前时间）
const activePinnedCondition = "posts.pinned_at IS NOT NULL AND (posts.pinned_until IS NULL OR posts.pinned_until > ?)"

// visiblePosts 私密与尚未首次发布的草稿文章只在后台出现：前台查询（includePrivate 为 false）只留公开文章，不论当前用户是谁，
// 前台数据因此对所有人一致；后台管理视图不过滤
func visiblePosts(q *gorm.DB, includePrivate bool) *gorm.DB {
	if includePrivate {
		return q
	}
	return q.Where("posts.is_private = ? AND posts.is_draft = ?", false, false)
}

// ListPinnedPosts 此刻置顶在首页的文章，后置顶的在前；includePrivate 为 false（前台）时只含公开文章；只读取列表需要的字段（不含正文）
func (p *postRepo) ListPinnedPosts(includePrivate bool, now time.Time, limit int) ([]model.Post, error) {
	var posts []model.Post
	q := GetDB().Model(&model.Post{}).Preload("User").Preload("Category").Preload("Labels").
		Select(append(slices.Clone(postListColumns), "posts.excerpt")).
		Where(activePinnedCondition, now)
	err := visiblePosts(q, includePrivate).
		Order("posts.pinned_at DESC").Order("posts.id DESC").
		Limit(limit).
		Find(&posts).Error
	return posts, err
}

// CountPinnedPosts 此刻置顶在首页的文章数（含私密文章），不计 excludeID
func (p *postRepo) CountPinnedPosts(now time.Time, excludeID uint) (int64, error) {
	var count int64
	err := GetDB().Model(&model.Post{}).Where(activePinnedCondition, now).Where("id <> ?", excludeID).Count(&count).Error
	return count, err
}

// SetPostPin 写入文章的置顶时间与到期时间（都为 nil 表示取消置顶）
func (p *postRepo) SetPostPin(id uint, pinnedAt, pinnedUntil *time.Time) error {
	defer InvalidatePostCache()
	return GetDB().Model(&model.Post{}).Where("id = ?", id).
		UpdateColumns(map[string]any{"pinned_at": pinnedAt, "pinned_until": pinnedUntil}).Error
}

// GetPostViewCounts 批量读取多篇文章当前落库的阅读量基线
func (p *postRepo) GetPostViewCounts(ids []uint) (map[uint]uint64, error) {
	out := make(map[uint]uint64, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	clean := make([]uint, 0, len(ids))
	seen := make(map[uint]struct{}, len(ids))
	for _, id := range ids {
		if id == 0 {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		clean = append(clean, id)
	}
	if len(clean) == 0 {
		return out, nil
	}
	type row struct {
		ID        uint
		ViewCount uint64
	}
	const batchSize = 500
	for start := 0; start < len(clean); start += batchSize {
		chunk := clean[start:min(start+batchSize, len(clean))]
		var rows []row
		if err := GetDB().Model(&model.Post{}).Select("id, view_count").Where("id IN ?", chunk).Scan(&rows).Error; err != nil {
			return nil, err
		}
		for _, r := range rows {
			out[r.ID] = r.ViewCount
		}
	}
	return out, nil
}
