package model

import (
	"time"

	"github.com/snowykami/neo-blog/internal/dto"
)

// ContentRevision 文章 / 页面的历史版本：正文（草稿）与元信息的完整快照
type ContentRevision struct {
	CreatedAt     time.Time `gorm:"index"`
	APITokenID    *uint     `gorm:"index"` // 通过个人 API Token（外部 AI 工具）写入时的 Token
	APIToken      *APIToken `gorm:"foreignKey:APITokenID;references:ID"`
	TargetType    string    `gorm:"type:varchar(20);index:idx_revision_target"` // post / page
	Kind          string    `gorm:"type:varchar(20)"`                           // publish 发布 / session 编辑起点 / autosave 自动保存 / backup 恢复前备份
	EditSessionID string    `gorm:"type:varchar(64)"`
	Title         string    `gorm:"type:text"`
	Content       string    `gorm:"type:text"`
	Meta          string    `gorm:"type:text"`        // dto.RevisionMeta 的 JSON
	Hash          string    `gorm:"type:varchar(64)"` // 正文 + 元信息的哈希，用于去重
	User          User      `gorm:"foreignKey:UserID;references:ID"`
	ID            uint      `gorm:"primarykey"`
	TargetID      uint      `gorm:"index:idx_revision_target"`
	UserID        uint      `gorm:"index"`
	WordCount     int
}

func (r *ContentRevision) ToDto() *dto.RevisionDto {
	result := &dto.RevisionDto{
		ID:        r.ID,
		Kind:      r.Kind,
		Title:     r.Title,
		WordCount: r.WordCount,
		User:      r.User.ToDto(),
		CreatedAt: r.CreatedAt,
	}
	if r.APIToken != nil {
		result.APITokenName = r.APIToken.Name
	}
	return result
}
