package service

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"encoding/xml"
	"io"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/pkg/sharedstate"
	"golang.org/x/net/html/charset"
)

const (
	friendRSSPollTimeout         = 6 * time.Second
	friendRSSPollMaxBytes        = 256 << 10 // 读取最多 256 KiB Feed 正文，兼容内嵌全文的 Atom/RSS 条目
	friendRSSFutureClockSkew     = 48 * time.Hour
	friendGroupActivityKeyPrefix = "friend_group_activity:"
	friendGroupActivityZSetTTL   = 48 * time.Hour
	friendGroupActivitySentinel  = "__hydrated__"
	friendMaxFeedItemsToScan     = 100
)

var (
	minValidFeedPostTime = time.Date(1990, 1, 1, 0, 0, 0, 0, time.UTC)

	feedTimeLayouts = []string{
		time.RFC3339,
		time.RFC3339Nano,
		time.RFC1123Z,
		time.RFC1123,
		"Mon, _2 Jan 2006 15:04:05 -0700",
		"Mon, _2 Jan 2006 15:04:05 MST",
		"_2 Jan 2006 15:04:05 -0700",
		"_2 Jan 2006 15:04:05 MST",
		"02 Jan 2006 15:04:05 -0700",
		"02 Jan 2006 15:04:05 MST",
		time.RFC822Z,
		time.RFC822,
		"2006-01-02T15:04:05-0700",
		"2006-01-02 15:04:05 -0700",
		"2006-01-02 15:04:05 MST",
		"2006-01-02T15:04:05",
		"2006-01-02 15:04:05",
		"2006-01-02",
		"2006/01/02 15:04:05",
		"2006/01/02",
	}
)

func friendGroupActivityZSetKey(groupID uint) string {
	return friendGroupActivityKeyPrefix + strconv.FormatUint(uint64(groupID), 10)
}

func parseFlexibleFeedTime(raw string, now time.Time) (time.Time, bool) {
	s := strings.TrimSpace(raw)
	if s == "" || len(s) > 96 {
		return time.Time{}, false
	}
	// 压缩内部多余空白（部分手写模板或老旧插件会在星期与日期间输出双空格或换行）
	s = strings.Join(strings.Fields(s), " ")
	maxAllowed := now.Add(friendRSSFutureClockSkew)

	for _, layout := range feedTimeLayouts {
		t, err := time.Parse(layout, s)
		if err != nil {
			continue
		}
		utc := t.UTC().Truncate(time.Second)
		if utc.Before(minValidFeedPostTime) || utc.After(maxAllowed) {
			return time.Time{}, false
		}
		return utc, true
	}
	return time.Time{}, false
}

// parseLatestFeedPostTime 从 RSS 2.0 / RSS 1.0(RDF) / Atom / JSON Feed 字节流中提取最新一篇文章的时间。
// 严格只采信文章级条目（<item> / <entry> / items[]），忽略频道级 <lastBuildDate>，
// 且同一条目内优先采用发布时间（pubDate / published / dc:date / date_published），仅在缺失时回退修改时间，
// 防止静态博客每次 CI 浅克隆构建刷新全站 <updated> 导致排行失真，并拦截未来时间（如 2099 年置顶帖）作弊。
func parseLatestFeedPostTime(body []byte, now time.Time) (time.Time, bool) {
	trimmed := bytes.TrimSpace(bytes.TrimPrefix(body, []byte("\xef\xbb\xbf")))
	if len(trimmed) == 0 || !isValidFeedDocument(trimmed) {
		return time.Time{}, false
	}
	if trimmed[0] == '{' {
		return parseLatestJSONFeedPostTime(trimmed, now)
	}
	return parseLatestXMLFeedPostTime(trimmed, now)
}

func parseLatestJSONFeedPostTime(trimmed []byte, now time.Time) (time.Time, bool) {
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	tok, err := dec.Token()
	if err != nil || tok != json.Delim('{') {
		return time.Time{}, false
	}
	var best time.Time
	var found bool
	for dec.More() {
		kTok, err := dec.Token()
		if err != nil {
			break
		}
		key, ok := kTok.(string)
		if !ok {
			break
		}
		if key != "items" {
			var discard json.RawMessage
			if err := dec.Decode(&discard); err != nil {
				break
			}
			continue
		}
		arrTok, err := dec.Token()
		if err != nil || arrTok != json.Delim('[') {
			break
		}
		scanned := 0
		for dec.More() && scanned < friendMaxFeedItemsToScan {
			var item struct {
				DatePublished string `json:"date_published"`
				DateModified  string `json:"date_modified"`
			}
			if err := dec.Decode(&item); err != nil {
				break
			}
			scanned++
			ts, ok := parseFlexibleFeedTime(item.DatePublished, now)
			if !ok {
				ts, ok = parseFlexibleFeedTime(item.DateModified, now)
			}
			if ok && (!found || ts.After(best)) {
				best = ts
				found = true
			}
		}
		break
	}
	return best, found
}

func parseLatestXMLFeedPostTime(trimmed []byte, now time.Time) (time.Time, bool) {
	dec := xml.NewDecoder(bytes.NewReader(trimmed))
	dec.Strict = false
	dec.CharsetReader = func(label string, input io.Reader) (io.Reader, error) {
		r, err := charset.NewReaderLabel(label, input)
		if err != nil {
			return input, nil
		}
		return r, nil
	}

	var best time.Time
	var found bool

	inItem := false
	itemDepth := 0
	currentField := ""
	fieldDepth := 0
	var fieldBuf strings.Builder
	var itemPublished time.Time
	var hasPublished bool
	var itemUpdated time.Time
	var hasUpdated bool
	scannedItems := 0

	flushItem := func() {
		chosen := itemPublished
		ok := hasPublished
		if !ok {
			chosen = itemUpdated
			ok = hasUpdated
		}
		if ok && (!found || chosen.After(best)) {
			best = chosen
			found = true
		}
		hasPublished = false
		hasUpdated = false
		itemPublished = time.Time{}
		itemUpdated = time.Time{}
	}

	for scannedItems < friendMaxFeedItemsToScan {
		tok, err := dec.Token()
		if err != nil {
			// 若大体积 Feed 在 256 KiB 处截断但当前条目已读到有效日期，仍予以采纳
			if inItem {
				flushItem()
			}
			break
		}
		switch t := tok.(type) {
		case xml.StartElement:
			local := strings.ToLower(t.Name.Local)
			if !inItem {
				if local == "item" || local == "entry" {
					inItem = true
					itemDepth = 1
					currentField = ""
				}
				continue
			}
			itemDepth++
			if itemDepth == 2 {
				switch local {
				case "pubdate", "published", "date", "issued", "created":
					currentField = "published"
					fieldDepth = itemDepth
					fieldBuf.Reset()
				case "updated", "modified":
					currentField = "updated"
					fieldDepth = itemDepth
					fieldBuf.Reset()
				default:
					currentField = ""
				}
			}
		case xml.CharData:
			if inItem && currentField != "" && itemDepth == fieldDepth && fieldBuf.Len() < 128 {
				chunk := []byte(t)
				if rem := 128 - fieldBuf.Len(); len(chunk) > rem {
					chunk = chunk[:rem]
				}
				fieldBuf.Write(chunk)
			}
		case xml.EndElement:
			if !inItem {
				continue
			}
			if currentField != "" && itemDepth == fieldDepth {
				if ts, ok := parseFlexibleFeedTime(fieldBuf.String(), now); ok {
					if currentField == "published" && (!hasPublished || ts.After(itemPublished)) {
						itemPublished = ts
						hasPublished = true
					} else if currentField == "updated" && (!hasUpdated || ts.After(itemUpdated)) {
						itemUpdated = ts
						hasUpdated = true
					}
				}
				currentField = ""
				fieldBuf.Reset()
			}
			itemDepth--
			if itemDepth == 0 {
				flushItem()
				inItem = false
				scannedItems++
			}
		}
	}
	return best, found
}

// fetchFriendLatestFeedPostTime 经安全出站传输层拉取友链已绑定的 RSS/Atom/JSON Feed 并解析最新文章时间
func fetchFriendLatestFeedPostTime(ctx context.Context, siteURL string, rawFeedURL string, allowSelf bool, now time.Time, migratedSiteURLs ...string) (*time.Time, bool) {
	trimmed := strings.TrimSpace(rawFeedURL)
	if trimmed == "" {
		return nil, false
	}
	_, parsed, ok := resolveSafeFriendCandidateURL(trimmed, nil)
	if !ok || parsed == nil {
		return nil, false
	}
	ownerHosts := make([]string, 0, 1+len(migratedSiteURLs))
	if parsedSite, err := url.Parse(strings.TrimSpace(siteURL)); err == nil && parsedSite != nil && parsedSite.Hostname() != "" {
		ownerHosts = append(ownerHosts, parsedSite.Hostname())
	}
	for _, m := range migratedSiteURLs {
		if parsedMig, err := url.Parse(strings.TrimSpace(m)); err == nil && parsedMig != nil && parsedMig.Hostname() != "" {
			ownerHosts = append(ownerHosts, parsedMig.Hostname())
		}
	}
	initialFeedHost := normalizeASCIIHost(parsed.Hostname())
	primarySelfHosts, aliasSelfHosts, _ := resolveSelfBacklinkHosts()
	allowFeedHost := func(h string) bool {
		if !allowSelf && isSelfOrAliasFriendHost(h, primarySelfHosts, aliasSelfHosts) {
			return false
		}
		for _, oh := range ownerHosts {
			if isValidUserFriendFeedHost(oh, h, primarySelfHosts, aliasSelfHosts) {
				return true
			}
		}
		if allowSelf && initialFeedHost != "" && normalizeASCIIHost(h) == initialFeedHost {
			return true
		}
		if sharesRootWithSelfOrAlias(h, primarySelfHosts, aliasSelfHosts) {
			return false
		}
		if allowSelf {
			return true
		}
		for _, oh := range ownerHosts {
			if isAllowedFriendFeedHost(oh, h) {
				return true
			}
		}
		return false
	}
	if !allowFeedHost(parsed.Hostname()) {
		return nil, false
	}
	const feedAccept = "application/rss+xml, application/atom+xml, application/feed+json, application/rdf+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5"
	pollCtx, cancel := context.WithTimeout(ctx, friendRSSPollTimeout)
	defer cancel()

	_, _, _, finalParsed, body, fetched := fetchFriendRawDocument(pollCtx, trimmed, feedAccept, friendRSSPollTimeout, friendRSSPollMaxBytes, allowFeedHost)
	if !fetched || finalParsed == nil || !allowFeedHost(finalParsed.Hostname()) {
		return nil, false
	}
	latest, ok := parseLatestFeedPostTime(body, now)
	if !ok {
		return nil, false
	}
	return &latest, true
}

// upsertLinkGroupActivityZSet 在分组活跃度 ZSet 排行榜中写入或更新单条已公开友链的最新文章时间戳分数
func upsertLinkGroupActivityZSet(groupID, linkID uint, lastPostAt time.Time) {
	if groupID == 0 || linkID == 0 || lastPostAt.IsZero() {
		return
	}
	member := strconv.FormatUint(uint64(linkID), 10)
	_ = sharedstate.ZAdd(
		friendGroupActivityZSetKey(groupID),
		friendGroupActivityZSetTTL,
		sharedstate.ZMember{Member: member, Score: float64(lastPostAt.UTC().Unix())},
	)
}

// removeLinkFromGroupActivityZSet 从分组活跃度 ZSet 排行榜中移除指定友链（删除、驳回、转组或清空 RSS 时调用）
func removeLinkFromGroupActivityZSet(groupID, linkID uint) {
	if groupID == 0 || linkID == 0 {
		return
	}
	_ = sharedstate.ZRem(friendGroupActivityZSetKey(groupID), strconv.FormatUint(uint64(linkID), 10))
}

func hydrateGroupActivityZSet(groupID uint, links []dto.FriendLinkPublicDto) map[uint]float64 {
	members := make([]sharedstate.ZMember, 0, len(links)+1)
	// 写入负分哨兵标记该分组已完成预热，即使组内所有友链均暂无 RSS 时间也不会在每次请求时穿透重建
	members = append(members, sharedstate.ZMember{
		Member: friendGroupActivitySentinel,
		Score:  -1,
	})
	scoreByID := make(map[uint]float64, len(links))
	for i := range links {
		if links[i].LastPostAt != nil && !links[i].LastPostAt.IsZero() {
			sc := float64(links[i].LastPostAt.UTC().Unix())
			if sc > 0 {
				scoreByID[links[i].ID] = sc
				members = append(members, sharedstate.ZMember{
					Member: strconv.FormatUint(uint64(links[i].ID), 10),
					Score:  sc,
				})
			}
		}
	}
	_ = sharedstate.ZReplace(friendGroupActivityZSetKey(groupID), friendGroupActivityZSetTTL, members...)
	return scoreByID
}

// sortGroupPublicLinksByActivity 基于分组级 Redis ZSet（ZREVRANGE）对单个分组内的友链执行最近更新排序：
// 1. 拥有最新文章时间的友链按 ZSet 分数（Unix 秒）从新到旧排列，同秒并列时按 sort_order ASC, id ASC 决胜；
// 2. 暂无 RSS 文章时间的友链保持原有手动拖拽顺序（sort_order ASC, id ASC）排在组内末尾。
func sortGroupPublicLinksByActivity(groupID uint, links []dto.FriendLinkPublicDto) []dto.FriendLinkPublicDto {
	if len(links) <= 1 {
		return links
	}

	zMembers, exists, err := sharedstate.ZRevRangeWithScores(friendGroupActivityZSetKey(groupID), 0, -1)
	var scoreByID map[uint]float64
	needHydrate := err != nil || !exists
	if !needHydrate {
		hasSentinel := false
		scoreByID = make(map[uint]float64, len(zMembers))
		for _, zm := range zMembers {
			if zm.Member == friendGroupActivitySentinel {
				hasSentinel = true
				continue
			}
			if zm.Score <= 0 {
				continue
			}
			if parsedID, pErr := strconv.ParseUint(zm.Member, 10, 64); pErr == nil && parsedID > 0 {
				scoreByID[uint(parsedID)] = zm.Score
			}
		}
		if !hasSentinel {
			needHydrate = true
		} else {
			// 双向核对当前分组友链的 LastPostAt 与 ZSet 分数，确保分数更新、清空或删除残留都能零额外 I/O 即时自愈
			expectedCount := 0
			for i := range links {
				if links[i].LastPostAt != nil && !links[i].LastPostAt.IsZero() && links[i].LastPostAt.UTC().Unix() > 0 {
					expectedCount++
					want := float64(links[i].LastPostAt.UTC().Unix())
					if got, ok := scoreByID[links[i].ID]; !ok || got != want {
						needHydrate = true
						break
					}
				} else if _, ok := scoreByID[links[i].ID]; ok {
					needHydrate = true
					break
				}
			}
			if !needHydrate && len(scoreByID) != expectedCount {
				needHydrate = true
			}
		}
	}
	if needHydrate {
		scoreByID = hydrateGroupActivityZSet(groupID, links)
	}

	out := make([]dto.FriendLinkPublicDto, len(links))
	copy(out, links)
	slices.SortFunc(out, func(a, b dto.FriendLinkPublicDto) int {
		sa, okA := scoreByID[a.ID]
		sb, okB := scoreByID[b.ID]
		if okA != okB {
			if okA {
				return -1
			}
			return 1
		}
		if okA && sa != sb {
			return cmp.Compare(sb, sa)
		}
		if a.SortOrder != b.SortOrder {
			return cmp.Compare(a.SortOrder, b.SortOrder)
		}
		return cmp.Compare(a.ID, b.ID)
	})
	return out
}
