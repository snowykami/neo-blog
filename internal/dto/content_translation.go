package dto

import "time"

// ContentTranslationTargetReq 路径参数：目标 ID 与语言代码
type ContentTranslationTargetReq struct {
	TargetLang string `path:"lang"`
	ID         uint   `path:"id"`
}

// TriggerContentTranslationReq 触发 AI 翻译请求
type TriggerContentTranslationReq struct {
	TargetLang string `path:"lang"`
	ID         uint   `path:"id"`
	Force      bool   `json:"force"` // 强制重新翻译（覆盖已有过期或人工译文，仅后台编辑器接口生效）
}

// SaveContentTranslationReq 后台人工保存/精修译文请求
type SaveContentTranslationReq struct {
	TargetLang  string `path:"lang"`
	SourceLang  string `json:"source_lang"`
	Title       string `json:"title"`
	Description string `json:"description"`
	Content     string `json:"content"`
	ID          uint   `path:"id"`
}

// ContentTranslationDto 单条译文详情
type ContentTranslationDto struct {
	UpdatedAt    time.Time       `json:"updated_at"`
	LabelNames   map[uint]string `json:"label_names,omitempty"`
	TargetType   string          `json:"target_type"`
	TargetLang   string          `json:"target_lang"`
	SourceLang   string          `json:"source_lang"`
	SourceHash   string          `json:"source_hash"`
	Title        string          `json:"title"`
	Description  string          `json:"description"`
	Content      string          `json:"content"`
	CategoryName string          `json:"category_name,omitempty"`
	TargetID     uint            `json:"target_id"`
	IsManual     bool            `json:"is_manual"`
	IsStale      bool            `json:"is_stale"`
	SameLanguage bool            `json:"same_language,omitempty"`
}

// UpdateSourceLanguageReq 后台编辑器设置文章 / 页面原文语言（空字符串表示恢复自动检测）
type UpdateSourceLanguageReq struct {
	Language string `json:"language"`
	ID       uint   `path:"id"`
}

// ContentTranslationListResp 后台列表用的译文摘要项（含全文供编辑器直接编辑）
type ContentTranslationListResp struct {
	TargetType           string                  `json:"target_type"`
	CurrentSourceHash    string                  `json:"current_source_hash"`
	SourceLanguage       string                  `json:"source_language"`
	SupportedLanguages   []string                `json:"supported_languages"`
	Translations         []ContentTranslationDto `json:"translations"`
	TargetID             uint                    `json:"target_id"`
	SourceLanguageManual bool                    `json:"source_language_manual"`
	AIAvailable          bool                    `json:"ai_available"`
}

// PublicContentTranslationResp 前台获取某语言译文缓存的响应
type PublicContentTranslationResp struct {
	Translation        *ContentTranslationDto `json:"translation"`
	LabelNames         map[uint]string        `json:"label_names,omitempty"`
	TargetType         string                 `json:"target_type"`
	TargetLang         string                 `json:"target_lang"`
	CategoryName       string                 `json:"category_name,omitempty"`
	AvailableLanguages []string               `json:"available_languages"`
	TargetID           uint                   `json:"target_id"`
	CanTrigger         bool                   `json:"can_trigger"`
}

// TaxonomyTranslateBatchReq 管理员批量翻译全站标签与分类的请求
type TaxonomyTranslateBatchReq struct {
	TargetLang string `path:"lang"`
	Force      bool   `json:"force"`
}

// TaxonomyTranslateBatchResp 管理员批量翻译全站标签与分类的结果
type TaxonomyTranslateBatchResp struct {
	TargetLang           string `json:"target_lang"`
	LabelsTranslated     int    `json:"labels_translated"`
	CategoriesTranslated int    `json:"categories_translated"`
	Skipped              int    `json:"skipped"`
}
