package repo

import (
	"errors"
	"testing"
	"time"

	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/pkg/sharedstate"
)

// 保存文章 / 页面：只写草稿、保存失败（含草稿版本冲突）时不让前台缓存失效；写入公开字段或标签时失效
func TestContentSaveInvalidatesOnlyPublicChanges(t *testing.T) {
	forEachDialect(t, func(t *testing.T) {
		sharedstate.UseMemory()
		if err := migrate(); err != nil {
			t.Fatalf("migrate: %v", err)
		}
		user := &model.User{Username: "save-cache", Email: "save-cache@example.com"}
		if err := User.CreateUser(user); err != nil {
			t.Fatal(err)
		}
		post := &model.Post{UserID: user.ID, PostBase: model.PostBase{Title: "post", Content: "<p>旧正文</p>"}}
		if err := Post.CreatePost(post); err != nil {
			t.Fatal(err)
		}
		page := &model.Page{UserID: user.ID, PageBase: model.PageBase{Title: "page", Slug: "save-cache-page"}}
		if err := Page.CreatePage(page); err != nil {
			t.Fatal(err)
		}

		// check 执行 write 后检查 tag 的版本号与访客缓存是否变化
		check := func(name, tag string, wantInvalidated bool, write func() error, wantErr error) {
			t.Helper()
			PostGuestCache.Set("probe", []byte("1"), time.Minute)
			before, _ := CacheTagVersions()
			err := write()
			if wantErr == nil && err != nil {
				t.Fatalf("%s: %v", name, err)
			}
			if wantErr != nil && !errors.Is(err, wantErr) {
				t.Fatalf("%s: err = %v, want %v", name, err, wantErr)
			}
			after, _ := CacheTagVersions()
			if changed := after[tag] != before[tag]; changed != wantInvalidated {
				t.Fatalf("%s: %s tag changed = %v, want %v", name, tag, changed, wantInvalidated)
			}
			if tag == CacheTagPosts {
				_, kept := PostGuestCache.Get("probe")
				if kept == wantInvalidated {
					t.Fatalf("%s: guest cache kept = %v, want %v", name, kept, !wantInvalidated)
				}
			}
		}

		draft := "<p>草稿</p>"
		post.DraftContent = &draft
		check("post draft only", CacheTagPosts, false, func() error {
			return Post.SavePostWithDraftVersion(post, post.DraftVersion, []string{"draft_content"}, false)
		}, nil)
		check("post version conflict", CacheTagPosts, false, func() error {
			post.Content = "<p>冲突</p>"
			return Post.SavePostWithDraftVersion(post, post.DraftVersion+5, []string{"content"}, false)
		}, ErrDraftVersionConflict)
		check("post publish content", CacheTagPosts, true, func() error {
			post.Content = `<p>新<strong>正文</strong><span data-hdr="a>b">测试音频</span></p>`
			return Post.SavePostWithDraftVersion(post, post.DraftVersion, []string{"content", "draft_content"}, false)
		}, nil)
		check("post title", CacheTagPosts, true, func() error {
			post.Title = "新标题"
			return Post.SavePost(post, []string{"title"}, false)
		}, nil)
		check("post labels only", CacheTagPosts, true, func() error {
			return Post.SavePost(post, nil, true)
		}, nil)
		check("post nothing", CacheTagPosts, false, func() error {
			return Post.SavePost(post, nil, false)
		}, nil)

		// 发布正文时一并写入纯文本摘要，列表读到的是它而不是截断的 HTML
		items, _, err := Post.ListPosts(false, nil, &dto.ListPostReq{PaginationParams: dto.PaginationParams{Page: 1, Size: 10, OrderBy: "created_at"}})
		if err != nil || len(items) != 1 {
			t.Fatalf("list posts: %v %d", err, len(items))
		}
		if items[0].Excerpt != "新正文测试音频" || items[0].Content != "" {
			t.Fatalf("list excerpt = %q, content = %q", items[0].Excerpt, items[0].Content)
		}

		pageDraft := "<p>页面草稿</p>"
		page.DraftContent = &pageDraft
		check("page draft only", CacheTagPages, false, func() error {
			return Page.SavePageWithDraftVersion(page, page.DraftVersion, []string{"draft_content"})
		}, nil)
		check("page version conflict", CacheTagPages, false, func() error {
			return Page.SavePageWithDraftVersion(page, page.DraftVersion+5, []string{"content"})
		}, ErrDraftVersionConflict)
		// MCP 读取之后页面状态有变化，元信息和正文写入都应拒绝，版本号也不能推进。
		stale := page.UpdatedAt.Add(-time.Minute)
		check("page stale metadata", CacheTagPages, false, func() error {
			return Page.IfUnchanged(&stale).SavePage(page, []string{"title"})
		}, ErrDraftVersionConflict)
		before := page.DraftVersion
		check("page stale draft", CacheTagPages, false, func() error {
			copy := *page
			return Page.IfUnchanged(&stale).SavePageWithDraftVersion(&copy, before, []string{"draft_content"})
		}, ErrDraftVersionConflict)
		if current, err := Page.GetPageByID(page.ID); err != nil || current.DraftVersion != before {
			t.Fatalf("stale save advanced draft: %+v %v", current, err)
		}
		check("page title", CacheTagPages, true, func() error {
			page.Title = "新页面标题"
			return Page.SavePage(page, []string{"title"})
		}, nil)
	})
}

// 只保存草稿时不刷新更新时间：前台显示的「更新于」是公开内容的修改时间；写入公开字段时照常刷新
func TestDraftSaveKeepsUpdatedAt(t *testing.T) {
	forEachDialect(t, func(t *testing.T) {
		sharedstate.UseMemory()
		if err := migrate(); err != nil {
			t.Fatalf("migrate: %v", err)
		}
		user := &model.User{Username: "draft-time", Email: "draft-time@example.com"}
		if err := User.CreateUser(user); err != nil {
			t.Fatal(err)
		}
		post := &model.Post{UserID: user.ID, PostBase: model.PostBase{Title: "post", Content: "<p>正文</p>"}}
		if err := Post.CreatePost(post); err != nil {
			t.Fatal(err)
		}
		page := &model.Page{UserID: user.ID, PageBase: model.PageBase{Title: "page", Slug: "draft-time-page"}}
		if err := Page.CreatePage(page); err != nil {
			t.Fatal(err)
		}
		old := time.Now().Add(-48 * time.Hour).UTC().Truncate(time.Second)
		reset := func() {
			t.Helper()
			if err := GetDB().Model(&model.Post{}).Where("id = ?", post.ID).UpdateColumn("updated_at", old).Error; err != nil {
				t.Fatal(err)
			}
			if err := GetDB().Model(&model.Page{}).Where("id = ?", page.ID).UpdateColumn("updated_at", old).Error; err != nil {
				t.Fatal(err)
			}
		}
		// check 执行 write 后比较库中的更新时间是否变化
		check := func(name string, target any, id uint, wantTouched bool, write func() error) {
			t.Helper()
			reset()
			if err := write(); err != nil {
				t.Fatalf("%s: %v", name, err)
			}
			var row struct{ UpdatedAt time.Time }
			if err := GetDB().Model(target).Select("updated_at").Where("id = ?", id).Scan(&row).Error; err != nil {
				t.Fatal(err)
			}
			if touched := row.UpdatedAt.After(old.Add(time.Hour)); touched != wantTouched {
				t.Fatalf("%s: updated_at = %v, touched = %v, want %v", name, row.UpdatedAt, touched, wantTouched)
			}
		}

		draft := "<p>草稿</p>"
		post.DraftContent = &draft
		check("post draft only", &model.Post{}, post.ID, false, func() error {
			return Post.SavePostWithDraftVersion(post, post.DraftVersion, []string{"draft_content"}, false)
		})
		check("post publish", &model.Post{}, post.ID, true, func() error {
			post.Content = "<p>新正文</p>"
			return Post.SavePostWithDraftVersion(post, post.DraftVersion, []string{"content", "draft_content"}, false)
		})
		check("post labels only", &model.Post{}, post.ID, true, func() error {
			return Post.SavePost(post, nil, true)
		})

		page.DraftContent = &draft
		check("page draft only", &model.Page{}, page.ID, false, func() error {
			return Page.SavePageWithDraftVersion(page, page.DraftVersion, []string{"draft_content"})
		})
		check("page title", &model.Page{}, page.ID, true, func() error {
			page.Title = "新标题"
			return Page.SavePage(page, []string{"title"})
		})
	})
}
