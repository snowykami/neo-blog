package service

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"

	"github.com/snowykami/neo-blog/internal/ctxutils"
	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/repo"
	"github.com/snowykami/neo-blog/pkg/constant"
	"github.com/snowykami/neo-blog/pkg/utils"
)

func htmlResp(status int, ct string, body string, req *http.Request) *http.Response {
	if ct == "" {
		ct = "text/html; charset=utf-8"
	}
	return &http.Response{
		StatusCode: status,
		Header:     http.Header{"Content-Type": []string{ct}},
		Body:       io.NopCloser(strings.NewReader(body)),
		Request:    req,
	}
}

func TestFriendDiscoveryFunnelAndAIFallback(t *testing.T) {
	alice, _, _, admin := setupFriendTest(t)
	svc := NewFriendService()

	if err := repo.KV.SetKV("base_url", "https://myblog.example.org"); err != nil {
		t.Fatalf("set base_url: %v", err)
	}

	// 启动本地 Mock OpenAI 兼容服务，用于验证常规代码检测不到时的第 4 层 AI 辅助发现
	aiServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		bodyBytes, _ := io.ReadAll(r.Body)
		promptText := string(bodyBytes)
		w.Header().Set("Content-Type", "application/json")

		var content string
		if strings.Contains(promptText, "site_discovery_context") {
			// 同时返回一个有效创意路由与一个返回 HTML 的假 Feed，验证后端必定二次实测校验 AI 输出
			content = `{"rss_candidates":["https://creative.example.com/fake-html-feed","https://creative.example.com/dianbo-xml"],"backlink_candidates":["https://evil.other.com/steal","https://creative.example.com/chuanmen"]}`
		} else if strings.Contains(promptText, "site_metadata") {
			content = `{"name":"Creative Indie","description":"独立创作空间","color_key":"violet","rss_candidate":"https://creative.example.com/dianbo-xml","backlink_candidate":"https://creative.example.com/chuanmen"}`
		} else {
			content = `{"verdict":"approved","reason":"内容正常且反链已核验"}`
		}

		respPayload := map[string]any{
			"choices": []map[string]any{
				{"message": map[string]any{"content": content}},
			},
		}
		_ = json.NewEncoder(w).Encode(respPayload)
	}))
	t.Cleanup(aiServer.Close)

	origRT := friendOutboundRoundTripper
	friendOutboundRoundTripper = roundTripFunc(func(req *http.Request) (*http.Response, error) {
		host := req.URL.Hostname()
		p := req.URL.Path

		switch host {
		// 场景 1：SPA 站点对未知路径一律返回 200 HTML（防假阳性），真实 RSS 为 Hugo /index.xml，友链在 Hexo Butterfly 风格的 /link
		case "hugo-spa.example.com":
			switch p {
			case "/index.xml":
				return htmlResp(200, "application/rss+xml", `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Hugo</title></channel></rss>`, req), nil
			case "/link":
				return htmlResp(200, "text/html", `<html><body><a href="https://myblog.example.org">My Blog</a></body></html>`, req), nil
			default:
				// SPA fallback：即使 /feed.xml 返回 200 HTML，也绝不能被误判为有效 RSS
				return htmlResp(200, "text/html", `<!DOCTYPE html><html><head><title>Hugo SPA</title></head><body>app shell</body></html>`, req), nil
			}

		// 场景 2：多语言前缀友链页藏在 Sitemap Index -> page-sitemap.xml 中，且首页 <head> 声明指向同根域 api 子域名的 Atom Feed（如 Mix-Space）
		case "sitemap-blog.example.com":
			switch p {
			case "/", "":
				return htmlResp(200, "text/html", `<html><head><title>Sitemap Blog</title><link rel="alternate" type="application/atom+xml" href="https://api.example.com/feed" /></head><body>Hello</body></html>`, req), nil
			case "/sitemap.xml":
				return htmlResp(404, "text/plain", "not found", req), nil
			case "/sitemap-index.xml":
				return htmlResp(200, "application/xml", `<?xml version="1.0"?><sitemapindex><sitemap><loc>https://sitemap-blog.example.com/post-sitemap.xml</loc></sitemap><sitemap><loc>https://sitemap-blog.example.com/page-sitemap.xml</loc></sitemap></sitemapindex>`, req), nil
			case "/page-sitemap.xml":
				return htmlResp(200, "application/xml", `<?xml version="1.0"?><urlset><url><loc>https://sitemap-blog.example.com/zh-cn/friends/</loc></url></urlset>`, req), nil
			case "/zh-cn/friends/":
				return htmlResp(200, "text/html", `<html><body><a href="https://www.myblog.example.org/">Backlink</a></body></html>`, req), nil
			default:
				return htmlResp(404, "text/plain", "404", req), nil
			}
		case "api.example.com":
			if p == "/feed" {
				return htmlResp(200, "application/atom+xml", `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>MixSpace</title></feed>`, req), nil
			}
			return htmlResp(404, "text/plain", "404", req), nil

		// 场景 3：个性化路由（导航叫「串门」/chuanmen，订阅叫「电波」/dianbo-xml），常规三层规则均无法命中，需走第 4 层 AI 辅助发现并实测验证
		case "creative.example.com":
			switch p {
			case "/", "":
				return htmlResp(200, "text/html", `<html><head><title>Creative Indie - 首页</title><meta name="description" content="Indie notes"/></head><body><nav><a href="/chuanmen">串门</a><a href="/dianbo-xml">电波推送</a></nav></body></html>`, req), nil
			case "/fake-html-feed":
				return htmlResp(200, "text/html", `<!doctype html><html><body>not a feed</body></html>`, req), nil
			case "/dianbo-xml":
				return htmlResp(200, "application/json", `{"version":"https://jsonfeed.org/version/1.1","title":"Creative","items":[]}`, req), nil
			case "/chuanmen":
				return htmlResp(200, "text/html", `<html><body><div><a href="https://myblog.example.org">友站</a></div></body></html>`, req), nil
			default:
				return htmlResp(404, "text/plain", "404", req), nil
			}
		}
		return htmlResp(404, "text/plain", "404", req), nil
	})
	t.Cleanup(func() {
		WaitForFriendBackgroundTasks()
		friendOutboundRoundTripper = origRT
	})

	// 验证 Public Suffix 隔离：alice.github.io 与 bob.github.io 绝不视为同站家族，而 blog.example.com 与 api.example.com 视为同家族
	if sameFriendSiteFamily("alice.github.io", "bob.github.io") {
		t.Fatalf("alice.github.io and bob.github.io must NOT share site family")
	}
	if !sameFriendSiteFamily("sitemap-blog.example.com", "api.example.com") {
		t.Fatalf("expected subdomains under example.com to share site family")
	}

	pub, svcerr := svc.ListPublicFriends(context.Background(), "")
	if svcerr != nil || len(pub.Groups) == 0 {
		t.Fatalf("list groups: %v", svcerr)
	}
	// 选择需要检查反链的默认分组（friends）
	groupID := pub.Groups[0].ID

	// 测试 1：SPA 防假阳性 + /index.xml 与 /link 兜底探测 + 留空自动回填
	link1, svcerr := svc.AdminCreateLink(userCtx(admin), &dto.AdminUpsertFriendLinkReq{
		GroupID:  groupID,
		Name:     "Hugo SPA",
		URL:      "https://hugo-spa.example.com",
		Avatar:   "https://hugo-spa.example.com/favicon.ico",
		ColorKey: "sky",
		Status:   model.FriendStatusApproved,
	})
	if svcerr != nil {
		t.Fatalf("create link1: %v", svcerr)
	}
	WaitForFriendBackgroundTasks()

	probed1, svcerr := svc.AdminProbeLink(userCtx(admin), link1.ID)
	if svcerr != nil {
		t.Fatalf("probe link1: %v", svcerr)
	}
	if probed1.RSSURL != "https://hugo-spa.example.com/index.xml" {
		t.Fatalf("expected SPA false-positives skipped and /index.xml backfilled, got %q", probed1.RSSURL)
	}
	if probed1.BacklinkStatus != model.FriendBacklinkVerified || probed1.BacklinkURL != "https://hugo-spa.example.com/link" {
		t.Fatalf("expected backlink verified & /link backfilled, got status=%q url=%q", probed1.BacklinkStatus, probed1.BacklinkURL)
	}

	// 验证非破坏性回填：管理员手动指定自定义 RSS 后，再次拨测绝不覆盖手动填写的字段
	updatedManual, svcerr := svc.AdminUpdateLink(userCtx(admin), link1.ID, &dto.AdminUpsertFriendLinkReq{
		GroupID:     groupID,
		Name:        "Hugo SPA",
		URL:         "https://hugo-spa.example.com",
		Avatar:      "https://hugo-spa.example.com/favicon.ico",
		RSSURL:      "https://hugo-spa.example.com/custom-manual.xml",
		BacklinkURL: probed1.BacklinkURL,
		ColorKey:    "sky",
		Status:      model.FriendStatusApproved,
	})
	if svcerr != nil {
		t.Fatalf("update manual rss: %v", svcerr)
	}
	WaitForFriendBackgroundTasks()
	reprobed1, _ := svc.AdminProbeLink(userCtx(admin), updatedManual.ID)
	if reprobed1.RSSURL != "https://hugo-spa.example.com/custom-manual.xml" {
		t.Fatalf("manual rss_url was overwritten: got %q", reprobed1.RSSURL)
	}

	// 测试 2：<head> 跨子域 Atom 自发现 + Sitemap Index 展开定位 /zh-cn/friends/
	link2, svcerr := svc.AdminCreateLink(userCtx(admin), &dto.AdminUpsertFriendLinkReq{
		GroupID:  groupID,
		Name:     "Sitemap Blog",
		URL:      "https://sitemap-blog.example.com",
		Avatar:   "https://sitemap-blog.example.com/favicon.ico",
		ColorKey: "mint",
		Status:   model.FriendStatusApproved,
	})
	if svcerr != nil {
		t.Fatalf("create link2: %v", svcerr)
	}
	WaitForFriendBackgroundTasks()
	probed2, svcerr := svc.AdminProbeLink(userCtx(admin), link2.ID)
	if svcerr != nil {
		t.Fatalf("probe link2: %v", svcerr)
	}
	if probed2.RSSURL != "https://api.example.com/feed" {
		t.Fatalf("expected <head> cross-subdomain feed https://api.example.com/feed, got %q", probed2.RSSURL)
	}
	if probed2.BacklinkStatus != model.FriendBacklinkVerified || probed2.BacklinkURL != "https://sitemap-blog.example.com/zh-cn/friends/" {
		t.Fatalf("expected sitemap backlink https://sitemap-blog.example.com/zh-cn/friends/, got status=%q url=%q", probed2.BacklinkStatus, probed2.BacklinkURL)
	}

	// 测试 3：配置平台 AI 后，常规三层代码规则无法识别的创意路由由 AI 辅助发现并经代码校验后回填（含 Autofill 与后台拨测两条路径）
	_ = repo.KV.SetKV("ai_api_base_url", aiServer.URL)
	_ = repo.KV.SetKV("ai_api_key", "sk-test-mock")
	_ = repo.KV.SetKV("ai_model", "gpt-test")

	autofillRes, svcerr := svc.AutofillFriendLink(userCtx(alice), &dto.FriendAutofillReq{
		URL: "https://creative.example.com",
	})
	if svcerr != nil {
		t.Fatalf("autofill creative site: %v", svcerr)
	}
	if autofillRes.RSSURL != "https://creative.example.com/dianbo-xml" || autofillRes.BacklinkURL != "https://creative.example.com/chuanmen" {
		t.Fatalf("expected AI-assisted autofill to discover verified rss & backlink, got %+v", autofillRes)
	}

	link3, svcerr := svc.AdminCreateLink(userCtx(admin), &dto.AdminUpsertFriendLinkReq{
		GroupID:  groupID,
		Name:     "Creative",
		URL:      "https://creative.example.com",
		Avatar:   "https://creative.example.com/favicon.ico",
		ColorKey: "violet",
		Status:   model.FriendStatusApproved,
	})
	if svcerr != nil {
		t.Fatalf("create link3: %v", svcerr)
	}
	WaitForFriendBackgroundTasks()
	probed3, svcerr := svc.AdminProbeLink(userCtx(admin), link3.ID)
	if svcerr != nil {
		t.Fatalf("probe link3: %v", svcerr)
	}
	if probed3.RSSURL != "https://creative.example.com/dianbo-xml" {
		t.Fatalf("expected AI fallback verified JSON feed https://creative.example.com/dianbo-xml, got %q", probed3.RSSURL)
	}
	if probed3.BacklinkStatus != model.FriendBacklinkVerified || probed3.BacklinkURL != "https://creative.example.com/chuanmen" {
		t.Fatalf("expected AI fallback verified backlink https://creative.example.com/chuanmen (rejecting evil.other.com), got status=%q url=%q", probed3.BacklinkStatus, probed3.BacklinkURL)
	}
}

func TestFriendDiscoverySecurityAndAdversarialCases(t *testing.T) {
	alice, _, _, admin := setupFriendTest(t)
	svc := NewFriendService()

	if err := repo.KV.SetKV("base_url", "https://myblog.example.org"); err != nil {
		t.Fatalf("set base_url: %v", err)
	}

	// 1. 验证多级中文 IDN 公共后缀隔离与 Punycode 同源一致性
	if sameFriendSiteFamily("alice.公司.香港", "bob.公司.香港") {
		t.Fatalf("expected multi-level IDN public suffix alice.公司.香港 vs bob.公司.香港 to be isolated")
	}
	if !sameFriendSiteFamily("blog.例子.中国", "api.例子.中国") {
		t.Fatalf("expected subdomains under 例子.中国 to share site family")
	}

	// 2. 验证 >64 KiB 被截断的合法 JSON Feed 仍可通过流式头部识别
	largeJSONFeed := `{"version":"https://jsonfeed.org/version/1.1","title":"Big Feed","items":[{"id":"1","content_html":"` + strings.Repeat("x", 90<<10) + `"}]}`
	truncatedHead := []byte(largeJSONFeed)[:friendFeedMaxBytes]
	if !isValidFeedDocument(truncatedHead) {
		t.Fatalf("expected >64 KiB JSON feed truncated at friendFeedMaxBytes to remain valid")
	}

	// 3. 验证 Sitemap <image:loc> / <video:loc> 不会被误当作独立页面提取
	rawSitemap := `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"
        xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">
  <url>
    <loc>https://blog.example.com/friends</loc>
    <image:image><image:loc>https://blog.example.com/uploads/cover.png</image:loc></image:image>
    <video:video><video:loc>https://blog.example.com/uploads/demo.mp4</video:loc></video:video>
  </url>
</urlset>`
	children, locs := parseSitemapXMLBytes([]byte(rawSitemap))
	if len(children) != 0 || len(locs) != 1 || locs[0] != "https://blog.example.com/friends" {
		t.Fatalf("expected only <url><loc> extracted, got children=%v locs=%v", children, locs)
	}

	pub, svcerr := svc.ListPublicFriends(context.Background(), "")
	if svcerr != nil || len(pub.Groups) == 0 {
		t.Fatalf("list groups: %v", svcerr)
	}
	groupID := pub.Groups[0].ID

	// 4. 直接提交跨站 BacklinkURL（企图借本站或第三方页面骗过反链校验）必须在参数校验阶段拦截
	if _, svcerr := svc.CreateMyFriendLink(userCtx(alice), &dto.UpsertMyFriendLinkReq{
		GroupID:     groupID,
		Name:        "Freeloader",
		URL:         "https://freeloader.example.com",
		Avatar:      "https://freeloader.example.com/a.png",
		BacklinkURL: "https://myblog.example.org/",
		ColorKey:    "sky",
	}); svcerr == nil || svcerr.Code != http.StatusBadRequest || !strings.Contains(svcerr.Error(), "invalid_friend_backlink") {
		t.Fatalf("expected cross-site backlink_url rejected with invalid_friend_backlink, got %+v", svcerr)
	}

	llmCalls := 0
	aiServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		llmCalls++
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{
				{"message": map[string]any{"content": `{"rss_candidates":[],"backlink_candidates":[]}`}},
			},
		})
	}))
	t.Cleanup(aiServer.Close)
	_ = repo.KV.SetKV("ai_api_base_url", aiServer.URL)
	_ = repo.KV.SetKV("ai_api_key", "sk-test")
	_ = repo.KV.SetKV("ai_model", "gpt-test")

	flakyOnline := true
	origRT := friendOutboundRoundTripper
	friendOutboundRoundTripper = roundTripFunc(func(req *http.Request) (*http.Response, error) {
		switch req.URL.Hostname() {
		case "myblog.example.org":
			return htmlResp(200, "text/html", `<html><body><a href="https://myblog.example.org">Self Nav</a></body></html>`, req), nil
		case "sneaky.example.com":
			if req.URL.Path == "/links" {
				// 恶意 302 重定向到本站，企图利用本站自身导航链接骗取 verified
				return &http.Response{
					StatusCode: http.StatusFound,
					Header:     http.Header{"Location": []string{"https://myblog.example.org/"}},
					Body:       io.NopCloser(strings.NewReader("")),
					Request:    req,
				}, nil
			}
			if req.URL.Path == "/" || req.URL.Path == "" {
				return htmlResp(200, "text/html", `<html><body><nav><a href="/notes">笔记</a></nav></body></html>`, req), nil
			}
			return htmlResp(404, "text/plain", "404", req), nil
		case "flaky.example.com":
			if !flakyOnline {
				return htmlResp(502, "text/plain", "bad gateway", req), nil
			}
			switch req.URL.Path {
			case "/", "":
				return htmlResp(200, "text/html", `<html><body>hello</body></html>`, req), nil
			case "/friends":
				return htmlResp(200, "text/html", `<html><body><a href="https://myblog.example.org">Friend</a></body></html>`, req), nil
			default:
				return htmlResp(404, "text/plain", "404", req), nil
			}
		}
		return htmlResp(404, "text/plain", "404", req), nil
	})
	t.Cleanup(func() {
		WaitForFriendBackgroundTasks()
		friendOutboundRoundTripper = origRT
	})

	// 5. 留空 BacklinkURL 但对方 /links 302 跳转到本站：绝不能被判为 verified，更不能回填
	sneakyLink, svcerr := svc.AdminCreateLink(userCtx(admin), &dto.AdminUpsertFriendLinkReq{
		GroupID:  groupID,
		Name:     "Sneaky Redirect",
		URL:      "https://sneaky.example.com",
		Avatar:   "https://sneaky.example.com/a.png",
		ColorKey: "crimson",
		Status:   model.FriendStatusApproved,
	})
	if svcerr != nil {
		t.Fatalf("create sneakyLink: %v", svcerr)
	}
	WaitForFriendBackgroundTasks()
	sneakyProbed, svcerr := svc.AdminProbeLink(userCtx(admin), sneakyLink.ID)
	if svcerr != nil {
		t.Fatalf("probe sneakyLink: %v", svcerr)
	}
	if sneakyProbed.BacklinkStatus == model.FriendBacklinkVerified || sneakyProbed.BacklinkURL != "" {
		t.Fatalf("302 redirect to selfHost bypassed backlink check: status=%q url=%q", sneakyProbed.BacklinkStatus, sneakyProbed.BacklinkURL)
	}

	// 6. 批量全量拨测 RunFriendLinksProbeRound(true) 绝不触发 LLM 兜底风暴
	callsBeforeBatch := llmCalls
	RunFriendLinksProbeRound(true)
	if llmCalls != callsBeforeBatch {
		t.Fatalf("expected batch probe round to trigger 0 LLM calls, got %d -> %d", callsBeforeBatch, llmCalls)
	}

	// 7. 瞬时故障（!Reachable）不得将已 verified 的反链覆盖为 missing；且 AdminReviewLink 不会覆盖已回填的字段
	flakyLink, svcerr := svc.AdminCreateLink(userCtx(admin), &dto.AdminUpsertFriendLinkReq{
		GroupID:  groupID,
		Name:     "Flaky Blog",
		URL:      "https://flaky.example.com",
		Avatar:   "https://flaky.example.com/a.png",
		ColorKey: "jade",
		Status:   model.FriendStatusPreApproved,
	})
	if svcerr != nil {
		t.Fatalf("create flakyLink: %v", svcerr)
	}
	WaitForFriendBackgroundTasks()

	reviewedFlaky, svcerr := svc.AdminReviewLink(userCtx(admin), flakyLink.ID, &dto.AdminReviewFriendLinkReq{
		Status:     model.FriendStatusApproved,
		ReviewNote: "人工复核通过",
	})
	if svcerr != nil {
		t.Fatalf("review flakyLink: %v", svcerr)
	}
	if reviewedFlaky.BacklinkStatus != model.FriendBacklinkVerified || reviewedFlaky.BacklinkURL != "https://flaky.example.com/friends" {
		t.Fatalf("expected AdminReviewLink to preserve backfilled backlink, got status=%q url=%q", reviewedFlaky.BacklinkStatus, reviewedFlaky.BacklinkURL)
	}

	flakyOnline = false
	afterOutage, svcerr := svc.AdminProbeLink(userCtx(admin), flakyLink.ID)
	if svcerr != nil {
		t.Fatalf("probe flakyLink during outage: %v", svcerr)
	}
	if afterOutage.BacklinkStatus != model.FriendBacklinkVerified {
		t.Fatalf("expected transient outage to preserve verified backlink_status, got %q", afterOutage.BacklinkStatus)
	}
}

func TestFriendBacklinkAliasHostsAndRedirectGuard(t *testing.T) {
	alice, _, editor, admin := setupFriendTest(t)
	svc := NewFriendService()

	if err := repo.KV.SetKV("base_url", "https://blog.example.org"); err != nil {
		t.Fatalf("set base_url: %v", err)
	}

	// 1. 权限控制：普通用户与编辑者均不可读取或修改友链反链别名设置
	if _, err := svc.AdminGetSettings(userCtx(alice)); err == nil || err.Code != http.StatusForbidden {
		t.Fatalf("expected alice AdminGetSettings forbidden, got %v", err)
	}
	if _, err := svc.AdminUpdateSettings(userCtx(editor), &dto.AdminUpdateFriendSettingsReq{
		BacklinkAliasHosts: []string{"example.org"},
	}); err == nil || err.Code != http.StatusForbidden {
		t.Fatalf("expected editor AdminUpdateSettings forbidden, got %v", err)
	}

	// 2. 非法格式拦截：通配符、内网主机名、字面量 IP（IPv4/IPv6）、凭据、伪协议、公共后缀根域、裸斜杠与超量切片一律拒绝
	overCapList := make([]string, 129)
	for i := range overCapList {
		overCapList[i] = "example.org"
	}
	invalidSamples := [][]string{
		{"*.example.org"},
		{"localhost"},
		{"nas.local"},
		{"db.internal"},
		{"127.0.0.1"},
		{"192.168.1.1"},
		{"[::1]"},
		{"user:pass@example.org"},
		{"javascript:alert(1)"},
		{"github.io"},
		{"co.uk"},
		{"公司.香港"},
		{"//example.org"},
		{"http:///example.org"},
		{"ftp://example.org"},
		{"example.org:8080"},
		{"İİİİİİİİİİ,http://a"},
		overCapList,
	}
	for _, bad := range invalidSamples {
		if _, err := svc.AdminUpdateSettings(userCtx(admin), &dto.AdminUpdateFriendSettingsReq{
			BacklinkAliasHosts: bad,
		}); err == nil || err.Code != http.StatusBadRequest || !strings.Contains(err.Error(), "invalid_friend_backlink_alias") {
			t.Fatalf("expected %v rejected as invalid_friend_backlink_alias, got %v", bad, err)
		}
	}

	// 2b. 空列表与 nil 输入必须返回非 nil 空切片 []string{}（保证 JSON 序列化为 [] 而非 null）
	for _, emptyInput := range [][]string{nil, {}, {"   ", " , ； "}} {
		normEmpty, svcerr := NormalizeAndValidateFriendBacklinkAliasHosts(emptyInput)
		if svcerr != nil || normEmpty == nil || len(normEmpty) != 0 {
			t.Fatalf("expected non-nil empty slice for %v, got slice=%#v err=%v", emptyInput, normEmpty, svcerr)
		}
	}

	// 3. 规范化与去重：支持管理员误粘贴带协议/路径/含逗号查询参数/分号路径参数/大小写/末尾点及中英文逗号无空格分隔的输入
	savedSettings, svcerr := svc.AdminUpdateSettings(userCtx(admin), &dto.AdminUpdateFriendSettingsReq{
		BacklinkAliasHosts: []string{
			"https://WWW.Example.ORG/links?tags=blog,tech, example.org.",
			"https://www.example.org/links;v=1",
			"http://example.org:80/links，https://portal.example.net/about",
		},
	})
	if svcerr != nil {
		t.Fatalf("AdminUpdateSettings valid aliases: %v", svcerr)
	}
	WaitForFriendBackgroundTasks()
	if len(savedSettings.BacklinkAliasHosts) != 3 ||
		savedSettings.BacklinkAliasHosts[0] != "www.example.org" ||
		savedSettings.BacklinkAliasHosts[1] != "example.org" ||
		savedSettings.BacklinkAliasHosts[2] != "portal.example.net" {
		t.Fatalf("unexpected normalized aliases: %+v", savedSettings.BacklinkAliasHosts)
	}

	// 收敛回 www.example.org + example.org 供后续用例验证
	savedSettings, svcerr = svc.AdminUpdateSettings(userCtx(admin), &dto.AdminUpdateFriendSettingsReq{
		BacklinkAliasHosts: []string{"www.example.org", "example.org"},
	})
	if svcerr != nil {
		t.Fatalf("reset aliases: %v", svcerr)
	}
	WaitForFriendBackgroundTasks()

	loadedSettings, svcerr := svc.AdminGetSettings(userCtx(admin))
	if svcerr != nil || len(loadedSettings.BacklinkAliasHosts) != 2 {
		t.Fatalf("AdminGetSettings failed: err=%v resp=%+v", svcerr, loadedSettings)
	}

	origRT := friendOutboundRoundTripper
	friendOutboundRoundTripper = roundTripFunc(func(req *http.Request) (*http.Response, error) {
		switch req.URL.Hostname() {
		case "example.org", "www.example.org", "blog.example.org":
			// 别名站点与主站首页均天然包含指向自身的导航链接
			return htmlResp(200, "text/html", `<html><body><a href="https://example.org">Main</a><a href="https://blog.example.org">Blog</a></body></html>`, req), nil

		case "docs.example.org":
			// 同根域下的其他兄弟子站（包含指向 blog.example.org 的页脚）
			return htmlResp(200, "text/html", `<html><body><a href="https://blog.example.org">Blog</a></body></html>`, req), nil

		case "alias-www.test.com":
			switch req.URL.Path {
			case "/", "":
				return htmlResp(200, "text/html", `<html><body><nav><a href="/friends">友链</a></nav></body></html>`, req), nil
			case "/friends":
				return htmlResp(200, "text/html", `<html><body><a href="https://www.example.org/">My Portal</a></body></html>`, req), nil
			default:
				return htmlResp(404, "text/plain", "404", req), nil
			}

		case "alias-root.test.com":
			switch req.URL.Path {
			case "/", "":
				return htmlResp(200, "text/html", `<html><body>hello</body></html>`, req), nil
			case "/links":
				return htmlResp(200, "text/html", `<html><body><a href="https://example.org">Root Portal</a></body></html>`, req), nil
			default:
				return htmlResp(404, "text/plain", "404", req), nil
			}

		case "late-alias.test.com":
			switch req.URL.Path {
			case "/", "":
				return htmlResp(200, "text/html", `<html><body>hello</body></html>`, req), nil
			case "/links":
				return htmlResp(200, "text/html", `<html><body><a href="https://legacy.example.net/">Legacy Site</a></body></html>`, req), nil
			default:
				return htmlResp(404, "text/plain", "404", req), nil
			}

		case "userinfo-spoof.test.com":
			// SPA 脚本内嵌 userinfo 伪装 URL（https://example.org@evil.com），不得命中反链
			return htmlResp(200, "text/html", `<html><body><script>window.__DATA__ = {"link":"https://example.org@evil.com/path"}</script></body></html>`, req), nil

		case "sneaky-cross.test.com":
			if req.URL.Path == "/links" {
				return &http.Response{
					StatusCode: http.StatusFound,
					Header:     http.Header{"Location": []string{"https://www.example.org/"}},
					Body:       io.NopCloser(strings.NewReader("")),
					Request:    req,
				}, nil
			}
			return htmlResp(200, "text/html", `<html><body>sneaky</body></html>`, req), nil

		case "sneaky-sub.example.org":
			switch req.URL.Path {
			case "/links":
				// 302 跳转到已配置的别名域名必须拦截
				return &http.Response{
					StatusCode: http.StatusFound,
					Header:     http.Header{"Location": []string{"https://www.example.org/"}},
					Body:       io.NopCloser(strings.NewReader("")),
					Request:    req,
				}, nil
			case "/friends":
				// 302 跳转到同根域其他兄弟子站（如 docs.example.org）同样必须拦截，严防跨子域借壳自证
				return &http.Response{
					StatusCode: http.StatusFound,
					Header:     http.Header{"Location": []string{"https://docs.example.org/"}},
					Body:       io.NopCloser(strings.NewReader("")),
					Request:    req,
				}, nil
			default:
				// 自身页面仅含指向 sneaky-sub.example.org 自己的自链与兄弟子站 docs.example.org，绝不得因为配置了 example.org 别名而误判为本站反链
				return htmlResp(200, "text/html", `<html><body><a href="https://sneaky-sub.example.org/about">Self</a><a href="https://docs.example.org/">Docs</a></body></html>`, req), nil
			}
		}
		return htmlResp(404, "text/plain", "404", req), nil
	})
	t.Cleanup(func() {
		WaitForFriendBackgroundTasks()
		friendOutboundRoundTripper = origRT
	})

	pub, svcerr := svc.ListPublicFriends(context.Background(), "")
	if svcerr != nil || len(pub.Groups) == 0 {
		t.Fatalf("list groups: %v", svcerr)
	}
	groupID := pub.Groups[0].ID

	// 3b. 普通用户禁止提交本站主域名或任何反链别名域名作为友链 URL（防 AI 自动过审自证）
	for _, selfOrAlias := range []string{"https://blog.example.org", "https://example.org", "https://www.example.org"} {
		if _, err := svc.CreateMyFriendLink(userCtx(alice), &dto.UpsertMyFriendLinkReq{
			GroupID:  groupID,
			Name:     "Self Spoof",
			URL:      selfOrAlias,
			Avatar:   "https://alias-www.test.com/a.png",
			ColorKey: "sky",
		}); err == nil || err.Code != http.StatusBadRequest || !strings.Contains(err.Error(), "invalid_friend_url") {
			t.Fatalf("expected user CreateMyFriendLink(%s) rejected with invalid_friend_url, got %v", selfOrAlias, err)
		}
	}

	// 4. 对方友链页挂 https://www.example.org/ -> 反链校验通过并自动回填 backlink_url
	l1, svcerr := svc.AdminCreateLink(userCtx(admin), &dto.AdminUpsertFriendLinkReq{
		GroupID:  groupID,
		Name:     "Alias WWW Friend",
		URL:      "https://alias-www.test.com",
		Avatar:   "https://alias-www.test.com/a.png",
		ColorKey: "sky",
		Status:   model.FriendStatusApproved,
	})
	if svcerr != nil {
		t.Fatalf("create l1: %v", svcerr)
	}
	WaitForFriendBackgroundTasks()
	p1, svcerr := svc.AdminProbeLink(userCtx(admin), l1.ID)
	if svcerr != nil {
		t.Fatalf("probe l1: %v", svcerr)
	}
	if p1.BacklinkStatus != model.FriendBacklinkVerified || p1.BacklinkURL != "https://alias-www.test.com/friends" {
		t.Fatalf("expected www.example.org alias verified & backfilled, got status=%q url=%q", p1.BacklinkStatus, p1.BacklinkURL)
	}

	// 5. 对方友链页挂 https://example.org -> 反链校验通过并自动回填 backlink_url
	l2, svcerr := svc.AdminCreateLink(userCtx(admin), &dto.AdminUpsertFriendLinkReq{
		GroupID:  groupID,
		Name:     "Alias Root Friend",
		URL:      "https://alias-root.test.com",
		Avatar:   "https://alias-root.test.com/a.png",
		ColorKey: "mint",
		Status:   model.FriendStatusApproved,
	})
	if svcerr != nil {
		t.Fatalf("create l2: %v", svcerr)
	}
	WaitForFriendBackgroundTasks()
	p2, svcerr := svc.AdminProbeLink(userCtx(admin), l2.ID)
	if svcerr != nil {
		t.Fatalf("probe l2: %v", svcerr)
	}
	if p2.BacklinkStatus != model.FriendBacklinkVerified || p2.BacklinkURL != "https://alias-root.test.com/links" {
		t.Fatalf("expected example.org alias verified & backfilled, got status=%q url=%q", p2.BacklinkStatus, p2.BacklinkURL)
	}

	// 6. 对方 /links 或 /friends 302 重定向到别名域名、同根域兄弟子站或仅含自身自链时均被拦截，绝不判为 verified
	for _, sneakyURL := range []string{"https://sneaky-cross.test.com", "https://sneaky-sub.example.org", "https://userinfo-spoof.test.com"} {
		sl, svcerr := svc.AdminCreateLink(userCtx(admin), &dto.AdminUpsertFriendLinkReq{
			GroupID:  groupID,
			Name:     "Sneaky Alias Redirect",
			URL:      sneakyURL,
			Avatar:   sneakyURL + "/a.png",
			ColorKey: "crimson",
			Status:   model.FriendStatusApproved,
		})
		if svcerr != nil {
			t.Fatalf("create sneaky (%s): %v", sneakyURL, svcerr)
		}
		WaitForFriendBackgroundTasks()
		sp, svcerr := svc.AdminProbeLink(userCtx(admin), sl.ID)
		if svcerr != nil {
			t.Fatalf("probe sneaky (%s): %v", sneakyURL, svcerr)
		}
		if sp.BacklinkStatus == model.FriendBacklinkVerified || sp.BacklinkURL != "" {
			t.Fatalf("alias bypass check failed for %s: status=%q url=%q", sneakyURL, sp.BacklinkStatus, sp.BacklinkURL)
		}
	}

	// 7. www 对称性：仅配置 ["www.example.org"] 时，对方挂裸根域 https://example.org 同样识别通过，且 302 -> https://example.org 同样拦截
	if _, svcerr := svc.AdminUpdateSettings(userCtx(admin), &dto.AdminUpdateFriendSettingsReq{
		BacklinkAliasHosts: []string{"www.example.org"},
	}); svcerr != nil {
		t.Fatalf("update only www.example.org: %v", svcerr)
	}
	WaitForFriendBackgroundTasks()
	if !htmlContainsBacklinkToHostsForSite(`<html><body><a href="https://example.org/">Bare Root</a></body></html>`, "friend.test.com", []string{"blog.example.org"}, []string{"www.example.org"}) {
		t.Fatalf("expected configuring www.example.org to also match bare https://example.org/")
	}
	if isValidBacklinkPageHost("sneaky-sub.example.org", "example.org", []string{"blog.example.org"}, []string{"www.example.org"}) {
		t.Fatalf("expected configuring www.example.org to also block redirect to bare example.org")
	}

	// 8. 冷却键联动刷新与自动重测：原本因未配置 legacy.example.net 而被标为 missing 并写入 7 天冷却键的友链，在新增该别名后自动失效旧冷却并重测为 verified
	lateLink, svcerr := svc.AdminCreateLink(userCtx(admin), &dto.AdminUpsertFriendLinkReq{
		GroupID:  groupID,
		Name:     "Late Alias Friend",
		URL:      "https://late-alias.test.com",
		Avatar:   "https://late-alias.test.com/a.png",
		ColorKey: "ocean",
		Status:   model.FriendStatusApproved,
	})
	if svcerr != nil {
		t.Fatalf("create lateLink: %v", svcerr)
	}
	WaitForFriendBackgroundTasks()
	beforeAlias, gErr := repo.Friend.GetLink(lateLink.ID)
	if gErr != nil || beforeAlias.BacklinkStatus != model.FriendBacklinkMissing {
		t.Fatalf("expected lateLink initially missing, got err=%v status=%q", gErr, beforeAlias.BacklinkStatus)
	}

	if _, svcerr := svc.AdminUpdateSettings(userCtx(admin), &dto.AdminUpdateFriendSettingsReq{
		BacklinkAliasHosts: []string{"www.example.org", "legacy.example.net"},
	}); svcerr != nil {
		t.Fatalf("add legacy.example.net alias: %v", svcerr)
	}
	WaitForFriendBackgroundTasks()
	afterAlias, gErr := repo.Friend.GetLink(lateLink.ID)
	if gErr != nil || afterAlias.BacklinkStatus != model.FriendBacklinkVerified || afterAlias.BacklinkURL != "https://late-alias.test.com/links" {
		t.Fatalf("expected lateLink auto-reprobed to verified after alias update, got err=%v status=%q url=%q", gErr, afterAlias.BacklinkStatus, afterAlias.BacklinkURL)
	}
}

func TestFriendRedirectsAndNonStandardPortsSettings(t *testing.T) {
	alice, _, _, admin := setupFriendTest(t)
	svc := NewFriendService()

	if err := repo.KV.SetKV("base_url", "https://blog.example.org"); err != nil {
		t.Fatalf("set base_url: %v", err)
	}

	// 1. 默认设置应开启重定向（5 跳）与非标端口支持，且非法 max_redirects 范围（0 或 11）必须拒绝
	defCfg, svcerr := svc.AdminGetSettings(userCtx(admin))
	if svcerr != nil {
		t.Fatalf("AdminGetSettings default: %v", svcerr)
	}
	if !defCfg.AllowRedirects || defCfg.MaxRedirects != 5 || !defCfg.AllowNonStandardPorts {
		t.Fatalf("unexpected default probe settings: %+v", defCfg)
	}
	for _, badMax := range []int{0, -1, 11, 99} {
		v := badMax
		if _, err := svc.AdminUpdateSettings(userCtx(admin), &dto.AdminUpdateFriendSettingsReq{
			MaxRedirects: &v,
		}); err == nil || err.Code != http.StatusBadRequest || !strings.Contains(err.Error(), "invalid_friend_max_redirects") {
			t.Fatalf("expected max_redirects=%d rejected, got %v", badMax, err)
		}
	}

	origRT := friendOutboundRoundTripper
	friendOutboundRoundTripper = roundTripFunc(func(req *http.Request) (*http.Response, error) {
		switch req.URL.Host {
		case "nas-friend.test.com:8443":
			switch req.URL.Path {
			case "/", "":
				return htmlResp(200, "text/html", `<html><head><title>NAS Blog</title><link rel="alternate" type="application/rss+xml" href="/rss.xml"/></head><body><a href="/friends">友链</a></body></html>`, req), nil
			case "/rss.xml":
				return htmlResp(200, "application/rss+xml", `<?xml version="1.0"?><rss version="2.0"><channel><title>NAS</title></channel></rss>`, req), nil
			case "/friends":
				return htmlResp(200, "text/html", `<html><body><a href="https://blog.example.org:8443/">Main</a></body></html>`, req), nil
			}
		case "subpath-friend.test.org":
			switch req.URL.Path {
			case "/blog", "/blog/":
				return htmlResp(200, "text/html", `<html><head><title>Subpath Blog</title></head><body><a href="/blog/friends">友链</a></body></html>`, req), nil
			case "/blog/friends":
				return htmlResp(200, "text/html", `<html><body><a href="https://blog.example.org">Backlink</a></body></html>`, req), nil
			}
		case "old-domain.test.com":
			// 301 -> 中转页 -> 302 -> 新域名 :2096（共 2 跳重定向）
			return &http.Response{
				StatusCode: http.StatusMovedPermanently,
				Header:     http.Header{"Location": []string{"https://hop1.test.net/go"}},
				Body:       io.NopCloser(strings.NewReader("")),
				Request:    req,
			}, nil
		case "hop1.test.net":
			return &http.Response{
				StatusCode: http.StatusFound,
				Header:     http.Header{"Location": []string{"https://new-domain.test.org:2096/"}},
				Body:       io.NopCloser(strings.NewReader("")),
				Request:    req,
			}, nil
		case "new-domain.test.org:2096":
			switch req.URL.Path {
			case "/", "":
				return htmlResp(200, "text/html", `<html><head><title>Migrated Blog</title></head><body><nav><a href="/links">Links</a></nav></body></html>`, req), nil
			case "/links":
				return htmlResp(200, "text/html", `<html><body><a href="https://blog.example.org">Backlink</a></body></html>`, req), nil
			case "/feed.xml":
				return htmlResp(200, "application/rss+xml", `<?xml version="1.0"?><rss version="2.0"><channel><title>Migrated</title></channel></rss>`, req), nil
			}
		case "piggyback.test.com", "piggyback.evil.org":
			// 企图 302 跳转到已登记友链 nas-friend.test.com:8443/friends 子路径盗用其反链状态（覆盖同根域与跨域两种借壳）
			return &http.Response{
				StatusCode: http.StatusFound,
				Header:     http.Header{"Location": []string{"https://nas-friend.test.com:8443/friends"}},
				Body:       io.NopCloser(strings.NewReader("")),
				Request:    req,
			}, nil
		case "subpage-piggy.test.com":
			if req.URL.Path == "/links" {
				return &http.Response{
					StatusCode: http.StatusFound,
					Header:     http.Header{"Location": []string{"https://nas-friend.test.com:8443/friends"}},
					Body:       io.NopCloser(strings.NewReader("")),
					Request:    req,
				}, nil
			}
			return htmlResp(200, "text/html", `<html><body><a href="/links">Links</a><script>var u="https://blog.example.org:123!@evil.com/"</script></body></html>`, req), nil
		}
		return htmlResp(404, "text/plain", "404", req), nil
	})
	t.Cleanup(func() {
		WaitForFriendBackgroundTasks()
		friendOutboundRoundTripper = origRT
	})

	pub, svcerr := svc.ListPublicFriends(context.Background(), "")
	if svcerr != nil || len(pub.Groups) == 0 {
		t.Fatalf("list groups: %v", svcerr)
	}
	groupID := pub.Groups[0].ID

	// 2. 非标端口友链（:8443）申请、拨测、反链与 RSS 发现全流程通过
	nasLink, svcerr := svc.AdminCreateLink(userCtx(admin), &dto.AdminUpsertFriendLinkReq{
		GroupID:  groupID,
		Name:     "NAS Friend",
		URL:      "https://nas-friend.test.com:8443",
		Avatar:   "https://nas-friend.test.com:8443/favicon.ico",
		ColorKey: "sky",
		Status:   model.FriendStatusApproved,
	})
	if svcerr != nil {
		t.Fatalf("create non-std port link: %v", svcerr)
	}
	WaitForFriendBackgroundTasks()
	probedNAS, svcerr := svc.AdminProbeLink(userCtx(admin), nasLink.ID)
	if svcerr != nil {
		t.Fatalf("probe non-std port link: %v", svcerr)
	}
	if probedNAS.HealthStatus != model.FriendHealthHealthy || probedNAS.BacklinkStatus != model.FriendBacklinkVerified || probedNAS.RSSURL != "https://nas-friend.test.com:8443/rss.xml" {
		t.Fatalf("expected non-std port link healthy + verified + rss, got %+v", probedNAS)
	}

	// 3. 跨域 + 非标端口两跳重定向（old-domain.test.com -> hop1 -> new-domain.test.org:2096）：
	//    a) max_redirects=1 时因跳数超限不可达；
	//    b) max_redirects=2 时可达且反链与 RSS 发现通过，且不会回填跨域 backlink_url 破坏后续编辑；
	//    c) allow_redirects=false 时不跟随重定向。
	oneHop := 1
	if _, svcerr := svc.AdminUpdateSettings(userCtx(admin), &dto.AdminUpdateFriendSettingsReq{
		MaxRedirects: &oneHop,
	}); svcerr != nil {
		t.Fatalf("set max_redirects=1: %v", svcerr)
	}
	WaitForFriendBackgroundTasks()

	migLink, svcerr := svc.AdminCreateLink(userCtx(admin), &dto.AdminUpsertFriendLinkReq{
		GroupID:  groupID,
		Name:     "Migrated Friend",
		URL:      "https://old-domain.test.com",
		Avatar:   "https://old-domain.test.com/a.png",
		ColorKey: "mint",
		Status:   model.FriendStatusApproved,
	})
	if svcerr != nil {
		t.Fatalf("create migLink: %v", svcerr)
	}
	WaitForFriendBackgroundTasks()
	probedHop1, svcerr := svc.AdminProbeLink(userCtx(admin), migLink.ID)
	if svcerr != nil {
		t.Fatalf("probe migLink with max_redirects=1: %v", svcerr)
	}
	if probedHop1.HealthStatus != model.FriendHealthUnreachable {
		t.Fatalf("expected 2-hop redirect to fail when max_redirects=1, got %+v", probedHop1)
	}

	twoHops := 2
	if _, svcerr := svc.AdminUpdateSettings(userCtx(admin), &dto.AdminUpdateFriendSettingsReq{
		MaxRedirects: &twoHops,
	}); svcerr != nil {
		t.Fatalf("set max_redirects=2: %v", svcerr)
	}
	WaitForFriendBackgroundTasks()
	probedHop2, svcerr := svc.AdminProbeLink(userCtx(admin), migLink.ID)
	if svcerr != nil {
		t.Fatalf("probe migLink with max_redirects=2: %v", svcerr)
	}
	if probedHop2.HealthStatus != model.FriendHealthHealthy || probedHop2.BacklinkStatus != model.FriendBacklinkVerified || probedHop2.RSSURL != "https://new-domain.test.org:2096/feed.xml" {
		t.Fatalf("expected 2-hop redirect healthy + verified + rss when max_redirects=2, got %+v", probedHop2)
	}
	if probedHop2.BacklinkURL != "" {
		t.Fatalf("expected cross-domain backlink_url left empty so editing stays valid, got %q", probedHop2.BacklinkURL)
	}

	// 自动识别（Autofill）同样支持跨域+非标端口重定向且返回的字段可直接提交；且已登记的子路径友链再次点击 Autofill 不发生自冲突
	afResp, svcerr := svc.AutofillFriendLink(userCtx(alice), &dto.FriendAutofillReq{URL: "https://old-domain.test.com"})
	if svcerr != nil || afResp.Name != "Migrated Blog" || afResp.BacklinkURL != "" {
		t.Fatalf("unexpected autofill on redirected domain: resp=%+v err=%v", afResp, svcerr)
	}
	if _, svcerr := svc.AdminCreateLink(userCtx(admin), &dto.AdminUpsertFriendLinkReq{
		GroupID:  groupID,
		Name:     "Subpath Blog",
		URL:      "https://subpath-friend.test.org/blog",
		Avatar:   "https://subpath-friend.test.org/a.png",
		ColorKey: "jade",
		Status:   model.FriendStatusApproved,
	}); svcerr != nil {
		t.Fatalf("create subpath friend: %v", svcerr)
	}
	WaitForFriendBackgroundTasks()
	afSub, svcerr := svc.AutofillFriendLink(userCtx(admin), &dto.FriendAutofillReq{URL: "https://subpath-friend.test.org/blog"})
	if svcerr != nil || afSub.Name != "Subpath Blog" || afSub.BacklinkURL != "https://subpath-friend.test.org/blog/friends" {
		t.Fatalf("expected existing subpath friend autofill to succeed without self-conflict, got resp=%+v err=%v", afSub, svcerr)
	}

	// 4. 借用其他已登记友链站点做 302 跳转蹭反链（同根域、跨域、仅 /links 子页跳转及 RFC3986 userinfo 端口伪装）均必须拦截反链自证
	for _, piggyURL := range []string{"https://piggyback.test.com", "https://piggyback.evil.org", "https://subpage-piggy.test.com"} {
		piggyLink, svcerr := svc.AdminCreateLink(userCtx(admin), &dto.AdminUpsertFriendLinkReq{
			GroupID:  groupID,
			Name:     "Piggyback",
			URL:      piggyURL,
			Avatar:   piggyURL + "/a.png",
			ColorKey: "crimson",
			Status:   model.FriendStatusApproved,
		})
		if svcerr != nil {
			t.Fatalf("create piggyLink (%s): %v", piggyURL, svcerr)
		}
		WaitForFriendBackgroundTasks()
		probedPiggy, _ := svc.AdminProbeLink(userCtx(admin), piggyLink.ID)
		if probedPiggy.BacklinkStatus == model.FriendBacklinkVerified || probedPiggy.BacklinkURL != "" || probedPiggy.RSSURL != "" {
			t.Fatalf("expected piggyback (%s) redirect to existing friend link NOT verified, got %+v", piggyURL, probedPiggy)
		}
	}

	// 4b. 仅持有 friends:read 只读 API Token 的管理员上下文不得读取或修改后台友链设置
	readOnlyAdminCtx := ctxutils.WithAPIToken(userCtx(admin), &ctxutils.APITokenInfo{
		Name:   "ro-token",
		Scopes: []string{constant.ScopeFriendsRead},
	})
	if _, err := svc.AdminGetSettings(readOnlyAdminCtx); err == nil || err.Code != http.StatusForbidden {
		t.Fatalf("expected friends:read token rejected on AdminGetSettings, got %v", err)
	}
	if _, err := svc.AdminUpdateSettings(readOnlyAdminCtx, &dto.AdminUpdateFriendSettingsReq{}); err == nil || err.Code != http.StatusForbidden {
		t.Fatalf("expected friends:read token rejected on AdminUpdateSettings, got %v", err)
	}

	// 5. 关闭 allow_redirects 与 allow_non_standard_ports 后立即生效，且自动重测将原非标端口/重定向条目立即降级为 unreachable + missing
	disallowRedir := false
	disallowPort := false
	if _, svcerr := svc.AdminUpdateSettings(userCtx(admin), &dto.AdminUpdateFriendSettingsReq{
		AllowRedirects:        &disallowRedir,
		AllowNonStandardPorts: &disallowPort,
	}); svcerr != nil {
		t.Fatalf("disable redirects & non-std ports: %v", svcerr)
	}
	WaitForFriendBackgroundTasks()

	reloadedNAS, _ := repo.Friend.GetLink(nasLink.ID)
	reloadedMig, _ := repo.Friend.GetLink(migLink.ID)
	if reloadedNAS.HealthStatus != model.FriendHealthUnreachable || reloadedNAS.BacklinkStatus != model.FriendBacklinkMissing {
		t.Fatalf("expected non-std port link downgraded after policy tighten, got health=%s backlink=%s", reloadedNAS.HealthStatus, reloadedNAS.BacklinkStatus)
	}
	if reloadedMig.HealthStatus != model.FriendHealthUnreachable || reloadedMig.BacklinkStatus != model.FriendBacklinkMissing {
		t.Fatalf("expected redirect link downgraded after policy tighten, got health=%s backlink=%s", reloadedMig.HealthStatus, reloadedMig.BacklinkStatus)
	}

	if _, svcerr := svc.CreateMyFriendLink(userCtx(alice), &dto.UpsertMyFriendLinkReq{
		GroupID:  groupID,
		Name:     "Blocked Port",
		URL:      "https://another.test.com:8080",
		Avatar:   "https://another.test.com/a.png",
		ColorKey: "sky",
	}); svcerr == nil || svcerr.Code != http.StatusBadRequest {
		t.Fatalf("expected non-standard port rejected when AllowNonStandardPorts=false, got %v", svcerr)
	}
}

func TestOutboundSSRFAllowlistConfigSyncAndFriendProbe(t *testing.T) {
	alice, _, _, admin := setupFriendTest(t)
	groups, err := repo.Friend.ListGroups(false, "")
	if err != nil || len(groups) == 0 {
		t.Fatalf("list default groups: %v", err)
	}
	groupID := groups[0].ID
	adminSvc := &AdminService{}
	friendSvc := NewFriendService()

	if err := repo.KV.SetKV("base_url", "https://myblog.example.org"); err != nil {
		t.Fatalf("set base_url: %v", err)
	}
	ListenOutboundSecurityChanges()

	// 1. 非法域名白名单与非法 CIDR 白名单在 SaveConfig / SetKV 时必须直接返回 400 拒绝写入
	for _, badDomain := range []string{"*", "*.com", "*.co.uk", "https://intra.home.arpa", "intra.home.arpa:8080", "127.0.0.1"} {
		svcerr := adminSvc.SaveConfig(&dto.SaveConfigReq{
			Items: []dto.KVDto{{Key: OutboundSSRFDomainWhitelistKey, Value: badDomain}},
		})
		if svcerr == nil || svcerr.Code != http.StatusBadRequest || svcerr.Error() != "invalid_outbound_domain_whitelist" {
			t.Fatalf("expected SaveConfig(%q) to return 400 invalid_outbound_domain_whitelist, got %+v", badDomain, svcerr)
		}
	}
	if svcerr := adminSvc.SetKV(OutboundSSRFCIDRWhitelistKey, &dto.SetKVReq{Value: "10.0.0.0/99"}); svcerr == nil ||
		svcerr.Code != http.StatusBadRequest || svcerr.Error() != "invalid_outbound_cidr_whitelist" {
		t.Fatalf("expected SetKV invalid CIDR to return 400 invalid_outbound_cidr_whitelist, got %+v", svcerr)
	}

	// 2. 多副本 config_changed 通知同步测试：模拟另一副本直接写库（不触发本进程 SetKV），收到广播后立即刷新缓存
	if GetOutboundAllowlist().MatchHost("node1.home.arpa") {
		t.Fatal("expected node1.home.arpa not matched initially")
	}
	peerKV := &model.KV{
		Key:   OutboundSSRFDomainWhitelistKey,
		Value: model.JSONMap{"value": "*.home.arpa"},
	}
	if err := repo.GetDB().Create(peerKV).Error; err != nil {
		t.Fatalf("simulate peer replica DB write: %v", err)
	}
	// 未收到 config_changed 前本实例仍持有旧的 atomic.Pointer 快照
	if GetOutboundAllowlist().MatchHost("node1.home.arpa") {
		t.Fatal("expected local atomic cache to remain unchanged before config_changed notification")
	}
	onOutboundSecurityConfigChanged(OutboundSSRFDomainWhitelistKey)
	if !GetOutboundAllowlist().MatchHost("node1.home.arpa") {
		t.Fatal("expected config_changed notification to reload atomic allowlist cache on peer replica")
	}
	// 模拟 Redis 断线重连后的空消息全量刷新
	if err := repo.GetDB().Where("key = ?", OutboundSSRFDomainWhitelistKey).Delete(&model.KV{}).Error; err != nil {
		t.Fatalf("simulate peer delete: %v", err)
	}
	onOutboundSecurityConfigChanged("")
	if GetOutboundAllowlist().MatchHost("node1.home.arpa") {
		t.Fatal("expected empty reconnect notification to flush and reload allowlist cache")
	}

	// 3. 真实本地 httptest.NewServer 联调：验证友链拨测、反链核验、RSS 抓取及 302 越权跳转拦截
	localBlog := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/", "":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = w.Write([]byte(`<!DOCTYPE html><html><head><title>Local Intra Blog</title><link rel="alternate" type="application/rss+xml" href="/rss.xml" /></head><body><a href="/friends">友链</a></body></html>`))
		case "/friends":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = w.Write([]byte(`<!DOCTYPE html><html><body><a href="https://myblog.example.org">My Blog</a></body></html>`))
		case "/rss.xml":
			w.Header().Set("Content-Type", "application/rss+xml; charset=utf-8")
			_, _ = w.Write([]byte(`<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Intra</title><item><title>Hello LAN</title><pubDate>Sat, 28 Nov 2026 10:00:00 GMT</pubDate></item></channel></rss>`))
		case "/evil-redirect":
			http.Redirect(w, r, "http://169.254.169.254/latest/meta-data/", http.StatusFound)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer localBlog.Close()

	allowNonStdPort := true
	allowRedir := true
	if _, svcerr := friendSvc.AdminUpdateSettings(userCtx(admin), &dto.AdminUpdateFriendSettingsReq{
		AllowNonStandardPorts: &allowNonStdPort,
		AllowRedirects:        &allowRedir,
	}); svcerr != nil {
		t.Fatalf("enable non-standard ports for local test server: %v", svcerr)
	}

	// 未加入白名单前：指向本机 127.0.0.1 的友链地址被拦截
	if _, svcerr := friendSvc.AdminCreateLink(userCtx(admin), &dto.AdminUpsertFriendLinkReq{
		GroupID:  groupID,
		Name:     "Blocked Local",
		URL:      localBlog.URL,
		Avatar:   localBlog.URL + "/avatar.png",
		ColorKey: "sky",
		Status:   model.FriendStatusApproved,
	}); svcerr == nil || svcerr.Code != http.StatusBadRequest {
		t.Fatalf("expected 127.0.0.1 friend link rejected before CIDR allowlist, got %+v", svcerr)
	}

	// 将 127.0.0.1/32 写入出站 CIDR 白名单后：真实拨测本地服务可达、反链验证通过且 RSS 最新文章时间成功入库
	if svcerr := adminSvc.SaveConfig(&dto.SaveConfigReq{
		Items: []dto.KVDto{
			{Key: OutboundSSRFCIDRWhitelistKey, Value: "127.0.0.1/32"},
			{Key: OutboundSSRFApplyToFriendsKey, Value: true},
		},
	}); svcerr != nil {
		t.Fatalf("save CIDR allowlist: %v", svcerr)
	}

	// 不可豁免底线：即使 127.0.0.1 在白名单中，高危非 HTTP 端口（如 Redis 6379）仍被友链与外链预览端口策略强制拦截，且通用 SafeFetch（供 AI 用户调用）绝不共享内网白名单
	if _, _, err := NormalizeFriendOutboundURL("http://127.0.0.1:6379/"); err == nil {
		t.Fatal("expected dangerous port 6379 to remain blocked even when 127.0.0.1 is whitelisted")
	}
	if _, _, err := NormalizeLinkPreviewURL("http://127.0.0.1:6379/"); err == nil {
		t.Fatal("expected NormalizeLinkPreviewURL to block dangerous port 6379 even when 127.0.0.1 is whitelisted")
	}
	if _, err := utils.SafeFetch(context.Background(), localBlog.URL, 1024, "text/html"); err == nil {
		t.Fatal("expected utils.SafeFetch (used by untrusted AI agent tools) to remain strictly public-only")
	}

	// 普通用户提交友链时不得绑定与友站无关的第三方 RSS 源霸榜
	if _, svcerr := friendSvc.CreateMyFriendLink(userCtx(alice), &dto.UpsertMyFriendLinkReq{
		GroupID:  groupID,
		Name:     "Alice Indie",
		URL:      "https://alice-indie.example.com",
		Avatar:   "https://alice-indie.example.com/a.png",
		RSSURL:   "https://unrelated-news.example.org/rss.xml",
		ColorKey: "sky",
	}); svcerr == nil || svcerr.Code != http.StatusBadRequest || svcerr.Error() != "invalid_friend_rss" {
		t.Fatalf("expected unrelated external RSSURL rejected for ordinary user, got %+v", svcerr)
	}

	created, svcerr := friendSvc.AdminCreateLink(userCtx(admin), &dto.AdminUpsertFriendLinkReq{
		GroupID:     groupID,
		Name:        "Local Intra Blog",
		URL:         localBlog.URL,
		Avatar:      "https://public-cdn.example.com/a.png",
		RSSURL:      localBlog.URL + "/rss.xml",
		BacklinkURL: localBlog.URL + "/friends",
		ColorKey:    "mint",
		Status:      model.FriendStatusApproved,
	})
	if svcerr != nil {
		t.Fatalf("create whitelisted local friend link: %v", svcerr)
	}
	WaitForFriendBackgroundTasks()

	probed, svcerr := friendSvc.AdminProbeLink(userCtx(admin), created.ID)
	if svcerr != nil {
		t.Fatalf("probe whitelisted local friend link: %v", svcerr)
	}
	if probed.HealthStatus != model.FriendHealthHealthy {
		t.Fatalf("expected whitelisted local blog healthy, got %s", probed.HealthStatus)
	}
	if probed.BacklinkStatus != model.FriendBacklinkVerified {
		t.Fatalf("expected whitelisted local blog backlink verified, got %s", probed.BacklinkStatus)
	}
	if probed.LastPostAt == nil || probed.LastPostAt.UTC().Format("2006-01-02") != "2026-11-28" {
		t.Fatalf("expected RSS LastPostAt 2026-11-28 from local blog, got %+v", probed.LastPostAt)
	}

	// 重定向每一跳独立校验：白名单目标 302 跳转到非白名单云元数据地址 169.254.169.254 时必须被拦截
	redirOutcome := fetchFriendHTMLWithTiming(context.Background(), localBlog.URL+"/evil-redirect")
	if !redirOutcome.BlockedByPolicy || redirOutcome.Reachable {
		t.Fatalf("expected 302 redirect to 169.254.169.254 blocked by policy, got %+v", redirOutcome)
	}

	// 关闭 outbound_ssrf_apply_to_friends 后，友链拨测不再豁免 127.0.0.1，而通用 GetOutboundAllowlist 仍保留
	if svcerr := adminSvc.SaveConfig(&dto.SaveConfigReq{
		Items: []dto.KVDto{{Key: OutboundSSRFApplyToFriendsKey, Value: false}},
	}); svcerr != nil {
		t.Fatalf("disable apply_to_friends: %v", svcerr)
	}
	if !GetOutboundAllowlist().MatchIP(netip.MustParseAddr("127.0.0.1")) {
		t.Fatal("expected general outbound allowlist to remain active when outbound_ssrf_apply_to_friends=false")
	}
	if GetFriendOutboundAllowlist().MatchIP(netip.MustParseAddr("127.0.0.1")) {
		t.Fatal("expected friend outbound allowlist disabled when outbound_ssrf_apply_to_friends=false")
	}
	blockedOutcome := fetchFriendHTMLWithTiming(context.Background(), localBlog.URL)
	if !blockedOutcome.BlockedByPolicy || blockedOutcome.Reachable {
		t.Fatalf("expected friend probe blocked after outbound_ssrf_apply_to_friends=false, got %+v", blockedOutcome)
	}
}
