package repo

import (
	"context"
	"errors"

	"github.com/snowykami/neo-blog/internal/model"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type contentTranslationRepo struct{}

var ContentTranslation = &contentTranslationRepo{}

// Get 按目标与语言查询单条译文；不存在返回 nil, nil
func (r *contentTranslationRepo) Get(ctx context.Context, targetType string, targetID uint, targetLang string) (*model.ContentTranslation, error) {
	var row model.ContentTranslation
	err := DB(ctx).
		Where("target_type = ? AND target_id = ? AND target_lang = ?", targetType, targetID, targetLang).
		First(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &row, nil
}

// ListByTarget 列出目标对象的全部译文
func (r *contentTranslationRepo) ListByTarget(ctx context.Context, targetType string, targetID uint) ([]model.ContentTranslation, error) {
	var rows []model.ContentTranslation
	err := DB(ctx).
		Where("target_type = ? AND target_id = ?", targetType, targetID).
		Order("target_lang ASC").
		Find(&rows).Error
	return rows, err
}

// ListLanguagesByTarget 仅查询已有译文的语言代码列表（前台轻量读取）
func (r *contentTranslationRepo) ListLanguagesByTarget(ctx context.Context, targetType string, targetID uint) ([]string, error) {
	var langs []string
	err := DB(ctx).
		Model(&model.ContentTranslation{}).
		Where("target_type = ? AND target_id = ?", targetType, targetID).
		Order("target_lang ASC").
		Pluck("target_lang", &langs).Error
	return langs, err
}

// MapByTargets 批量查询一组目标在指定语言下的已缓存译文（单次 IN 查询，零 N+1）
func (r *contentTranslationRepo) MapByTargets(ctx context.Context, targetType string, targetIDs []uint, targetLang string) (map[uint]model.ContentTranslation, error) {
	result := make(map[uint]model.ContentTranslation)
	if len(targetIDs) == 0 || targetLang == "" {
		return result, nil
	}
	var rows []model.ContentTranslation
	err := DB(ctx).
		Where("target_type = ? AND target_lang = ? AND target_id IN ?", targetType, targetLang, targetIDs).
		Find(&rows).Error
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		result[row.TargetID] = row
	}
	return result, nil
}

// Upsert 新增或覆盖指定目标与语言的译文
func (r *contentTranslationRepo) Upsert(ctx context.Context, row *model.ContentTranslation) error {
	return DB(ctx).Clauses(clause.OnConflict{
		Columns: []clause.Column{
			{Name: "target_type"},
			{Name: "target_id"},
			{Name: "target_lang"},
		},
		DoUpdates: clause.AssignmentColumns([]string{
			"source_lang",
			"source_hash",
			"title",
			"description",
			"content",
			"is_manual",
			"updated_at",
		}),
	}).Create(row).Error
}

// Delete 删除指定目标与语言的译文
func (r *contentTranslationRepo) Delete(ctx context.Context, targetType string, targetID uint, targetLang string) error {
	return DB(ctx).
		Where("target_type = ? AND target_id = ? AND target_lang = ?", targetType, targetID, targetLang).
		Delete(&model.ContentTranslation{}).Error
}

// DeleteByTarget 删除某文章或页面的全部译文
func (r *contentTranslationRepo) DeleteByTarget(ctx context.Context, targetType string, targetID uint) error {
	return DB(ctx).
		Where("target_type = ? AND target_id = ?", targetType, targetID).
		Delete(&model.ContentTranslation{}).Error
}
