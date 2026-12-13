package mcpserver

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/snowykami/neo-blog/internal/ctxutils"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/repo"
	"github.com/snowykami/neo-blog/internal/service"
	"github.com/snowykami/neo-blog/pkg/constant"
	"github.com/snowykami/neo-blog/pkg/sharedstate"
	"github.com/snowykami/neo-blog/pkg/utils"
)

const (
	maxImageSize             = 10 << 20 // 单张图片上限，与普通用户的上传上限一致
	uploadMultipartMemoryCap = 1 << 20  // ParseMultipartForm 内存阈值，超出部分溢写临时文件避免高并发双倍缓冲

	uploadTicketPrefix       = "mup_"
	uploadTicketKeyPrefix    = "mcp:upload_ticket:"
	uploadTicketUsedPrefix   = "mcp:upload_ticket_used:"
	uploadTicketTTL          = 5 * time.Minute
	uploadTicketMaxFilesCap  = 50
	uploadSourceFetchTimeout = 20 * time.Second

	// 与 FileController.UploadFileStream 对齐的非特权用户每分钟上传限流
	nonPrivilegedUploadPerMin = 20
)

// 只接受按内容识别出的位图格式；SVG 可内嵌脚本，不允许上传
var allowedImageTypes = []string{"image/png", "image/jpeg", "image/gif", "image/webp"}

var mimeExtensions = map[string]string{
	"image/png":  ".png",
	"image/jpeg": ".jpg",
	"image/gif":  ".gif",
	"image/webp": ".webp",
}

type uploadImageInput struct {
	Filename   string `json:"filename,omitempty" jsonschema:"file name with extension, e.g. diagram.webp (required for data_base64; optional for source_url, inferred from URL when omitted)"`
	DataBase64 string `json:"data_base64,omitempty" jsonschema:"image bytes encoded as standard base64 (a data: URL prefix is also accepted). Only use for small images (<32 KiB) when neither source_url nor create_image_upload_ticket is feasible"`
	SourceURL  string `json:"source_url,omitempty" jsonschema:"public http(s) image URL for the server to fetch and store directly (zero base64 tokens; mutually exclusive with data_base64)"`
}

type uploadImageOutput struct {
	URL      string `json:"url" jsonschema:"site-relative URL (/api/v1/file/f/<id>); use it as-is in post content or as a cover so it keeps working if the site changes domain"`
	Markdown string `json:"markdown" jsonschema:"ready-to-insert Markdown image syntax"`
	ID       uint   `json:"id"`
}

type createUploadTicketInput struct {
	MaxFiles int `json:"max_files,omitempty" jsonschema:"maximum number of images this ticket may upload (1-50, default 1)"`
}

type createUploadTicketOutput struct {
	UploadURL        string `json:"upload_url" jsonschema:"HTTP POST endpoint accepting multipart/form-data field 'file' (and optional 'filename')"`
	Ticket           string `json:"ticket" jsonschema:"short-lived upload ticket; pass in header X-Upload-Ticket"`
	MaxFiles         int    `json:"max_files" jsonschema:"maximum number of image uploads allowed with this ticket"`
	ExpiresInSeconds int    `json:"expires_in_seconds" jsonschema:"ticket lifetime in seconds"`
	CurlExample      string `json:"curl_example" jsonschema:"ready-to-run curl command template for uploading a local image"`
}

type uploadTicketPayload struct {
	UserID    uint  `json:"user_id"`
	MaxFiles  int   `json:"max_files"`
	ExpiresAt int64 `json:"expires_at"`
}

func isPrivilegedUploader(user *model.User) bool {
	return user != nil && (user.IsEditor() || user.IsAdmin())
}

// checkUploadRateLimit 对普通用户（非编辑/管理员）执行与 FileController.UploadFileStream 一致的每分钟上传限流
func checkUploadRateLimit(user *model.User) bool {
	if isPrivilegedUploader(user) {
		return true
	}
	return utils.AllowRequest(fmt.Sprintf("file_upload_user:%d", user.ID), nonPrivilegedUploadPerMin, time.Minute)
}

func validateImageBytes(raw []byte) (string, error) {
	if len(raw) == 0 {
		return "", errors.New("image is empty")
	}
	if len(raw) > maxImageSize {
		return "", fmt.Errorf("image is larger than %d MiB", maxImageSize>>20)
	}
	mimeType := http.DetectContentType(raw)
	if !slices.Contains(allowedImageTypes, mimeType) {
		return "", fmt.Errorf("unsupported image type %q; only PNG, JPEG, GIF and WebP are allowed", mimeType)
	}
	return mimeType, nil
}

func extMatchesMime(ext, mimeType string) bool {
	ext = strings.ToLower(ext)
	if mimeType == "image/jpeg" {
		return ext == ".jpg" || ext == ".jpeg"
	}
	return ext != "" && ext == mimeExtensions[mimeType]
}

// normalizeImageFilename 清洗路径前缀、拦截 "."/".." 并保证扩展名与真实魔数 MIME 一致
func normalizeImageFilename(raw, mimeType string) string {
	cleaned := strings.ReplaceAll(strings.TrimSpace(raw), "\\", "/")
	base := path.Base(cleaned)
	if base == "" || base == "." || base == ".." || base == "/" {
		base = "image"
	}
	ext := mimeExtensions[mimeType]
	if ext == "" {
		return base
	}
	curExt := path.Ext(base)
	if extMatchesMime(curExt, mimeType) {
		return base
	}
	stem := strings.TrimSuffix(base, curExt)
	if stem == "" || stem == "." || stem == ".." {
		stem = "image"
	}
	return stem + ext
}

// decodeImage 解码 base64 并按内容识别图片类型（不信任文件名）
func decodeImage(data string) ([]byte, string, error) {
	if i := strings.Index(data, ","); strings.HasPrefix(data, "data:") && i > 0 {
		data = data[i+1:]
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(data))
	if err != nil {
		return nil, "", errors.New("data_base64 is not valid base64")
	}
	mimeType, err := validateImageBytes(raw)
	if err != nil {
		return nil, "", err
	}
	return raw, mimeType, nil
}

// fetchImageFromURL 通过防 SSRF 安全客户端拉取公开图片并校验魔数与大小上限
func fetchImageFromURL(ctx context.Context, rawURL string) ([]byte, string, string, error) {
	fetchCtx, cancel := context.WithTimeout(ctx, uploadSourceFetchTimeout)
	defer cancel()

	// 不限制响应头 Content-Type（部分 CDN/GitHub raw 返回 application/octet-stream），拿到字节后严格按魔数校验
	res, err := utils.SafeFetch(fetchCtx, rawURL, maxImageSize)
	if err != nil {
		return nil, "", "", fmt.Errorf("failed to fetch source_url: %w", err)
	}
	if res.Truncated {
		return nil, "", "", fmt.Errorf("image is larger than %d MiB", maxImageSize>>20)
	}
	mimeType, err := validateImageBytes(res.Body)
	if err != nil {
		return nil, "", "", err
	}
	return res.Body, mimeType, res.FinalURL, nil
}

func inferFilenameFromURL(rawURL, mimeType string) string {
	if u, err := url.Parse(rawURL); err == nil {
		return normalizeImageFilename(u.Path, mimeType)
	}
	return normalizeImageFilename("", mimeType)
}

func saveUploadedStream(ctx context.Context, name string, size int64, mimeType string, src io.ReadSeeker) (*uploadImageOutput, error) {
	saved, svcerr := service.NewFileService().SaveFile(ctx, &service.SaveFileInput{
		Name:     name,
		Size:     size,
		MimeType: mimeType,
		Src:      src,
	})
	if svcerr != nil {
		return nil, serviceError(svcerr)
	}
	alt := strings.TrimSuffix(name, filepath.Ext(name))
	return &uploadImageOutput{
		ID:       saved.ID,
		URL:      saved.URL,
		Markdown: fmt.Sprintf("![%s](%s)", alt, saved.URL),
	}, nil
}

func uploadImage(ctx context.Context, _ *mcp.CallToolRequest, in uploadImageInput) (*mcp.CallToolResult, *uploadImageOutput, error) {
	if err := requireScope(ctx, constant.ScopeFilesWrite); err != nil {
		return nil, nil, err
	}
	currentUser, ok := ctxutils.GetCurrentUser(ctx)
	if !ok {
		return nil, nil, errors.New("authentication required")
	}
	hasBase64 := strings.TrimSpace(in.DataBase64) != ""
	hasURL := strings.TrimSpace(in.SourceURL) != ""
	if hasBase64 == hasURL {
		return nil, nil, errors.New("provide exactly one of source_url or data_base64")
	}
	if !checkUploadRateLimit(currentUser) {
		return nil, nil, errors.New("too_many_requests: upload rate limit exceeded, please retry later")
	}

	var (
		raw      []byte
		mimeType string
		name     string
		err      error
	)
	if hasURL {
		var finalURL string
		raw, mimeType, finalURL, err = fetchImageFromURL(ctx, in.SourceURL)
		if err != nil {
			return nil, nil, err
		}
		if trimmed := strings.TrimSpace(in.Filename); trimmed != "" {
			name = normalizeImageFilename(trimmed, mimeType)
		} else {
			name = inferFilenameFromURL(finalURL, mimeType)
		}
	} else {
		trimmed := strings.TrimSpace(in.Filename)
		if trimmed == "" {
			return nil, nil, errors.New("filename is required when using data_base64")
		}
		raw, mimeType, err = decodeImage(in.DataBase64)
		if err != nil {
			return nil, nil, err
		}
		name = normalizeImageFilename(trimmed, mimeType)
	}

	out, err := saveUploadedStream(ctx, name, int64(len(raw)), mimeType, bytes.NewReader(raw))
	if err != nil {
		return nil, nil, err
	}
	return nil, out, nil
}

func generateUploadTicket() (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return uploadTicketPrefix + hex.EncodeToString(buf), nil
}

func createImageUploadTicket(ctx context.Context, _ *mcp.CallToolRequest, in createUploadTicketInput) (*mcp.CallToolResult, *createUploadTicketOutput, error) {
	if err := requireScope(ctx, constant.ScopeFilesWrite); err != nil {
		return nil, nil, err
	}
	currentUser, ok := ctxutils.GetCurrentUser(ctx)
	if !ok {
		return nil, nil, errors.New("authentication required")
	}
	if !isPrivilegedUploader(currentUser) && !utils.AllowRequest(fmt.Sprintf("mcp_upload_ticket_user:%d", currentUser.ID), nonPrivilegedUploadPerMin, time.Minute) {
		return nil, nil, errors.New("too_many_requests: ticket creation rate limit exceeded, please retry later")
	}
	maxFiles := in.MaxFiles
	if maxFiles <= 0 {
		maxFiles = 1
	}
	if maxFiles > uploadTicketMaxFilesCap {
		return nil, nil, fmt.Errorf("max_files must be between 1 and %d", uploadTicketMaxFilesCap)
	}

	ticket, err := generateUploadTicket()
	if err != nil {
		return nil, nil, fmt.Errorf("failed to generate upload ticket: %w", err)
	}
	payload := uploadTicketPayload{
		UserID:    currentUser.ID,
		MaxFiles:  maxFiles,
		ExpiresAt: time.Now().Add(uploadTicketTTL).Unix(),
	}
	if err := sharedstate.SetJSON(uploadTicketKeyPrefix+ticket, payload, uploadTicketTTL); err != nil {
		return nil, nil, fmt.Errorf("failed to store upload ticket: %w", err)
	}

	uploadURL := strings.TrimRight(externalBaseURLFromContext(ctx), "/") + "/api/v1/mcp/upload-image"
	return nil, &createUploadTicketOutput{
		UploadURL:        uploadURL,
		Ticket:           ticket,
		MaxFiles:         maxFiles,
		ExpiresInSeconds: int(uploadTicketTTL.Seconds()),
		CurlExample:      fmt.Sprintf(`curl -sS -X POST -H "X-Upload-Ticket: %s" -F "file=@image.webp" "%s"`, ticket, uploadURL),
	}, nil
}

func writeJSONError(w http.ResponseWriter, status int, code, msg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{
		"error":   code,
		"message": msg,
	})
}

func extractUploadTicket(r *http.Request) string {
	if t := strings.TrimSpace(r.Header.Get("X-Upload-Ticket")); t != "" {
		return t
	}
	if auth := strings.TrimSpace(r.Header.Get("Authorization")); strings.HasPrefix(auth, "Bearer ") {
		if t := strings.TrimSpace(strings.TrimPrefix(auth, "Bearer ")); strings.HasPrefix(t, uploadTicketPrefix) {
			return t
		}
	}
	return ""
}

// NewUploadTicketHandler 处理通过短期上传票据直传本地图片的 HTTP 接口（POST /api/v1/mcp/upload-image）
func NewUploadTicketHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeJSONError(w, http.StatusMethodNotAllowed, "method_not_allowed", "use POST with multipart/form-data")
			return
		}
		ticket := extractUploadTicket(r)
		if !strings.HasPrefix(ticket, uploadTicketPrefix) {
			writeJSONError(w, http.StatusUnauthorized, "invalid_upload_ticket", "missing or invalid X-Upload-Ticket header")
			return
		}

		var payload uploadTicketPayload
		found, err := sharedstate.GetJSON(uploadTicketKeyPrefix+ticket, &payload)
		if err != nil {
			writeJSONError(w, http.StatusInternalServerError, "ticket_lookup_failed", "failed to verify upload ticket")
			return
		}
		if !found || payload.UserID == 0 || time.Now().Unix() > payload.ExpiresAt {
			writeJSONError(w, http.StatusUnauthorized, "upload_ticket_expired", "upload ticket is invalid or expired")
			return
		}

		// 原子递增已用次数，多副本并发上传时严格不超过 MaxFiles（不提前删除主键，保证超限明确返回 upload_ticket_exhausted）
		used, err := sharedstate.Current().Incr(uploadTicketUsedPrefix+ticket, uploadTicketTTL)
		if err != nil {
			writeJSONError(w, http.StatusInternalServerError, "ticket_counter_failed", "failed to consume upload ticket")
			return
		}
		if int(used) > payload.MaxFiles {
			writeJSONError(w, http.StatusUnauthorized, "upload_ticket_exhausted", "upload ticket usage limit exceeded")
			return
		}

		// 复核用户仍存在且未被禁用，避免解析大请求体后在业务层报 500
		user, err := repo.User.GetUserByID(payload.UserID)
		if err != nil || user == nil || user.Disabled || user.IsAI {
			writeJSONError(w, http.StatusUnauthorized, "user_unavailable", "ticket owner is unavailable or disabled")
			return
		}

		if !checkUploadRateLimit(user) {
			writeJSONError(w, http.StatusTooManyRequests, "too_many_requests", "upload rate limit exceeded")
			return
		}

		// 限制请求体总大小（图片 10 MiB + multipart 封装冗余 1 MiB）
		maxBodySize := int64(maxImageSize + (1 << 20))
		if r.ContentLength > maxBodySize {
			writeJSONError(w, http.StatusRequestEntityTooLarge, "image_too_large", fmt.Sprintf("image is larger than %d MiB", maxImageSize>>20))
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, maxBodySize)
		if err := r.ParseMultipartForm(uploadMultipartMemoryCap); err != nil {
			var maxBytesErr *http.MaxBytesError
			if errors.As(err, &maxBytesErr) {
				writeJSONError(w, http.StatusRequestEntityTooLarge, "image_too_large", fmt.Sprintf("image is larger than %d MiB", maxImageSize>>20))
				return
			}
			writeJSONError(w, http.StatusBadRequest, "invalid_multipart", "failed to parse multipart/form-data")
			return
		}
		if r.MultipartForm != nil {
			defer func() { _ = r.MultipartForm.RemoveAll() }()
		}

		file, header, err := r.FormFile("file")
		if err != nil {
			writeJSONError(w, http.StatusBadRequest, "missing_file", "multipart field 'file' is required")
			return
		}
		defer file.Close()

		if header.Size <= 0 {
			writeJSONError(w, http.StatusBadRequest, "invalid_image", "image is empty")
			return
		}
		if header.Size > maxImageSize {
			writeJSONError(w, http.StatusRequestEntityTooLarge, "image_too_large", fmt.Sprintf("image is larger than %d MiB", maxImageSize>>20))
			return
		}

		// 仅读取前 512 字节嗅探魔数，随后 Seek 回起点流式写入存储，避免双倍内存缓冲
		var sniff [512]byte
		n, err := io.ReadFull(file, sniff[:])
		if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
			writeJSONError(w, http.StatusBadRequest, "read_failed", "failed to read uploaded file")
			return
		}
		mimeType, err := validateImageBytes(sniff[:n])
		if err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid_image", err.Error())
			return
		}
		if _, err := file.Seek(0, io.SeekStart); err != nil {
			writeJSONError(w, http.StatusInternalServerError, "read_failed", "failed to rewind uploaded file")
			return
		}

		rawName := strings.TrimSpace(r.FormValue("filename"))
		if rawName == "" {
			rawName = header.Filename
		}
		name := normalizeImageFilename(rawName, mimeType)

		uploadCtx := ctxutils.WithUserCache(context.WithValue(r.Context(), "user_id", user.ID))
		out, err := saveUploadedStream(uploadCtx, name, header.Size, mimeType, file)
		if err != nil {
			writeJSONError(w, http.StatusInternalServerError, "save_failed", err.Error())
			return
		}

		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_ = json.NewEncoder(w).Encode(out)
	})
}

func registerFileTools(server *mcp.Server) {
	mcp.AddTool(server, &mcp.Tool{
		Name: "create_image_upload_ticket",
		Description: "Create a short-lived (5 min) HTTP upload ticket for uploading local image files via curl/HTTP multipart POST without sending base64 through LLM tokens (requires files:write). " +
			"PREFERRED for local files and batch uploads (pass max_files up to 50 for a batch). " +
			"Compress static JPEG/PNG images locally to WebP before uploading (quality 78-85, scale down only if wider than 1920px for body images or 2560px for covers/banners; keep GIF and animated WebP/APNG as-is). " +
			"Preferred local tools: cwebp (`cwebp -q 78 -m 6 -sharp_yuv in.png -o out.webp`, add `-resize 1920 0` only when wider than 1920px), ffmpeg, ImageMagick (`magick`), Python Pillow, or Node sharp.",
		Annotations: &mcp.ToolAnnotations{Title: "Create image upload ticket", DestructiveHint: boolPtr(false), IdempotentHint: false, OpenWorldHint: boolPtr(false)},
	}, createImageUploadTicket)

	mcp.AddTool(server, &mcp.Tool{
		Name: "upload_image",
		Description: "Upload an image (PNG, JPEG, GIF or WebP, at most 10 MiB) and get its URL for use in post content or as a cover. Requires files:write. " +
			"Choose the lowest-token method: (1) for local files or batch uploads when shell/HTTP is available, call create_image_upload_ticket instead and upload via multipart POST (zero base64 tokens); " +
			"(2) for an existing public image URL, pass source_url so the server fetches and stores it directly; " +
			"(3) use data_base64 only as a fallback for small images (<32 KiB) when neither (1) nor (2) is possible. " +
			"The server stores bytes as-is without re-encoding; compress static JPEG/PNG locally to WebP (quality 78-85, scale down only if wider than 1920px for body or 2560px for cover; keep GIF and animated WebP/APNG as-is).",
		Annotations: &mcp.ToolAnnotations{Title: "Upload image", DestructiveHint: boolPtr(false), IdempotentHint: true, OpenWorldHint: boolPtr(true)},
	}, uploadImage)
}
