package model

import "time"

// ContentTranslation 文章 / 独立页面的多语言译文缓存：
// 每条内容每种目标语言一条，并与翻译时原文（标题 + 简介 + 正文）的 SHA-256 哈希绑定；
// 原文更新后不自动删除旧译文，由接口层通过 SourceHash 对比标记 is_stale，便于保留人工精修译文并提示管理员核对。
type ContentTranslation struct {
	CreatedAt   time.Time
	UpdatedAt   time.Time
	TargetType  string `gorm:"type:varchar(16);not null;uniqueIndex:idx_content_translation_target_lang"` // post | page
	TargetLang  string `gorm:"type:varchar(16);not null;uniqueIndex:idx_content_translation_target_lang"` // zh | zh-tw | en | ja | ko
	SourceLang  string `gorm:"type:varchar(16);not null;default:''"`                                      // 识别出的源语言
	SourceHash  string `gorm:"type:varchar(64);not null"`                                                 // 翻译时原文（标题/简介/正文）的 SHA-256
	Title       string `gorm:"type:text;not null;default:''"`
	Description string `gorm:"type:text;not null;default:''"`
	Content     string `gorm:"type:text;not null;default:''"`
	ID          uint   `gorm:"primaryKey"`
	TargetID    uint   `gorm:"not null;uniqueIndex:idx_content_translation_target_lang"`
	IsManual    bool   `gorm:"not null;default:false"` // 是否人工编辑/精修过
}

// ContentTranslationSourceHash 计算文章或独立页面可翻译字段的统一内容摘要（SHA-256）
func ContentTranslationSourceHash(title, description, content string) string {
	return HashContent(title + "\x00" + description + "\x00" + content)
}
