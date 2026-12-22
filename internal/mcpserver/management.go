package mcpserver

import (
	"context"
	"errors"
	"strings"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/snowykami/neo-blog/internal/ctxutils"
	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/service"
	"github.com/snowykami/neo-blog/pkg/constant"
	"github.com/snowykami/neo-blog/pkg/errs"
	"github.com/snowykami/neo-blog/pkg/utils"
)

func readHints() *mcp.ToolAnnotations {
	return &mcp.ToolAnnotations{ReadOnlyHint: true, OpenWorldHint: boolPtr(false)}
}
func writeHints(destructive bool) *mcp.ToolAnnotations {
	return &mcp.ToolAnnotations{DestructiveHint: boolPtr(destructive), OpenWorldHint: boolPtr(false)}
}

func requireAdminScope(ctx context.Context, scope string) error {
	if err := requireScope(ctx, scope); err != nil {
		return err
	}
	if !ctxutils.IsAdmin(ctx) {
		return serviceError(errs.NewForbidden("permission_denied"))
	}
	return nil
}

type savedID struct {
	ID uint `json:"id"`
}
type navigationInput struct {
	PageID       *uint   `json:"page_id,omitempty" jsonschema:"existing page ID; omit only when creating a link or folder"`
	ParentID     *uint   `json:"parent_id,omitempty" jsonschema:"folder ID or 0 to move to top level"`
	ShowInNav    *bool   `json:"show_in_nav,omitempty" jsonschema:"false removes the entry from navigation without deleting the page"`
	OpenInNewTab *bool   `json:"open_in_new_tab,omitempty"`
	Icon         *string `json:"icon,omitempty"`
	Title        *string `json:"title,omitempty" jsonschema:"links and folders only"`
	Description  *string `json:"description,omitempty" jsonschema:"links and folders only"`
	LinkURL      *string `json:"link_url,omitempty" jsonschema:"links only; site path or HTTP(S) URL"`
	Kind         string  `json:"kind,omitempty" jsonschema:"required for creation only"`
}

func saveNavigation(ctx context.Context, _ *mcp.CallToolRequest, in navigationInput) (*mcp.CallToolResult, *savedID, error) {
	if err := requireAdminScope(ctx, constant.ScopeNavigationWrite); err != nil {
		return nil, nil, err
	}
	req := &dto.CreateOrUpdatePageReq{ParentID: in.ParentID, ShowInNav: in.ShowInNav, OpenInNewTab: in.OpenInNewTab, Icon: in.Icon, LinkURL: in.LinkURL, Description: in.Description}
	kind := in.Kind
	if in.PageID == nil {
		if kind != model.PageKindFolder && kind != model.PageKindLink {
			return nil, nil, errors.New("new navigation entries require kind link or folder")
		}
		req.Kind = &kind
		if req.ShowInNav == nil {
			req.ShowInNav = boolPtr(true)
		}
	} else {
		if kind != "" {
			return nil, nil, errors.New("omit kind when updating an existing navigation entry")
		}
		p, err := editablePage(ctx, *in.PageID)
		if err != nil {
			return nil, nil, err
		}
		kind = p.Kind
		req.ID = p.ID
		req.ExpectedUpdatedAt = &p.UpdatedAt
		if in.ShowInNav == nil && in.OpenInNewTab == nil && in.Icon == nil && in.ParentID == nil && in.Title == nil && in.Description == nil && in.LinkURL == nil {
			return nil, nil, errors.New("no navigation changes")
		}
	}
	if kind != model.PageKindFolder && kind != model.PageKindLink && (in.Title != nil || in.Description != nil) {
		return nil, nil, errors.New("use update_page for page metadata")
	}
	if in.Title != nil {
		req.Title = strings.TrimSpace(*in.Title)
		if req.Title == "" {
			return nil, nil, errors.New("title cannot be blank")
		}
	}
	if kind != model.PageKindLink && in.LinkURL != nil {
		return nil, nil, errors.New("only links accept link_url")
	}
	if in.Icon != nil && *in.Icon != "" && model.NormalizePageIcon(*in.Icon) == "" {
		return nil, nil, errors.New("invalid icon")
	}
	svc := service.NewPageService()
	if in.PageID == nil {
		id, e := svc.CreatePage(ctx, req)
		if e != nil {
			return nil, nil, serviceError(e)
		}
		return nil, &savedID{ID: id}, nil
	}
	if _, e := svc.UpdatePage(ctx, req); e != nil {
		return nil, nil, serviceError(e)
	}
	return nil, &savedID{ID: req.ID}, nil
}

type reorderInput struct {
	IDs []uint `json:"ids" jsonschema:"all navigation page IDs in desired order"`
}

func reorderNavigation(ctx context.Context, _ *mcp.CallToolRequest, in reorderInput) (*mcp.CallToolResult, *okOutput, error) {
	if err := requireAdminScope(ctx, constant.ScopeNavigationWrite); err != nil {
		return nil, nil, err
	}
	seen := make(map[uint]bool)
	for _, id := range in.IDs {
		if id == 0 || seen[id] {
			return nil, nil, errors.New("ids must be unique and positive")
		}
		seen[id] = true
	}
	if len(seen) == 0 {
		return nil, nil, errors.New("ids cannot be empty")
	}
	if e := service.NewPageService().ReorderNavPages(ctx, &dto.ReorderPageNavReq{IDs: in.IDs}); e != nil {
		return nil, nil, serviceError(e)
	}
	return nil, &okOutput{OK: true}, nil
}

type translationTarget struct {
	TargetType string `json:"target_type" jsonschema:"post or page for bodies; page_meta for links, folders and HTML; label or category for taxonomy"`
	TargetID   uint   `json:"target_id"`
}

func (in translationTarget) check(ctx context.Context, scope string) error {
	if err := requireScope(ctx, scope); err != nil {
		return err
	}
	if in.TargetID == 0 {
		return errors.New("target_id must be positive")
	}
	switch in.TargetType {
	case constant.TargetTypePost, constant.TargetTypePage:
	case constant.TargetTypePageMeta, constant.TargetTypeLabel, constant.TargetTypeCategory:
		if !ctxutils.IsAdmin(ctx) {
			return serviceError(errs.NewForbidden("permission_denied"))
		}
	default:
		return errors.New("unknown translation target")
	}
	return nil
}

type translationItem struct {
	Lang        string `json:"lang"`
	Title       string `json:"title"`
	Description string `json:"description"`
	Content     string `json:"content" jsonschema:"sanitized HTML; empty for metadata-only entries"`
	SourceLang  string `json:"source_lang"`
	Manual      bool   `json:"is_manual"`
	Stale       bool   `json:"is_stale"`
}
type translationList struct {
	SourceLanguage string            `json:"source_language"`
	Supported      []string          `json:"supported_languages"`
	Translations   []translationItem `json:"translations"`
}

func listTranslations(ctx context.Context, _ *mcp.CallToolRequest, in translationTarget) (*mcp.CallToolResult, *translationList, error) {
	if err := in.check(ctx, constant.ScopeTranslationsRead); err != nil {
		return nil, nil, err
	}
	list, e := service.NewContentTranslateService().ListForEdit(ctx, in.TargetType, in.TargetID)
	if e != nil {
		return nil, nil, serviceError(e)
	}
	out := &translationList{SourceLanguage: list.SourceLanguage, Supported: list.SupportedLanguages, Translations: make([]translationItem, 0, len(list.Translations))}
	for _, t := range list.Translations {
		out.Translations = append(out.Translations, translationItem{Lang: t.TargetLang, Title: t.Title, Description: t.Description, Content: t.Content, SourceLang: t.SourceLang, Manual: t.IsManual, Stale: t.IsStale})
	}
	return nil, out, nil
}

type translationKey struct {
	Lang string `json:"lang"`
	translationTarget
}
type saveTranslationInput struct {
	Content       *string `json:"content,omitempty" jsonschema:"required for post and page; use an explicit empty string for title-only translations"`
	Title         string  `json:"title" jsonschema:"translated title or taxonomy name; empty falls back to original"`
	Description   string  `json:"description,omitempty"`
	SourceLang    string  `json:"source_lang,omitempty"`
	ContentFormat string  `json:"content_format,omitempty" jsonschema:"markdown by default; use html for list_translations output"`
	translationKey
}

func saveTranslation(ctx context.Context, _ *mcp.CallToolRequest, in saveTranslationInput) (*mcp.CallToolResult, *okOutput, error) {
	if err := in.check(ctx, constant.ScopeTranslationsWrite); err != nil {
		return nil, nil, err
	}
	req := &dto.SaveContentTranslationReq{ID: in.TargetID, TargetLang: in.Lang, Title: in.Title, Description: in.Description, SourceLang: in.SourceLang}
	if in.TargetType == constant.TargetTypePost || in.TargetType == constant.TargetTypePage {
		if in.Content == nil {
			return nil, nil, errors.New("content is required when replacing a post or page translation")
		}
		format, err := normalizeFormat(in.ContentFormat)
		if err != nil {
			return nil, nil, err
		}
		if strings.TrimSpace(*in.Content) != "" {
			req.Content, err = parseContent(*in.Content, format)
			if err != nil {
				return nil, nil, err
			}
		}
		if strings.TrimSpace(req.Title) == "" && req.Content == "" {
			return nil, nil, errors.New("translated title and body cannot both be empty")
		}
	} else if in.Content != nil || in.ContentFormat != "" {
		return nil, nil, errors.New("this target only supports metadata")
	}
	if _, e := service.NewContentTranslateService().SaveManual(ctx, in.TargetType, req); e != nil {
		return nil, nil, serviceError(e)
	}
	return nil, &okOutput{OK: true}, nil
}

func deleteTranslation(ctx context.Context, _ *mcp.CallToolRequest, in translationKey) (*mcp.CallToolResult, *okOutput, error) {
	if err := in.check(ctx, constant.ScopeTranslationsWrite); err != nil {
		return nil, nil, err
	}
	if e := service.NewContentTranslateService().DeleteForEdit(ctx, in.TargetType, in.TargetID, in.Lang); e != nil {
		return nil, nil, serviceError(e)
	}
	return nil, &okOutput{OK: true}, nil
}

type saveTaxonomyInput struct {
	ID          *uint   `json:"id,omitempty" jsonschema:"omit to create; specify to update"`
	Description *string `json:"description,omitempty" jsonschema:"category only; omitted or empty preserves the current description"`
	Kind        string  `json:"kind"`
	Name        string  `json:"name"`
	Slug        string  `json:"slug"`
}

func saveTaxonomy(ctx context.Context, _ *mcp.CallToolRequest, in saveTaxonomyInput) (*mcp.CallToolResult, *savedID, error) {
	if err := requireAdminScope(ctx, constant.ScopeTaxonomyWrite); err != nil {
		return nil, nil, err
	}
	in.Name = strings.TrimSpace(in.Name)
	in.Slug = strings.TrimSpace(in.Slug)
	if in.Name == "" || !validPathSlug(in.Slug) || (in.ID != nil && *in.ID == 0) {
		return nil, nil, errors.New("provide a name, slug and a positive ID for updates")
	}
	var id uint
	var e *errs.ServiceError
	switch in.Kind {
	case constant.TargetTypeLabel:
		if in.Description != nil {
			return nil, nil, errors.New("labels have no description")
		}
		svc := service.NewLabelService()
		base := dto.LabelBase{Name: in.Name, Slug: in.Slug}
		if in.ID == nil {
			id, e = svc.CreateLabel(ctx, &dto.CreateLabelReq{LabelBase: base})
		} else {
			// UpdateLabel 只更新非零字段，保留已有样式。
			id, e = svc.UpdateLabel(ctx, &dto.UpdateLabelReq{ID: *in.ID, LabelBase: base})
		}
	case constant.TargetTypeCategory:
		svc := service.NewCategoryService()
		req := &dto.CategoryDto{ID: utils.Deref(in.ID), Name: in.Name, Slug: in.Slug, Description: utils.Deref(in.Description)}
		if in.ID == nil {
			id, e = svc.CreateCategory(ctx, req)
		} else {
			// 复用分类服务的部分更新语义，不回写未提供的简介。
			id, e = svc.UpdateCategory(ctx, req)
		}
	default:
		return nil, nil, errors.New("kind must be label or category")
	}
	if e != nil {
		return nil, nil, serviceError(e)
	}
	return nil, &savedID{ID: id}, nil
}

type deleteTaxonomyInput struct {
	Kind string `json:"kind"`
	ID   uint   `json:"id"`
}

func deleteTaxonomy(ctx context.Context, _ *mcp.CallToolRequest, in deleteTaxonomyInput) (*mcp.CallToolResult, *okOutput, error) {
	if err := requireAdminScope(ctx, constant.ScopeTaxonomyWrite); err != nil {
		return nil, nil, err
	}
	if in.ID == 0 {
		return nil, nil, errors.New("id must be positive")
	}
	var e *errs.ServiceError
	switch in.Kind {
	case constant.TargetTypeLabel:
		e = service.NewLabelService().DeleteLabel(ctx, in.ID)
	case constant.TargetTypeCategory:
		e = service.NewCategoryService().DeleteCategory(ctx, in.ID)
	default:
		return nil, nil, errors.New("kind must be label or category")
	}
	if e != nil {
		return nil, nil, serviceError(e)
	}
	return nil, &okOutput{OK: true}, nil
}

func registerManagementTools(server *mcp.Server) {
	kinds := []any{"label", "category"}
	targets := []any{"post", "page", "page_meta", "label", "category"}
	langs := anySlice(service.ContentTranslateLanguages)
	mcp.AddTool(server, &mcp.Tool{Name: "save_navigation", Description: "Create a visible link or folder (omit page_id, supply kind and title), edit an existing link or folder, or change navigation settings on any page. To hide set show_in_nav=false. Live immediately. Admin navigation:write.", InputSchema: inputSchema[navigationInput](map[string][]any{"kind": {"link", "folder"}}), Annotations: writeHints(true)}, saveNavigation)
	mcp.AddTool(server, &mcp.Tool{Name: "reorder_navigation", Description: "Reorder navigation entries immediately. Use list_pages with only_nav first. Admin navigation:write.", Annotations: writeHints(true)}, reorderNavigation)
	mcp.AddTool(server, &mcp.Tool{Name: "list_translations", Description: "List all saved translations for editable content. Requires translations:read. Only admins can access page_meta, label and category.", InputSchema: inputSchema[translationTarget](map[string][]any{"target_type": targets}), Annotations: readHints()}, listTranslations)
	mcp.AddTool(server, &mcp.Tool{Name: "save_translation", Description: "Replace one language in full as a manual translation. Omitted description is cleared. Public changes are immediate. Requires translations:write. Only admins can edit page_meta, label and category.", InputSchema: inputSchema[saveTranslationInput](map[string][]any{"target_type": targets, "lang": langs, "content_format": formatEnum}), Annotations: writeHints(true)}, saveTranslation)
	mcp.AddTool(server, &mcp.Tool{Name: "delete_translation", Description: "Delete one translation immediately after confirmation. Requires translations:write. Only admins can edit page_meta, label and category.", InputSchema: inputSchema[translationKey](map[string][]any{"target_type": targets, "lang": langs}), Annotations: writeHints(true)}, deleteTranslation)
	mcp.AddTool(server, &mcp.Tool{Name: "save_taxonomy", Description: "Create or update a site-wide label or category by ID. Both name and slug are required. Admin taxonomy:write.", InputSchema: inputSchema[saveTaxonomyInput](map[string][]any{"kind": kinds}), Annotations: writeHints(true)}, saveTaxonomy)
	mcp.AddTool(server, &mcp.Tool{Name: "delete_taxonomy", Description: "Delete a site-wide label or category and its translations after confirmation. Admin taxonomy:write.", InputSchema: inputSchema[deleteTaxonomyInput](map[string][]any{"kind": kinds}), Annotations: writeHints(true)}, deleteTaxonomy)
}
