package model

import (
	"strings"

	"github.com/snowykami/neo-blog/internal/dto"
	"gorm.io/gorm"
)

// NormalizePageIcon 规范化页面图标标识（空字符串为默认图标，none 为不显示图标，其余仅允许小写字母、数字和连字符）
func NormalizePageIcon(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	if s == "" || len(s) > 48 {
		return ""
	}
	for i := 0; i < len(s); i++ {
		ch := s[i]
		if !((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '-') {
			return ""
		}
	}
	return s
}

// 独立页面的前台版式
const (
	PageLayoutReading = "reading"
	PageLayoutWide    = "wide"
)

// NormalizePageLayout 未设置或不认识的版式按阅读版式处理
func NormalizePageLayout(layout string) string {
	if layout == PageLayoutWide {
		return PageLayoutWide
	}
	return PageLayoutReading
}

// 页面类型：content 为正文页面（默认，用编辑器撰写）；link 为链接页面，在导航中直接跳转到站内路径或站外地址；
// html 为 HTML 页面，管理员上传静态 HTML 包，前台在沙箱 iframe 中展示；
// folder 为导航文件夹（仅支持一层），用于在导航中收纳子页面，不作为独立正文页访问
const (
	PageKindContent = "content"
	PageKindLink    = "link"
	PageKindHTML    = "html"
	PageKindFolder  = "folder"
)

// NormalizePageKind 未设置或不认识的类型按正文页面处理
func NormalizePageKind(kind string) string {
	if kind == PageKindLink || kind == PageKindHTML || kind == PageKindFolder {
		return kind
	}
	return PageKindContent
}

// HTML 页面的显示尺寸：fill 占满导航栏以下的视口（默认），ratio 固定宽高比，height 固定高度
const (
	PageHTMLSizeFill   = "fill"
	PageHTMLSizeRatio  = "ratio"
	PageHTMLSizeHeight = "height"
)

// NormalizePageHTMLSizeMode 未设置或不认识的显示尺寸按占满视口处理
func NormalizePageHTMLSizeMode(mode string) string {
	if mode == PageHTMLSizeRatio || mode == PageHTMLSizeHeight {
		return mode
	}
	return PageHTMLSizeFill
}

type Page struct {
	gorm.Model
	User User `gorm:"foreignKey:UserID;references:ID"`
	PageBase
	UserID uint `gorm:"index"`
	// DraftVersion 草稿版本号：每次写入正文（保存草稿或发布）加一，保存时据此校验是否基于最新草稿，避免覆盖他人的修改
	DraftVersion uint64 `gorm:"not null;default:0"`
	// HasDraft 是否存在尚未发布的草稿改动，保存时自动计算
	HasDraft bool `gorm:"not null;default:false"`
	// Language 页面原文语言代码（zh / zh-tw / en / ja / ko），LanguageManual 为 true 时不被自动回写覆盖
	Language       string `gorm:"type:varchar(16);default:''"`
	LanguageManual bool   `gorm:"not null;default:false"`
}

func (p *Page) BeforeSave(tx *gorm.DB) error {
	p.HasDraft = p.DraftContent != nil && *p.DraftContent != "" && *p.DraftContent != p.Content
	if !p.LanguageManual && p.Language == "" && (p.Title != "" || p.Content != "") {
		p.Language = DetectContentLanguage(p.Title, p.Content)
	}
	return nil
}

type PageBase struct {
	DraftContent *string `gorm:"type:text"`
	Title        string  `gorm:"type:text;not null"`
	Slug         string  `gorm:"type:text;not null;uniqueIndex"`
	Description  string  `gorm:"type:text"`
	Cover        string  `gorm:"type:text"`
	Content      string  `gorm:"type:text"`
	Type         string  `gorm:"type:varchar(20);default:'html'"`
	Icon         string  `gorm:"type:varchar(64);default:''"`
	// 前台版式：reading 正文 + 目录侧边栏（默认），wide 正文占满整行
	Layout string `gorm:"type:varchar(20);default:'reading'"`
	// 页面类型与链接地址（仅链接页面）
	Kind            string `gorm:"type:varchar(16);default:'content'"`
	LinkURL         string `gorm:"type:text"`
	HTMLSizeMode    string `gorm:"type:varchar(16);default:'fill'"`
	HTMLAspectRatio string `gorm:"type:varchar(16)"` // 固定宽高比，如 16:9
	NavOrder        int    `gorm:"default:0;index"`
	// HTML 页面：当前生效的版本（PageHTMLVersion.ID，只能通过 HTML 版本接口修改）与显示尺寸
	HTMLVersionID uint `gorm:"default:0"`
	HTMLHeight    int  `gorm:"default:0"` // 固定高度（px）
	IsPrivate     bool `gorm:"default:false"`
	ShowInNav     bool `gorm:"default:false;index"`
	OpenInNewTab  bool `gorm:"default:false"`
	// 全屏页面：正文占满视口，顶栏收起为顶部的手势条
	Fullscreen bool `gorm:"default:false"`
	// 所属导航文件夹 ID（仅一层，指向 kind=folder 的顶层页面；nil 表示位于顶层）
	ParentID *uint `gorm:"index"`
}

func (p *Page) ToDto() *dto.PageDto {
	return &dto.PageDto{
		ID:     p.ID,
		UserID: p.UserID,
		User:   p.User.ToDto(),
		PageBaseDto: dto.PageBaseDto{
			Title:           p.Title,
			Slug:            p.Slug,
			Description:     p.Description,
			Cover:           p.Cover,
			Content:         p.Content,
			DraftContent:    p.DraftContent,
			Type:            p.Type,
			IsPrivate:       p.IsPrivate,
			ShowInNav:       p.ShowInNav,
			OpenInNewTab:    p.OpenInNewTab,
			NavOrder:        p.NavOrder,
			Icon:            NormalizePageIcon(p.Icon),
			Layout:          NormalizePageLayout(p.Layout),
			Kind:            NormalizePageKind(p.Kind),
			LinkURL:         p.LinkURL,
			Fullscreen:      p.Fullscreen,
			ParentID:        p.ParentID,
			HTMLSizeMode:    NormalizePageHTMLSizeMode(p.HTMLSizeMode),
			HTMLAspectRatio: p.HTMLAspectRatio,
			HTMLHeight:      p.HTMLHeight,
		},
		CreatedAt:    p.CreatedAt,
		UpdatedAt:    p.UpdatedAt,
		DraftVersion: p.DraftVersion,
		HasDraft:     p.HasDraft || (p.DraftContent != nil && *p.DraftContent != "" && *p.DraftContent != p.Content),
		Language: func() string {
			if p.Language != "" {
				return p.Language
			}
			return DetectContentLanguage(p.Title, p.Content)
		}(),
		LanguageManual: p.LanguageManual,
	}
}

func (p *Page) ToDtoWithShortContent(contentLength int) *dto.PageDto {
	pageDto := p.ToDto()
	pageDto.DraftContent = nil // 列表等公开场景不返回草稿内容
	pageDto.DraftVersion = 0
	pageDto.HasDraft = false
	if contentLength <= 0 {
		pageDto.Content = ""
		return pageDto
	}
	runes := []rune(p.Content)
	if len(runes) > contentLength {
		pageDto.Content = string(runes[:contentLength]) + "..."
	} else {
		pageDto.Content = p.Content
	}
	return pageDto
}
