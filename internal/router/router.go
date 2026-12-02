package router

import (
	"context"
	"net"
	"net/http"
	"strings"
	"sync/atomic"
	"time"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/cloudwego/hertz/pkg/app/middlewares/server/recovery"
	"github.com/cloudwego/hertz/pkg/app/server"
	"github.com/sirupsen/logrus"
	controller "github.com/snowykami/neo-blog/internal/controller"
	"github.com/snowykami/neo-blog/internal/ctxutils"
	"github.com/snowykami/neo-blog/internal/middleware"
	"github.com/snowykami/neo-blog/internal/repo"
	"github.com/snowykami/neo-blog/internal/router/apiv1"
	"github.com/snowykami/neo-blog/internal/service"
	"github.com/snowykami/neo-blog/pkg/constant"
	"github.com/snowykami/neo-blog/pkg/resps"
	"github.com/snowykami/neo-blog/pkg/utils"
)

var h *server.Hertz

// shuttingDown 收到退出信号后置为 true，就绪检查随即失败
var shuttingDown atomic.Bool

const (
	defaultShutdownDelay = 10 * time.Second // 收到退出信号到开始关停 HTTP 服务的等待时间（覆盖 K8s readinessProbe 摘流窗口）
	readyzTimeout        = 2 * time.Second
)

// Run 启动 HTTP 服务并阻塞，直到服务出错或 ctx 结束；ctx 结束（收到退出信号）后优雅关停再返回
func Run(ctx context.Context) error {
	if utils.IsDevMode {
		logrus.Infoln("Running in development mode")
	} else {
		logrus.Infoln("Running in production mode")
	}
	// 退出信号由调用方经 ctx 统一接收，Hertz 不再自行监听
	var runErr error
	h.SetCustomSignalWaiter(func(errCh chan error) error {
		select {
		case <-ctx.Done():
			// 先让就绪检查失败，等负载均衡把本实例摘掉后再关停，滚动更新时请求不会打到正在关闭的实例
			shuttingDown.Store(true)
			if delay := shutdownDelay(); delay > 0 {
				logrus.Infof("shutting down in %s", delay)
				time.Sleep(delay)
			}
			// 编辑事件流与站内通知 SSE 是长连接，不会自行结束：先结束它们，客户端随即重连到其他实例，也不拖慢关停
			service.CloseEditEventStreams()
			service.CloseNotificationStreams()
			return nil
		case runErr = <-errCh:
			return runErr
		}
	})
	h.Spin()
	return runErr
}

func init() {
	h = server.New(
		server.WithHostPorts(":"+utils.Env.Get("PORT", "8888")),
		server.WithMaxRequestBodySize(utils.Env.GetAsInt(constant.EnvKeyMaxRequestBodySize, constant.DefaultMaxRequestBodySize)),
		// 流式读取请求体：上传大文件时由 multipart 解析落盘，不再整体缓存在内存中
		server.WithStreamBody(true),
		// 客户端断开长连接（通知 SSE、编辑事件流）时立即取消请求 ctx，避免僵尸流长期占用连接名额
		server.WithSenseClientDisconnection(true),
	)
	// 收紧可信反向代理网段：Hertz 默认信任 0.0.0.0/0 与 ::/0，且内置 ClientIPWithOption 仅取第一条 X-Forwarded-For 头
	h.SetClientIPFunc(buildClientIPFunc(parseTrustedProxyCIDRs(utils.Env.Get(constant.EnvKeyTrustedProxies, ""))))
	// 用 logrus.WithContext(ctx) 写的日志自动带上请求 ID
	logrus.AddHook(ctxutils.RequestIDLogHook{})
	// 请求 ID 与访问日志注册在最外层：panic 时也能记下 recovery 写出的 500，recovery 与错误报告拿到的 ctx 已带请求 ID
	// panic 与 5xx 记为后端错误报告，可在控制台查看
	// 压缩注册在文件链接改写之前：先等其他中间件处理完响应体，再整体压缩
	h.Use(
		middleware.UseRequestLog(),
		recovery.Recovery(recovery.WithRecoveryHandler(middleware.RecoveryHandler)),
		middleware.UseCompress(),
		middleware.UseTrack(),
		middleware.UseErrorReport(),
		middleware.UseCookieCSRF(),
		middleware.UseFileLinks(),
	)
	apiv1.RegisterRoutes(h)
	RegisterWellKnownRoutes(h)
	// Prometheus 指标：只在设置了 METRICS_TOKEN 时可用（Bearer 鉴权），否则 404；不经前端转发，由 Prometheus 直接按实例抓取
	h.GET("/metrics", controller.Metrics.Prometheus)
	// 存活检查：进程能响应即可，不依赖数据库，避免数据库抖动时实例被反复重启
	h.GET("/healthz", func(ctx context.Context, c *app.RequestContext) {
		resps.Ok(c, "ok", nil)
	})
	h.GET("/readyz", readyz)
}

// RegisterWellKnownRoutes 注册 OAuth 2.1 受保护资源与授权服务器元数据发现端点（RFC 9728 & RFC 8414）
func RegisterWellKnownRoutes(srv *server.Hertz) {
	corsGet := middleware.UsePublicCORS("GET", "HEAD", "OPTIONS")
	wk := srv.Group("/.well-known")
	wk.Use(corsGet)
	{
		wk.GET("/oauth-protected-resource", controller.OAuth.ProtectedResourceMetadata)
		wk.HEAD("/oauth-protected-resource", controller.OAuth.ProtectedResourceMetadata)
		wk.OPTIONS("/oauth-protected-resource", corsGet)
		wk.GET("/oauth-protected-resource/*filepath", controller.OAuth.ProtectedResourceMetadata)
		wk.HEAD("/oauth-protected-resource/*filepath", controller.OAuth.ProtectedResourceMetadata)
		wk.OPTIONS("/oauth-protected-resource/*filepath", corsGet)

		wk.GET("/oauth-authorization-server", controller.OAuth.AuthorizationServerMetadata)
		wk.HEAD("/oauth-authorization-server", controller.OAuth.AuthorizationServerMetadata)
		wk.OPTIONS("/oauth-authorization-server", corsGet)
		wk.GET("/oauth-authorization-server/*filepath", controller.OAuth.AuthorizationServerMetadata)
		wk.HEAD("/oauth-authorization-server/*filepath", controller.OAuth.AuthorizationServerMetadata)
		wk.OPTIONS("/oauth-authorization-server/*filepath", corsGet)
	}
}

// readyz 就绪检查：正在关停或连不上数据库时返回 503，负载均衡据此不再把请求转给本实例；
// 新实例在数据库迁移完成、开始监听后才会就绪，滚动更新时配置有误的新实例不会接到请求
func readyz(ctx context.Context, c *app.RequestContext) {
	if shuttingDown.Load() {
		resps.Custom(c, http.StatusServiceUnavailable, "shutting_down", nil)
		return
	}
	pingCtx, cancel := context.WithTimeout(ctx, readyzTimeout)
	defer cancel()
	if err := repo.Ping(pingCtx); err != nil {
		logrus.Warnf("readyz: database unavailable: %v", err)
		resps.Custom(c, http.StatusServiceUnavailable, "database_unavailable", nil)
		return
	}
	resps.Ok(c, "ok", nil)
}

// shutdownDelay 收到退出信号后等待多久再关停 HTTP 服务（SHUTDOWN_DELAY_SECONDS，开发模式默认不等待）
func shutdownDelay() time.Duration {
	def := defaultShutdownDelay
	if utils.IsDevMode {
		def = 0
	}
	return time.Duration(utils.Env.GetAsInt(constant.EnvKeyShutdownDelaySeconds, int(def/time.Second))) * time.Second
}

// defaultTrustedProxyCIDRs 默认仅信任回环与 RFC1918/ULA 私网反代（兼容本机 Nginx、Docker、K8s Ingress / Next.js），
// 防止公网直连或链路左侧伪造 X-Forwarded-For 绕过全站 IP 限流；可通过 TRUSTED_PROXIES 覆盖（设为 none 可完全禁用代理头）
var defaultTrustedProxyCIDRs = []string{
	"127.0.0.1/32",
	"::1/128",
	"10.0.0.0/8",
	"172.16.0.0/12",
	"192.168.0.0/16",
	"fc00::/7",
}

func parseTrustedProxyCIDRs(raw string) []*net.IPNet {
	trimmed := strings.TrimSpace(raw)
	if strings.EqualFold(trimmed, "none") {
		return nil
	}
	entries := defaultTrustedProxyCIDRs
	if trimmed != "" {
		entries = strings.Split(trimmed, ",")
	}
	out := make([]*net.IPNet, 0, len(entries))
	for _, item := range entries {
		s := strings.TrimSpace(item)
		if s == "" {
			continue
		}
		if strings.Contains(s, "/") {
			if _, ipNet, err := net.ParseCIDR(s); err == nil && ipNet != nil {
				out = append(out, ipNet)
				continue
			}
			logrus.Warnf("router: ignoring invalid TRUSTED_PROXIES CIDR %q", s)
			continue
		}
		if ip := net.ParseIP(s); ip != nil {
			if ip4 := ip.To4(); ip4 != nil {
				out = append(out, &net.IPNet{IP: ip4, Mask: net.CIDRMask(32, 32)})
			} else {
				out = append(out, &net.IPNet{IP: ip, Mask: net.CIDRMask(128, 128)})
			}
			continue
		}
		logrus.Warnf("router: ignoring invalid TRUSTED_PROXIES IP %q", s)
	}
	return out
}

func isTrustedProxyIP(ip net.IP, trustedCIDRs []*net.IPNet) bool {
	if ip == nil {
		return false
	}
	for _, cidr := range trustedCIDRs {
		if cidr.Contains(ip) {
			return true
		}
	}
	return false
}

func remoteAddrIP(c *app.RequestContext) string {
	addr := c.RemoteAddr()
	if addr == nil {
		return ""
	}
	raw := strings.TrimSpace(addr.String())
	if host, _, err := net.SplitHostPort(raw); err == nil {
		return strings.Trim(host, "[]")
	}
	return strings.Trim(raw, "[]")
}

// resolveClientIP 解析真实客户端 IP：
// 1. 仅当直连 remote 命中 trustedCIDRs 时才解析代理头，否则直接返回 remote；
// 2. 拼接全部 X-Forwarded-For 头（防止上游追加同名头时只读第一条被绕过），从右向左取首个非可信代理 IP；
// 3. 若无有效 X-Forwarded-For 再回退 X-Real-IP。
func resolveClientIP(remote string, xffHeaders []string, xri string, trustedCIDRs []*net.IPNet) string {
	remoteIP := net.ParseIP(remote)
	if len(trustedCIDRs) == 0 || !isTrustedProxyIP(remoteIP, trustedCIDRs) {
		return remote
	}
	if len(xffHeaders) > 0 {
		var parts []string
		for _, h := range xffHeaders {
			for _, seg := range strings.Split(h, ",") {
				if trimmed := strings.TrimSpace(seg); trimmed != "" {
					parts = append(parts, trimmed)
				}
			}
		}
		for i := len(parts) - 1; i >= 0; i-- {
			ip := net.ParseIP(strings.Trim(parts[i], "[]"))
			if ip == nil {
				return remote
			}
			if !isTrustedProxyIP(ip, trustedCIDRs) {
				return ip.String()
			}
		}
		if len(parts) > 0 {
			if ip := net.ParseIP(strings.Trim(parts[0], "[]")); ip != nil {
				return ip.String()
			}
		}
	}
	if trimmed := strings.TrimSpace(xri); trimmed != "" {
		if ip := net.ParseIP(strings.Trim(trimmed, "[]")); ip != nil {
			return ip.String()
		}
	}
	return remote
}

func buildClientIPFunc(trustedCIDRs []*net.IPNet) app.ClientIP {
	return func(c *app.RequestContext) string {
		return resolveClientIP(
			remoteAddrIP(c),
			c.Request.Header.GetAll("X-Forwarded-For"),
			c.Request.Header.Get("X-Real-IP"),
			trustedCIDRs,
		)
	}
}
