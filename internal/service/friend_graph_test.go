package service

import (
	"context"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
	"testing/iotest"
	"time"

	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/repo"
	"github.com/snowykami/neo-blog/pkg/sharedstate"
)

func TestFriendGraphExtraction(t *testing.T) {
	page := `<nav><a class="friend" href="https://nav.example.org"></a></nav>
 <main>
 <div class="friend-card" data-href="https://A.example.org/"><a href="https://a.example.org/links">avatar</a></div>
 <a class="friend-card" href="https://a.example.org/#test">A</a>
 <div class="friend-card" data-url="//b.example.org/blog/">B</div>
 <ul><li><a href="https://c.example.org">C</a></li><li><a href="https://d.example.org">D</a></li><li><a href="https://e.example.org">E</a></li></ul>
 <section class="friends">
 <a href="https://127.0.0.1">local</a><a href="javascript:void(0)">script</a>
 <a href="https://x.example.org/rss.xml">feed</a><a href="https://x.example.org/posts/12">post</a>
 <a href="https://user:password@x.example.org">credentials</a><a href="/">self</a>
 </section>
 <div id="comments"><a class="friend-card" href="https://comments.example.org"></a></div>
 </main>`
	cards := extractGraphLinks(page, "https://source.example.org", "https://source.example.org/links/")
	var got []string
	for _, card := range cards {
		got = append(got, card.URL)
	}
	want := []string{"https://a.example.org", "https://b.example.org/blog", "https://c.example.org", "https://d.example.org", "https://e.example.org"}
	if !slices.Equal(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}

func TestFriendGraphPublicVisibility(t *testing.T) {
	setupFriendTest(t)
	group := &model.FriendGroup{Slug: "graph-public", IsPublic: true, PresetKey: "custom"}
	if err := repo.Friend.CreateGroup(group); err != nil {
		t.Fatal(err)
	}
	link := &model.FriendLink{GroupID: group.ID, URL: "https://source.example.org", NormalizedHost: "source.example.org", BacklinkURL: "https://source.example.org/links", Status: model.FriendStatusPending}
	if err := repo.Friend.CreateLink(link); err != nil {
		t.Fatal(err)
	}
	snap := dto.FriendGraphSource{ID: link.ID, URL: link.URL, Targets: []string{"https://target.example.org"}}
	if err := sharedstate.SetJSON(graphKey(link), snap, graphSnapshotTTL); err != nil {
		t.Fatal(err)
	}
	check := func(want int) {
		t.Helper()
		rows, err := NewFriendService().PublicGraph()
		if err != nil || len(rows) != want {
			t.Fatalf("rows=%v err=%v want=%d", rows, err, want)
		}
	}
	check(0)
	if err := repo.Friend.UpdateLinkColumns(link.ID, map[string]any{"status": model.FriendStatusApproved}); err != nil {
		t.Fatal(err)
	}
	check(1)
	group.IsPublic = false
	if err := repo.Friend.SaveGroup(group); err != nil {
		t.Fatal(err)
	}
	check(0)
	group.IsPublic = true
	group.SkipBacklinkCheck = true
	if err := repo.Friend.SaveGroup(group); err != nil {
		t.Fatal(err)
	}
	check(0)
	group.SkipBacklinkCheck = false
	if err := repo.Friend.SaveGroup(group); err != nil {
		t.Fatal(err)
	}
	if err := repo.Friend.UpdateLinkColumns(link.ID, map[string]any{"backlink_url": "https://source.example.org/new"}); err != nil {
		t.Fatal(err)
	}
	check(0)
}

func TestFriendGraphProbeRefresh(t *testing.T) {
	setupFriendTest(t)
	if err := repo.KV.SetKV("base_url", "https://myblog.example.org"); err != nil {
		t.Fatal(err)
	}
	group := &model.FriendGroup{Slug: "graph-probe", IsPublic: true, PresetKey: "custom"}
	if err := repo.Friend.CreateGroup(group); err != nil {
		t.Fatal(err)
	}
	link := &model.FriendLink{GroupID: group.ID, URL: "https://friend.example.com", NormalizedHost: "friend.example.com", BacklinkURL: "https://friend.example.com/links", RSSURL: "https://friend.example.com/feed", Status: model.FriendStatusApproved}
	if err := repo.Friend.CreateLink(link); err != nil {
		t.Fatal(err)
	}
	orig := friendOutboundRoundTripper
	t.Cleanup(func() { friendOutboundRoundTripper = orig })
	hits := 0
	friendOutboundRoundTripper = roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if req.URL.Hostname() != "friend.example.com" {
			t.Errorf("unexpected outbound request %s", req.URL)
		}
		switch req.URL.Path {
		case "/links":
			hits++
			if hits == 3 {
				res := htmlResp(200, "", "", req)
				res.Body = io.NopCloser(io.MultiReader(strings.NewReader(`<a class="friend" href="https://partial.example.net">partial</a>`), iotest.ErrReader(io.ErrUnexpectedEOF)))
				return res, nil
			}
			if hits > 3 {
				return htmlResp(503, "", "", req), nil
			}
			return htmlResp(200, "", `<a class="friend-card" href="https://two.example.net">two</a>`, req), nil
		case "/feed":
			return htmlResp(404, "", "", req), nil
		default:
			return htmlResp(200, "", "<html>home</html>", req), nil
		}
	})
	group.IsPublic = false
	if err := repo.Friend.SaveGroup(group); err != nil {
		t.Fatal(err)
	}
	probeAndPersistSingleLink(context.Background(), link, true, false)
	group.IsPublic = true
	if err := repo.Friend.SaveGroup(group); err != nil {
		t.Fatal(err)
	}
	for i, force := range []bool{false, false, true, true} {
		probeAndPersistSingleLink(context.Background(), link, force, false)
		rows, err := NewFriendService().PublicGraph()
		if err != nil || len(rows) != 1 || !slices.Equal(rows[0].Targets, []string{"https://two.example.net"}) {
			t.Fatalf("pass %d graph %v, error %v", i, rows, err)
		}
	}
	if hits != 4 {
		t.Fatalf("expected 4 backlink fetches, got %d", hits)
	}
}

func TestFriendGraphScheduledProbeLease(t *testing.T) {
	setupFriendTest(t)
	lease, err := sharedstate.AcquireLease(friendProbeRoundLease, time.Minute)
	if err != nil || lease == nil {
		t.Fatal("failed to simulate previous replica")
	}
	defer lease.Release()
	if TryRunFriendLinksProbeRound(false) {
		t.Fatal("scheduled probe should retry when previous replica is active")
	}
	if _, ok, err := sharedstate.Current().Get(friendProbeRerunKey); err != nil || ok {
		t.Fatal("scheduled probe must not delegate to previous replica")
	}
	RunFriendLinksProbeRound(true)
	if v, ok, err := sharedstate.Current().Get(friendProbeRerunKey); err != nil || !ok || v != "1" {
		t.Fatal("manual forced probe must still queue a forced rerun")
	}
}

func TestFriendGraphCards(t *testing.T) {
	cards := extractGraphLinks(`<main class="friends"><a href="https://abc.example.org"><img data-src="./icon.jpg" src="data:,"><span class="friend-name">星 星</span><p class="desc">好看的 <script>secret</script></p></a>
 <a href="https://def.example.org"><img src="https://127.0.0.1/icon" alt="朋友"><script>secret</script></a></main>`, "https://site.example.org", "https://site.example.org/links/")
	if len(cards) != 2 || cards[0].Name != "星 星" || cards[0].Description != "好看的" || cards[0].Avatar != "https://site.example.org/links/icon.jpg" || cards[1].Avatar != "" || cards[1].Name != "朋友" {
		t.Fatalf("cards: %+v", cards)
	}
}
