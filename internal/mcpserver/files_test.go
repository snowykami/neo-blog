package mcpserver

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/repo"
	"github.com/snowykami/neo-blog/pkg/constant"
	"github.com/snowykami/neo-blog/pkg/sharedstate"
	"github.com/snowykami/neo-blog/pkg/utils"
)

// 1x1 透明 PNG 最小合法字节
var tinyPNG = func() []byte {
	b, err := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=")
	if err != nil {
		panic(err)
	}
	return b
}()

func TestNormalizeImageFilename(t *testing.T) {
	cases := []struct {
		raw, mime, want string
	}{
		{"diagram.png", "image/png", "diagram.png"},
		{"diagram", "image/webp", "diagram.webp"},
		{"photo.jpeg", "image/jpeg", "photo.jpeg"},
		{"photo.JPG", "image/jpeg", "photo.JPG"},
		{"get_image.php", "image/webp", "get_image.webp"},
		{"photo.png", "image/webp", "photo.webp"},
		{"..", "image/png", "image.png"},
		{".", "image/png", "image.png"},
		{`C:\Users\demo\pic.png`, "image/png", "pic.png"},
		{"/a/b/图.webp", "image/webp", "图.webp"},
	}
	for _, tc := range cases {
		if got := normalizeImageFilename(tc.raw, tc.mime); got != tc.want {
			t.Errorf("normalizeImageFilename(%q, %q) = %q, want %q", tc.raw, tc.mime, got, tc.want)
		}
	}
}

func TestUploadImageSourceURL(t *testing.T) {
	sharedstate.UseMemory()
	env := setupTest(t)
	ctx := tokenCtx(t, env.author, constant.ScopeFilesWrite)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/ok/sample.png":
			// 刻意返回 octet-stream，验证服务端按魔数识别而非盲信响应头
			w.Header().Set("Content-Type", "application/octet-stream")
			_, _ = w.Write(tinyPNG)
		case "/ok/dynamic.php":
			w.Header().Set("Content-Type", "application/octet-stream")
			_, _ = w.Write(tinyPNG)
		case "/bad/script.svg":
			w.Header().Set("Content-Type", "image/svg+xml")
			_, _ = w.Write([]byte(`<svg xmlns="http://www.w3.org/2000/svg"></svg>`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	// 立即注册 Cleanup，避免中途失败污染全局标志
	prevAllow := utils.SafeFetchAllowPrivate
	t.Cleanup(func() { utils.SafeFetchAllowPrivate = prevAllow })

	// 默认关闭 SafeFetchAllowPrivate 时必须拦截本机回环地址（防 SSRF）
	utils.SafeFetchAllowPrivate = false
	_, _, err := uploadImage(ctx, nil, uploadImageInput{SourceURL: srv.URL + "/ok/sample.png"})
	wantErr(t, err, "not allowed")

	// 开启测试模式允许访问本机测试服务
	utils.SafeFetchAllowPrivate = true

	// 正常通过 source_url 拉取并自动推断文件名
	_, out, err := uploadImage(ctx, nil, uploadImageInput{SourceURL: srv.URL + "/ok/sample.png"})
	if err != nil {
		t.Fatalf("upload source_url: %v", err)
	}
	if out.ID == 0 || !strings.HasPrefix(out.URL, "/api/v1/file/f/") || out.Markdown != "![sample]("+out.URL+")" {
		t.Fatalf("unexpected output: %+v", out)
	}

	// 动态路径（.php）自动对齐为真实图片后缀 .png
	_, dynOut, err := uploadImage(ctx, nil, uploadImageInput{SourceURL: srv.URL + "/ok/dynamic.php"})
	if err != nil {
		t.Fatalf("upload dynamic source_url: %v", err)
	}
	if dynOut.Markdown != "![dynamic]("+dynOut.URL+")" {
		t.Fatalf("unexpected dynamic output: %+v", dynOut)
	}

	// 非位图（SVG）必须被魔数校验拒绝
	_, _, err = uploadImage(ctx, nil, uploadImageInput{SourceURL: srv.URL + "/bad/script.svg"})
	wantErr(t, err, "unsupported image type")

	// source_url 与 data_base64 互斥且必须二选一
	_, _, err = uploadImage(ctx, nil, uploadImageInput{Filename: "a.png"})
	wantErr(t, err, "exactly one of source_url or data_base64")
	_, _, err = uploadImage(ctx, nil, uploadImageInput{
		Filename:   "a.png",
		SourceURL:  srv.URL + "/ok/sample.png",
		DataBase64: base64.StdEncoding.EncodeToString(tinyPNG),
	})
	wantErr(t, err, "exactly one of source_url or data_base64")
}

func TestImageUploadTicketFlow(t *testing.T) {
	sharedstate.UseMemory()
	env := setupTest(t)

	// 无 files:write 权限时不能签发票据
	noScopeCtx := tokenCtx(t, env.author, constant.ScopePostsRead)
	_, _, err := createImageUploadTicket(noScopeCtx, nil, createUploadTicketInput{MaxFiles: 2})
	wantErr(t, err, constant.ScopeFilesWrite)

	writerCtx := withExternalBaseURL(tokenCtx(t, env.author, constant.ScopeFilesWrite), "https://blog.example.com")

	// 超出单次上限被拒绝
	_, _, err = createImageUploadTicket(writerCtx, nil, createUploadTicketInput{MaxFiles: 51})
	wantErr(t, err, "max_files")

	// 申领可上传 2 张图的票据，upload_url 应使用请求上下文解析出的外网域名
	_, ticketOut, err := createImageUploadTicket(writerCtx, nil, createUploadTicketInput{MaxFiles: 2})
	if err != nil {
		t.Fatalf("create ticket: %v", err)
	}
	if !strings.HasPrefix(ticketOut.Ticket, uploadTicketPrefix) || ticketOut.MaxFiles != 2 || ticketOut.UploadURL != "https://blog.example.com/api/v1/mcp/upload-image" {
		t.Fatalf("unexpected ticket output: %+v", ticketOut)
	}

	handler := NewUploadTicketHandler()
	postMultipart := func(ticket, filename string, data []byte) *httptest.ResponseRecorder {
		var body bytes.Buffer
		mw := multipart.NewWriter(&body)
		fw, err := mw.CreateFormFile("file", filename)
		if err != nil {
			t.Fatalf("create form file: %v", err)
		}
		if _, err := fw.Write(data); err != nil {
			t.Fatalf("write form file: %v", err)
		}
		_ = mw.Close()

		req := httptest.NewRequest(http.MethodPost, "/api/v1/mcp/upload-image", &body)
		req.Header.Set("Content-Type", mw.FormDataContentType())
		if ticket != "" {
			req.Header.Set("X-Upload-Ticket", ticket)
		}
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}

	// 缺失或伪造票据返回 401
	if rec := postMultipart("", "a.png", tinyPNG); rec.Code != http.StatusUnauthorized {
		t.Fatalf("missing ticket: want 401, got %d", rec.Code)
	}
	if rec := postMultipart("mup_invalid", "a.png", tinyPNG); rec.Code != http.StatusUnauthorized {
		t.Fatalf("invalid ticket: want 401, got %d", rec.Code)
	}

	// 第 1 次上传合法 PNG 成功
	rec1 := postMultipart(ticketOut.Ticket, "first.png", tinyPNG)
	if rec1.Code != http.StatusOK {
		t.Fatalf("first upload failed: %d %s", rec1.Code, rec1.Body.String())
	}
	var out1 uploadImageOutput
	if err := json.Unmarshal(rec1.Body.Bytes(), &out1); err != nil || out1.ID == 0 || out1.Markdown != "![first]("+out1.URL+")" {
		t.Fatalf("unexpected first upload response: %v %+v", err, out1)
	}

	// 第 2 次上传非法内容返回 400（同时消耗该次额度）
	rec2 := postMultipart(ticketOut.Ticket, "bad.svg", []byte("<svg></svg>"))
	if rec2.Code != http.StatusBadRequest {
		t.Fatalf("invalid image: want 400, got %d %s", rec2.Code, rec2.Body.String())
	}

	// 第 3 次超出 max_files=2，明确返回 401 upload_ticket_exhausted
	rec3 := postMultipart(ticketOut.Ticket, "third.png", tinyPNG)
	if rec3.Code != http.StatusUnauthorized || !strings.Contains(rec3.Body.String(), "upload_ticket_exhausted") {
		t.Fatalf("exhausted ticket: want 401 upload_ticket_exhausted, got %d %s", rec3.Code, rec3.Body.String())
	}

	// 被禁用用户的有效票据必须在解析请求体前返回 401 user_unavailable
	_, ticket2, err := createImageUploadTicket(writerCtx, nil, createUploadTicketInput{MaxFiles: 1})
	if err != nil {
		t.Fatalf("create ticket2: %v", err)
	}
	if err := repo.GetDB().Model(env.author).Update("disabled", true).Error; err != nil {
		t.Fatalf("disable user: %v", err)
	}
	recDisabled := postMultipart(ticket2.Ticket, "disabled.png", tinyPNG)
	if recDisabled.Code != http.StatusUnauthorized || !strings.Contains(recDisabled.Body.String(), "user_unavailable") {
		t.Fatalf("disabled user ticket: want 401 user_unavailable, got %d %s", recDisabled.Code, recDisabled.Body.String())
	}
}

func TestRegularUserUploadRateLimit(t *testing.T) {
	sharedstate.UseMemory()
	env := setupTest(t)
	regular := &model.User{Username: "regular", Email: "regular@test.local", Role: constant.RoleUser}
	if err := repo.GetDB().Create(regular).Error; err != nil {
		t.Fatalf("create regular user: %v", err)
	}
	ctx := tokenCtx(t, regular, constant.ScopeFilesWrite)
	encoded := base64.StdEncoding.EncodeToString(tinyPNG)

	for i := 0; i < nonPrivilegedUploadPerMin; i++ {
		if _, _, err := uploadImage(ctx, nil, uploadImageInput{Filename: "ok.png", DataBase64: encoded}); err != nil {
			t.Fatalf("upload %d failed unexpectedly: %v", i+1, err)
		}
	}
	// 第 21 次触发与 /api/v1/file/f 一致的 20/min 限流
	_, _, err := uploadImage(ctx, nil, uploadImageInput{Filename: "ok.png", DataBase64: encoded})
	wantErr(t, err, "too_many_requests")
	_ = env
}
