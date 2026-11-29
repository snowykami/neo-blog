package service

import (
	"context"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/pkg/sharedstate"
)

func TestParseLatestFeedPostTimeFormatsAndGuards(t *testing.T) {
	now := time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC)

	t.Run("RSS 2.0 ignores channel lastBuildDate & future 2099 pinned post, supports single-digit day RFC1123", func(t *testing.T) {
		rss2 := `<?xml version="1.0" encoding="UTF-8"?>
		<rss version="2.0"><channel>
			<title>Demo</title>
			<lastBuildDate>Sun, 29 Nov 2026 11:59:00 +0000</lastBuildDate>
			<item><title>Pinned 2099</title><pubDate>Fri, 31 Dec 2099 00:00:00 +0000</pubDate></item>
			<item><title>Real Post</title><pubDate>Wed, 4 Nov 2026 08:30:00 +0800</pubDate></item>
		</channel></rss>`
		got, ok := parseLatestFeedPostTime([]byte(rss2), now)
		want := time.Date(2026, 11, 4, 0, 30, 0, 0, time.UTC)
		if !ok || !got.Equal(want) {
			t.Fatalf("got (%v, %v), want %v", got, ok, want)
		}
	})

	t.Run("Atom prefers published over CI shallow-clone updated, falls back to updated when published absent", func(t *testing.T) {
		atom := `<?xml version="1.0" encoding="utf-8"?>
		<feed xmlns="http://www.w3.org/2005/Atom">
			<updated>2026-11-29T11:00:00Z</updated>
			<entry>
				<title>Old post rebuilt in CI</title>
				<published>2025-06-15T10:00:00Z</published>
				<updated>2026-11-29T11:00:00Z</updated>
			</entry>
			<entry>
				<title>Entry with only updated</title>
				<updated>2026-09-20T06:00:00Z</updated>
			</entry>
		</feed>`
		got, ok := parseLatestFeedPostTime([]byte(atom), now)
		want := time.Date(2026, 9, 20, 6, 0, 0, 0, time.UTC)
		if !ok || !got.Equal(want) {
			t.Fatalf("got (%v, %v), want %v", got, ok, want)
		}
	})

	t.Run("RDF 1.0 dc:date and JSON Feed 1.1", func(t *testing.T) {
		rdf := `<?xml version="1.0"?>
		<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/">
			<channel><title>RDF Blog</title></channel>
			<item><title>A</title><dc:date>2026-10-12</dc:date></item>
		</rdf:RDF>`
		gotRDF, ok := parseLatestFeedPostTime([]byte(rdf), now)
		if !ok || !gotRDF.Equal(time.Date(2026, 10, 12, 0, 0, 0, 0, time.UTC)) {
			t.Fatalf("rdf got (%v, %v)", gotRDF, ok)
		}

		jf := `{"version":"https://jsonfeed.org/version/1.1","title":"JF","items":[{"id":"1","date_published":"2026-11-25T16:20:00+08:00","date_modified":"2026-11-29T10:00:00Z"}]}`
		gotJF, ok := parseLatestFeedPostTime([]byte(jf), now)
		if !ok || !gotJF.Equal(time.Date(2026, 11, 25, 8, 20, 0, 0, time.UTC)) {
			t.Fatalf("json feed got (%v, %v)", gotJF, ok)
		}
	})
}

func TestFriendRSSProbeAndPerGroupZSetRanking(t *testing.T) {
	_, _, _, admin := setupFriendTest(t)
	svc := NewFriendService()
	adminCtx := userCtx(admin)

	initial, svcerr := svc.ListPublicFriends(context.Background(), "")
	if svcerr != nil || len(initial.Groups) < 2 {
		t.Fatalf("ListPublicFriends: %+v err=%v", initial, svcerr)
	}
	groupA := initial.Groups[0]
	groupB := initial.Groups[1]

	origRT := friendOutboundRoundTripper
	friendOutboundRoundTripper = roundTripFunc(func(req *http.Request) (*http.Response, error) {
		host := req.URL.Hostname()
		path := req.URL.Path
		switch host {
		case "older.example.com":
			if path == "/feed.xml" {
				body := `<?xml version="1.0"?><rss version="2.0"><channel><item><title>Old</title><pubDate>2026-08-01T10:00:00Z</pubDate></item></channel></rss>`
				return htmlResp(200, "application/rss+xml; charset=utf-8", body, req), nil
			}
			return htmlResp(200, "text/html; charset=utf-8", `<html><head><link rel="alternate" type="application/rss+xml" href="/feed.xml" /></head><body>Older</body></html>`, req), nil
		case "newer.example.com":
			if path == "/atom.xml" {
				body := `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><title>New</title><published>2026-11-28T09:00:00Z</published></entry></feed>`
				return htmlResp(200, "application/atom+xml; charset=utf-8", body, req), nil
			}
			return htmlResp(200, "text/html; charset=utf-8", `<html><head><link rel="alternate" type="application/atom+xml" href="/atom.xml" /></head><body>Newer</body></html>`, req), nil
		case "norss.example.com":
			if path == "/" || path == "" {
				return htmlResp(200, "text/html; charset=utf-8", `<html><body>No RSS</body></html>`, req), nil
			}
			return &http.Response{StatusCode: 404, Header: http.Header{}, Body: io.NopCloser(strings.NewReader("not found")), Request: req}, nil
		case "groupb-fresh.example.com":
			if path == "/feed.json" {
				body := `{"version":"https://jsonfeed.org/version/1.1","title":"B","items":[{"id":"1","date_published":"2026-11-29T01:00:00Z"}]}`
				return htmlResp(200, "application/feed+json; charset=utf-8", body, req), nil
			}
			return htmlResp(200, "text/html; charset=utf-8", `<html><body>Group B</body></html>`, req), nil
		default:
			return &http.Response{StatusCode: 404, Header: http.Header{}, Body: io.NopCloser(strings.NewReader("not found")), Request: req}, nil
		}
	})
	t.Cleanup(func() {
		friendOutboundRoundTripper = origRT
	})

	// 在分组 A 按手动顺序依次添加：1. NoRSS (sort=10), 2. Older (sort=20), 3. Newer (sort=30)
	noRSSLink, err := svc.AdminCreateLink(adminCtx, &dto.AdminUpsertFriendLinkReq{
		GroupID: groupA.ID, Name: "NoRSS Blog", URL: "https://norss.example.com", Avatar: "https://norss.example.com/a.png", Status: model.FriendStatusApproved,
	})
	if err != nil {
		t.Fatalf("create noRSS: %v", err)
	}
	olderLink, err := svc.AdminCreateLink(adminCtx, &dto.AdminUpsertFriendLinkReq{
		GroupID: groupA.ID, Name: "Older Blog", URL: "https://older.example.com", Avatar: "https://older.example.com/a.png", Status: model.FriendStatusApproved,
	})
	if err != nil {
		t.Fatalf("create older: %v", err)
	}
	newerLink, err := svc.AdminCreateLink(adminCtx, &dto.AdminUpsertFriendLinkReq{
		GroupID: groupA.ID, Name: "Newer Blog", URL: "https://newer.example.com", Avatar: "https://newer.example.com/a.png", Status: model.FriendStatusApproved,
	})
	if err != nil {
		t.Fatalf("create newer: %v", err)
	}
	// 在分组 B 添加一条更新更晚的友链，验证排序严格在各自所属分组内部进行、分组间顺序不变
	groupBLink, err := svc.AdminCreateLink(adminCtx, &dto.AdminUpsertFriendLinkReq{
		GroupID: groupB.ID, Name: "GroupB Fresh", URL: "https://groupb-fresh.example.com", Avatar: "https://groupb-fresh.example.com/a.png", RSSURL: "https://groupb-fresh.example.com/feed.json", Status: model.FriendStatusApproved,
	})
	if err != nil {
		t.Fatalf("create groupB: %v", err)
	}
	WaitForFriendBackgroundTasks()

	// 验证分组 A 的 ZSet 已写入 Newer > Older
	zOrder, exists, zErr := sharedstate.ZRevRange(friendGroupActivityZSetKey(groupA.ID), 0, -1)
	if zErr != nil || !exists || len(zOrder) < 2 {
		t.Fatalf("expected groupA ZSet to be populated, got order=%v exists=%v err=%v", zOrder, exists, zErr)
	}

	// 1. 默认 manual 模式：严格按手动添加顺序 NoRSS -> Older -> Newer
	pubManual, svcerr := svc.ListPublicFriends(context.Background(), "")
	if svcerr != nil || pubManual.SortMode != model.FriendSortModeManual {
		t.Fatalf("manual resp failed: %+v err=%v", pubManual, svcerr)
	}
	var gotManualIDs []uint
	for _, l := range pubManual.Groups[0].Links {
		gotManualIDs = append(gotManualIDs, l.ID)
	}
	if !slices.Equal(gotManualIDs, []uint{noRSSLink.ID, olderLink.ID, newerLink.ID}) {
		t.Fatalf("manual order = %v, want [%d %d %d]", gotManualIDs, noRSSLink.ID, olderLink.ID, newerLink.ID)
	}

	// 2. 切换全站默认排序为 activity：分组顺序保持 GroupA -> GroupB，分组 A 内部变为 Newer -> Older -> NoRSS
	if _, svcerr := svc.AdminUpdateSortMode(adminCtx, &dto.AdminUpdateFriendSortModeReq{SortMode: model.FriendSortModeActivity}); svcerr != nil {
		t.Fatalf("AdminUpdateSortMode(activity): %v", svcerr)
	}
	pubAct, svcerr := svc.ListPublicFriends(context.Background(), "")
	if svcerr != nil || pubAct.SortMode != model.FriendSortModeActivity {
		t.Fatalf("activity resp failed: %+v err=%v", pubAct, svcerr)
	}
	if pubAct.Groups[0].ID != groupA.ID || pubAct.Groups[1].ID != groupB.ID {
		t.Fatalf("group order should remain unchanged, got [%d, %d]", pubAct.Groups[0].ID, pubAct.Groups[1].ID)
	}
	var gotActIDs []uint
	for _, l := range pubAct.Groups[0].Links {
		gotActIDs = append(gotActIDs, l.ID)
	}
	if !slices.Equal(gotActIDs, []uint{newerLink.ID, olderLink.ID, noRSSLink.ID}) {
		t.Fatalf("activity order in groupA = %v, want [%d %d %d]", gotActIDs, newerLink.ID, olderLink.ID, noRSSLink.ID)
	}
	if pubAct.Groups[0].Links[0].LastPostAt == nil || pubAct.Groups[1].Links[0].ID != groupBLink.ID || pubAct.Groups[1].Links[0].LastPostAt == nil {
		t.Fatalf("expected last_post_at to be populated on DTOs: gA[0]=%+v gB[0]=%+v", pubAct.Groups[0].Links[0], pubAct.Groups[1].Links[0])
	}

	// 3. 清空 ZSet 模拟 Redis 重启冷启动：读取时自动从 DB last_post_at 重建 ZSet 并保持完全一致的排序
	_ = sharedstate.Current().Delete(friendGroupActivityZSetKey(groupA.ID))
	pubCold, svcerr := svc.ListPublicFriends(context.Background(), groupA.Slug)
	if svcerr != nil || len(pubCold.Groups) != 1 {
		t.Fatalf("cold start ListPublicFriends: %+v err=%v", pubCold, svcerr)
	}
	var gotColdIDs []uint
	for _, l := range pubCold.Groups[0].Links {
		gotColdIDs = append(gotColdIDs, l.ID)
	}
	if !slices.Equal(gotColdIDs, []uint{newerLink.ID, olderLink.ID, noRSSLink.ID}) {
		t.Fatalf("cold start activity order = %v, want [%d %d %d]", gotColdIDs, newerLink.ID, olderLink.ID, noRSSLink.ID)
	}

	// 4. 驳回 Newer Blog 后，ZSet 中应立即剔除该成员
	if _, svcerr := svc.AdminReviewLink(adminCtx, newerLink.ID, &dto.AdminReviewFriendLinkReq{
		Status:     model.FriendStatusRejected,
		ReviewNote: "offline",
	}); svcerr != nil {
		t.Fatalf("reject newerLink: %v", svcerr)
	}
	afterRejectZ, _, _ := sharedstate.ZRevRange(friendGroupActivityZSetKey(groupA.ID), 0, -1)
	if slices.Contains(afterRejectZ, "3") && newerLink.ID == 3 {
		t.Fatalf("rejected link should be removed from group ZSet: %v", afterRejectZ)
	}
}
