package service

import (
	"context"
	"testing"
	"time"

	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/repo"
	"github.com/snowykami/neo-blog/internal/tools"
	"github.com/snowykami/neo-blog/pkg/constant"
)

// 单篇的 AI 评论名额只算 AI 的顶层评论与 AI 之间的回复；AI 回复真人另有上限（每条真人评论最多被 AI 回复几次），
// 单篇满了也能回应真人；每个 AI 的单篇上限只算顶层评论
func TestAgentHumanReplyQuota(t *testing.T) {
	admin, author, ai1, ai2, postID := setupAgentTest(t)
	for k, v := range map[string]any{"ai_agents_comments_per_post": 1, "ai_agents_ai_ratio": 0, "ai_agents_replies_per_human_comment": 1, "ai_agents_pair_exchanges": 10} {
		if err := repo.KV.SetKV(k, v); err != nil {
			t.Fatal(err)
		}
	}
	svc := NewAIAgentService()
	comment := func(agentID uint, replyID uint, content string) (uint, string) {
		t.Helper()
		ctx, _ := leaseCtx(t, agentID, constant.AgentRunKindBrowse)
		id, svcerr := svc.AgentCreateComment(ctx, constant.TargetTypePost, postID, replyID, content)
		if svcerr != nil {
			return 0, svcerr.Message
		}
		return id, ""
	}

	// 单篇名额为 1：第一个 AI 评论后满了
	aiTop, msg := comment(ai1.ID, 0, "离线库的思路很清楚，打包进二进制很方便")
	if msg != "" {
		t.Fatalf("first ai comment: %s", msg)
	}
	if _, msg := comment(ai2.ID, 0, "我更关心数据文件多久更新一次"); msg != "agent_post_comment_limit" {
		t.Fatalf("post limit not enforced: %q", msg)
	}
	// AI 之间的回复仍占单篇名额
	if _, msg := comment(ai2.ID, aiTop, "同意，嵌入资源之后部署就简单了"); msg != "agent_post_comment_limit" {
		t.Fatalf("ai-to-ai reply should count toward the post limit: %q", msg)
	}

	// 单篇满了也能回复真人，回复真人单独计数
	human, svcerr := createComment(author, postID, 0, false)
	if svcerr != nil {
		t.Fatal(svcerr)
	}
	if _, msg := comment(ai2.ID, human, "这个问题我之前也遇到过，换成增量更新就好了"); msg != "" {
		t.Fatalf("reply to a human should be allowed when the post limit is full: %q", msg)
	}
	// 同一条真人评论被 AI 回复的次数达到上限
	if _, msg := comment(ai1.ID, human, "补充一点，可以在启动时校验文件版本"); msg != "agent_human_reply_limit" {
		t.Fatalf("human reply limit not enforced: %q", msg)
	}
	// 回复真人的评论不计入单篇的 AI 评论数
	if aiCount, humanCount, _ := repo.AIAgent.CountTargetComments(constant.TargetTypePost, postID); aiCount != 1 || humanCount != 1 {
		t.Fatalf("counts = ai %d, human %d", aiCount, humanCount)
	}

	// 个体的单篇上限只算顶层评论：ai2 回复过真人，仍可以发自己的顶层评论（放开单篇名额后）
	if err := repo.KV.SetKV("ai_agents_comments_per_post", 10); err != nil {
		t.Fatal(err)
	}
	profile := ai2.Profile
	profile.Limits.CommentsPerPost = 1
	if _, svcerr := svc.Update(admin, &dto.UpdateAIAgentReq{ID: ai2.ID, Profile: &profile}); svcerr != nil {
		t.Fatalf("update profile: %v", svcerr)
	}
	if _, msg := comment(ai2.ID, 0, "整体结构清晰，示例代码也很容易跟着做"); msg != "" {
		t.Fatalf("replies should not use up the agent's per-post limit: %q", msg)
	}
	if _, msg := comment(ai2.ID, 0, "顺便问一下有没有考虑过压缩体积"); msg != "agent_post_comment_limit" {
		t.Fatalf("agent per-post limit not enforced: %q", msg)
	}
}

func TestAgentFeedSkipsExhaustedPostsAndPrioritizesCommentable(t *testing.T) {
	admin, author, ai1, ai2, postFullID := setupAgentTest(t)
	for k, v := range map[string]any{"ai_agents_comments_per_post": 1, "ai_agents_ai_ratio": 0} {
		if err := repo.KV.SetKV(k, v); err != nil {
			t.Fatal(err)
		}
	}
	svc := NewAIAgentService()
	ctx1, _ := leaseCtx(t, ai1.ID, constant.AgentRunKindBrowse)
	if _, svcerr := svc.AgentCreateComment(ctx1, constant.TargetTypePost, postFullID, 0, "占满唯一一条单篇 AI 评论名额"); svcerr != nil {
		t.Fatalf("seed comment: %v", svcerr)
	}
	_ = repo.GetDB().Model(&model.AgentRun{}).Where("status = ?", constant.AgentRunStatusLeased).Update("status", constant.AgentRunStatusDone).Error

	now := time.Now()
	cfg := tools.GetAIAgentConfig()
	feeds := loadFeedCandidates(now)

	// 1. ai2 尚未点赞该满额文章：仍可入选推荐流供点赞，且领取运行后标记 CommentFull=true；试运行则豁免该标记以便正常演练人设
	feedUnliked := buildFeed(feeds, cfg, ai2.Profile, ai2.User.ID, true, true)
	if len(feedUnliked) != 1 || feedUnliked[0] != postFullID {
		t.Fatalf("unliked full post should still be pickable for liking, got %v", feedUnliked)
	}
	browseRun := &model.AgentRun{
		AgentID: ai2.ID, Kind: constant.AgentRunKindBrowse, Trigger: constant.AgentTriggerBrowse,
		Feed: mustJSON(feedUnliked), Status: constant.AgentRunStatusQueued, ScheduledAt: now.Add(-time.Minute),
	}
	if err := repo.AIAgent.CreateRun(browseRun); err != nil {
		t.Fatal(err)
	}
	claimed, err := svc.ClaimRuns(context.Background(), 5)
	if err != nil || len(claimed) != 1 || len(claimed[0].Feed) != 1 || !claimed[0].Feed[0].CommentFull {
		t.Fatalf("expected claimed browse feed[0].CommentFull=true, got %+v err=%v", claimed, err)
	}
	lease2, svcerr := svc.AgentRunContext(context.Background(), claimed[0].RunID, claimed[0].LeaseToken)
	if svcerr != nil {
		t.Fatal(svcerr)
	}
	if _, svcerr := svc.AgentSetLike(lease2, constant.TargetTypePost, postFullID, true); svcerr != nil {
		t.Fatalf("like full post: %v", svcerr)
	}
	_ = svc.Complete(context.Background(), &dto.AgentCompleteReq{ID: claimed[0].RunID, LeaseToken: claimed[0].LeaseToken, Status: "done"})

	dryRun, svcerr := svc.DryRun(admin, &dto.AIAgentDryRunReq{ID: ai2.ID, TargetType: constant.TargetTypePost, TargetID: postFullID})
	if svcerr != nil {
		t.Fatalf("dry run: %v", svcerr)
	}
	claimedDry, err := svc.ClaimRuns(context.Background(), 5)
	if err != nil || len(claimedDry) != 1 || claimedDry[0].RunID != dryRun.ID || claimedDry[0].Event == nil || claimedDry[0].Event.Post == nil || claimedDry[0].Event.Post.CommentFull {
		t.Fatalf("dry run must keep CommentFull=false for persona rehearsal, got %+v err=%v", claimedDry, err)
	}
	_ = svc.Complete(context.Background(), &dto.AgentCompleteReq{ID: claimedDry[0].RunID, LeaseToken: claimedDry[0].LeaseToken, Status: "done"})

	// 2. ai2 已点过赞且全站所有文章评论名额均已满：buildFeed 返回空，避免反复唤醒白耗 Token
	feeds = loadFeedCandidates(now)
	if got := buildFeed(feeds, cfg, ai2.Profile, ai2.User.ID, true, true); len(got) != 0 {
		t.Fatalf("expected empty feed when all posts are comment-full and already liked, got %v", got)
	}

	// 3. 新发布一篇未满额文章，同时存在另一篇已满额但未点赞的文章时，首位 targetPost 始终优先放可评论文章
	postFullUnlikedID := createPublicPost(t, author, nil)
	ctx1b, _ := leaseCtx(t, ai1.ID, constant.AgentRunKindBrowse)
	if _, svcerr := svc.AgentCreateComment(ctx1b, constant.TargetTypePost, postFullUnlikedID, 0, "把第二篇文章的名额也占满"); svcerr != nil {
		t.Fatalf("seed second full post: %v", svcerr)
	}
	postOpenID := createPublicPost(t, author, nil)
	feeds = loadFeedCandidates(now)
	for i := 0; i < 15; i++ {
		picked := buildFeed(feeds, cfg, ai2.Profile, ai2.User.ID, true, true)
		if len(picked) == 0 || picked[0] != postOpenID {
			t.Fatalf("iteration %d: expected open post %d at feed[0], got %v", i, postOpenID, picked)
		}
	}
}

func TestAgentListIncludesHistoricalTotalCounts(t *testing.T) {
	admin, _, ai1, _, postID := setupAgentTest(t)
	svc := NewAIAgentService()
	ctx1, _ := leaseCtx(t, ai1.ID, constant.AgentRunKindBrowse)
	commentID, svcerr := svc.AgentCreateComment(ctx1, constant.TargetTypePost, postID, 0, "这是两天前留下的历史评论")
	if svcerr != nil {
		t.Fatalf("create comment: %v", svcerr)
	}
	if _, svcerr := svc.AgentSetLike(ctx1, constant.TargetTypePost, postID, true); svcerr != nil {
		t.Fatalf("like post: %v", svcerr)
	}

	twoDaysAgo := time.Now().Add(-48 * time.Hour)
	if err := repo.GetDB().Model(&model.Comment{}).Where("id = ?", commentID).UpdateColumn("created_at", twoDaysAgo).Error; err != nil {
		t.Fatal(err)
	}
	if err := repo.GetDB().Model(&model.Like{}).Where("user_id = ? AND target_id = ?", ai1.User.ID, postID).UpdateColumn("created_at", twoDaysAgo).Error; err != nil {
		t.Fatal(err)
	}

	detail, svcerr := svc.Get(admin, ai1.ID)
	if svcerr != nil {
		t.Fatal(svcerr)
	}
	if detail.TodayComments != 0 || detail.TodayLikes != 0 || detail.TotalComments != 1 || detail.TotalLikes != 1 {
		t.Fatalf("detail counts = today(%d,%d) total(%d,%d)", detail.TodayComments, detail.TodayLikes, detail.TotalComments, detail.TotalLikes)
	}

	items, _, svcerr := svc.List(admin, &dto.AdminListAIAgentsReq{PaginationParams: dto.PaginationParams{Page: 1, Size: 20}})
	if svcerr != nil {
		t.Fatal(svcerr)
	}
	var found *dto.AIAgentDto
	for i := range items {
		if items[i].ID == ai1.ID {
			found = &items[i]
			break
		}
	}
	if found == nil || found.TodayComments != 0 || found.TodayLikes != 0 || found.TotalComments != 1 || found.TotalLikes != 1 {
		t.Fatalf("list counts = %+v", found)
	}
}
