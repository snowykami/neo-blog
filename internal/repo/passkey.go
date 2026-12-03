package repo

import (
	"context"
	"errors"
	"time"

	"github.com/snowykami/neo-blog/internal/model"
	"gorm.io/gorm"
)

type passkeyRepo struct{}

var Passkey = &passkeyRepo{}

func (r *passkeyRepo) ListByUser(ctx context.Context, userID uint) ([]model.UserPasskey, error) {
	var rows []model.UserPasskey
	err := DB(ctx).
		Where("user_id = ?", userID).
		Order("created_at DESC, id DESC").
		Find(&rows).Error
	return rows, err
}

func (r *passkeyRepo) CountByUser(ctx context.Context, userID uint) (int64, error) {
	var count int64
	err := DB(ctx).
		Model(&model.UserPasskey{}).
		Where("user_id = ?", userID).
		Count(&count).Error
	return count, err
}

func (r *passkeyRepo) GetByID(ctx context.Context, id uint) (*model.UserPasskey, error) {
	var row model.UserPasskey
	err := DB(ctx).First(&row, id).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &row, nil
}

func (r *passkeyRepo) GetByCredentialID(ctx context.Context, credID string) (*model.UserPasskey, error) {
	var row model.UserPasskey
	err := DB(ctx).Where("credential_id = ?", credID).First(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &row, nil
}

func (r *passkeyRepo) Create(ctx context.Context, row *model.UserPasskey) error {
	return DB(ctx).Create(row).Error
}

func (r *passkeyRepo) UpdateName(ctx context.Context, id, userID uint, name string) (int64, error) {
	res := DB(ctx).Model(&model.UserPasskey{}).
		Where("id = ? AND user_id = ?", id, userID).
		Update("name", name)
	return res.RowsAffected, res.Error
}

func (r *passkeyRepo) UpdateUsage(ctx context.Context, id uint, signCount uint32, backupEligible, backupState, cloneWarning bool, usedAt time.Time) error {
	return DB(ctx).Model(&model.UserPasskey{}).
		Where("id = ?", id).
		UpdateColumns(map[string]any{
			"sign_count":      signCount,
			"backup_eligible": backupEligible,
			"backup_state":    backupState,
			"clone_warning":   cloneWarning,
			"last_used_at":    usedAt,
		}).Error
}

func (r *passkeyRepo) DeleteByIDAndUser(ctx context.Context, id, userID uint) (int64, error) {
	res := DB(ctx).
		Unscoped().
		Where("id = ? AND user_id = ?", id, userID).
		Delete(&model.UserPasskey{})
	return res.RowsAffected, res.Error
}

func (r *passkeyRepo) DeleteByUser(ctx context.Context, userID uint) error {
	return DB(ctx).
		Unscoped().
		Where("user_id = ?", userID).
		Delete(&model.UserPasskey{}).Error
}
