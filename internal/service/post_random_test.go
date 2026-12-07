package service

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/repo"
	"github.com/snowykami/neo-blog/pkg/constant"
)

func TestGetRandomPostSlots_CuratedExcludeAndPrivacy(t *testing.T) {
	setupEditTest(t)
	db := repo.GetDB()
	postSvc := NewPostService()

	if err := db.Where("1 = 1").Delete(&model.Post{}).Error; err != nil {
		t.Fatal(err)
	}

	// 空库返回空 picks 且 total=0
	emptyResp, svcerr := postSvc.GetRandomPostSlots(context.Background(), &dto.RandomPostSlotsReq{})
	if svcerr != nil {
		t.Fatalf("empty GetRandomPostSlots failed: %v", svcerr)
	}
	if len(emptyResp.Picks) != 0 || emptyResp.Total != 0 || len(emptyResp.ReelTitles) != 0 {
		t.Fatalf("unexpected empty resp: %+v", emptyResp)
	}

	author := &model.User{Username: "slot_author", Nickname: "SlotAuthor", Email: "slot-secret@example.com", Role: constant.RoleEditor}
	if err := db.Create(author).Error; err != nil {
		t.Fatal(err)
	}
	catTech := &model.Category{Name: "Tech", Slug: "tech-slot"}
	catEssay := &model.Category{Name: "Essay", Slug: "essay-slot"}
	if err := db.Create(catTech).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(catEssay).Error; err != nil {
		t.Fatal(err)
	}

	// 私密与草稿文章绝不能出现在随机槽位或滚轮标题中
	privSlug := "slot-private"
	draftSlug := "slot-draft"
	for _, p := range []*model.Post{
		{UserID: author.ID, PostBase: model.PostBase{Title: "Secret Private Title", Content: "top-secret-body", IsPrivate: true, Slug: &privSlug}},
		{UserID: author.ID, PostBase: model.PostBase{Title: "Secret Draft Title", Content: "", IsDraft: true, Slug: &draftSlug}},
	} {
		if err := db.Create(p).Error; err != nil {
			t.Fatal(err)
		}
	}

	onlyHidden, svcerr := postSvc.GetRandomPostSlots(context.Background(), &dto.RandomPostSlotsReq{})
	if svcerr != nil {
		t.Fatalf("hidden-only GetRandomPostSlots failed: %v", svcerr)
	}
	if len(onlyHidden.Picks) != 0 || onlyHidden.Total != 0 || len(onlyHidden.ReelTitles) != 0 {
		t.Fatalf("hidden posts leaked: %+v", onlyHidden)
	}

	// 创建 5 篇公开文章（不同时间与热度）
	baseTime := time.Now().Add(-365 * 24 * time.Hour)
	var publicIDs []uint
	for i := 0; i < 5; i++ {
		slug := "slot-pub-" + strconv.Itoa(i)
		catID := catTech.ID
		if i%2 == 1 {
			catID = catEssay.ID
		}
		draftBody := "unpublished-draft-" + strconv.Itoa(i)
		p := &model.Post{
			UserID:    author.ID,
			Heat:      uint64((i + 1) * 100),
			ViewCount: uint64((i + 1) * 50),
			PostBase: model.PostBase{
				Title:        "Public Post " + strconv.Itoa(i),
				Description:  "Desc " + strconv.Itoa(i),
				Content:      "<p>" + strings.Repeat("这是一段测试正文。", 80) + "</p>",
				DraftContent: &draftBody,
				CategoryID:   &catID,
				Slug:         &slug,
			},
		}
		if err := db.Create(p).Error; err != nil {
			t.Fatal(err)
		}
		// 调整发布时间形成老文梯队
		if err := db.Model(p).UpdateColumn("created_at", baseTime.Add(time.Duration(i*30)*24*time.Hour)).Error; err != nil {
			t.Fatal(err)
		}
		publicIDs = append(publicIDs, p.ID)
	}

	resp, svcerr := postSvc.GetRandomPostSlots(context.Background(), &dto.RandomPostSlotsReq{Mode: "all"})
	if svcerr != nil {
		t.Fatalf("GetRandomPostSlots failed: %v", svcerr)
	}
	if resp.Total != 5 || len(resp.Picks) != 3 || len(resp.ReelTitles) != 5 {
		t.Fatalf("unexpected resp counts: total=%d picks=%d reels=%d", resp.Total, len(resp.Picks), len(resp.ReelTitles))
	}
	if resp.Picks[0].Slot != "popular" || resp.Picks[1].Slot != "vintage" || resp.Picks[2].Slot != "serendipity" {
		t.Fatalf("unexpected slot order: %s, %s, %s", resp.Picks[0].Slot, resp.Picks[1].Slot, resp.Picks[2].Slot)
	}
	seenPick := map[uint]bool{}
	for _, pick := range resp.Picks {
		if seenPick[pick.ID] {
			t.Fatalf("duplicate pick id %d", pick.ID)
		}
		seenPick[pick.ID] = true
		if pick.ReadMinutes < 1 {
			t.Fatalf("expected read_minutes >= 1, got %d", pick.ReadMinutes)
		}
		if pick.Category == nil {
			t.Fatalf("expected category preloaded for post %d", pick.ID)
		}
	}

	raw, err := json.Marshal(resp)
	if err != nil {
		t.Fatal(err)
	}
	rawStr := string(raw)
	if strings.Contains(rawStr, "Secret Private") || strings.Contains(rawStr, "Secret Draft") || strings.Contains(rawStr, "slot-secret@example.com") || strings.Contains(rawStr, "unpublished-draft") || strings.Contains(rawStr, "\"content\":") || strings.Contains(rawStr, "\"draft_content\":") || strings.Contains(rawStr, "<p>") {
		t.Fatalf("sensitive or body field leaked in slots JSON: %s", rawStr)
	}

	// 排除前 3 篇，剩余 2 篇不足 3 篇时会回退补足并置 RoundReset=true，且 3 篇依旧互不重复
	var exParts []string
	for _, id := range publicIDs[:3] {
		exParts = append(exParts, strconv.FormatUint(uint64(id), 10))
	}
	resp2, svcerr := postSvc.GetRandomPostSlots(context.Background(), &dto.RandomPostSlotsReq{
		Exclude: strings.Join(exParts, ","),
	})
	if svcerr != nil {
		t.Fatalf("exclude GetRandomPostSlots failed: %v", svcerr)
	}
	if len(resp2.Picks) != 3 || !resp2.RoundReset {
		t.Fatalf("expected 3 picks with RoundReset=true, got picks=%d reset=%v", len(resp2.Picks), resp2.RoundReset)
	}

	// 按分类筛选（仅 2 篇属于 essay-slot）
	catResp, svcerr := postSvc.GetRandomPostSlots(context.Background(), &dto.RandomPostSlotsReq{
		Category: "essay-slot",
		Mode:     "vintage",
	})
	if svcerr != nil {
		t.Fatalf("category GetRandomPostSlots failed: %v", svcerr)
	}
	if catResp.Total != 2 || len(catResp.Picks) != 2 {
		t.Fatalf("expected 2 picks in essay-slot, got total=%d picks=%d", catResp.Total, len(catResp.Picks))
	}
	for _, pick := range catResp.Picks {
		if pick.Slot != "vintage" || pick.Category == nil || pick.Category.Slug != "essay-slot" {
			t.Fatalf("unexpected category/slot pick: %+v", pick)
		}
	}
}
