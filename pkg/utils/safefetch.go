package utils

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strings"
	"syscall"
	"time"
	"unicode"

	"golang.org/x/net/idna"
	"golang.org/x/net/publicsuffix"
)

// 安全获取外部资源（防 SSRF）：校验 URL、端口与解析出的每个目标地址（含重定向每一跳），拦截私网、回环、链路本地与云元数据地址

// SafeFetchAllowPrivate 测试中访问本机测试服务器时打开，生产环境不得修改
var SafeFetchAllowPrivate = false

// ErrBlockedAddress 目标地址或端口不满足防 SSRF 安全策略
var ErrBlockedAddress = errors.New("blocked address")

var (
	// 常见代理软件（Clash / Mihomo / Surge / Sing-box 等）使用的 Fake-IP 段：不含云厂商元数据与常规局域网地址
	fakeIPv4Prefix = netip.MustParsePrefix("198.18.0.0/15")
	fakeIPv6Prefix = netip.MustParsePrefix("fc00::/18")

	// blockedPrefixes 不属于 netip 内置判断、但同样不应作为公网目标访问的保留与特殊网段
	blockedPrefixes = []netip.Prefix{
		netip.MustParsePrefix("0.0.0.0/8"),       // 本网络
		netip.MustParsePrefix("100.64.0.0/10"),   // 运营商级 NAT（含部分云元数据网段）
		netip.MustParsePrefix("192.0.0.0/24"),    // IETF 协议分配
		netip.MustParsePrefix("192.0.2.0/24"),    // TEST-NET-1
		netip.MustParsePrefix("192.88.99.0/24"),  // 6to4 中继
		netip.MustParsePrefix("198.18.0.0/15"),   // 基准测试 / Fake-IP
		netip.MustParsePrefix("198.51.100.0/24"), // TEST-NET-2
		netip.MustParsePrefix("203.0.113.0/24"),  // TEST-NET-3
		netip.MustParsePrefix("240.0.0.0/4"),     // 保留
		netip.MustParsePrefix("0000::/8"),        // IANA 保留与 RFC 4291 已废弃的 IPv4-compatible IPv6（如 ::127.0.0.1）
		netip.MustParsePrefix("::ffff:0:0/96"),   // RFC 2765 SIIT IPv4-translated（如 ::ffff:0:127.0.0.1）
		netip.MustParsePrefix("64:ff9b::/96"),    // NAT64 知名前缀，可映射到内网 IPv4
		netip.MustParsePrefix("64:ff9b:1::/48"),  // RFC 8215 本地私网 NAT64 转换前缀
		netip.MustParsePrefix("100::/64"),        // 丢弃前缀
		netip.MustParsePrefix("2001::/32"),       // Teredo
		netip.MustParsePrefix("2001:2::/48"),     // BMWG 基准测试
		netip.MustParsePrefix("2001:db8::/32"),   // 文档地址
		netip.MustParsePrefix("2002::/16"),       // 6to4
		netip.MustParsePrefix("3fff::/20"),       // RFC 9637 文档地址
		netip.MustParsePrefix("fec0::/10"),       // 已废弃的站点本地地址
	}
)

// IsPublicAddr 地址是否为可访问的公网地址
func IsPublicAddr(addr netip.Addr) bool {
	if !addr.IsValid() || addr.Zone() != "" {
		return false
	}
	addr = addr.Unmap()
	if addr.IsLoopback() || addr.IsPrivate() || addr.IsLinkLocalUnicast() || addr.IsLinkLocalMulticast() ||
		addr.IsInterfaceLocalMulticast() || addr.IsMulticast() || addr.IsUnspecified() {
		return false
	}
	for _, prefix := range blockedPrefixes {
		if prefix.Contains(addr) {
			return false
		}
	}
	return true
}

// IsPublicOrFakeIPAddr 允许公网地址及常见代理 Fake-IP 段（198.18.0.0/15、fc00::/18），仍拦截回环、私网与云元数据地址
func IsPublicOrFakeIPAddr(addr netip.Addr) bool {
	if !addr.IsValid() || addr.Zone() != "" {
		return false
	}
	addr = addr.Unmap()
	if fakeIPv4Prefix.Contains(addr) || fakeIPv6Prefix.Contains(addr) {
		return true
	}
	return IsPublicAddr(addr)
}

// IsDangerousNonHTTPPort 拦截高危非 HTTP 文本/二进制基础协议与数据库端口（对齐 WHATWG Fetch 受限端口并补充主流数据库/缓存/容器端口），防止跨协议 SSRF
func IsDangerousNonHTTPPort(port int) bool {
	if port < 20 {
		return true
	}
	switch port {
	case 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95,
		101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123,
		135, 137, 138, 139, 143, 161, 162, 179, 389, 427, 445, 465,
		512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556,
		563, 587, 601, 636, 989, 990, 993, 995, 1080, 1433, 1521,
		2049, 2375, 2376, 3306, 3389, 4190, 5060, 5061, 5432, 5900,
		6000, 6379, 6665, 6666, 6667, 6668, 6669, 6697, 10080, 11211, 27017:
		return true
	default:
		return false
	}
}

// OutboundAllowlist 编译后的出站防 SSRF 豁免白名单（域名白名单与 IP/CIDR 白名单为 OR 关系）
type OutboundAllowlist struct {
	exactDomains     map[string]struct{}
	digest           string
	wildcardSuffixes []string // 统一存为带前导点的 ASCII 小写后缀，如 ".internal.example.com"
	prefixes         []netip.Prefix
}

// Digest 返回白名单规则集的确定性短指纹（空白名单固定返回 "pub"，供上层按安全策略隔离缓存键）
func (a *OutboundAllowlist) Digest() string {
	if a == nil || a.digest == "" {
		return "pub"
	}
	return a.digest
}

// SplitOutboundAllowlistInput 按换行、逗号、分号或空白切分多行白名单配置文本，支持 # 行内注释
func SplitOutboundAllowlistInput(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	lines := strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n")
	var out []string
	for _, line := range lines {
		if idx := strings.IndexByte(line, '#'); idx >= 0 {
			line = line[:idx]
		}
		fields := strings.FieldsFunc(line, func(r rune) bool {
			return unicode.IsSpace(r) || r == ',' || r == '，' || r == ';' || r == '；'
		})
		for _, tok := range fields {
			if tok != "" {
				out = append(out, tok)
			}
		}
	}
	return out
}

func validateAllowlistASCIIHostname(ascii string) error {
	if len(ascii) == 0 || len(ascii) > 253 {
		return fmt.Errorf("invalid domain %q", ascii)
	}
	if _, err := netip.ParseAddr(ascii); err == nil {
		return fmt.Errorf("IP literal %q must be configured in CIDR allowlist", ascii)
	}
	labels := strings.Split(ascii, ".")
	for _, label := range labels {
		if len(label) == 0 || len(label) > 63 {
			return fmt.Errorf("invalid domain label in %q", ascii)
		}
		if label[0] == '-' || label[len(label)-1] == '-' {
			return fmt.Errorf("invalid domain label %q in %q", label, ascii)
		}
		for i := 0; i < len(label); i++ {
			c := label[i]
			if !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-') {
				return fmt.Errorf("invalid character in domain %q", ascii)
			}
		}
	}
	last := labels[len(labels)-1]
	allDigits := true
	for i := 0; i < len(last); i++ {
		if last[i] < '0' || last[i] > '9' {
			allDigits = false
			break
		}
	}
	if allDigits {
		return fmt.Errorf("numeric top-level label in %q is not allowed", ascii)
	}
	return nil
}

// ParseOutboundAllowlist 校验并编译出站防 SSRF 的域名白名单与 IP/CIDR 白名单：
//   - 域名支持精确主机名（含内网服务名）与子域通配（如 *.internal.example.com、*.home.arpa），
//     严禁单独 *、纯顶级域/公共后缀通配（如 *.com、*.cn、*.co.uk）以及携带协议、路径、端口或凭据；
//   - IP / CIDR 支持 IPv4 / IPv6 网段或单 IP（自动转为 /32 或 /128 并 Masked 规范化），严禁携带 Zone ID。
func ParseOutboundAllowlist(domains, cidrs []string) (*OutboundAllowlist, error) {
	al := &OutboundAllowlist{}

	for _, raw := range domains {
		s := strings.TrimSpace(raw)
		if s == "" {
			continue
		}
		if s == "*" {
			return nil, errors.New("wildcard '*' is not allowed in domain allowlist")
		}
		if strings.Contains(s, "://") || strings.ContainsAny(s, "/\\?#@:[]%") {
			return nil, fmt.Errorf("domain allowlist entry %q must not contain scheme, port, path, or zone", raw)
		}
		for _, r := range s {
			if unicode.IsSpace(r) || unicode.IsControl(r) {
				return nil, fmt.Errorf("domain allowlist entry %q contains invalid whitespace or control characters", raw)
			}
		}

		isWildcard := false
		target := s
		if strings.HasPrefix(target, "*.") {
			isWildcard = true
			target = target[2:]
		}
		if strings.Contains(target, "*") {
			return nil, fmt.Errorf("invalid wildcard syntax in domain allowlist entry %q", raw)
		}
		target = strings.TrimSuffix(target, ".")
		if target == "" || strings.HasPrefix(target, ".") || strings.HasSuffix(target, ".") || strings.Contains(target, "..") {
			return nil, fmt.Errorf("invalid domain allowlist entry %q", raw)
		}
		if _, err := netip.ParseAddr(target); err == nil {
			return nil, fmt.Errorf("IP address %q must be configured in CIDR allowlist", raw)
		}

		ascii, err := idna.Lookup.ToASCII(target)
		if err != nil || ascii == "" {
			return nil, fmt.Errorf("invalid domain allowlist entry %q: %w", raw, err)
		}
		ascii = strings.ToLower(strings.TrimSpace(strings.TrimRight(ascii, ".")))
		if err := validateAllowlistASCIIHostname(ascii); err != nil {
			return nil, err
		}

		if isWildcard {
			if !strings.Contains(ascii, ".") {
				return nil, fmt.Errorf("top-level wildcard %q is not allowed", raw)
			}
			// 严禁对公共可注册后缀（如 *.com.cn、*.co.uk、*.github.io）配置通配符；RFC 8375 家庭局域网域 *.home.arpa 显式放行
			if ascii != "home.arpa" {
				if _, etldErr := publicsuffix.EffectiveTLDPlusOne(ascii); etldErr != nil {
					return nil, fmt.Errorf("public suffix wildcard %q is not allowed", raw)
				}
			}
			suffix := "." + ascii
			if !slices.Contains(al.wildcardSuffixes, suffix) {
				al.wildcardSuffixes = append(al.wildcardSuffixes, suffix)
			}
		} else {
			if al.exactDomains == nil {
				al.exactDomains = make(map[string]struct{})
			}
			al.exactDomains[ascii] = struct{}{}
		}
	}

	for _, raw := range cidrs {
		s := strings.TrimSpace(raw)
		if s == "" {
			continue
		}
		if strings.Contains(s, "%") {
			return nil, fmt.Errorf("IPv6 zone ID is not allowed in CIDR allowlist entry %q", raw)
		}
		var pfx netip.Prefix
		if strings.Contains(s, "/") {
			parsed, err := netip.ParsePrefix(s)
			if err != nil || !parsed.IsValid() || parsed.Addr().Zone() != "" {
				return nil, fmt.Errorf("invalid CIDR allowlist entry %q", raw)
			}
			if parsed.Addr().Is4In6() {
				if parsed.Bits() < 96 {
					return nil, fmt.Errorf("invalid IPv4-mapped IPv6 CIDR prefix %q", raw)
				}
				pfx = netip.PrefixFrom(parsed.Addr().Unmap(), parsed.Bits()-96).Masked()
			} else {
				pfx = parsed.Masked()
			}
		} else {
			ip, err := netip.ParseAddr(s)
			if err != nil || !ip.IsValid() || ip.Zone() != "" {
				return nil, fmt.Errorf("invalid IP allowlist entry %q", raw)
			}
			unmapped := ip.Unmap()
			pfx = netip.PrefixFrom(unmapped, unmapped.BitLen())
		}
		if pfx.Bits() <= 0 || pfx.Addr().IsUnspecified() || pfx.Addr().IsMulticast() || pfx.Addr().IsLinkLocalMulticast() || pfx.Addr().IsInterfaceLocalMulticast() {
			return nil, fmt.Errorf("wildcard/unspecified/multicast CIDR allowlist entry %q is not allowed", raw)
		}
		if !slices.Contains(al.prefixes, pfx) {
			al.prefixes = append(al.prefixes, pfx)
		}
	}

	if len(al.exactDomains) > 0 || len(al.wildcardSuffixes) > 0 || len(al.prefixes) > 0 {
		h := sha256.New()
		exactKeys := make([]string, 0, len(al.exactDomains))
		for k := range al.exactDomains {
			exactKeys = append(exactKeys, k)
		}
		slices.Sort(exactKeys)
		for _, k := range exactKeys {
			_, _ = h.Write([]byte("d:" + k + "\n"))
		}
		wildCopy := slices.Clone(al.wildcardSuffixes)
		slices.Sort(wildCopy)
		for _, w := range wildCopy {
			_, _ = h.Write([]byte("w:" + w + "\n"))
		}
		pfxStrs := make([]string, 0, len(al.prefixes))
		for _, p := range al.prefixes {
			pfxStrs = append(pfxStrs, p.String())
		}
		slices.Sort(pfxStrs)
		for _, p := range pfxStrs {
			_, _ = h.Write([]byte("c:" + p + "\n"))
		}
		sum := h.Sum(nil)
		al.digest = hex.EncodeToString(sum[:8])
	}

	return al, nil
}

// MatchHost 判断请求 Hostname 是否命中域名白名单（仅匹配非 IP 域名，大小写与末尾点无关，支持 IDN Punycode 对齐）
func (a *OutboundAllowlist) MatchHost(host string) bool {
	if a == nil || (len(a.exactDomains) == 0 && len(a.wildcardSuffixes) == 0) {
		return false
	}
	h := strings.TrimSpace(host)
	if h == "" || strings.Contains(h, "%") {
		return false
	}
	noDot := strings.TrimRight(h, ".")
	if noDot == "" {
		return false
	}
	if _, err := netip.ParseAddr(noDot); err == nil {
		return false
	}
	ascii, err := idna.Lookup.ToASCII(noDot)
	if err != nil || ascii == "" {
		return false
	}
	ascii = strings.ToLower(strings.TrimSpace(strings.TrimRight(ascii, ".")))
	if ascii == "" {
		return false
	}
	if _, err := netip.ParseAddr(ascii); err == nil {
		return false
	}
	if _, ok := a.exactDomains[ascii]; ok {
		return true
	}
	for _, suffix := range a.wildcardSuffixes {
		if len(ascii) > len(suffix) && strings.HasSuffix(ascii, suffix) {
			return true
		}
	}
	return false
}

// MatchIP 判断目标 IP 是否命中 IP/CIDR 白名单（拒绝携带 Zone ID 的地址，自动归一 IPv4-mapped IPv6）
func (a *OutboundAllowlist) MatchIP(ip netip.Addr) bool {
	if a == nil || len(a.prefixes) == 0 || !ip.IsValid() || ip.Zone() != "" {
		return false
	}
	unmapped := ip.Unmap()
	for _, pfx := range a.prefixes {
		if pfx.Contains(unmapped) {
			return true
		}
	}
	return false
}

// SafeDialOptions 防 SSRF 安全拨号配置
type SafeDialOptions struct {
	AllowPort    func(port string) bool                                                      // 可选自定义端口准入判断（设置后优先于 AllowAnyPort）
	AllowPrivate func() bool                                                                 // 可选动态私网放行开关（仅测试用）
	AllowAddr    func(netip.Addr) bool                                                       // 自定义地址准入判断，默认 IsPublicAddr
	AllowHost    func(host string) bool                                                      // 可选域名白名单豁免判断（为 true 时本次连接豁免目标 IP 的私网拦截，仍强制执行端口与无 Zone 约束）
	LookupNetIP  func(ctx context.Context, host string) ([]netip.Addr, error)                // 可选自定义 DNS 解析钩子
	Dial         func(ctx context.Context, network, address string) (net.Conn, error)        // 静态自定义拨号钩子（仅测试用）
	ResolveDial  func() func(ctx context.Context, network, address string) (net.Conn, error) // 动态拨号钩子（返回 nil 时走带 Control 二次校验的 defaultDialer）
	DialTimeout  time.Duration
	AllowAnyPort bool // 为 false 时仅允许 80 / 443 端口
}

// NewSafeDialContext 构造防 SSRF 的 DialContext：
// 先解析并过滤掉不可访问的保留地址（双栈域名中合法 IPv4 优先，避免无 IPv6 出口超时或单栈保留地址误杀），
// 并在底层 socket 建立前二次校验目标 IP 与端口，彻底阻断 DNS 重绑定绕过。
func NewSafeDialContext(opts SafeDialOptions) func(ctx context.Context, network, address string) (net.Conn, error) {
	dialTimeout := opts.DialTimeout
	if dialTimeout <= 0 {
		dialTimeout = 5 * time.Second
	}
	isAddrAllowed := func(addr netip.Addr) bool {
		if opts.AllowAddr != nil {
			return opts.AllowAddr(addr)
		}
		return IsPublicAddr(addr)
	}
	isPrivateAllowed := func() bool {
		return SafeFetchAllowPrivate || (opts.AllowPrivate != nil && opts.AllowPrivate())
	}
	isPortAllowed := func(port string) bool {
		if isPrivateAllowed() {
			return true
		}
		if opts.AllowPort != nil {
			return opts.AllowPort(port)
		}
		return opts.AllowAnyPort || port == "80" || port == "443"
	}

	buildControl := func(exemptAddrCheck bool) func(network, address string, c syscall.RawConn) error {
		return func(network, address string, _ syscall.RawConn) error {
			host, port, err := net.SplitHostPort(address)
			if err != nil {
				return err
			}
			if !isPortAllowed(port) {
				return ErrBlockedAddress
			}
			addr, err := netip.ParseAddr(host)
			if err != nil {
				return err
			}
			if addr.Zone() != "" {
				return ErrBlockedAddress
			}
			unmapped := addr.Unmap()
			// 无论是否命中域名白名单，0.0.0.0 / ::（DNS Sinkhole 会在 Linux/macOS 连向本机）与组播地址一律拒绝
			if !isPrivateAllowed() && (unmapped.IsUnspecified() || unmapped.IsMulticast() || unmapped.IsLinkLocalMulticast() || unmapped.IsInterfaceLocalMulticast()) {
				return ErrBlockedAddress
			}
			if !(exemptAddrCheck || isPrivateAllowed() || isAddrAllowed(unmapped)) {
				return ErrBlockedAddress
			}
			return nil
		}
	}

	defaultDialer := &net.Dialer{
		Timeout: dialTimeout,
		Control: buildControl(false),
	}
	hostExemptDialer := &net.Dialer{
		Timeout: dialTimeout,
		Control: buildControl(true),
	}

	return func(ctx context.Context, network, address string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(address)
		if err != nil {
			return nil, err
		}
		if strings.Contains(host, "%") {
			return nil, ErrBlockedAddress
		}
		if !isPortAllowed(port) {
			return nil, ErrBlockedAddress
		}

		var resolved []netip.Addr
		hostExempted := false
		if ip, parseErr := netip.ParseAddr(host); parseErr == nil {
			if ip.Zone() != "" {
				return nil, ErrBlockedAddress
			}
			resolved = []netip.Addr{ip}
		} else {
			cleanHost := strings.TrimRight(host, ".")
			if cleanHost == "" {
				return nil, ErrBlockedAddress
			}
			if opts.AllowHost != nil && opts.AllowHost(cleanHost) {
				hostExempted = true
			}
			lookup := opts.LookupNetIP
			if lookup == nil {
				lookup = func(ctx context.Context, h string) ([]netip.Addr, error) {
					return net.DefaultResolver.LookupNetIP(ctx, "ip", h)
				}
			}
			resolved, err = lookup(ctx, cleanHost)
			if err != nil {
				return nil, err
			}
		}

		allowPriv := isPrivateAllowed()
		v4 := make([]netip.Addr, 0, len(resolved))
		v6 := make([]netip.Addr, 0, len(resolved))
		for _, addr := range resolved {
			if addr.Zone() != "" {
				continue
			}
			unmapped := addr.Unmap()
			if !allowPriv && (unmapped.IsUnspecified() || unmapped.IsMulticast() || unmapped.IsLinkLocalMulticast() || unmapped.IsInterfaceLocalMulticast()) {
				continue
			}
			if !(allowPriv || hostExempted || isAddrAllowed(unmapped)) {
				continue
			}
			if unmapped.Is4() {
				v4 = append(v4, unmapped)
			} else {
				v6 = append(v6, unmapped)
			}
		}
		candidates := append(v4, v6...)
		if len(candidates) == 0 {
			return nil, ErrBlockedAddress
		}

		dialFn := opts.Dial
		if dialFn == nil && opts.ResolveDial != nil {
			dialFn = opts.ResolveDial()
		}
		if dialFn == nil {
			if hostExempted {
				dialFn = hostExemptDialer.DialContext
			} else {
				dialFn = defaultDialer.DialContext
			}
		}
		var lastErr error
		for _, addr := range candidates {
			conn, dialErr := dialFn(ctx, network, net.JoinHostPort(addr.String(), port))
			if dialErr == nil {
				return conn, nil
			}
			lastErr = dialErr
			if ctx.Err() != nil {
				break
			}
		}
		return nil, lastErr
	}
}

// SafeTransportOptions 防 SSRF HTTP Transport 配置
type SafeTransportOptions struct {
	SafeDialOptions
	TLSHandshakeTimeout   time.Duration
	ResponseHeaderTimeout time.Duration
	MaxIdleConns          int
	MaxIdleConnsPerHost   int
	IdleConnTimeout       time.Duration
}

// NewSafeTransport 构造禁用环境代理并绑定防 SSRF 拨号器的 *http.Transport
func NewSafeTransport(opts SafeTransportOptions) *http.Transport {
	tlsTimeout := opts.TLSHandshakeTimeout
	if tlsTimeout <= 0 {
		tlsTimeout = 5 * time.Second
	}
	respHeaderTimeout := opts.ResponseHeaderTimeout
	if respHeaderTimeout <= 0 {
		respHeaderTimeout = 10 * time.Second
	}
	maxIdle := opts.MaxIdleConns
	if maxIdle <= 0 {
		maxIdle = 10
	}
	idleTimeout := opts.IdleConnTimeout
	if idleTimeout <= 0 {
		idleTimeout = 30 * time.Second
	}
	return &http.Transport{
		Proxy:                 nil, // 不走环境代理，避免代理替我们访问内网
		DialContext:           NewSafeDialContext(opts.SafeDialOptions),
		TLSHandshakeTimeout:   tlsTimeout,
		ResponseHeaderTimeout: respHeaderTimeout,
		MaxIdleConns:          maxIdle,
		MaxIdleConnsPerHost:   opts.MaxIdleConnsPerHost,
		IdleConnTimeout:       idleTimeout,
	}
}

// SafeClientOptions 防 SSRF HTTP 客户端配置
type SafeClientOptions struct {
	CheckRedirect func(req *http.Request, via []*http.Request) error
	SafeTransportOptions
	Timeout      time.Duration
	MaxRedirects int
}

// NewSafeHTTPClient 构造带重定向校验与防 SSRF 拨号器的 *http.Client
func NewSafeHTTPClient(opts SafeClientOptions) *http.Client {
	timeout := opts.Timeout
	if timeout <= 0 {
		timeout = 15 * time.Second
	}
	maxRedirects := opts.MaxRedirects
	if maxRedirects <= 0 {
		maxRedirects = 3
	}
	allowAddr := opts.AllowAddr
	if allowAddr == nil {
		allowAddr = IsPublicAddr
	}
	allowHost := opts.AllowHost
	checkRedirect := opts.CheckRedirect
	if checkRedirect == nil {
		checkRedirect = func(req *http.Request, via []*http.Request) error {
			if len(via) >= maxRedirects {
				return errors.New("too many redirects")
			}
			allowPriv := SafeFetchAllowPrivate || (opts.AllowPrivate != nil && opts.AllowPrivate())
			return CheckSafeURL(req.URL, allowPriv, allowAddr, allowHost)
		}
	}
	return &http.Client{
		Timeout:       timeout,
		Transport:     NewSafeTransport(opts.SafeTransportOptions),
		CheckRedirect: checkRedirect,
	}
}

// CheckSafeURL 校验外部请求 URL 的协议、凭据、主机名与字面量 IP（拦截 IPv6 Zone、末尾点号伪装与全角句号 IDN IP）。
// 可选传入 allowHost 判断请求域名是否命中出站白名单（仅对非 IP 域名生效；协议、无凭据、无 Zone ID 等安全底线不可豁免）。
func CheckSafeURL(u *url.URL, allowPrivate bool, allowAddr func(netip.Addr) bool, allowHost ...func(string) bool) error {
	if u == nil {
		return errors.New("only http and https URLs are allowed")
	}
	scheme := strings.ToLower(u.Scheme)
	if !(scheme == "http" || scheme == "https") {
		return errors.New("only http and https URLs are allowed")
	}
	if u.User != nil {
		return errors.New("URLs with credentials are not allowed")
	}
	host := strings.ToLower(strings.TrimSpace(u.Hostname()))
	if host == "" || strings.Contains(host, "%") {
		return ErrBlockedAddress
	}
	check := allowAddr
	if check == nil {
		check = IsPublicAddr
	}
	if ip, err := netip.ParseAddr(host); err == nil {
		if ip.Zone() != "" {
			return ErrBlockedAddress
		}
		if !allowPrivate && !check(ip.Unmap()) {
			return ErrBlockedAddress
		}
		return nil
	}

	noDot := strings.TrimRight(host, ".")
	if noDot == "" {
		return ErrBlockedAddress
	}
	// 禁止带末尾点号的 IP 字面量（如 127.0.0.1.）
	if noDot != host {
		if _, ipErr := netip.ParseAddr(noDot); ipErr == nil {
			return ErrBlockedAddress
		}
	}
	asciiHost, idnaErr := idna.Lookup.ToASCII(noDot)
	if idnaErr != nil {
		return ErrBlockedAddress
	}
	asciiHost = strings.ToLower(strings.TrimSpace(strings.TrimRight(asciiHost, ".")))
	if asciiHost == "" {
		return ErrBlockedAddress
	}
	// IDN 归一后若还原为字面量 IP（如 127。0。0。1 -> 127.0.0.1），按 IP 规则校验而非域名白名单
	if ip, err := netip.ParseAddr(asciiHost); err == nil {
		if ip.Zone() != "" {
			return ErrBlockedAddress
		}
		if !allowPrivate && !check(ip.Unmap()) {
			return ErrBlockedAddress
		}
		return nil
	}
	// 拦截非规范 IPv4 变形（如 127.1、0177.0.0.1、2130706433、0x7f000001）：合法域名的末级标签绝不可能全为数字或 0x 十六进制字面量
	if isNumericOrHexRightmostLabel(asciiHost) {
		return ErrBlockedAddress
	}
	if !allowPrivate {
		hostExempted := false
		for _, fn := range allowHost {
			if fn != nil && fn(asciiHost) {
				hostExempted = true
				break
			}
		}
		if !hostExempted && (asciiHost == "localhost" || strings.HasSuffix(asciiHost, ".localhost")) {
			return ErrBlockedAddress
		}
	}
	return nil
}

func isNumericOrHexRightmostLabel(asciiHost string) bool {
	last := asciiHost
	if idx := strings.LastIndexByte(asciiHost, '.'); idx >= 0 {
		last = asciiHost[idx+1:]
	}
	if last == "" {
		return true
	}
	if len(last) >= 2 && (strings.HasPrefix(last, "0x") || strings.HasPrefix(last, "0X")) {
		allHex := true
		for i := 2; i < len(last); i++ {
			c := last[i]
			if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')) {
				allHex = false
				break
			}
		}
		if allHex {
			return true
		}
	}
	for i := 0; i < len(last); i++ {
		if last[i] < '0' || last[i] > '9' {
			return false
		}
	}
	return true
}

func checkFetchURL(u *url.URL) error {
	return CheckSafeURL(u, SafeFetchAllowPrivate, IsPublicAddr)
}

// SafeHTTPClient 默认防 SSRF 的纯公网 HTTP 客户端（仅允许 80/443 公网地址；供 AI 用户等非特权上下文安全调用，不共享内网白名单）
var SafeHTTPClient = NewSafeHTTPClient(SafeClientOptions{
	Timeout:      15 * time.Second,
	MaxRedirects: 3,
})

// SafeFetchResult 获取到的内容
type SafeFetchResult struct {
	ContentType string
	FinalURL    string
	Body        []byte
	Truncated   bool
}

// SafeFetch 获取外部 URL，最多读取 maxBytes 字节；allowedTypes 非空时只接受这些 Content-Type 前缀
func SafeFetch(ctx context.Context, rawURL string, maxBytes int64, allowedTypes ...string) (*SafeFetchResult, error) {
	return SafeFetchWithClient(ctx, SafeHTTPClient, rawURL, maxBytes, allowedTypes...)
}

// SafeFetchWithClient 使用自定义安全客户端获取外部 URL（便于调用方追加重定向域名白名单等额外约束）
func SafeFetchWithClient(ctx context.Context, client *http.Client, rawURL string, maxBytes int64, allowedTypes ...string) (*SafeFetchResult, error) {
	if client == nil {
		client = SafeHTTPClient
	}
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return nil, fmt.Errorf("invalid url: %w", err)
	}
	if err := checkFetchURL(u); err != nil {
		if errors.Is(err, ErrBlockedAddress) {
			return nil, errors.New("this address is not allowed (private or reserved network)")
		}
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; neo-blog-agent/1.0)")
	resp, err := client.Do(req)
	if err != nil {
		if errors.Is(err, ErrBlockedAddress) {
			return nil, errors.New("this address is not allowed (private or reserved network)")
		}
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("status %d", resp.StatusCode)
	}
	contentType := strings.ToLower(strings.TrimSpace(strings.Split(resp.Header.Get("Content-Type"), ";")[0]))
	if len(allowedTypes) > 0 {
		ok := false
		for _, t := range allowedTypes {
			if strings.HasPrefix(contentType, t) {
				ok = true
				break
			}
		}
		if !ok {
			return nil, fmt.Errorf("unsupported content type %q", contentType)
		}
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil {
		return nil, err
	}
	result := &SafeFetchResult{ContentType: contentType, FinalURL: resp.Request.URL.String()}
	if int64(len(body)) > maxBytes {
		body = body[:maxBytes]
		result.Truncated = true
	}
	result.Body = body
	return result, nil
}
