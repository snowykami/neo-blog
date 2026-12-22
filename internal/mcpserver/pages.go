package mcpserver

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"unicode"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/snowykami/neo-blog/internal/ctxutils"
	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/service"
	"github.com/snowykami/neo-blog/pkg/constant"
	"github.com/snowykami/neo-blog/pkg/errs"
	"github.com/snowykami/neo-blog/pkg/utils"
)

// 只返回页面展示字段，避免泄露关联用户及 HTML 包的内部信息。
type pageSummary struct {
	ParentID     *uint  `json:"parent_id,omitempty"`
	Title        string `json:"title"`
	Slug         string `json:"slug"`
	Kind         string `json:"kind"`
	Description  string `json:"description"`
	Cover        string `json:"cover"`
	Icon         string `json:"icon"`
	LinkURL      string `json:"link_url,omitempty"`
	ID           uint   `json:"id"`
	NavOrder     int    `json:"nav_order"`
	IsPrivate    bool   `json:"is_private"`
	ShowInNav    bool   `json:"show_in_nav"`
	OpenInNewTab bool   `json:"open_in_new_tab"`
}

func summarizePage(p *dto.PageDto) pageSummary {
	return pageSummary{ID: p.ID, Title: p.Title, Kind: p.Kind, Slug: p.Slug, Description: p.Description, Cover: p.Cover, Icon: p.Icon, LinkURL: p.LinkURL, ParentID: p.ParentID, NavOrder: p.NavOrder, IsPrivate: p.IsPrivate, ShowInNav: p.ShowInNav, OpenInNewTab: p.OpenInNewTab}
}

type listPagesInput struct {
	Query   string `json:"query,omitempty"`
	Kind    string `json:"kind,omitempty"`
	Page    uint64 `json:"page,omitempty"`
	Size    uint64 `json:"size,omitempty"`
	Mine    bool   `json:"mine,omitempty" jsonschema:"list only your pages including private ones (editor or admin)"`
	OnlyNav bool   `json:"only_nav,omitempty"`
}
type pageList struct {
	Pages []pageSummary `json:"pages"`
	Total int64         `json:"total"`
}

func listPages(ctx context.Context, _ *mcp.CallToolRequest, in listPagesInput) (*mcp.CallToolResult, *pageList, error) {
	if err := requireScope(ctx, constant.ScopePagesRead); err != nil {
		return nil, nil, err
	}
	if in.Page == 0 {
		in.Page = 1
	}
	if in.Size == 0 {
		in.Size = listDefaultSize
	}
	req := &dto.ListPageReq{Query: in.Query, Kind: in.Kind, OnlyNav: in.OnlyNav, NoContent: true, PaginationParams: dto.PaginationParams{Page: in.Page, Size: min(in.Size, listMaxSize), Desc: true}}
	if in.OnlyNav {
		req.OrderBy = "nav_order"
		req.Desc = false
	}
	svc := service.NewPageService()
	list := svc.ListPages
	if in.Mine {
		list = svc.ListMyPages
	} else if ctxutils.IsAdmin(ctx) {
		list = svc.ListPagesAdmin
	}
	rows, total, e := list(ctx, req)
	if e != nil {
		return nil, nil, serviceError(e)
	}
	out := &pageList{Pages: make([]pageSummary, 0, len(rows)), Total: total}
	for _, p := range rows {
		out.Pages = append(out.Pages, summarizePage(p))
	}
	return nil, out, nil
}

type getPageInput struct {
	SlugOrID      string `json:"slug_or_id" jsonschema:"page slug or numeric ID as a string"`
	Version       string `json:"version,omitempty"`
	ContentFormat string `json:"content_format,omitempty"`
}
type pageDetail struct {
	DraftVersion  *uint64 `json:"draft_version,omitempty"`
	Content       string  `json:"content"`
	ContentFormat string  `json:"content_format"`
	Version       string  `json:"version"`
	pageSummary
}

func getPage(ctx context.Context, _ *mcp.CallToolRequest, in getPageInput) (*mcp.CallToolResult, *pageDetail, error) {
	if err := requireScope(ctx, constant.ScopePagesRead); err != nil {
		return nil, nil, err
	}
	format, err := normalizeFormat(in.ContentFormat)
	if err != nil {
		return nil, nil, err
	}
	key := strings.TrimSpace(in.SlugOrID)
	svc := service.NewPageService()
	var p *dto.PageDto
	var e *errs.ServiceError
	if hasConsoleRole(ctx) && !isAgentRun(ctx) {
		p, e = svc.GetPageForEdit(ctx, key)
		if e != nil && e.Code != http.StatusForbidden {
			return nil, nil, serviceError(e)
		}
	}
	editable := p != nil
	if !editable {
		p, e = svc.GetPageSlugOrID(ctx, key)
		if e != nil {
			return nil, nil, serviceError(e)
		}
	}
	out := &pageDetail{pageSummary: summarizePage(p), ContentFormat: format, Version: versionPublished}
	if p.Kind == model.PageKindContent {
		body := p.Content
		if editable {
			out.DraftVersion = &p.DraftVersion
			if in.Version != versionPublished {
				body = pageDraft(p)
				out.Version = versionDraft
			}
		}
		out.Content, err = renderContent(body, format)
		if err != nil {
			return nil, nil, err
		}
	}
	return nil, out, nil
}

func pageDraft(p *dto.PageDto) string {
	if p.DraftContent != nil && *p.DraftContent != "" {
		return *p.DraftContent
	}
	return p.Content
}

func editablePage(ctx context.Context, id uint) (*dto.PageDto, error) {
	if id == 0 {
		return nil, errors.New("page_id must be positive")
	}
	p, e := service.NewPageService().GetPageForEdit(ctx, strconv.FormatUint(uint64(id), 10))
	if e != nil {
		return nil, serviceError(e)
	}
	if p.ID != id {
		return nil, errors.New("page not found")
	}
	return p, nil
}

type pageWriteResult struct {
	PreviewURL   string `json:"preview_url,omitempty"`
	ID           uint   `json:"id"`
	DraftVersion uint64 `json:"draft_version"`
}

func pageResult(ctx context.Context, id uint, version uint64) *pageWriteResult {
	return &pageWriteResult{ID: id, DraftVersion: version, PreviewURL: fmt.Sprintf("%s/console/pages/preview/%d", strings.TrimRight(externalBaseURLFromContext(ctx), "/"), id)}
}

// 页面和分类的 slug 在前端直接作为单个路径段使用。
func validPathSlug(raw string) bool {
	slug := strings.TrimSpace(raw)
	return slug != "" && slug != "." && slug != ".." && !strings.ContainsAny(slug, "/\\?#%") && strings.IndexFunc(slug, unicode.IsControl) < 0
}

type createPageInput struct {
	Description   *string `json:"description,omitempty"`
	Cover         *string `json:"cover,omitempty"`
	Title         string  `json:"title"`
	Slug          string  `json:"slug" jsonschema:"unique non-numeric URL segment"`
	Content       string  `json:"content,omitempty"`
	ContentFormat string  `json:"content_format,omitempty"`
}

func createPage(ctx context.Context, _ *mcp.CallToolRequest, in createPageInput) (*mcp.CallToolResult, *pageWriteResult, error) {
	if err := requireScope(ctx, constant.ScopePagesWrite); err != nil {
		return nil, nil, err
	}
	if !validPathSlug(in.Slug) {
		return nil, nil, errors.New("slug must be a single URL path segment")
	}
	if err := validateCover(in.Cover); err != nil {
		return nil, nil, err
	}
	format, err := normalizeFormat(in.ContentFormat)
	if err != nil {
		return nil, nil, err
	}
	body, err := parseContent(in.Content, format)
	if err != nil {
		return nil, nil, err
	}
	private := true
	id, e := service.NewPageService().CreatePage(ctx, &dto.CreateOrUpdatePageReq{PageBaseDto: dto.PageBaseDto{Title: strings.TrimSpace(in.Title), Slug: in.Slug, DraftContent: &body}, IsPrivate: &private, Description: in.Description, Cover: in.Cover})
	if e != nil {
		return nil, nil, serviceError(e)
	}
	service.NewRevisionService().RecordAfterSave(ctx, constant.TargetTypePage, id, false, "")
	return nil, pageResult(ctx, id, 0), nil
}

type updatePageInput struct {
	BaseVersion   *uint64 `json:"base_version,omitempty" jsonschema:"draft_version from get_page; required for replace"`
	Content       *string `json:"content,omitempty"`
	Title         *string `json:"title,omitempty"`
	Slug          *string `json:"slug,omitempty"`
	Description   *string `json:"description,omitempty"`
	Cover         *string `json:"cover,omitempty"`
	ContentFormat string  `json:"content_format,omitempty"`
	EditMode      string  `json:"edit_mode,omitempty"`
	FindText      string  `json:"find_text,omitempty"`
	PageID        uint    `json:"page_id"`
}

func updatePage(ctx context.Context, _ *mcp.CallToolRequest, in updatePageInput) (*mcp.CallToolResult, *pageWriteResult, error) {
	if err := requireScope(ctx, constant.ScopePagesWrite); err != nil {
		return nil, nil, err
	}
	p, err := editablePage(ctx, in.PageID)
	if err != nil {
		return nil, nil, err
	}
	if p.Kind != model.PageKindContent && p.Kind != model.PageKindHTML {
		return nil, nil, errors.New("use save_navigation for links and folders")
	}
	meta := in.Title != nil || in.Description != nil || in.Cover != nil || in.Slug != nil
	if meta && !p.IsPrivate {
		if err := requireScope(ctx, constant.ScopePagesPublish); err != nil {
			return nil, nil, err
		}
	}
	if (in.Title != nil && strings.TrimSpace(*in.Title) == "") || (in.Slug != nil && !validPathSlug(*in.Slug)) {
		return nil, nil, errors.New("provide a nonblank title and a single URL path segment for slug")
	}
	if err := validateCover(in.Cover); err != nil {
		return nil, nil, err
	}
	req := &dto.CreateOrUpdatePageReq{ID: p.ID, ExpectedUpdatedAt: &p.UpdatedAt, PageBaseDto: dto.PageBaseDto{Title: strings.TrimSpace(utils.Deref(in.Title)), Slug: utils.Deref(in.Slug)}, Description: in.Description, Cover: in.Cover}
	if in.Content == nil {
		if !meta || in.EditMode != "" || in.FindText != "" || in.BaseVersion != nil || in.ContentFormat != "" {
			return nil, nil, errors.New("provide content for body edits or only metadata fields")
		}
	} else {
		if p.Kind != model.PageKindContent {
			return nil, nil, errors.New("HTML bundles cannot be edited as page bodies")
		}
		mode, err := normalizeEditMode(in.EditMode)
		if err != nil {
			return nil, nil, err
		}
		format, err := normalizeFormat(in.ContentFormat)
		if err != nil {
			return nil, nil, err
		}
		if mode == editModeReplace && in.BaseVersion == nil {
			return nil, nil, errors.New("replace requires base_version from get_page")
		}
		if (mode == editModePatch) != (in.FindText != "") {
			return nil, nil, errors.New("find_text is required for patch only")
		}
		if in.BaseVersion != nil && *in.BaseVersion != p.DraftVersion {
			return nil, nil, serviceError(errs.NewConflict("draft_conflict"))
		}
		body, _, err := editContent(pageDraft(p), mode, format, *in.Content, in.FindText)
		if err != nil {
			return nil, nil, err
		}
		if strings.TrimSpace(body) == "" {
			body = emptyContentHTML
		}
		req.DraftContent = &body
		req.BaseDraftVersion = &p.DraftVersion
	}
	return savePage(ctx, req)
}

func savePage(ctx context.Context, req *dto.CreateOrUpdatePageReq) (*mcp.CallToolResult, *pageWriteResult, error) {
	res, e := service.NewPageService().UpdatePage(ctx, req)
	if e != nil {
		return nil, nil, serviceError(e)
	}
	return nil, pageResult(ctx, res.ID, res.DraftVersion), nil
}

type pageIDInput struct {
	PageID uint `json:"page_id"`
}

func pageVisibility(private bool) mcp.ToolHandlerFor[pageIDInput, *pageWriteResult] {
	return func(ctx context.Context, _ *mcp.CallToolRequest, in pageIDInput) (*mcp.CallToolResult, *pageWriteResult, error) {
		if err := requireScope(ctx, constant.ScopePagesPublish); err != nil {
			return nil, nil, err
		}
		p, err := editablePage(ctx, in.PageID)
		if err != nil {
			return nil, nil, err
		}
		if p.Kind != model.PageKindContent && p.Kind != model.PageKindHTML {
			return nil, nil, errors.New("use save_navigation for links and folders")
		}
		req := &dto.CreateOrUpdatePageReq{ID: p.ID, IsPrivate: &private, ExpectedUpdatedAt: &p.UpdatedAt}
		if !private && p.Kind == model.PageKindContent {
			body := pageDraft(p)
			if strings.TrimSpace(body) == "" || body == emptyContentHTML {
				return nil, nil, errors.New("page has no body to publish")
			}
			req.Content = body
			req.DraftContent = &body
			req.BaseDraftVersion = &p.DraftVersion
		}
		return savePage(ctx, req)
	}
}

func registerPageTools(server *mcp.Server) {
	mcp.AddTool(server, &mcp.Tool{Name: "list_pages", Description: "List public pages, folders and links (admins see private pages too). Use mine for your own including private. Requires pages:read.", InputSchema: inputSchema[listPagesInput](map[string][]any{"kind": {"content", "html", "folder", "link"}}), Annotations: readHints()}, listPages)
	mcp.AddTool(server, &mcp.Tool{Name: "get_page", Description: "Read a page by slug or ID. Authors and admins get the draft by default. HTML bundles are excluded. Requires pages:read.", InputSchema: inputSchema[getPageInput](map[string][]any{"version": {versionDraft, versionPublished}, "content_format": formatEnum}), Annotations: readHints()}, getPage)
	mcp.AddTool(server, &mcp.Tool{Name: "create_page", Description: "Create a private content page with a Markdown or HTML draft. Requires pages:write.", InputSchema: inputSchema[createPageInput](map[string][]any{"content_format": formatEnum}), Annotations: writeHints(false)}, createPage)
	mcp.AddTool(server, &mcp.Tool{Name: "update_page", Description: "Edit a draft with patch (unique find_text), append, prepend or replace (requires base_version). Defaults to Markdown. Metadata is immediate. Requires pages:write and for public metadata also pages:publish. HTML pages support admin metadata edits only.", InputSchema: inputSchema[updatePageInput](map[string][]any{"content_format": formatEnum, "edit_mode": editModeEnum}), Annotations: writeHints(true)}, updatePage)
	mcp.AddTool(server, &mcp.Tool{Name: "publish_page", Description: "Make a page public and publish its latest draft. Confirm first. Requires pages:publish.", Annotations: writeHints(true)}, pageVisibility(false))
	mcp.AddTool(server, &mcp.Tool{Name: "unpublish_page", Description: "Make a page private without deleting it. Requires pages:publish.", Annotations: writeHints(true)}, pageVisibility(true))
}
