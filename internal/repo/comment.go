package repo

import (
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/pkg/constant"
	"github.com/snowykami/neo-blog/pkg/errs"
	"gorm.io/gorm"
)

const rejectedCommentSubtreeCTE = `WITH RECURSIVE rejected_tree(id) AS (
	SELECT id FROM comments WHERE deleted_at IS NULL AND COALESCE(moderation_status, '') = ?
	UNION
	SELECT c.id FROM comments c INNER JOIN rejected_tree rt ON c.reply_id = rt.id WHERE c.deleted_at IS NULL
) SELECT id FROM rejected_tree`

const hiddenPendingCommentSubtreeCTE = `WITH RECURSIVE hidden_tree(id) AS (
	SELECT id FROM comments WHERE deleted_at IS NULL AND COALESCE(moderation_status, '') IN (?, ?)
	UNION
	SELECT c.id FROM comments c INNER JOIN hidden_tree ht ON c.reply_id = ht.id WHERE c.deleted_at IS NULL
) SELECT id FROM hidden_tree`

var shouldHidePendingComments func() bool

// SetHidePendingCommentsProvider 注入「审核后展示」开关读取函数（避免 repo 反向依赖 config/tools）
func SetHidePendingCommentsProvider(fn func() bool) {
	shouldHidePendingComments = fn
}

func isHidePendingCommentsEnabled() bool {
	return shouldHidePendingComments != nil && shouldHidePendingComments()
}

func isHiddenModerationStatus(status string) bool {
	if status == constant.CommentModerationRejected {
		return true
	}
	return isHidePendingCommentsEnabled() && status == constant.CommentModerationPending
}

// NonRejectedComments 使用递归 CTE（兼容 SQLite 与 PostgreSQL）排除已判定违规屏蔽的评论及其任意深度的整棵后代回复子树；
// 当开启「审核后展示」策略时，同步排除尚未审核通过的 pending 评论及其后代子树，
// 保证前台评论区、个人主页、评论计数、点赞列表、热度与全站检索不露出未过审或违规内容
func NonRejectedComments(query *gorm.DB, columnPrefix ...string) *gorm.DB {
	p := ""
	if len(columnPrefix) > 0 && columnPrefix[0] != "" {
		p = columnPrefix[0] + "."
	}
	if isHidePendingCommentsEnabled() {
		return query.
			Where("COALESCE("+p+"moderation_status, '') NOT IN (?, ?)", constant.CommentModerationRejected, constant.CommentModerationPending).
			Where(p+"id NOT IN ("+hiddenPendingCommentSubtreeCTE+")", constant.CommentModerationRejected, constant.CommentModerationPending)
	}
	return query.
		Where("COALESCE("+p+"moderation_status, '') <> ?", constant.CommentModerationRejected).
		Where(p+"id NOT IN ("+rejectedCommentSubtreeCTE+")", constant.CommentModerationRejected)
}

type CommentRepo struct {
}

var Comment = &CommentRepo{}

// 检查设置父评论是否会造成循环引用
// 它通过向上遍历潜在父评论的所有祖先来实现
func (cr *CommentRepo) isCircularReference(tx *gorm.DB, commentID, parentID uint) (bool, error) {
	// 如果没有父评论，则不可能有循环
	if parentID == 0 {
		return false, nil
	}

	currentID := parentID
	for currentID != 0 {
		// 如果在向上追溯的过程中找到了自己的ID，说明存在循环
		if currentID == commentID {
			return true, nil
		}

		var parent model.Comment
		if err := tx.Where("id = ?", currentID).First(&parent).Error; err != nil {
			// 如果祖先链中的某个评论不存在，说明链已经断开，不可能形成循环
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return false, nil
			}
			return false, err
		}
		// 继续向上追溯
		currentID = parent.ReplyID
	}

	// 已经追溯到树的根节点，没有发现循环
	return false, nil
}

// 递归删除子评论的辅助函数，返回被删除的评论 ID
func (cr *CommentRepo) deleteChildren(tx *gorm.DB, parentID uint) ([]uint, error) {
	var children []*model.Comment
	// 1. 找到所有直接子评论
	if err := tx.Where("reply_id = ?", parentID).Find(&children).Error; err != nil {
		return nil, err
	}

	// 2. 对每一个子评论，递归删除它的子评论
	deletedIDs := make([]uint, 0, len(children))
	for _, child := range children {
		ids, err := cr.deleteChildren(tx, child.ID)
		if err != nil {
			return nil, err
		}
		deletedIDs = append(deletedIDs, ids...)
		deletedIDs = append(deletedIDs, child.ID)
	}

	// 3. 删除当前层级的子评论
	if err := tx.Where("reply_id = ?", parentID).Delete(&model.Comment{}).Error; err != nil {
		return nil, err
	}

	return deletedIDs, nil
}

// deleteCommentLikes 清理被删除评论上的点赞、AI 译文，以及访客记录中与这些评论相关的互动（点赞、发表、被回复）
func deleteCommentLikes(tx *gorm.DB, commentIDs []uint) error {
	if len(commentIDs) == 0 {
		return nil
	}
	if err := tx.Unscoped().Where("target_type = ? AND target_id IN ?", constant.TargetTypeComment, commentIDs).Delete(&model.Like{}).Error; err != nil {
		return err
	}
	if err := deleteCommentTranslations(tx, commentIDs); err != nil {
		return err
	}
	return tx.Where("action <> ? AND ((target_type = ? AND target_id IN ?) OR comment_id IN ?)",
		constant.VisitActionVisit, constant.TargetTypeComment, commentIDs, commentIDs).Delete(&model.VisitLog{}).Error
}

// deleteTargetComments 删除文章或页面时一并删除其下全部评论、评论点赞，以及发生在它上面的通知（含文章点赞通知）；
// 返回被删通知的收件人，调用方在事务提交后推送
func deleteTargetComments(tx *gorm.DB, targetType string, targetID uint) ([]uint, error) {
	var ids []uint
	if err := tx.Model(&model.Comment{}).Where("target_type = ? AND target_id = ?", targetType, targetID).Pluck("id", &ids).Error; err != nil {
		return nil, err
	}
	if err := deleteCommentLikes(tx, ids); err != nil {
		return nil, err
	}
	notified, err := Notification.DeleteBySubject(tx, targetType, targetID, ids)
	if err != nil {
		return nil, err
	}
	if err := tx.Where("target_type = ? AND target_id = ?", targetType, targetID).Delete(&model.Comment{}).Error; err != nil {
		return nil, err
	}
	return notified, nil
}

// syncTargetCommentCount 重新统计目标的可见（非违规屏蔽）评论数；页面没有评论计数字段，无需维护
func syncTargetCommentCount(tx *gorm.DB, targetType string, targetID uint) error {
	if targetType != constant.TargetTypePost {
		return nil
	}
	var count int64
	if err := NonRejectedComments(tx.Session(&gorm.Session{NewDB: true}).Model(&model.Comment{})).
		Where("target_id = ? AND target_type = ?", targetID, targetType).
		Count(&count).Error; err != nil {
		return err
	}
	// 文章热度由定时任务重算
	return tx.Session(&gorm.Session{NewDB: true}).Model(&model.Post{}).Where("id = ?", targetID).
		UpdateColumn("comment_count", count).Error
}

// syncParentReplyCount 重新统计父评论下非违规屏蔽的直接回复数
func syncParentReplyCount(tx *gorm.DB, parentID uint) error {
	if parentID == 0 {
		return nil
	}
	var count int64
	if err := NonRejectedComments(tx.Session(&gorm.Session{NewDB: true}).Model(&model.Comment{})).
		Where("reply_id = ?", parentID).
		Count(&count).Error; err != nil {
		return err
	}
	return tx.Session(&gorm.Session{NewDB: true}).Model(&model.Comment{}).
		Where("id = ?", parentID).
		UpdateColumn("comment_count", count).Error
}

// CreateComment 创建评论，maxDepth 为允许的最大回复层级。
// tx 非空时在调用方的事务里执行（评论与互动通知要写在同一个事务里），为空时自己开事务
func (cr *CommentRepo) CreateComment(comment *model.Comment, maxDepth int, tx *gorm.DB) (uint, error) {
	var commentID uint
	create := func(tx *gorm.DB) error {
		depth := 0
		if comment.ReplyID != 0 {
			isCircular, err := cr.isCircularReference(tx, comment.ID, comment.ReplyID)
			if err != nil {
				return err
			}
			if isCircular {
				return errs.NewBadRequest("invalid_request_parameters")
			}
			var parentComment model.Comment
			if err := tx.Where("id = ?", comment.ReplyID).First(&parentComment).Error; err != nil {
				return err
			}
			// 回复必须和父评论属于同一个目标
			if parentComment.TargetID != comment.TargetID || parentComment.TargetType != comment.TargetType {
				return errs.NewBadRequest("invalid_request_parameters")
			}
			// 继承 root_id：如果 parentComment.RootID 非空则继承，否则 parent 自己为 root
			if parentComment.RootID != 0 {
				comment.RootID = parentComment.RootID
			} else {
				comment.RootID = parentComment.ID
			}
			// 若父评论是私密，强制把子评论设为私密（私密树内全部为私密）
			if parentComment.IsPrivate {
				comment.IsPrivate = true
			}
			depth = parentComment.Depth + 1
		} else {
			// 根评论：暂时把 RootID 设为 0，创建后再更新为自身 ID（回写）
			comment.RootID = 0
		}
		if depth > maxDepth {
			return errs.NewBadRequest("exceeded_maximum_reply_depth")
		}
		comment.Depth = depth
		if err := tx.Create(comment).Error; err != nil {
			return err
		}
		// 如果是根评论，回写 root_id 为自身 ID
		if comment.RootID == 0 {
			if err := tx.Model(comment).UpdateColumn("root_id", comment.ID).Error; err != nil {
				return err
			}
			comment.RootID = comment.ID
		}
		commentID = comment.ID // 记录主键
		if comment.ReplyID != 0 {
			if err := syncParentReplyCount(tx, comment.ReplyID); err != nil {
				return err
			}
		}
		// 更新目标的评论数量
		return syncTargetCommentCount(tx, comment.TargetType, comment.TargetID)
	}
	if tx != nil {
		return commentID, create(tx)
	}
	err := GetDB().Transaction(create)
	return commentID, err
}

// UpdateComment 更新评论，维护「私密父评论下不能有公开子评论」的不变量：
//   - 若父评论或根评论为私密，强制保持当前评论为私密
//   - 若当前评论变为私密，将其子树中原本公开的后代一并改为私密，并返回这些被级联改为私密的后代评论 ID
func (cr *CommentRepo) UpdateComment(comment *model.Comment) ([]uint, error) {
	if comment.ID == 0 {
		return nil, errs.NewBadRequest("id_cannot_be_empty_or_zero")
	}

	var cascadedIDs []uint
	err := GetDB().Transaction(func(tx *gorm.DB) error {
		if comment.ReplyID != 0 && !comment.IsPrivate {
			var parent model.Comment
			if err := tx.Select("id, is_private").Where("id = ?", comment.ReplyID).First(&parent).Error; err == nil && parent.IsPrivate {
				comment.IsPrivate = true
			}
		}
		if comment.RootID != 0 && comment.RootID != comment.ID && !comment.IsPrivate {
			var root model.Comment
			if err := tx.Select("id, is_private").Where("id = ?", comment.RootID).First(&root).Error; err == nil && root.IsPrivate {
				comment.IsPrivate = true
			}
		}
		if err := tx.Select(
			"IsPrivate", "ShowClientInfo", "Content", "Language", "AttachmentIDs", "MentionUserIDs",
			"ModerationStatus", "ModerationCategory", "ModerationReason", "ModerationSource", "ModeratedAt",
		).Updates(comment).Error; err != nil {
			return err
		}
		if comment.IsPrivate {
			ids, err := cascadePrivateDescendants(tx, comment.ID)
			if err != nil {
				return err
			}
			cascadedIDs = ids
		}
		if err := syncTargetCommentCount(tx, comment.TargetType, comment.TargetID); err != nil {
			return err
		}
		if err := syncParentReplyCount(tx, comment.ReplyID); err != nil {
			return err
		}
		// 内容变化后旧译文全部作废
		return deleteStaleCommentTranslations(tx, comment.ID, model.CommentContentMD5(comment.Content))
	})
	return cascadedIDs, err
}

func cascadePrivateDescendants(tx *gorm.DB, parentID uint) ([]uint, error) {
	frontier := []uint{parentID}
	var publicDescendantIDs []uint
	for len(frontier) > 0 {
		var children []struct {
			ID        uint
			IsPrivate bool
		}
		if err := tx.Model(&model.Comment{}).Select("id, is_private").Where("reply_id IN ?", frontier).Scan(&children).Error; err != nil {
			return nil, err
		}
		frontier = frontier[:0]
		for _, ch := range children {
			frontier = append(frontier, ch.ID)
			if !ch.IsPrivate {
				publicDescendantIDs = append(publicDescendantIDs, ch.ID)
			}
		}
	}
	if len(publicDescendantIDs) > 0 {
		if err := tx.Model(&model.Comment{}).Where("id IN ?", publicDescendantIDs).UpdateColumn("is_private", true).Error; err != nil {
			return nil, err
		}
	}
	return publicDescendantIDs, nil
}

// SetLanguage 记录 AI 识别出的评论语言；评论内容已不是 content（翻译期间被修改）时不更新。
// 用 UpdateColumn 不改 updated_at，评论不会因此显示为「已编辑」
func (cr *CommentRepo) SetLanguage(commentID uint, content, language string) error {
	return GetDB().Model(&model.Comment{}).Where("id = ? AND content = ?", commentID, content).UpdateColumn("language", language).Error
}

// DeleteComment 删除评论及其整棵子树；返回被删通知的收件人，调用方在事务提交后推送
func (cr *CommentRepo) DeleteComment(commentID uint) ([]uint, error) {
	if commentID == 0 {
		return nil, errs.NewBadRequest("id_cannot_be_empty_or_zero")
	}

	var notified []uint
	err := GetDB().Transaction(func(tx *gorm.DB) error {
		var comment model.Comment

		// 1. 查找主评论
		if err := tx.Where("id = ?", commentID).First(&comment).Error; err != nil {
			return err
		}

		// 2. 删除子评论
		deletedIDs, err := cr.deleteChildren(tx, comment.ID)
		if err != nil {
			return err
		}

		// 3. 删除主评论及整棵子树上的点赞
		if err := tx.Delete(&comment).Error; err != nil {
			return err
		}
		if err := deleteCommentLikes(tx, append(deletedIDs, comment.ID)); err != nil {
			return err
		}

		// 4. 重新统计父评论下非违规屏蔽的直接回复数（避免已屏蔽回复被删除时重复扣减）
		if comment.ReplyID != 0 {
			if err := syncParentReplyCount(tx, comment.ReplyID); err != nil {
				return err
			}
		}

		// 5. 引用这些评论的通知一并删掉，免得点进去是空锚点
		if notified, err = Notification.DeleteByCommentIDs(tx, append(deletedIDs, comment.ID)); err != nil {
			return err
		}

		// 6. 重新计算更新目标的评论数量
		return syncTargetCommentCount(tx, comment.TargetType, comment.TargetID)
	})
	if err != nil {
		return nil, err
	}
	return notified, nil
}

// HasUserCommentedInTree 用户是否参与过某棵评论树（参与者可以看到树内的私密评论；违规屏蔽评论不计入）
func (cr *CommentRepo) HasUserCommentedInTree(rootID, userID uint) (bool, error) {
	if userID == 0 {
		return false, nil
	}
	var count int64
	err := NonRejectedComments(GetDB().Model(&model.Comment{})).Where("root_id = ? AND user_id = ?", rootID, userID).Count(&count).Error
	return count > 0, err
}

func (cr *CommentRepo) GetComment(commentID uint) (*model.Comment, error) {
	var comment model.Comment
	if err := GetDB().Where("id = ?", commentID).Preload("User").First(&comment).Error; err != nil {
		return nil, err
	}
	return &comment, nil
}

// IsCommentOrAncestorRejected 判断当前评论自身或其任意层级祖先是否因审核状态需要隐藏（违规屏蔽，或开启「审核后展示」时的待审状态）
func (cr *CommentRepo) IsCommentOrAncestorRejected(comment *model.Comment) (bool, error) {
	if comment == nil {
		return false, nil
	}
	if isHiddenModerationStatus(comment.ModerationStatus) {
		return true, nil
	}
	curID := comment.ReplyID
	visited := map[uint]bool{comment.ID: true}
	for hops := 0; curID != 0 && hops < 32; hops++ {
		if visited[curID] {
			break
		}
		visited[curID] = true
		var row struct {
			ID               uint
			ReplyID          uint
			ModerationStatus string
		}
		err := GetDB().Model(&model.Comment{}).
			Select("id, reply_id, moderation_status").
			Where("id = ?", curID).
			Take(&row).Error
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return true, nil
			}
			return false, err
		}
		if isHiddenModerationStatus(row.ModerationStatus) {
			return true, nil
		}
		curID = row.ReplyID
	}
	return false, nil
}

func collectCommentSubtreeIDs(tx *gorm.DB, rootCommentID uint) ([]uint, error) {
	all := []uint{rootCommentID}
	frontier := []uint{rootCommentID}
	for len(frontier) > 0 {
		var childIDs []uint
		if err := tx.Session(&gorm.Session{NewDB: true}).Model(&model.Comment{}).
			Where("reply_id IN ?", frontier).
			Pluck("id", &childIDs).Error; err != nil {
			return nil, err
		}
		if len(childIDs) == 0 {
			break
		}
		all = append(all, childIDs...)
		frontier = childIDs
	}
	return all, nil
}

// ReplyLink 评论回复的上一级评论，以及作者是否 AI 用户（作者已删除时按非 AI）：沿回复链计算 AI 互动深度用，只读两列
func (cr *CommentRepo) ReplyLink(commentID uint) (replyID uint, authorIsAI bool, err error) {
	var row struct {
		ReplyID uint
		IsAI    bool
	}
	err = GetDB().Model(&model.Comment{}).Select("comments.reply_id, users.is_ai").
		Joins("LEFT JOIN users ON users.id = comments.user_id AND users.deleted_at IS NULL").
		Where("comments.id = ?", commentID).Take(&row).Error
	return row.ReplyID, row.IsAI, err
}

// ListComments 列出评论；viewAll 为 true 时（管理员或目标作者）可见全部私密评论
func (cr *CommentRepo) ListComments(currentUserID, targetID, commentID, rootID uint, targetType string, viewAll bool, page, size uint64, orderBy string, desc bool, depth *int) ([]model.Comment, error) {
	if !slices.Contains(constant.OrderByEnumComment, orderBy) {
		return nil, errs.NewBadRequest("invalid_request_parameters")
	}

	query := GetDB().Model(&model.Comment{}).Preload("User")

	if commentID > 0 {
		query = query.Where("reply_id = ?", commentID)
	}
	// 主评论下整个回复线程（不含主评论本身）
	if rootID > 0 {
		query = query.Where("root_id = ? AND depth > 0", rootID)
	}
	query = visibleComments(query, currentUserID, viewAll)

	if depth != nil && *depth >= 0 {
		query = query.Where("target_id = ? AND target_type = ? AND depth = ?", targetID, targetType, *depth)
	} else {
		query = query.Where("target_id = ? AND target_type = ?", targetID, targetType)
	}

	items, _, err := PaginateQuery[model.Comment](query, page, size, orderBy, desc)
	if err != nil {
		return nil, err
	}
	return items, nil
}

// ListCommentsAdmin 列出所有评论（含违规已屏蔽评论），包含用户信息，仅供后台管理员使用
func (cr *CommentRepo) ListCommentsAdmin(page, size uint64, orderBy string, desc bool, queryText, moderationFilter string) ([]model.Comment, int64, error) {
	query := GetDB().Model(&model.Comment{}).Preload("User")
	switch strings.TrimSpace(moderationFilter) {
	case constant.CommentModerationRejected:
		query = query.Where("COALESCE(comments.moderation_status, '') = ?", constant.CommentModerationRejected)
	case constant.CommentModerationPending:
		query = query.Where("COALESCE(comments.moderation_status, '') = ?", constant.CommentModerationPending)
	case constant.CommentModerationApproved:
		query = query.Where("COALESCE(comments.moderation_status, '') = ?", constant.CommentModerationApproved)
	case "visible":
		query = query.Where("COALESCE(comments.moderation_status, '') <> ?", constant.CommentModerationRejected)
	}
	if queryText != "" {
		like := "%" + likeEscaper.Replace(strings.ToLower(queryText)) + "%"
		query = query.Joins("LEFT JOIN users ON users.id = comments.user_id AND users.deleted_at IS NULL").
			Where(
				"(LOWER(comments.content) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(comments.moderation_reason, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(users.username, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(users.nickname, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(users.email, '')) LIKE ? ESCAPE '\\')",
				like, like, like, like, like,
			)
	}
	// 搜索时会 JOIN users，排序字段需带上表名避免列名歧义
	orderBy = "comments." + AllowedOrderBy(orderBy, constant.OrderByEnumComment, constant.OrderByCreatedAt)
	items, total, err := PaginateQuery[model.Comment](query, page, size, orderBy, desc)
	return items, total, err
}

// ModerationVerdictUpdate 审查结论写库参数
type ModerationVerdictUpdate struct {
	ModeratedAt         time.Time
	ExpectedContent     *string
	ExpectedAttachments *model.FileIDs
	Status              string
	Category            string
	Reason              string
	Source              string
	CommentID           uint
	RequirePending      bool
}

// ApplyModerationVerdict 原子写入单条评论的审查结论（不改动 updated_at），同步文章与父评论的可见计数，并在标为违规时撤回站内通知与待执行 AI 任务
func (cr *CommentRepo) ApplyModerationVerdict(in ModerationVerdictUpdate) (*model.Comment, bool, []uint, error) {
	var updated *model.Comment
	var applied bool
	var notified []uint
	err := GetDB().Transaction(func(tx *gorm.DB) error {
		var comment model.Comment
		if err := tx.Where("id = ?", in.CommentID).First(&comment).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return nil
			}
			return err
		}
		if in.RequirePending && comment.ModerationStatus != constant.CommentModerationPending {
			return nil
		}
		if in.ExpectedContent != nil && comment.Content != *in.ExpectedContent {
			return nil
		}
		if in.ExpectedAttachments != nil && !slices.Equal([]uint(comment.AttachmentIDs), []uint(*in.ExpectedAttachments)) {
			return nil
		}
		t := in.ModeratedAt
		cols := map[string]any{
			"moderation_status":   in.Status,
			"moderation_category": in.Category,
			"moderation_reason":   in.Reason,
			"moderation_source":   in.Source,
			"moderated_at":        &t,
		}
		if err := tx.Model(&model.Comment{}).Where("id = ?", comment.ID).UpdateColumns(cols).Error; err != nil {
			return err
		}
		comment.ModerationStatus = in.Status
		comment.ModerationCategory = in.Category
		comment.ModerationReason = in.Reason
		comment.ModerationSource = in.Source
		comment.ModeratedAt = &t

		if err := syncTargetCommentCount(tx, comment.TargetType, comment.TargetID); err != nil {
			return err
		}
		if err := syncParentReplyCount(tx, comment.ReplyID); err != nil {
			return err
		}
		if in.Status == constant.CommentModerationRejected {
			subtreeIDs, subErr := collectCommentSubtreeIDs(tx, comment.ID)
			if subErr != nil {
				return subErr
			}
			var revokeErr error
			notified, revokeErr = Notification.DeleteByCommentIDs(tx, subtreeIDs)
			if revokeErr != nil {
				return revokeErr
			}
			// 同步清理或扣减线程活动折叠通知（comment.thread_replied，其 comment_id 指向 root_id）
			if comment.ReplyID != 0 && comment.RootID != 0 {
				var aggRows []model.Notification
				if err := tx.Where("type = ? AND comment_id = ? AND actor_id = ? AND activity_at >= ?",
					constant.NotificationTypeCommentThreadReplied, comment.RootID, comment.UserID, comment.CreatedAt.Add(-time.Minute)).
					Find(&aggRows).Error; err != nil {
					return err
				}
				var deleteAggIDs []uint
				var decrementAggIDs []uint
				for _, row := range aggRows {
					if row.AggregateCount <= 1 {
						deleteAggIDs = append(deleteAggIDs, row.ID)
					} else {
						decrementAggIDs = append(decrementAggIDs, row.ID)
						if !slices.Contains(notified, row.UserID) {
							notified = append(notified, row.UserID)
						}
					}
				}
				if len(deleteAggIDs) > 0 {
					extraUsers, delErr := Notification.DeleteByIDs(tx, deleteAggIDs)
					if delErr != nil {
						return delErr
					}
					for _, uid := range extraUsers {
						if !slices.Contains(notified, uid) {
							notified = append(notified, uid)
						}
					}
				}
				if len(decrementAggIDs) > 0 {
					if err := tx.Model(&model.Notification{}).Where("id IN ?", decrementAggIDs).
						UpdateColumn("aggregate_count", gorm.Expr("aggregate_count - ?", 1)).Error; err != nil {
						return err
					}
				}
			}
			if err := tx.Model(&model.AgentRun{}).
				Where("status = ? AND target_type = ? AND target_id IN ?", constant.AgentRunStatusQueued, constant.TargetTypeComment, subtreeIDs).
				Updates(map[string]any{"status": constant.AgentRunStatusSkipped, "error": "comment_rejected", "finished_at": &t}).Error; err != nil {
				return err
			}
		}
		updated = &comment
		applied = true
		return nil
	})
	return updated, applied, notified, err
}

// ListPendingModerationComments 查询 since 之后发表或编辑、仍处于待审查（pending）的评论 ID，按最新优先扫描避免退避条目队头阻塞
func (cr *CommentRepo) ListPendingModerationComments(since time.Time, limit int) ([]uint, error) {
	var ids []uint
	err := GetDB().Model(&model.Comment{}).
		Where("moderation_status = ? AND updated_at >= ?", constant.CommentModerationPending, since).
		Order("updated_at DESC, id DESC").
		Limit(limit).
		Pluck("id", &ids).Error
	return ids, err
}

// ListCommentsByUser 列出某用户发表的评论（用户主页使用）
//   - viewAll：管理员，可见全部评论
//   - isSelf：本人，可见自己的私密评论，但所属目标仍需为公开或本人所有
//   - 其他访客：只能看到公开文章 / 页面下的公开评论
func (cr *CommentRepo) ListCommentsByUser(userID uint, viewAll, isSelf bool, page, size uint64, orderBy string, desc bool) ([]model.Comment, int64, error) {
	// 已删除（软删除）的目标会被模型默认作用域排除，评论不会指向不存在的文章
	visiblePostTargets := func() *gorm.DB {
		sub := GetDB().Model(&model.Post{}).Select("id")
		switch {
		case viewAll:
		case isSelf:
			sub = sub.Where("((is_private = ? AND is_draft = ?) OR user_id = ?)", false, false, userID)
		default:
			sub = sub.Where("is_private = ? AND is_draft = ?", false, false)
		}
		return sub
	}
	visiblePageTargets := func() *gorm.DB {
		sub := GetDB().Model(&model.Page{}).Select("id")
		switch {
		case viewAll:
		case isSelf:
			sub = sub.Where("(is_private = ? OR user_id = ?)", false, userID)
		default:
			sub = sub.Where("is_private = ?", false)
		}
		return sub
	}

	query := NonRejectedComments(GetDB().Model(&model.Comment{}).Preload("User")).
		Where("user_id = ?", userID).
		Where("((target_type = ? AND target_id IN (?)) OR (target_type = ? AND target_id IN (?)))",
			constant.TargetTypePost, visiblePostTargets(),
			constant.TargetTypePage, visiblePageTargets())
	if !(viewAll || isSelf) {
		query = query.Where("is_private = ?", false)
	}
	orderBy = AllowedOrderBy(orderBy, constant.OrderByEnumComment, constant.OrderByCreatedAt)
	return PaginateQuery[model.Comment](query, page, size, orderBy, desc)
}

// CommentTargetBrief 评论目标的标题与链接信息
type CommentTargetBrief struct {
	Slug  *string
	Title string
	ID    uint
}

// ListTargetBriefs 批量读取文章或页面的标题与 slug，返回以 id 为键的映射
func (cr *CommentRepo) ListTargetBriefs(targetType string, ids []uint) (map[uint]CommentTargetBrief, error) {
	result := make(map[uint]CommentTargetBrief, len(ids))
	if len(ids) == 0 {
		return result, nil
	}
	var m any
	switch targetType {
	case constant.TargetTypePost:
		m = &model.Post{}
	case constant.TargetTypePage:
		m = &model.Page{}
	default:
		return result, nil
	}
	var briefs []CommentTargetBrief
	if err := GetDB().Model(m).Select("id, title, slug").Where("id IN ?", ids).Scan(&briefs).Error; err != nil {
		return nil, err
	}
	for _, b := range briefs {
		result[b.ID] = b
	}
	return result, nil
}

func (cr *CommentRepo) CountComments(targetType string, targetID uint) (int64, error) {
	var count int64
	err := NonRejectedComments(GetDB().Model(&model.Comment{})).Where("target_id = ? AND target_type = ?", targetID, targetType).Count(&count).Error
	if err != nil {
		return 0, err
	}
	return count, nil
}

// visibleComments 评论的前台可见性规则（基于 root_id）：违规已屏蔽评论在前台一律不展示（包括非管理员文章作者与评论者本人，仅后台评论管理可见）；
// 游客只看公开评论；管理员和目标作者可见私密评论；普通用户可见公开评论，以及自己参与过的评论树中的私密评论
func visibleComments(query *gorm.DB, currentUserID uint, viewAll bool, rootIDs ...[]uint) *gorm.DB {
	query = NonRejectedComments(query)
	switch {
	case currentUserID == 0:
		return query.Where("is_private = ?", false)
	case viewAll:
		return query
	}
	sub := NonRejectedComments(GetDB().Model(&model.Comment{})).Select("distinct root_id").Where("user_id = ?", currentUserID)
	if len(rootIDs) > 0 && len(rootIDs[0]) > 0 {
		sub = sub.Where("root_id IN ?", rootIDs[0])
	}
	return query.Where("(is_private = ? OR (is_private = ? AND root_id IN (?)))", false, true, sub)
}

// ThreadSummaries 主评论下整个回复线程（不限层级）中当前用户可见的回复数，以及最早回复的用户（去重，每个线程最多 limit 位）
func (cr *CommentRepo) ThreadSummaries(rootIDs []uint, currentUserID uint, viewAll bool, limit int) (map[uint]int64, map[uint][]model.User, error) {
	counts := map[uint]int64{}
	repliers := map[uint][]model.User{}
	if len(rootIDs) == 0 {
		return counts, repliers, nil
	}
	// 单次 GROUP BY root_id, user_id 同时计算线程总回复数与每位用户最早回复顺序
	var userRows []struct {
		RootID  uint
		UserID  uint
		Count   int64
		FirstID uint
	}
	err := visibleComments(GetDB().Model(&model.Comment{}), currentUserID, viewAll, rootIDs).
		Where("root_id IN ? AND depth > 0", rootIDs).
		Select("root_id, user_id, COUNT(*) AS count, MIN(id) AS first_id").
		Group("root_id, user_id").
		Order("first_id").
		Scan(&userRows).Error
	if err != nil {
		return nil, nil, err
	}

	pickedByRoot := make(map[uint][]uint, len(rootIDs))
	seenUsers := make(map[uint]struct{})
	userIDs := make([]uint, 0)
	for _, row := range userRows {
		counts[row.RootID] += row.Count
		if limit > 0 && len(pickedByRoot[row.RootID]) < limit {
			pickedByRoot[row.RootID] = append(pickedByRoot[row.RootID], row.UserID)
			if _, ok := seenUsers[row.UserID]; !ok {
				seenUsers[row.UserID] = struct{}{}
				userIDs = append(userIDs, row.UserID)
			}
		}
	}
	var users []model.User
	if len(userIDs) > 0 {
		if err := GetDB().Where("id IN ?", userIDs).Find(&users).Error; err != nil {
			return nil, nil, err
		}
	}
	byID := make(map[uint]model.User, len(users))
	for _, user := range users {
		byID[user.ID] = user
	}
	for rootID, uids := range pickedByRoot {
		for _, uid := range uids {
			if user, ok := byID[uid]; ok {
				repliers[rootID] = append(repliers[rootID], user)
			}
		}
	}
	return counts, repliers, nil
}
