package apiv1

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/repo"
	"github.com/snowykami/neo-blog/internal/service"
	"github.com/snowykami/neo-blog/internal/storage"
	"github.com/snowykami/neo-blog/internal/storage/local"
	"github.com/snowykami/neo-blog/pkg/constant"
	"github.com/snowykami/neo-blog/pkg/sharedstate"
	"github.com/snowykami/neo-blog/pkg/storageprovider"
)

// bearerTransport 为每个请求附加 Authorization 头
type bearerTransport struct{ token string }

func (b bearerTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	req = req.Clone(req.Context())
	req.Header.Set("Authorization", "Bearer "+b.token)
	return http.DefaultTransport.RoundTrip(req)
}

// startServer 在随机端口启动与生产相同配置（流式请求体）的 Hertz 服务，只注册 MCP 路由
func startServer(t *testing.T) string {
	t.Helper()
	return startRoutes(t, registerMCPRoutes) + "/mcp"
}

// 经由 Hertz 路由、Token 中间件与 net/http 适配器，用官方客户端访问 MCP，验证鉴权与身份能传到工具
func TestMCPEndpoint(t *testing.T) {
	t.Setenv(constant.EnvKeyDBDriver, "sqlite")
	t.Setenv(constant.EnvKeyDBURL, "")
	t.Setenv(constant.EnvKeyDBPath, filepath.Join(t.TempDir(), "test.db"))
	if err := repo.InitDatabase(); err != nil {
		t.Fatalf("init database: %v", err)
	}
	editor := &model.User{Username: "editor", Email: "editor@test.local", Role: constant.RoleEditor}
	repo.GetDB().Create(editor)
	token, svcerr := service.NewAPITokenService().Create(context.WithValue(context.Background(), "user_id", editor.ID),
		&dto.CreateAPITokenReq{Name: "agent", Scopes: []string{constant.ScopePostsRead, constant.ScopePostsWrite}})
	if svcerr != nil {
		t.Fatalf("create token: %v", svcerr)
	}
	endpoint := startServer(t)

	// 没有或错误的 Token 一律 401，浏览器 Cookie 不被接受
	for _, header := range []string{"", "Bearer nbp_invalid", "Bearer not-a-token"} {
		req, _ := http.NewRequest(http.MethodPost, endpoint, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Cookie", "token=anything")
		if header != "" {
			req.Header.Set("Authorization", header)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusUnauthorized || resp.Header.Get("WWW-Authenticate") == "" {
			t.Fatalf("auth %q: want 401 with WWW-Authenticate, got %d", header, resp.StatusCode)
		}
	}

	ctx := context.Background()
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	session, err := client.Connect(ctx, &mcp.StreamableClientTransport{
		Endpoint:             endpoint,
		HTTPClient:           &http.Client{Transport: bearerTransport{token.Token}},
		DisableStandaloneSSE: true,
		MaxRetries:           -1,
	}, nil)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	defer session.Close()

	tools, err := session.ListTools(ctx, nil)
	if err != nil {
		t.Fatalf("list tools: %v", err)
	}
	names := make([]string, 0, len(tools.Tools))
	for _, tool := range tools.Tools {
		names = append(names, tool.Name)
		if tool.Description == "" || tool.InputSchema == nil {
			t.Errorf("tool %s needs a description and input schema", tool.Name)
		}
	}
	slices.Sort(names)
	if got := strings.Join(names, ","); got != "create_image_upload_ticket,create_page,create_post,delete_taxonomy,delete_translation,dry_run_ai_user,find_ai_users,get_ai_user,get_ai_user_run,get_page,get_post,get_writing_guide,import_ai_users,list_pages,list_posts,list_taxonomy,list_translations,publish_page,publish_post,reorder_navigation,save_navigation,save_taxonomy,save_translation,unpublish_page,unpublish_post,update_page,update_post,upload_image" {
		t.Fatalf("tools: %s", got)
	}

	// 旧文章令牌不得自动获得页面权限。
	denied, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "create_page", Arguments: map[string]any{"title": "Denied", "slug": "denied"}})
	if err != nil || !denied.IsError || !strings.Contains(contentText(denied), constant.ScopePagesWrite) {
		t.Fatalf("unexpected page access: %v %s", err, contentText(denied))
	}

	// 工具从上下文拿到 Token 身份：创建的文章属于 Token 所属用户
	result, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "create_post", Arguments: map[string]any{"title": "From MCP", "content": "hi"}})
	if err != nil || result.IsError {
		t.Fatalf("create_post: %v %s", err, contentText(result))
	}
	var post model.Post
	if err := repo.GetDB().Where("title = ?", "From MCP").First(&post).Error; err != nil || post.UserID != editor.ID {
		t.Fatalf("post owner: %v %+v", err, post)
	}

	// 缺少权限范围时返回可读的工具错误，而不是协议错误
	result, err = session.CallTool(ctx, &mcp.CallToolParams{Name: "publish_post", Arguments: map[string]any{"post_id": post.ID}})
	if err != nil || !result.IsError || !strings.Contains(contentText(result), constant.ScopePostsPublish) {
		t.Fatalf("publish without scope should be a tool error: %v %s", err, contentText(result))
	}
	// 参数不符合 schema 时同样返回错误
	result, err = session.CallTool(ctx, &mcp.CallToolParams{Name: "get_post", Arguments: map[string]any{"post": fmt.Sprint(post.ID), "content_format": "docx"}})
	if err == nil && !result.IsError {
		t.Fatalf("invalid enum should be rejected")
	}
}

func contentText(result *mcp.CallToolResult) string {
	if result == nil {
		return ""
	}
	var parts []string
	for _, c := range result.Content {
		if text, ok := c.(*mcp.TextContent); ok {
			parts = append(parts, text.Text)
		}
	}
	return strings.Join(parts, "\n")
}

// AI 用户的工具经官方客户端调用：结构化结果要通过各自输出 Schema 的校验
func TestMCPAIUserTools(t *testing.T) {
	t.Setenv(constant.EnvKeyDBDriver, "sqlite")
	t.Setenv(constant.EnvKeyDBURL, "")
	t.Setenv(constant.EnvKeyDBPath, filepath.Join(t.TempDir(), "test.db"))
	if err := repo.InitDatabase(); err != nil {
		t.Fatalf("init database: %v", err)
	}
	admin := &model.User{Username: "admin", Email: "admin@test.local", Role: constant.RoleAdmin}
	repo.GetDB().Create(admin)
	token, svcerr := service.NewAPITokenService().Create(context.WithValue(context.Background(), "user_id", admin.ID),
		&dto.CreateAPITokenReq{Name: "distill", Scopes: []string{constant.ScopeAIAgentsRead, constant.ScopeAIAgentsWrite}})
	if svcerr != nil {
		t.Fatalf("create token: %v", svcerr)
	}
	ctx := context.Background()
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	session, err := client.Connect(ctx, &mcp.StreamableClientTransport{
		Endpoint:             startServer(t),
		HTTPClient:           &http.Client{Transport: bearerTransport{token.Token}},
		DisableStandaloneSSE: true,
		MaxRetries:           -1,
	}, nil)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	defer session.Close()

	call := func(name string, args map[string]any) map[string]any {
		t.Helper()
		result, err := session.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: args})
		if err != nil || result.IsError {
			t.Fatalf("%s: %v %+v", name, err, result)
		}
		out, _ := result.StructuredContent.(map[string]any)
		return out
	}
	agent := map[string]any{"username": "furina_fontaine", "nickname": "芙宁娜", "profile": map[string]any{"persona": "我是芙宁娜", "style_samples": []string{"哼哼"}}}
	if out := call("import_ai_users", map[string]any{"agents": []any{agent}, "dry_run": true}); fmt.Sprint(out["results"]) != "[map[action:create username:furina_fontaine]]" {
		t.Fatalf("dry run = %v", out)
	}
	call("import_ai_users", map[string]any{"agents": []any{agent}})
	found := call("find_ai_users", map[string]any{"names": []string{"芙宁娜", "admin"}})
	if matches, _ := found["matches"].([]any); len(matches) != 1 || fmt.Sprint(found["taken_usernames"]) != "[admin]" {
		t.Fatalf("find = %v", found)
	}
	got := call("get_ai_user", map[string]any{"username": "furina_fontaine"})
	if profile, _ := got["agent"].(map[string]any)["profile"].(map[string]any); profile["persona"] != "我是芙宁娜" {
		t.Fatalf("get = %v", got)
	}
}

// 经真实 Hertz 流式路由验证：MCP 签发短期上传票据 + OPTIONS CORS 预检 + multipart 直传 + 超大文件 413
func TestMCPImageUploadTicketRoute(t *testing.T) {
	sharedstate.UseMemory()
	t.Setenv(constant.EnvKeyDBDriver, "sqlite")
	t.Setenv(constant.EnvKeyDBURL, "")
	t.Setenv(constant.EnvKeyDBPath, filepath.Join(t.TempDir(), "test.db"))
	if err := repo.InitDatabase(); err != nil {
		t.Fatalf("init database: %v", err)
	}
	provider, err := local.NewLocalStorageProvider(model.StorageProviderModelAndDto{
		ID: 1, Name: "test", Type: "local", IsDefault: true,
		StorageProviderConfig: model.StorageProviderConfig{BaseDir: t.TempDir()},
	})
	if err != nil {
		t.Fatalf("storage provider: %v", err)
	}
	storage.ReplaceStorageProviders(map[uint]storageprovider.StorageProvider{1: provider})

	editor := &model.User{Username: "uploader", Email: "uploader@test.local", Role: constant.RoleEditor}
	repo.GetDB().Create(editor)
	token, svcerr := service.NewAPITokenService().Create(
		context.WithValue(context.Background(), "user_id", editor.ID),
		&dto.CreateAPITokenReq{Name: "agent", Scopes: []string{constant.ScopeFilesWrite}},
	)
	if svcerr != nil {
		t.Fatalf("create token: %v", svcerr)
	}

	baseAPI := startRoutes(t, registerMCPRoutes)
	mcpEndpoint := baseAPI + "/mcp"
	uploadEndpoint := mcpEndpoint + "/upload-image"

	// 1. OPTIONS 预检返回 204 并放行 X-Upload-Ticket
	optReq, _ := http.NewRequest(http.MethodOptions, uploadEndpoint, nil)
	optResp, err := http.DefaultClient.Do(optReq)
	if err != nil {
		t.Fatalf("options: %v", err)
	}
	_ = optResp.Body.Close()
	if optResp.StatusCode != http.StatusNoContent || !strings.Contains(optResp.Header.Get("Access-Control-Allow-Headers"), "X-Upload-Ticket") {
		t.Fatalf("options preflight: status=%d allow-headers=%q", optResp.StatusCode, optResp.Header.Get("Access-Control-Allow-Headers"))
	}

	// 2. 通过 MCP 申领可上传 2 次的票据
	ctx := context.Background()
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	session, err := client.Connect(ctx, &mcp.StreamableClientTransport{
		Endpoint:             mcpEndpoint,
		HTTPClient:           &http.Client{Transport: bearerTransport{token.Token}},
		DisableStandaloneSSE: true,
		MaxRetries:           -1,
	}, nil)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	defer session.Close()

	res, err := session.CallTool(ctx, &mcp.CallToolParams{
		Name:      "create_image_upload_ticket",
		Arguments: map[string]any{"max_files": 2},
	})
	if err != nil || res.IsError {
		t.Fatalf("create_image_upload_ticket: %v %s", err, contentText(res))
	}
	out, _ := res.StructuredContent.(map[string]any)
	ticket := fmt.Sprint(out["ticket"])
	if !strings.HasPrefix(ticket, "mup_") {
		t.Fatalf("unexpected ticket: %v", out)
	}

	tinyPNG, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=")

	// 3. 用 Authorization: Bearer mup_... + filename 表单覆盖上传成功
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	_ = mw.WriteField("filename", "custom_name")
	fw, _ := mw.CreateFormFile("file", "ignored.jpg")
	_, _ = fw.Write(tinyPNG)
	_ = mw.Close()

	req, _ := http.NewRequest(http.MethodPost, uploadEndpoint, &body)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+ticket)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("upload: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("upload status: %d", resp.StatusCode)
	}
	var uploaded map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&uploaded); err != nil {
		t.Fatalf("decode upload resp: %v", err)
	}
	if !strings.HasPrefix(fmt.Sprint(uploaded["url"]), "/api/v1/file/f/") || !strings.HasPrefix(fmt.Sprint(uploaded["markdown"]), "![custom_name](") {
		t.Fatalf("unexpected upload response: %+v", uploaded)
	}

	// 4. 超过 11 MiB 的请求体被提前拒绝（413）
	var huge bytes.Buffer
	hmw := multipart.NewWriter(&huge)
	hfw, _ := hmw.CreateFormFile("file", "huge.png")
	_, _ = hfw.Write(tinyPNG)
	_, _ = hfw.Write(make([]byte, 11<<20))
	_ = hmw.Close()
	hugeReq, _ := http.NewRequest(http.MethodPost, uploadEndpoint, &huge)
	hugeReq.Header.Set("Content-Type", hmw.FormDataContentType())
	hugeReq.Header.Set("X-Upload-Ticket", ticket)
	hugeResp, err := http.DefaultClient.Do(hugeReq)
	if err != nil {
		t.Fatalf("huge upload: %v", err)
	}
	_ = hugeResp.Body.Close()
	if hugeResp.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatalf("huge upload: want 413, got %d", hugeResp.StatusCode)
	}
}

// 经真实 MCP 会话验证页面草稿、跨作者隔离、公开写入、导航和译文。
func TestMCPPageManagement(t *testing.T) {
	t.Setenv(constant.EnvKeyBaseUrl, "")
	t.Setenv(constant.EnvKeyDBDriver, "sqlite")
	t.Setenv(constant.EnvKeyDBURL, "")
	t.Setenv(constant.EnvKeyDBPath, filepath.Join(t.TempDir(), "mcp.db"))
	if err := repo.InitDatabase(); err != nil {
		t.Fatal(err)
	}
	endpoint := startServer(t)
	ctx := context.Background()
	user := func(name string, role constant.Role) *model.User {
		u := &model.User{Username: name, Email: name + "@test.local", Role: role}
		if err := repo.GetDB().Create(u).Error; err != nil {
			t.Fatal(err)
		}
		return u
	}
	type args = map[string]any
	connect := func(u *model.User, scopes ...string) func(string, args, bool) args {
		token, e := service.NewAPITokenService().Create(context.WithValue(ctx, "user_id", u.ID), &dto.CreateAPITokenReq{Name: "page-management", Scopes: scopes})
		if e != nil {
			t.Fatal(e)
		}
		session, err := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil).Connect(ctx, &mcp.StreamableClientTransport{Endpoint: endpoint, HTTPClient: &http.Client{Transport: bearerTransport{token.Token}}, DisableStandaloneSSE: true, MaxRetries: -1}, nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = session.Close() })
		return func(name string, in args, wantErr bool) args {
			t.Helper()
			r, err := session.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: in})
			if err != nil {
				t.Fatalf("%s: %v", name, err)
			}
			if r.IsError != wantErr {
				t.Fatalf("%s error=%v: %s", name, r.IsError, contentText(r))
			}
			result, _ := r.StructuredContent.(args)
			return result
		}
	}
	author := user("author", constant.RoleEditor)
	writer := connect(author, constant.ScopePagesRead, constant.ScopePagesWrite, constant.ScopeTranslationsRead, constant.ScopeTranslationsWrite)
	publisher := connect(author, constant.ScopePagesPublish)
	other := connect(user("other", constant.RoleEditor), constant.ScopePagesRead, constant.ScopePagesWrite, constant.ScopePagesPublish, constant.ScopeTranslationsRead, constant.ScopeTranslationsWrite)
	admin := connect(user("admin", constant.RoleAdmin), constant.ScopePagesRead, constant.ScopeNavigationWrite, constant.ScopeTaxonomyWrite, constant.ScopeTranslationsRead, constant.ScopeTranslationsWrite)
	for _, slug := range []string{"a/b", "a?b", "a#b", "..", "%2e%2e", "a\\b"} {
		writer("create_page", args{"title": "Invalid", "slug": slug}, true)
		admin("save_taxonomy", args{"kind": "category", "name": "Invalid", "slug": slug}, true)
	}
	created := writer("create_page", args{"title": "About", "slug": "about", "content": "First draft"}, false)
	id := created["id"]
	if !strings.HasPrefix(fmt.Sprint(created["preview_url"]), strings.TrimSuffix(endpoint, "/api/v1/mcp")+"/console/pages/preview/") {
		t.Fatalf("preview: %+v", created)
	}
	var rev model.ContentRevision
	if err := repo.GetDB().Where("target_type = ? AND target_id = ?", constant.TargetTypePage, id).First(&rev).Error; err != nil || !strings.Contains(rev.Content, "First draft") {
		t.Fatalf("first revision: %+v %v", rev, err)
	}
	writer("update_page", args{"page_id": id, "slug": ".."}, true)
	key := args{"slug_or_id": "about"}
	get := writer("get_page", key, false)
	if get["draft_version"] != created["draft_version"] || get["is_private"] != true || get["content"] != "First draft" {
		t.Fatalf("draft: %+v", get)
	}
	other("get_page", key, true)
	other("update_page", args{"page_id": id, "title": "Lost"}, true)
	other("publish_page", args{"page_id": id}, true)
	writer("publish_page", args{"page_id": id}, true)
	writer("save_navigation", args{"page_id": id, "show_in_nav": true}, true)
	publisher("publish_page", args{"page_id": id}, false)
	writer("update_page", args{"page_id": id, "title": "Live"}, true)
	writer("update_page", args{"page_id": id, "content": "Second", "edit_mode": "patch", "find_text": "First"}, false)
	writer("update_page", args{"page_id": id, "content": "Stale", "base_version": created["draft_version"]}, true)
	if view := other("get_page", key, false); view["content"] != "First draft" || view["draft_version"] != nil {
		t.Fatalf("draft leak: %+v", view)
	}
	if view := writer("get_page", key, false); view["content"] != "Second draft" {
		t.Fatalf("patch: %+v", view)
	}
	tr := args{"target_type": "page", "target_id": id, "lang": "zh", "title": "关于", "content": "中文正文"}
	other("save_translation", tr, true)
	publisher("save_translation", tr, true)
	writer("save_translation", tr, false)
	if out := writer("list_translations", args{"target_type": "page", "target_id": id}, false); !strings.Contains(fmt.Sprint(out["translations"]), "中文正文") {
		t.Fatalf("translation: %+v", out)
	}
	writer("delete_translation", args{"target_type": "page", "target_id": id, "lang": "zh"}, false)
	folder := admin("save_navigation", args{"kind": "folder", "title": "More"}, false)["id"]
	link := admin("save_navigation", args{"kind": "link", "title": "Docs", "link_url": "/docs", "parent_id": folder}, false)["id"]
	admin("reorder_navigation", args{"ids": []any{folder, id}}, true)
	admin("save_navigation", args{"page_id": id, "show_in_nav": true, "parent_id": folder}, false)
	admin("reorder_navigation", args{"ids": []any{folder, link}}, true)
	admin("save_navigation", args{"page_id": id, "title": "Changed"}, true)
	admin("reorder_navigation", args{"ids": []any{folder, id, link}}, false)
	if out := admin("list_pages", args{"only_nav": true}, false); fmt.Sprint(out["total"]) != "3" {
		t.Fatalf("navigation: %+v", out)
	}
	admin("save_translation", args{"target_type": "page_meta", "target_id": folder, "lang": "zh", "title": "更多"}, false)
	for _, kind := range []string{"label", "category"} {
		item := args{"kind": kind, "name": "Notes", "slug": "notes"}
		writer("save_taxonomy", item, true)
		tid := admin("save_taxonomy", item, false)["id"]
		item["id"] = tid
		item["name"] = "Updates"
		admin("save_taxonomy", item, false)
		admin("save_translation", args{"target_type": kind, "target_id": tid, "lang": "zh", "title": "更新"}, false)
		admin("delete_taxonomy", args{"kind": kind, "id": tid}, false)
	}
	publisher("unpublish_page", args{"page_id": id}, false)
	other("get_page", key, true)
}
