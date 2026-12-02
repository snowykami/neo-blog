package service

import (
	"context"
	"testing"
	"time"

	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/repo"
)

func TestParseFeedEntriesFormatsAndCleaning(t *testing.T) {
	now := time.Date(2026, 12, 2, 12, 0, 0, 0, time.UTC)

	rssBody := []byte(`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/">
  <channel>
    <title>Test Blog</title>
    <item>
      <guid>post-1</guid>
      <title>GeoDNS &amp; CDN 实践</title>
      <link>/posts/geodns</link>
      <description><![CDATA[<p>正文内容&lt;script&gt;alert(1)&lt;/script&gt; <b>加粗</b> 测试。</p>]]></description>
      <author>Alice</author>
      <pubDate>Tue, 01 Dec 2026 08:00:00 GMT</pubDate>
      <media:content url="https://img.example.com/mrss-cover.jpg" medium="image" />
    </item>
    <item>
      <guid>future-post</guid>
      <title>2099 年置顶帖</title>
      <link>https://blog.example.com/future</link>
      <pubDate>Tue, 01 Dec 2099 08:00:00 GMT</pubDate>
    </item>
  </channel>
</rss>`)

	entries := parseFeedEntries(rssBody, "https://blog.example.com/rss.xml", now, 10)
	if len(entries) != 1 {
		t.Fatalf("expected 1 valid RSS entry (future filtered), got %d", len(entries))
	}
	if entries[0].Title != "GeoDNS & CDN 实践" {
		t.Errorf("unexpected title: %q", entries[0].Title)
	}
	if entries[0].Link != "https://blog.example.com/posts/geodns" {
		t.Errorf("expected resolved absolute link, got %q", entries[0].Link)
	}
	if entries[0].Summary != "正文内容 加粗 测试。" {
		t.Errorf("unexpected cleaned summary: %q", entries[0].Summary)
	}
	if entries[0].Cover != "https://img.example.com/mrss-cover.jpg" {
		t.Errorf("unexpected MRSS cover: %q", entries[0].Cover)
	}
	if _, _, ok := decodeFeedCursor("OTIyMzM3MjAzNjg1NDc3NTgwNzox"); ok {
		t.Errorf("expected out-of-range cursor timestamp to be rejected")
	}

	atomBody := []byte(`<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Atom Blog</title>
  <entry>
    <id>tag:atom:1</id>
    <title>Atom Entry</title>
    <link rel="alternate" href="https://atom.example.com/a1" />
    <published>2026-11-30T10:00:00Z</published>
    <summary>Atom summary text</summary>
    <author><name>Bob</name></author>
  </entry>
</feed>`)
	atomEntries := parseFeedEntries(atomBody, "https://atom.example.com/atom.xml", now, 10)
	if len(atomEntries) != 1 || atomEntries[0].Author != "Bob" || atomEntries[0].Link != "https://atom.example.com/a1" {
		t.Fatalf("unexpected atom entries: %+v", atomEntries)
	}

	jsonBody := []byte(`{
  "version": "https://jsonfeed.org/version/1.1",
  "title": "JSON Blog",
  "items": [
    {
      "id": "jf-1",
      "url": "https://json.example.com/p1",
      "title": "JSON Feed Item",
      "content_html": "<p>Hello <i>JSON</i></p>",
      "image": "https://json.example.com/cover.png",
      "date_published": "2026-11-29T12:00:00Z",
      "authors": [{"name": "Carol"}]
    }
  ]
}`)
	jsonEntries := parseFeedEntries(jsonBody, "https://json.example.com/feed.json", now, 10)
	if len(jsonEntries) != 1 || jsonEntries[0].Author != "Carol" || jsonEntries[0].Cover != "https://json.example.com/cover.png" {
		t.Fatalf("unexpected json feed entries: %+v", jsonEntries)
	}
}

func TestFriendFeedPaginationRetentionTrimAndHiddenPreservation(t *testing.T) {
	_, _, _, admin := setupFriendTest(t)
	ctx := context.Background()
	adminCtx := userCtx(admin)
	svc := NewFriendService()

	group := model.FriendGroup{PresetKey: model.FriendGroupPresetFriends, Name: "小伙伴", Slug: "friends-feed-test", IsPublic: true}
	if err := repo.GetDB().Create(&group).Error; err != nil {
		t.Fatalf("create group: %v", err)
	}
	link := model.FriendLink{
		GroupID:        group.ID,
		Name:           "测试友链",
		URL:            "https://friend.example.com",
		NormalizedHost: "friend.example.com",
		RSSURL:         "https://friend.example.com/rss.xml",
		Status:         model.FriendStatusApproved,
		FeedEnabled:    true,
	}
	if err := repo.GetDB().Create(&link).Error; err != nil {
		t.Fatalf("create link: %v", err)
	}

	now := time.Now().UTC().Truncate(time.Second)
	items := []model.FriendFeedItem{
		{
			FriendLinkID: link.ID,
			GuidHash:     buildFeedItemGuidHash("g1", "https://friend.example.com/1"),
			Title:        "最新一篇",
			Link:         "https://friend.example.com/1",
			Summary:      "摘要 1",
			PublishedAt:  now.Add(-2 * time.Hour),
			ExpiresAt:    now.AddDate(0, 0, 90),
			FetchedAt:    now,
		},
		{
			FriendLinkID: link.ID,
			GuidHash:     buildFeedItemGuidHash("g2", "https://friend.example.com/2"),
			Title:        "第二篇",
			Link:         "https://friend.example.com/2",
			Summary:      "摘要 2",
			PublishedAt:  now.Add(-4 * time.Hour),
			ExpiresAt:    now.AddDate(0, 0, 90),
			FetchedAt:    now,
		},
		{
			FriendLinkID: link.ID,
			GuidHash:     buildFeedItemGuidHash("g-old", "https://friend.example.com/old"),
			Title:        "超过180天的旧文",
			Link:         "https://friend.example.com/old",
			Summary:      "旧摘要",
			PublishedAt:  now.AddDate(0, 0, -200),
			ExpiresAt:    now.AddDate(0, 0, 10),
			FetchedAt:    now,
		},
	}
	if err := repo.FriendFeed.UpsertItems(ctx, items); err != nil {
		t.Fatalf("upsert items: %v", err)
	}

	// 1. 公开流自动过滤发布超过 180 天的旧文，且支持游标分页
	page1, svcerr := svc.ListPublicFriendFeed(ctx, "", 1, 0, 0, "")
	if svcerr != nil {
		t.Fatalf("list page1: %v", svcerr)
	}
	if len(page1.Items) != 1 || page1.Items[0].Title != "最新一篇" || !page1.HasMore || page1.NextCursor == "" {
		t.Fatalf("unexpected page1: %+v", page1)
	}
	if page1.Stats.TotalItems != 2 || page1.Stats.ActiveFriends != 1 {
		t.Fatalf("unexpected stats: %+v", page1.Stats)
	}

	page2, svcerr := svc.ListPublicFriendFeed(ctx, page1.NextCursor, 1, 0, 0, "")
	if svcerr != nil {
		t.Fatalf("list page2: %v", svcerr)
	}
	if len(page2.Items) != 1 || page2.Items[0].Title != "第二篇" || page2.HasMore {
		t.Fatalf("unexpected page2: %+v", page2)
	}

	// 2. 隐藏条目后，即使重复 Upsert 也不覆盖 hidden=true
	if svcerr := svc.AdminSetFriendFeedItemHidden(adminCtx, page1.Items[0].ID, true); svcerr != nil {
		t.Fatalf("hide item: %v", svcerr)
	}
	items[0].Title = "最新一篇（修订）"
	if err := repo.FriendFeed.UpsertItems(ctx, items[:1]); err != nil {
		t.Fatalf("re-upsert hidden item: %v", err)
	}
	afterHide, svcerr := svc.ListPublicFriendFeed(ctx, "", 10, 0, 0, "")
	if svcerr != nil {
		t.Fatalf("list after hide: %v", svcerr)
	}
	if len(afterHide.Items) != 1 || afterHide.Items[0].Title != "第二篇" {
		t.Fatalf("expected hidden item to stay hidden, got %+v", afterHide.Items)
	}

	// 3. 过期硬删除：清理发布超 180 天与缓存到期条目
	purged, err := repo.FriendFeed.PurgeExpired(ctx, now, now.AddDate(0, 0, -DefaultFriendMomentsMaxArticleAgeDay))
	if err != nil || purged != 1 {
		t.Fatalf("expected 1 expired item purged, got purged=%d err=%v", purged, err)
	}

	// 4. 配置更新与校验
	updated, svcerr := svc.UpdateFriendMomentsSettings(adminCtx, &dto.FriendFeedSettingsUpdateReq{
		Enabled:           true,
		RetentionDays:     90,
		MaxArticleAgeDays: 180,
		MaxPerLink:        100,
		SyncIntervalHours: 3,
	})
	if svcerr != nil || updated.RetentionDays != 90 || updated.MaxArticleAgeDays != 180 || updated.MaxPerLink != 100 || updated.SyncIntervalHours != 3 {
		t.Fatalf("unexpected updated settings: %+v err=%v", updated, svcerr)
	}
}
