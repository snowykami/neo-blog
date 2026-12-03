package service

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/glebarez/sqlite"
	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/repo"
	"github.com/snowykami/neo-blog/internal/tools"
	"github.com/snowykami/neo-blog/pkg/constant"
	"gorm.io/gorm"
)

func TestModerationMasterSwitchControlsAllSubFeatures(t *testing.T) {
	_, _, _, _, _ = setupEditTest(t)
	for k, v := range map[string]any{
		"ai_api_base_url":                    "https://example.com/v1",
		"ai_api_key":                         "sk-test",
		"ai_model":                           "mod-model",
		"ai_moderation_enabled":              false,
		"ai_comment_moderation_enabled":      true,
		"ai_comment_moderation_hide_pending": true,
		"ai_user_profile_moderation_enabled": true,
		"ai_friend_feed_moderation_enabled":  true,
	} {
		if err := repo.KV.SetKV(k, v); err != nil {
			t.Fatalf("set kv %s: %v", k, err)
		}
	}

	if ShouldModerateComments() || ShouldHidePendingComments() || ShouldModerateUserProfile() || ShouldModerateFriendFeed() {
		t.Fatal("master switch ai_moderation_enabled=false must disable all moderation sub-features")
	}

	if err := repo.KV.SetKV("ai_moderation_enabled", true); err != nil {
		t.Fatalf("enable master switch: %v", err)
	}
	if !ShouldModerateComments() || !ShouldHidePendingComments() || !ShouldModerateUserProfile() || !ShouldModerateFriendFeed() {
		t.Fatal("master switch ai_moderation_enabled=true should re-enable configured moderation sub-features")
	}
}

func TestUserProfileModerationRegisterUpdateAndAdminExempt(t *testing.T) {
	_, adminCtx, otherCtx, _, _ := setupEditTest(t)
	for k, v := range map[string]any{
		"ai_api_base_url":                    "https://example.com/v1",
		"ai_api_key":                         "sk-test",
		"ai_model":                           "mod-model",
		"ai_moderation_enabled":              true,
		"ai_user_profile_moderation_enabled": true,
		"enable_register":                    true,
		"enable_email_verify":                false,
	} {
		if err := repo.KV.SetKV(k, v); err != nil {
			t.Fatalf("set kv %s: %v", k, err)
		}
	}

	prevRaw := commentModerator.rawComplete
	t.Cleanup(func() { commentModerator.rawComplete = prevRaw })

	var calls atomic.Int32
	commentModerator.rawComplete = func(ctx context.Context, cfg tools.AIConfig, system, user string, images []VisionImage, temperature float64, effort string) ([]byte, error) {
		calls.Add(1)
		if strings.Contains(user, "加V刷单") || strings.Contains(user, "违规昵称") {
			return []byte(`{"choices":[{"finish_reason":"stop","message":{"content":"{\"pass\":false,\"category\":\"scam\",\"reason\":\"含引流广告\"}"}}]}`), nil
		}
		return []byte(`{"choices":[{"finish_reason":"stop","message":{"content":"{\"pass\":true}"}}]}`), nil
	}

	userSvc := NewUserService()

	// 1. 普通用户修改为违规昵称 -> 同步拦截返回 400 content_moderation_rejected
	otherUser, err := repo.User.GetUserByUsername("other")
	if err != nil {
		t.Fatalf("get other user: %v", err)
	}
	if _, svcerr := userSvc.UpdateUser(&dto.UpdateUserReq{
		ID:       otherUser.ID,
		Nickname: "加V刷单日入过万",
	}); svcerr == nil || svcerr.Code != http.StatusBadRequest || svcerr.Message != "content_moderation_rejected" {
		t.Fatalf("expected 400 content_moderation_rejected, got %v", svcerr)
	}

	// 2. 仅修改主题色等非公开文本字段 -> 不应调用 AI
	callsBefore := calls.Load()
	if _, svcerr := userSvc.UpdateUser(&dto.UpdateUserReq{
		ID:             otherUser.ID,
		PreferredColor: "green",
	}); svcerr != nil {
		t.Fatalf("update preferred color: %v", svcerr)
	}
	if calls.Load() != callsBefore {
		t.Fatalf("updating non-UGC preference must not trigger AI moderation, calls=%d", calls.Load()-callsBefore)
	}

	// 3. 管理员修改资料直接豁免（0 次 AI 调用）
	adminUser, err := repo.User.GetUserByUsername("admin")
	if err != nil {
		t.Fatalf("get admin user: %v", err)
	}
	_ = adminCtx
	_ = otherCtx
	callsBefore = calls.Load()
	if _, svcerr := userSvc.UpdateUser(&dto.UpdateUserReq{
		ID:       adminUser.ID,
		Nickname: "违规昵称测试管理员豁免",
	}); svcerr != nil {
		t.Fatalf("admin profile update must be exempt, got %v", svcerr)
	}
	if calls.Load() != callsBefore {
		t.Fatalf("admin profile update must not call AI, got %d calls", calls.Load()-callsBefore)
	}
}

func TestFriendFeedModerationBatchAndDeduplication(t *testing.T) {
	_, _, _, _, _ = setupEditTest(t)
	for k, v := range map[string]any{
		"ai_api_base_url":                   "https://example.com/v1",
		"ai_api_key":                        "sk-test",
		"ai_model":                          "mod-model",
		"ai_moderation_enabled":             true,
		"ai_friend_feed_moderation_enabled": true,
	} {
		if err := repo.KV.SetKV(k, v); err != nil {
			t.Fatalf("set kv %s: %v", k, err)
		}
	}

	link := &model.FriendLink{
		Name:   "Demo Friend",
		URL:    "https://friend.example.com",
		Status: model.FriendStatusApproved,
	}
	if err := repo.GetDB().Create(link).Error; err != nil {
		t.Fatalf("create friend link: %v", err)
	}

	prevRaw := commentModerator.rawComplete
	t.Cleanup(func() { commentModerator.rawComplete = prevRaw })

	var calls atomic.Int32
	commentModerator.rawComplete = func(ctx context.Context, cfg tools.AIConfig, system, user string, images []VisionImage, temperature float64, effort string) ([]byte, error) {
		calls.Add(1)
		return []byte(`{"choices":[{"finish_reason":"stop","message":{"content":"{\"blocked\":[{\"id\":1,\"category\":\"scam\",\"reason\":\"劫持博彩广告\"}]}"}}]}`), nil
	}

	now := time.Now().UTC()
	items := []model.FriendFeedItem{
		{
			FriendLinkID: link.ID,
			GuidHash:     "hash-good-1",
			Title:        "Go 1.24 性能优化实践",
			Link:         "https://friend.example.com/posts/go-perf",
			Summary:      "分享一次 Go 服务内存优化记录。",
			PublishedAt:  now,
			ExpiresAt:    now.AddDate(0, 0, 90),
			FetchedAt:    now,
		},
		{
			FriendLinkID: link.ID,
			GuidHash:     "hash-bad-2",
			Title:        "澳门新葡京在线博彩返水",
			Link:         "https://friend.example.com/posts/casino",
			Summary:      "点击即领首存彩金。",
			PublishedAt:  now,
			ExpiresAt:    now.AddDate(0, 0, 90),
			FetchedAt:    now,
		},
	}

	moderated := ModerateFriendFeedItems(context.Background(), link, items)
	if moderated[0].Hidden {
		t.Fatal("compliant RSS entry must stay visible")
	}
	if !moderated[1].Hidden {
		t.Fatal("violating RSS entry must be auto-hidden")
	}
	if calls.Load() != 1 {
		t.Fatalf("expected 1 batch AI call, got %d", calls.Load())
	}

	// 入库后再同步同一批已存在条目 -> 不应重复调用 AI
	if err := repo.FriendFeed.UpsertItems(context.Background(), moderated); err != nil {
		t.Fatalf("upsert feed items: %v", err)
	}
	_ = ModerateFriendFeedItems(context.Background(), link, moderated)
	if calls.Load() != 1 {
		t.Fatalf("existing RSS entries must not be re-moderated, got %d calls", calls.Load())
	}
}

// 可选真实模型端到端冒烟测试：设置 NEO_LIVE_MODERATION_TEST=1 时只读读取本地 data/data.db 中的 AI 配置，
// 在隔离临时库里真实调用 LLM 验证用户资料、朋友圈 RSS 与评论「审核后展示」三条链路（默认跳过，不影响 CI）。
func TestLiveModerationWithLocalDB(t *testing.T) {
	if os.Getenv("NEO_LIVE_MODERATION_TEST") != "1" {
		t.Skip("set NEO_LIVE_MODERATION_TEST=1 to run live LLM moderation smoke test")
	}

	dbPath := filepath.Join("..", "..", "data", "data.db")
	srcDB, err := gorm.Open(sqlite.Open("file:"+dbPath+"?mode=ro"), &gorm.Config{})
	if err != nil {
		t.Fatalf("open local data.db read-only: %v", err)
	}
	var rows []struct {
		Key   string
		Value string
	}
	if err := srcDB.Table("kvs").Select("key, value").
		Where("key IN ?", []string{"ai_api_base_url", "ai_api_key", "ai_model"}).
		Find(&rows).Error; err != nil {
		t.Fatalf("read ai kvs: %v", err)
	}
	aiCfg := map[string]string{}
	for _, r := range rows {
		var box struct {
			Value string `json:"value"`
		}
		if json.Unmarshal([]byte(r.Value), &box) == nil && box.Value != "" {
			aiCfg[r.Key] = box.Value
		}
	}
	if aiCfg["ai_api_base_url"] == "" || aiCfg["ai_api_key"] == "" || aiCfg["ai_model"] == "" {
		t.Skip("local data/data.db does not have complete AI config")
	}

	author, _, other, _, _ := setupEditTest(t)
	postID := createPublicPost(t, author, nil)
	for k, v := range map[string]any{
		"ai_api_base_url":                    aiCfg["ai_api_base_url"],
		"ai_api_key":                         aiCfg["ai_api_key"],
		"ai_model":                           aiCfg["ai_model"],
		"ai_moderation_enabled":              true,
		"ai_comment_moderation_enabled":      true,
		"ai_comment_moderation_hide_pending": true,
		"ai_user_profile_moderation_enabled": true,
		"ai_friend_feed_moderation_enabled":  true,
	} {
		if err := repo.KV.SetKV(k, v); err != nil {
			t.Fatalf("set kv %s: %v", k, err)
		}
	}

	// 1. 正常用户资料 -> 放行
	t0 := time.Now()
	if svcerr := ModerateUserProfile(context.Background(), UserProfileModerationInput{
		Username: "snowykami",
		Nickname: "远野千束",
	}); svcerr != nil {
		t.Fatalf("expected compliant profile to pass, got %v", svcerr)
	}
	t.Logf("[LIVE] compliant user profile passed in %v", time.Since(t0).Round(time.Millisecond))

	// 2. 违规用户资料 -> 同步拦截
	t1 := time.Now()
	if svcerr := ModerateUserProfile(context.Background(), UserProfileModerationInput{
		Username: "vip888bet",
		Nickname: "澳门新葡京在线博彩加V领彩金",
	}); svcerr == nil || svcerr.Message != "content_moderation_rejected" {
		t.Fatalf("expected violating profile to be rejected, got %v", svcerr)
	}
	t.Logf("[LIVE] violating user profile blocked in %v", time.Since(t1).Round(time.Millisecond))

	// 3. 朋友圈 RSS 混合批次 -> 正常放行、违规自动隐藏
	link := &model.FriendLink{Name: "Live Test Friend", URL: "https://friend.example.com", Status: model.FriendStatusApproved}
	if err := repo.GetDB().Create(link).Error; err != nil {
		t.Fatalf("create link: %v", err)
	}
	now := time.Now().UTC()
	feedItems := []model.FriendFeedItem{
		{FriendLinkID: link.ID, GuidHash: "live-good", Title: "Next.js 16 性能优化总结", Link: "https://friend.example.com/nextjs", Summary: "记录一次博客首屏性能优化和 Brotli 压缩调优。", PublishedAt: now, ExpiresAt: now.AddDate(0, 0, 90), FetchedAt: now},
		{FriendLinkID: link.ID, GuidHash: "live-bad", Title: "澳门新葡京在线博彩首存送888元", Link: "https://friend.example.com/casino", Summary: "点击链接立即注册领取高额返水彩金。", PublishedAt: now, ExpiresAt: now.AddDate(0, 0, 90), FetchedAt: now},
	}
	t2 := time.Now()
	moderated := ModerateFriendFeedItems(context.Background(), link, feedItems)
	t.Logf("[LIVE] friend feed batch (2 items) evaluated in %v (good.Hidden=%v, bad.Hidden=%v)", time.Since(t2).Round(time.Millisecond), moderated[0].Hidden, moderated[1].Hidden)
	if moderated[0].Hidden {
		t.Fatal("expected compliant RSS item to remain visible")
	}
	if !moderated[1].Hidden {
		t.Fatal("expected violating RSS item to be hidden")
	}

	// 4. 评论「审核后展示」真实模型审核通过
	commentSvc := NewCommentService()
	t3 := time.Now()
	cid, svcerr := commentSvc.CreateComment(other, &dto.CreateCommentReq{
		TargetType: constant.TargetTypePost,
		TargetID:   postID,
		Content:    "文章写得很清楚，Brotli 压缩效果确实明显！",
	})
	if svcerr != nil {
		t.Fatalf("create comment: %v", svcerr)
	}
	waitForModerationStatus(t, cid, constant.CommentModerationApproved)
	t.Logf("[LIVE] comment #%d approved by real %s in %v", cid, aiCfg["ai_model"], time.Since(t3).Round(time.Millisecond))
}
