package router

import (
	"net/http"
	"path/filepath"
	"testing"

	"github.com/cloudwego/hertz/pkg/common/ut"
	"github.com/snowykami/neo-blog/internal/repo"
	"github.com/snowykami/neo-blog/pkg/constant"
)

// 探针：存活检查始终通过；就绪检查在数据库可用时通过，收到退出信号后失败，让负载均衡先摘掉本实例
func TestProbes(t *testing.T) {
	t.Setenv(constant.EnvKeyDBDriver, "sqlite")
	t.Setenv(constant.EnvKeyDBURL, "")
	t.Setenv(constant.EnvKeyDBPath, filepath.Join(t.TempDir(), "test.db"))
	if err := repo.InitDatabase(); err != nil {
		t.Fatalf("init database: %v", err)
	}
	status := func(path string) int {
		return ut.PerformRequest(h.Engine, http.MethodGet, path, nil).Result().StatusCode()
	}
	if got := status("/healthz"); got != http.StatusOK {
		t.Fatalf("healthz = %d", got)
	}
	if got := status("/readyz"); got != http.StatusOK {
		t.Fatalf("readyz = %d", got)
	}
	shuttingDown.Store(true)
	t.Cleanup(func() { shuttingDown.Store(false) })
	if got := status("/readyz"); got != http.StatusServiceUnavailable {
		t.Fatalf("readyz while shutting down = %d", got)
	}
	if got := status("/healthz"); got != http.StatusOK {
		t.Fatalf("healthz while shutting down = %d", got)
	}

	t.Setenv(constant.EnvKeyShutdownDelaySeconds, "3")
	if got := shutdownDelay(); got.Seconds() != 3 {
		t.Fatalf("shutdown delay = %s", got)
	}
}

func TestParseTrustedProxyCIDRs(t *testing.T) {
	if got := parseTrustedProxyCIDRs(""); len(got) != len(defaultTrustedProxyCIDRs) {
		t.Fatalf("empty should return defaults, got %d", len(got))
	}
	if got := parseTrustedProxyCIDRs("none"); got != nil {
		t.Fatalf("none should return nil, got %v", got)
	}
	if got := parseTrustedProxyCIDRs("NONE"); got != nil {
		t.Fatalf("NONE should return nil, got %v", got)
	}
	got := parseTrustedProxyCIDRs("203.0.113.10, 198.51.100.0/24, invalid-cidr, 2001:db8::1")
	if len(got) != 3 {
		t.Fatalf("mixed valid/invalid should return 3 CIDRs, got %d", len(got))
	}
	if bad := parseTrustedProxyCIDRs("not-an-ip"); len(bad) != 0 {
		t.Fatalf("all invalid should fail closed with empty slice, got %d", len(bad))
	}
}

func TestResolveClientIP(t *testing.T) {
	defaults := parseTrustedProxyCIDRs("")

	// 1. 公网直连伪造 X-Forwarded-For 必须被忽略
	if got := resolveClientIP("198.51.100.20", []string{"1.2.3.4"}, "5.6.7.8", defaults); got != "198.51.100.20" {
		t.Fatalf("direct public request spoofed XFF: got %q", got)
	}
	// 2. 私网反代 + 客户端在左侧伪造 + 上游追加第二条同名 X-Forwarded-For 头：必须取最右侧首个非可信 IP
	if got := resolveClientIP("10.0.0.2", []string{"1.1.1.1", "198.51.100.99, 10.0.0.1"}, "", defaults); got != "198.51.100.99" {
		t.Fatalf("multi-header XFF bypass: got %q, want 198.51.100.99", got)
	}
	// 3. TRUSTED_PROXIES=none 时即使来自 127.0.0.1 也完全忽略代理头
	noneCIDRs := parseTrustedProxyCIDRs("none")
	if got := resolveClientIP("127.0.0.1", []string{"198.51.100.99"}, "198.51.100.88", noneCIDRs); got != "127.0.0.1" {
		t.Fatalf("none trusted proxies should ignore headers: got %q", got)
	}
}
