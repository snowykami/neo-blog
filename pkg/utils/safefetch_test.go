package utils

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"sync/atomic"
	"testing"
)

func TestSafeFetchAddressChecks(t *testing.T) {
	public := []string{"1.1.1.1", "8.8.8.8", "2606:4700:4700::1111"}
	for _, raw := range public {
		addr := netip.MustParseAddr(raw)
		if !IsPublicAddr(addr) {
			t.Errorf("expected %s to be public", raw)
		}
		if !IsPublicOrFakeIPAddr(addr) {
			t.Errorf("expected %s to be allowed by IsPublicOrFakeIPAddr", raw)
		}
	}

	fakeIPs := []string{"198.18.0.1", "198.19.255.254", "fc00::1", "fc00:3fff::1"}
	for _, raw := range fakeIPs {
		addr := netip.MustParseAddr(raw)
		if IsPublicAddr(addr) {
			t.Errorf("expected Fake-IP %s to be blocked by strict IsPublicAddr", raw)
		}
		if !IsPublicOrFakeIPAddr(addr) {
			t.Errorf("expected Fake-IP %s to be allowed by IsPublicOrFakeIPAddr", raw)
		}
	}

	blocked := []string{
		"0.0.0.0", "127.0.0.1", "10.0.0.1", "172.16.0.1", "192.168.1.1",
		"169.254.169.254", "100.100.100.200", "192.0.2.1", "203.0.113.5",
		"::1", "::", "fe80::1", "fd00:ec2::254", "fc40::1", "2001:db8::1", "64:ff9b::127.0.0.1",
		"64:ff9b::169.254.169.254%eth0", "fec0::1%en0", "2606:4700:4700::1111%lo0",
	}
	for _, raw := range blocked {
		addr := netip.MustParseAddr(raw)
		if IsPublicAddr(addr) || IsPublicOrFakeIPAddr(addr) {
			t.Errorf("expected %s to be blocked", raw)
		}
	}
}

func TestNewSafeDialContextDualStackAndPortPolicy(t *testing.T) {
	var dialed string
	dialCtx := NewSafeDialContext(SafeDialOptions{
		AllowAnyPort: false,
		LookupNetIP: func(ctx context.Context, host string) ([]netip.Addr, error) {
			return []netip.Addr{
				netip.MustParseAddr("::1"),
				netip.MustParseAddr("2606:4700:4700::1111"),
				netip.MustParseAddr("1.1.1.1"),
			}, nil
		},
		Dial: func(ctx context.Context, network, address string) (net.Conn, error) {
			dialed = address
			c1, c2 := net.Pipe()
			_ = c2.Close()
			return c1, nil
		},
	})

	// 非 80/443 端口在默认策略下拦截
	if _, err := dialCtx(context.Background(), "tcp", "example.com:8080"); !errors.Is(err, ErrBlockedAddress) {
		t.Fatalf("expected port 8080 to be blocked, got %v", err)
	}

	// 双栈解析自动过滤 ::1 且优先拨号合法 IPv4
	conn, err := dialCtx(context.Background(), "tcp", "example.com:443")
	if err != nil {
		t.Fatalf("expected dial to succeed, got %v", err)
	}
	_ = conn.Close()
	if dialed != "1.1.1.1:443" {
		t.Fatalf("expected IPv4-first dial 1.1.1.1:443, got %s", dialed)
	}

	// CheckSafeURL 校验协议、凭据、本地主机名、末尾点号、IDN 全角句号与 IPv6 Zone
	for _, bad := range []string{
		"ftp://example.com/a",
		"http://user:pass@example.com/",
		"http://localhost/admin",
		"http://localhost.:8080/admin",
		"http://sub.localhost./admin",
		"http://127.0.0.1./admin",
		"http://127。0。0。1/admin",
		"http://169.254.169.254/latest/meta-data/",
		"http://[64:ff9b::169.254.169.254%25eth0]:8080/",
		"http://[fec0::1%25eth0]/",
	} {
		u, _ := url.Parse(bad)
		if err := CheckSafeURL(u, false, IsPublicAddr); err == nil {
			t.Errorf("expected CheckSafeURL(%q) to fail", bad)
		}
	}

	// 验证真实 defaultDialer.Control 在无自定义 Dial 覆盖时同样执行 AllowPort 与公网地址二次拦截
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen tcp: %v", err)
	}
	defer ln.Close()
	_, localPort, _ := net.SplitHostPort(ln.Addr().String())
	realControlDial := NewSafeDialContext(SafeDialOptions{
		AllowPort: func(p string) bool { return p == "8443" },
		LookupNetIP: func(ctx context.Context, host string) ([]netip.Addr, error) {
			return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
		},
	})
	if _, err := realControlDial(context.Background(), "tcp", net.JoinHostPort("example.com", localPort)); !errors.Is(err, ErrBlockedAddress) {
		t.Fatalf("expected Control/AllowPort to block disallowed port %s, got %v", localPort, err)
	}
}

func TestParseOutboundAllowlistValidationAndMatching(t *testing.T) {
	al, err := ParseOutboundAllowlist(
		SplitOutboundAllowlistInput("# 内网服务与家庭局域网\nrsshub, *.internal.example.com\n*.home.arpa\n博客.internal.example.org."),
		SplitOutboundAllowlistInput("10.20.99.5/16\n192.168.50.10, fd00:1234::1/64, ::1"),
	)
	if err != nil {
		t.Fatalf("expected valid allowlist to parse, got %v", err)
	}

	for _, okHost := range []string{
		"rsshub",
		"RSSHUB.",
		"api.internal.example.com",
		"deep.sub.internal.example.com",
		"nas.home.arpa",
		"博客.internal.example.org",
		"xn--9krq6q.internal.example.org",
	} {
		if !al.MatchHost(okHost) {
			t.Errorf("expected MatchHost(%q) = true", okHost)
		}
	}

	for _, blockedHost := range []string{
		"internal.example.com",     // *.internal.example.com 不匹配裸父域本身
		"evilinternal.example.com", // 严防后缀伪造匹配
		"home.arpa",
		"192.168.50.10", // IP 字面量不走域名白名单匹配
		"nas.home.arpa%en0",
		"",
	} {
		if al.MatchHost(blockedHost) {
			t.Errorf("expected MatchHost(%q) = false", blockedHost)
		}
	}

	for _, okIP := range []string{"10.20.0.1", "10.20.255.254", "192.168.50.10", "fd00:1234::abcd", "::1", "::ffff:192.168.50.10"} {
		if !al.MatchIP(netip.MustParseAddr(okIP)) {
			t.Errorf("expected MatchIP(%s) = true", okIP)
		}
	}

	for _, blockedIP := range []string{"10.21.0.1", "192.168.50.11", "169.254.169.254", "127.0.0.1", "fd00:9999::1", "fe80::1", "::1%lo0"} {
		if al.MatchIP(netip.MustParseAddr(blockedIP)) {
			t.Errorf("expected MatchIP(%s) = false", blockedIP)
		}
	}

	badDomains := []string{
		"*",
		"*.com",
		"*.cn",
		"*.co.uk",
		"*.com.cn",
		"*.github.io",
		"*.arpa",
		"*.localhost",
		"http://internal.example.com",
		"internal.example.com/path",
		"internal.example.com:8080",
		"user@internal.example.com",
		"foo.*.example.com",
		"*internal.example.com",
		"127.0.0.1",
		"192.168.1.1",
		"[::1]",
	}
	for _, bad := range badDomains {
		if _, err := ParseOutboundAllowlist([]string{bad}, nil); err == nil {
			t.Errorf("expected invalid domain entry %q to be rejected", bad)
		}
	}

	badCIDRs := []string{
		"not-an-ip",
		"example.com/24",
		"10.0.0.0/33",
		"fd00::/129",
		"fe80::1%eth0",
		"fe80::/64%eth0",
		"http://10.0.0.1",
		"0.0.0.0",
		"0.0.0.0/0",
		"::",
		"::/0",
		"224.0.0.1",
		"ff02::1",
	}
	for _, bad := range badCIDRs {
		if _, err := ParseOutboundAllowlist(nil, []string{bad}); err == nil {
			t.Errorf("expected invalid CIDR entry %q to be rejected", bad)
		}
	}

	// 验证新增封禁段（RFC 8215 私网 NAT64、IPv4-compatible IPv6、SIIT）及非规范 IPv4 拦截
	for _, blocked := range []string{"64:ff9b:1::10.0.0.1", "::127.0.0.1", "::ffff:0:127.0.0.1"} {
		if IsPublicAddr(netip.MustParseAddr(blocked)) {
			t.Errorf("expected %s to be blocked by IsPublicAddr", blocked)
		}
	}
	for _, nonCanonical := range []string{"http://127.1/", "http://0177.0.0.1/", "http://2130706433/", "http://0x7f000001/"} {
		u, _ := url.Parse(nonCanonical)
		if err := CheckSafeURL(u, false, IsPublicAddr); err == nil {
			t.Errorf("expected non-canonical IP URL %q to be blocked", nonCanonical)
		}
	}
}

func TestOutboundAllowlistRealSocketAndRedirectIsolation(t *testing.T) {
	var secretReached atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/ok":
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("trusted-ok"))
		case "/redir-ip":
			_, port, _ := net.SplitHostPort(r.Host)
			http.Redirect(w, r, "http://127.0.0.1:"+port+"/secret", http.StatusFound)
		case "/redir-untrusted-host":
			_, port, _ := net.SplitHostPort(r.Host)
			http.Redirect(w, r, "http://untrusted.internal:"+port+"/secret", http.StatusFound)
		case "/secret":
			secretReached.Store(true)
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("leaked"))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	_, srvPort, err := net.SplitHostPort(srv.Listener.Addr().String())
	if err != nil {
		t.Fatalf("split server addr: %v", err)
	}

	al, err := ParseOutboundAllowlist([]string{"*.home.arpa"}, nil)
	if err != nil {
		t.Fatalf("parse allowlist: %v", err)
	}

	// 不可豁免底线：即使域名在白名单内，非 http(s) 协议与携带凭据仍被 CheckSafeURL 拒绝
	for _, badURL := range []string{
		"ftp://trusted.home.arpa/file",
		"http://admin:secret@trusted.home.arpa/ok",
	} {
		parsed, _ := url.Parse(badURL)
		if err := CheckSafeURL(parsed, false, IsPublicAddr, al.MatchHost); err == nil {
			t.Fatalf("expected non-exempted URL %q to be rejected", badURL)
		}
	}

	// 不可豁免底线：AllowAnyPort=false 时即使域名命中白名单，非 80/443 端口也在真实拨号层拦截
	strictPortDial := NewSafeDialContext(SafeDialOptions{
		AllowAnyPort: false,
		AllowHost:    al.MatchHost,
		LookupNetIP: func(ctx context.Context, host string) ([]netip.Addr, error) {
			return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
		},
	})
	if _, err := strictPortDial(context.Background(), "tcp", net.JoinHostPort("trusted.home.arpa", srvPort)); !errors.Is(err, ErrBlockedAddress) {
		t.Fatalf("expected non-standard port %s to be blocked when AllowAnyPort=false even for whitelisted host, got %v", srvPort, err)
	}

	client := NewSafeHTTPClient(SafeClientOptions{
		SafeTransportOptions: SafeTransportOptions{
			SafeDialOptions: SafeDialOptions{
				AllowPort: func(p string) bool { return p == srvPort },
				AllowAddr: func(ip netip.Addr) bool { return IsPublicAddr(ip) || al.MatchIP(ip) },
				AllowHost: al.MatchHost,
				LookupNetIP: func(ctx context.Context, host string) ([]netip.Addr, error) {
					// trusted.home.arpa 与 untrusted.internal 均解析到本机回环 127.0.0.1
					return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
				},
			},
		},
	})

	// 1. 白名单域名 trusted.home.arpa 直连成功通过真实 socket + Control 校验
	resp, err := client.Get("http://trusted.home.arpa:" + srvPort + "/ok")
	if err != nil {
		t.Fatalf("expected whitelisted host request to succeed, got %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected status 200, got %d", resp.StatusCode)
	}

	// 2. 白名单域名 302 跳转到非白名单字面量内网 IP（127.0.0.1）必须在重定向预检阶段被拦截
	if resp2, err := client.Get("http://trusted.home.arpa:" + srvPort + "/redir-ip"); err == nil {
		_ = resp2.Body.Close()
		t.Fatal("expected 302 redirect to non-whitelisted 127.0.0.1 to be blocked")
	} else if !errors.Is(err, ErrBlockedAddress) {
		t.Fatalf("expected ErrBlockedAddress on 302 redirect to 127.0.0.1, got %v", err)
	}

	// 3. 白名单域名 302 跳转到非白名单内网域名（untrusted.internal -> 127.0.0.1）必须在下一跳拨号前被拦截
	if resp3, err := client.Get("http://trusted.home.arpa:" + srvPort + "/redir-untrusted-host"); err == nil {
		_ = resp3.Body.Close()
		t.Fatal("expected 302 redirect to untrusted.internal resolving to 127.0.0.1 to be blocked")
	} else if !errors.Is(err, ErrBlockedAddress) {
		t.Fatalf("expected ErrBlockedAddress on 302 redirect to untrusted.internal, got %v", err)
	}

	if secretReached.Load() {
		t.Fatal("secret internal endpoint must never be reached via redirect bypass")
	}

	// 4. DNS Sinkhole（0.0.0.0 / ::）即使命中域名白名单也必须在拨号层拦截，防止连向本机端口
	sinkholeDial := NewSafeDialContext(SafeDialOptions{
		AllowPort: func(p string) bool { return p == srvPort },
		AllowHost: al.MatchHost,
		LookupNetIP: func(ctx context.Context, host string) ([]netip.Addr, error) {
			return []netip.Addr{netip.MustParseAddr("0.0.0.0"), netip.MustParseAddr("::")}, nil
		},
	})
	if _, err := sinkholeDial(context.Background(), "tcp", net.JoinHostPort("sinkhole.home.arpa", srvPort)); !errors.Is(err, ErrBlockedAddress) {
		t.Fatalf("expected DNS sinkhole 0.0.0.0/:: to be blocked even for whitelisted host, got %v", err)
	}
}
