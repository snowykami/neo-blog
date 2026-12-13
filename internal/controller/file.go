package v1

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/sirupsen/logrus"
	"github.com/snowykami/neo-blog/internal/ctxutils"
	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/service"
	"github.com/snowykami/neo-blog/internal/storage"
	"github.com/snowykami/neo-blog/internal/tasks"
	"github.com/snowykami/neo-blog/pkg/cache"
	"github.com/snowykami/neo-blog/pkg/constant"
	"github.com/snowykami/neo-blog/pkg/errs"
	"github.com/snowykami/neo-blog/pkg/resps"
	"github.com/snowykami/neo-blog/pkg/utils"
)

const (
	userMaxUploadSize = 10 << 20 // 普通用户单个文件上传上限
	maxCachedFileSize = 8 << 20  // 超过该大小的文件不进入内存缓存，直接流式输出
)

type FileController struct{}

func NewFileController() *FileController {
	return &FileController{}
}

var allowedUserImageMimeTypes = []string{
	"image/png",
	"image/jpeg",
	"image/gif",
	"image/webp",
	"image/avif",
}

func isAvifFtypBox(head []byte) bool {
	if len(head) < 12 || string(head[4:8]) != "ftyp" {
		return false
	}
	major := string(head[8:12])
	if major == "avif" || major == "avis" {
		return true
	}
	if major != "mif1" || len(head) < 20 {
		return false
	}
	limit := min(len(head), 64)
	if boxSize := int(uint32(head[0])<<24 | uint32(head[1])<<16 | uint32(head[2])<<8 | uint32(head[3])); boxSize >= 16 && boxSize < limit {
		limit = boxSize
	}
	for offset := 16; offset+4 <= limit; offset += 4 {
		brand := string(head[offset : offset+4])
		if brand == "avif" || brand == "avis" {
			return true
		}
	}
	return false
}

func sniffFileContentType(head []byte) string {
	// ISO BMFF AVIF 魔数（主品牌 avif / avis，或 mif1 兼容品牌列表含 avif / avis）
	if isAvifFtypBox(head) {
		return "image/avif"
	}
	sniffed := http.DetectContentType(head)
	if idx := strings.IndexByte(sniffed, ';'); idx >= 0 {
		sniffed = strings.TrimSpace(sniffed[:idx])
	}
	return sniffed
}

func (f *FileController) UploadFileStream(ctx context.Context, c *app.RequestContext) {
	// 获取文件信息
	req := &dto.FileUploadReq{}
	if err := c.BindAndValidate(req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	isPrivileged := ctxutils.IsEditor(ctx) || ctxutils.IsAdmin(ctx)
	if !isPrivileged {
		userID, ok := ctxutils.GetCurrentUserID(ctx)
		if !ok {
			resps.Error(c, errs.NewUnauthorized("login_required"))
			return
		}
		if !utils.AllowRequest(fmt.Sprintf("file_upload_user:%d", userID), 20, time.Minute) {
			resps.Error(c, errs.NewTooManyRequests("too_many_requests"))
			return
		}
	}
	// 请求体为流式读取，解析表单前先按 Content-Length 拒绝超限上传，避免大文件落盘
	maxBody := utils.Env.GetAsInt(constant.EnvKeyMaxRequestBodySize, constant.DefaultMaxRequestBodySize)
	if !isPrivileged {
		maxBody = userMaxUploadSize + 1<<20 // 预留表单字段的开销
	}
	if c.Request.Header.ContentLength() > maxBody {
		resps.Error(c, errs.New(413, "file_too_large", nil))
		return
	}
	// 只有管理员可以指定存储提供者，其他用户统一使用默认存储
	if !(req.ProviderID == 0 || ctxutils.IsAdmin(ctx)) {
		resps.Forbidden(c, resps.ErrForbidden)
		return
	}
	file, err := c.FormFile("file")
	if err != nil {
		resps.Error(c, errs.NewBadRequest("failed_to_read_file").WithCause(err))
		return
	}
	mimeType := f.getContentType(file.Filename)
	// 普通用户只能上传有限大小的图片（头像、评论配图等），编辑和管理员不受限
	if !isPrivileged {
		if !strings.HasPrefix(mimeType, "image/") || mimeType == "image/svg+xml" {
			resps.BadRequest(c, "unsupported_file_type")
			return
		}
		if file.Size > userMaxUploadSize {
			resps.BadRequest(c, "file_too_large")
			return
		}
	}

	// 打开文件并读取前 512 字节做魔数嗅探，防止把 HTML/SVG/脚本伪装成图片后缀绕过校验或直连沙箱
	src, err := file.Open()
	if err != nil {
		resps.Error(c, errs.NewBadRequest("failed_to_open_file").WithCause(err))
		return
	}
	defer src.Close()

	var headBuf [512]byte
	n, readErr := io.ReadFull(src, headBuf[:])
	if readErr != nil && !errors.Is(readErr, io.EOF) && !errors.Is(readErr, io.ErrUnexpectedEOF) {
		resps.Error(c, errs.NewBadRequest("failed_to_read_file").WithCause(readErr))
		return
	}
	if n == 0 {
		resps.BadRequest(c, "empty_file")
		return
	}
	sniffed := sniffFileContentType(headBuf[:n])
	if !isPrivileged {
		if !slices.Contains(allowedUserImageMimeTypes, sniffed) {
			resps.BadRequest(c, "unsupported_file_type")
			return
		}
		mimeType = sniffed
	} else if utils.DirectSafeContentType(mimeType) && strings.HasPrefix(mimeType, "image/") && !slices.Contains(allowedUserImageMimeTypes, sniffed) && !(mimeType == "image/x-icon" && (sniffed == "image/x-icon" || sniffed == "image/vnd.microsoft.icon")) {
		// 编辑或管理员上传的文件若声称为可直连光栅图片（含 .ico），但魔数实际为 HTML/XML/脚本等，回退为嗅探出的真实类型走隔离响应头
		mimeType = sniffed
	}
	if _, err := src.Seek(0, io.SeekStart); err != nil {
		resps.Error(c, errs.NewBadRequest("failed_to_read_file").WithCause(err))
		return
	}

	saved, svcerr := service.NewFileService().SaveFile(ctx, &service.SaveFileInput{
		Name:       req.Name,
		Group:      req.Group,
		ProviderID: req.ProviderID,
		Size:       file.Size,
		MimeType:   mimeType,
		Src:        src,
	})
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, "文件上传成功", map[string]any{
		"hash": saved.Hash,
		"id":   saved.ID,
		"url":  saved.URL,
	})
}

func (f *FileController) GetFile(ctx context.Context, c *app.RequestContext) {
	fileId := ctxutils.GetIDParam(c).Uint
	fileName := c.Param("filename") // 此处的filename是请求时传入的文件名，可以整治浏览器直接访问时响应id作为文件名的情况
	fileModel, svcerr := service.NewFileService().GetFileCached(fileId)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}

	// 响应类型只取上传时记录的类型，不受请求中的文件名影响，避免把上传内容当作 HTML 渲染
	contentType := fileModel.MimeType
	if contentType == "" {
		contentType = f.getContentType(fileModel.Name)
	}
	if fileName != "" {
		fileModel.Name = fileName // 使用请求中的文件名，避免浏览器下载时文件名为id
	}
	inline := utils.InlineContentType(contentType)
	if !inline {
		contentType = "application/octet-stream"
	}
	// 可直连的存储（配置了公开地址的 S3）：可直接显示的类型跳转到对象的公开地址，浏览器直接向存储（CDN）读取，不经后端转发；
	// 跳转目标只在换存储时变化（迁移不删除源对象），可缓存一天。附件仍经后端返回（带下载文件名、按二进制下载），
	// SVG 也经后端返回（附带禁止执行脚本的 CSP）；请求带 proxy=1 时跳过跳转（如 Next.js /_next/image 内部抓图不允许 3xx）
	if c.Query("proxy") != "1" && utils.DirectSafeContentType(contentType) {
		if provider, ok := storage.GetStorageProvider(fileModel.ProviderID); ok && !provider.IsProxy() {
			if url, err := provider.GetURL(ctx, filepath.Join(utils.FilePath(fileModel.Hash)), 0); err == nil {
				c.Header("Cache-Control", "public, max-age=86400")
				c.Redirect(http.StatusFound, []byte(url))
				return
			}
		}
	}
	etag := fmt.Sprintf("\"%s\"", fileModel.Hash)
	// 文件 id 对应的内容不会变化（按内容哈希存储），可长期缓存
	c.Header("Cache-Control", "public, max-age=31536000, immutable")
	c.Header("ETag", etag)
	c.Header("Accept-Ranges", "bytes")
	if match := string(c.GetHeader("If-None-Match")); match != "" && (match == etag || match == "*") {
		c.SetStatusCode(304)
		return
	}
	setHeaders := func(size int64, cacheStatus string) {
		c.Header("Content-Length", fmt.Sprintf("%d", size))
		c.Header("Content-Disposition", f.buildContentDisposition(fileModel.Name, inline))
		c.Header("X-Cache-Status", cacheStatus)
		c.Header("X-Content-Type-Options", "nosniff")
		// 直接打开文件时禁止执行脚本（如 SVG 内嵌脚本）；PDF 预览在沙箱中无法加载，单独放行
		if contentType != "application/pdf" {
			c.Header("Content-Security-Policy", "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox")
		}
	}

	// HEAD 请求只需元数据响应头（如前端资产字段解析 Content-Disposition 文件名），无需从存储读取文件流
	if string(c.Request.Method()) == http.MethodHead {
		setHeaders(fileModel.Size, "HEAD")
		c.Header("Content-Type", contentType)
		c.Status(http.StatusOK)
		return
	}

	rangeHeader := string(c.GetHeader("Range"))

	// 尝试从缓存中获取文件内容（Range 请求直接走存储，按需读取）
	fileCache := cache.GetFileCache()
	if cachedData, found := fileCache.Get(fileId); found && rangeHeader == "" {
		logrus.Debugf("文件从缓存中获取, fileId: %d", fileId)
		setHeaders(int64(len(cachedData)), "HIT")
		c.Data(200, contentType, cachedData)
		return
	}

	provider, ok := storage.GetStorageProvider(fileModel.ProviderID)
	if !ok {
		resps.Error(c, errs.NewBadRequest("storage_provider_not_found"))
		return
	}

	filePath := filepath.Join(utils.FilePath(fileModel.Hash))

	// 单段 Range 请求：先 Stat 获取总长度再按需范围读取，避免从头拉取大文件流
	if rangeHeader != "" {
		info, activeProvider, fellBack, err := service.StatWithMirrorFallback(ctx, fileModel.ProviderID, provider, filePath)
		if err != nil {
			resps.Error(c, errs.Internal("failed_to_open_file", err))
			return
		}
		size := info.Size()
		start, end, ok := parseByteRange(rangeHeader, size)
		if !ok {
			c.Header("Content-Range", fmt.Sprintf("bytes */%d", size))
			c.SetStatusCode(416)
			return
		}
		length := end - start + 1
		rangeFile, err := activeProvider.OpenRange(ctx, filePath, start, length)
		if err != nil {
			resps.Error(c, errs.Internal("failed_to_read_file", err))
			return
		}
		setHeaders(length, "MISS")
		if fellBack {
			c.Header("X-Storage-Fallback", "1")
		}
		c.Header("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, size))
		c.SetStatusCode(206)
		c.SetContentType(contentType)
		c.SetBodyStream(&limitedReadCloser{Reader: io.LimitReader(rangeFile, length), Closer: rangeFile}, int(length))
		return
	}

	readableFile, fellBack, err := service.OpenWithMirrorFallback(ctx, fileModel.ProviderID, provider, filePath)
	if err != nil {
		resps.Error(c, errs.Internal("failed_to_open_file", err))
		return
	}
	size := readableFile.Size()
	setHeaders(size, "MISS")
	if fellBack {
		c.Header("X-Storage-Fallback", "1")
	}

	// 大文件直接流式输出，不读入内存；流读取完毕后由框架关闭文件
	if size > maxCachedFileSize {
		c.SetContentType(contentType)
		c.SetBodyStream(readableFile, int(size))
		return
	}
	defer readableFile.Close() // 确保文件关闭，避免资源泄漏

	// 小文件读取到内存，用于缓存
	fileData, err := io.ReadAll(readableFile)
	if err != nil {
		resps.Error(c, errs.Internal("failed_to_read_file", err))
		return
	}

	// 将文件内容放入缓存
	fileCache.Put(fileId, fileData)
	logrus.Debugf("文件已缓存, fileId: %d, size: %d bytes", fileId, len(fileData))

	// 返回文件内容
	c.Data(200, contentType, fileData)
}

func (f *FileController) ListFiles(ctx context.Context, c *app.RequestContext) {
	// 资产库列表：默认仅本人文件，管理员可通过 scope=all 查看全部
	var req dto.FileListReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	files, total, svcerr := service.NewFileService().ListFiles(ctx, &req)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, "获取文件列表成功", map[string]any{
		"files": func() []map[string]any {
			dtos := make([]map[string]any, 0, len(files))
			for _, file := range files {
				dtos = append(dtos, file.ToDto())
			}
			return dtos
		}(),
		"total": total,
	})
}

func (f *FileController) DeleteFile(ctx context.Context, c *app.RequestContext) {
	fileId := ctxutils.GetIDParam(c).Uint
	if svcerr := service.NewFileService().DeleteFile(ctx, fileId); svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, "文件删除成功", nil)
}

func (f *FileController) CreateStorageProvider(ctx context.Context, c *app.RequestContext) {
	var req model.StorageProviderModelAndDto
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	if req.Name == "" || !slices.Contains(storage.SupportedProviderTypes, req.Type) {
		resps.BadRequest(c, "invalid_storage_provider")
		return
	}
	if svcerr := service.CreateStorageProvider(&req); svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	if err := tasks.StorageProvidersChanged(); err != nil {
		resps.Error(c, errs.Internal("failed_to_reload_storage_providers", err))
		return
	}
	req.SanitizeSecrets()
	resps.Ok(c, "存储提供者创建成功", req)
}

func (f *FileController) UpdateStorageProvider(ctx context.Context, c *app.RequestContext) {
	id := ctxutils.GetIDParam(c).Uint
	var req model.StorageProviderModelAndDto
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	if req.Name == "" || !slices.Contains(storage.SupportedProviderTypes, req.Type) {
		resps.BadRequest(c, "invalid_storage_provider")
		return
	}

	if svcerr := service.UpdateStorageProvider(id, &req); svcerr != nil {
		resps.Error(c, svcerr)
		return
	}

	if err := tasks.StorageProvidersChanged(); err != nil {
		resps.Error(c, errs.Internal("failed_to_reload_storage_providers", err))
		return
	}
	req.SanitizeSecrets()
	resps.Ok(c, "存储提供者更新成功", req)
}

func (f *FileController) DeleteStorageProvider(ctx context.Context, c *app.RequestContext) {
	id := ctxutils.GetIDParam(c).Uint
	// 迁移中、仍有文件或 HTML 页面的存储不能删除
	if svcerr := service.DeleteStorageProvider(id); svcerr != nil {
		resps.Error(c, svcerr)
		return
	}

	if err := tasks.StorageProvidersChanged(); err != nil {
		resps.Error(c, errs.Internal("failed_to_reload_storage_providers", err))
		return
	}
	resps.Ok(c, "存储提供者删除成功", nil)
}

func (f *FileController) BatchDeleteFiles(ctx context.Context, c *app.RequestContext) {
	ids := c.Query("ids")
	if ids == "" {
		resps.BadRequest(c, "missing_request_parameters")
		return
	}
	idStrs := strings.Split(ids, ",")
	idUints := make([]uint, 0, len(idStrs))
	for _, idStr := range idStrs {
		id, err := strconv.ParseUint(idStr, 10, 64)
		if err != nil {
			resps.Error(c, errs.NewBadRequest(resps.ErrParamInvalid).WithField("ids", idStr))
			return
		}
		idUints = append(idUints, uint(id))
	}

	if svcerr := service.NewFileService().BatchDeleteFiles(ctx, idUints); svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, "文件批量删除成功", nil)
}

func (f *FileController) ListStorageProviders(ctx context.Context, c *app.RequestContext) {
	providers, usage, svcerr := service.ListStorageProviders()
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, "存储提供者列表", map[string]any{"providers": providers, "usage": usage})
}

// TestStorageProvider 测试存储提供者连通性与读写删凭据权限（支持保存前直接测试表单配置，也支持传入已有 id 沿用已存密钥）
func (f *FileController) TestStorageProvider(ctx context.Context, c *app.RequestContext) {
	var req model.StorageProviderModelAndDto
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	if !slices.Contains(storage.SupportedProviderTypes, req.Type) {
		resps.BadRequest(c, "invalid_storage_provider")
		return
	}
	resp, svcerr := service.TestStorageProvider(ctx, &req)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, "存储连接测试成功", resp)
}

// StartStorageMigration 发起存储迁移（后台执行）
func (f *FileController) StartStorageMigration(ctx context.Context, c *app.RequestContext) {
	var req dto.StorageMigrationReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	status, svcerr := service.StartStorageMigration(&req)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, "存储迁移已开始", status)
}

// GetStorageMigration 最近一次存储迁移的进度
func (f *FileController) GetStorageMigration(ctx context.Context, c *app.RequestContext) {
	status, svcerr := service.GetStorageMigrationStatus()
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, "存储迁移进度", map[string]any{"migration": status})
}

// CancelStorageMigration 取消运行中的存储迁移
func (f *FileController) CancelStorageMigration(ctx context.Context, c *app.RequestContext) {
	if svcerr := service.CancelStorageMigration(); svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, "已请求取消存储迁移", nil)
}

// StartStorageMirrorSync 发起从存储全量补齐同步（后台执行）
func (f *FileController) StartStorageMirrorSync(ctx context.Context, c *app.RequestContext) {
	var req dto.StorageMirrorSyncReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	status, svcerr := service.StartStorageMirrorSync(&req)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, "存储备份同步已开始", status)
}

// GetStorageMirrorSync 最近一次从存储补齐同步的进度
func (f *FileController) GetStorageMirrorSync(ctx context.Context, c *app.RequestContext) {
	status, svcerr := service.GetStorageMirrorSyncStatus()
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, "存储备份同步进度", map[string]any{"sync": status})
}

// CancelStorageMirrorSync 取消运行中的从存储补齐同步
func (f *FileController) CancelStorageMirrorSync(ctx context.Context, c *app.RequestContext) {
	if svcerr := service.CancelStorageMirrorSync(); svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, "已请求取消存储备份同步", nil)
}

// limitedReadCloser 限制读取长度，读取完毕后由框架关闭底层文件
type limitedReadCloser struct {
	io.Reader
	io.Closer
}

// parseByteRange 解析单段 Range 头（bytes=start-end、bytes=start-、bytes=-suffix），多段或越界返回 false
func parseByteRange(header string, size int64) (start, end int64, ok bool) {
	spec, found := strings.CutPrefix(header, "bytes=")
	if !found || strings.Contains(spec, ",") || size <= 0 {
		return 0, 0, false
	}
	startStr, endStr, found := strings.Cut(strings.TrimSpace(spec), "-")
	if !found {
		return 0, 0, false
	}
	if startStr == "" {
		// 后缀范围：最后 N 个字节
		suffix, err := strconv.ParseInt(endStr, 10, 64)
		if err != nil || suffix <= 0 {
			return 0, 0, false
		}
		if suffix > size {
			suffix = size
		}
		return size - suffix, size - 1, true
	}
	start, err := strconv.ParseInt(startStr, 10, 64)
	if err != nil || start < 0 || start >= size {
		return 0, 0, false
	}
	end = size - 1
	if endStr != "" {
		if end, err = strconv.ParseInt(endStr, 10, 64); err != nil || end < start {
			return 0, 0, false
		}
		if end > size-1 {
			end = size - 1
		}
	}
	return start, end, true
}

// isInlineContentType 只有图片、音视频、PDF 和纯文本允许在浏览器内直接打开，其余一律作为附件下载
// SVG 虽然按图片内联展示，但响应带有 CSP sandbox，内嵌脚本不会执行
func (f *FileController) getContentType(filename string) string {
	ext := strings.ToLower(filepath.Ext(filename))
	contentTypes := map[string]string{
		".jpg":  "image/jpeg",
		".jpeg": "image/jpeg",
		".png":  "image/png",
		".gif":  "image/gif",
		".webp": "image/webp",
		".avif": "image/avif",
		".ico":  "image/x-icon",
		".svg":  "image/svg+xml",
		".mp4":  "video/mp4",
		".webm": "video/webm",
		".avi":  "video/x-msvideo",
		".mov":  "video/quicktime",
		".mp3":  "audio/mpeg",
		".wav":  "audio/wav",
		".flac": "audio/flac",
		".pdf":  "application/pdf",
		".txt":  "text/plain; charset=utf-8",
		".html": "text/html; charset=utf-8",
		".css":  "text/css; charset=utf-8",
		".js":   "application/javascript; charset=utf-8",
		".json": "application/json; charset=utf-8",
		".xml":  "application/xml; charset=utf-8",
		".zip":  "application/zip",
		".rar":  "application/x-rar-compressed",
		".7z":   "application/x-7z-compressed",
	}

	if contentType, exists := contentTypes[ext]; exists {
		return contentType
	}
	return "application/octet-stream"
}

func (f *FileController) buildContentDisposition(fileName string, inline bool) string {
	disposition := "attachment"
	if inline {
		disposition = "inline"
	}
	// 如果文件名只包含ASCII字符（排除引号和控制字符，避免响应头注入）
	if utf8.ValidString(fileName) && isASCII(fileName) && !strings.ContainsAny(fileName, "\"\\\r\n") {
		return fmt.Sprintf("%s; filename=\"%s\"", disposition, fileName)
	}

	// 如果包含非ASCII字符，使用RFC5987编码（url.PathEscape 不转义分号，需显式编码避免截断参数）
	encodedName := strings.ReplaceAll(url.PathEscape(fileName), ";", "%3B")
	return fmt.Sprintf("%s; filename*=UTF-8''%s", disposition, encodedName)
}

func isASCII(s string) bool {
	for _, r := range s {
		if r > 127 {
			return false
		}
	}
	return true
}
