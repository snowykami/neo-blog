package service

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/sirupsen/logrus"
	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/repo"
	"github.com/snowykami/neo-blog/pkg/errs"
	"github.com/snowykami/neo-blog/pkg/sharedstate"
	xhtml "golang.org/x/net/html"
	"golang.org/x/net/html/charset"
)

const (
	friendMomentsSettingsKVKey           = "friend_moments_settings"
	DefaultFriendMomentsEnabled          = true
	DefaultFriendMomentsRetentionDays    = 90
	DefaultFriendMomentsMaxArticleAgeDay = 180
	DefaultFriendMomentsMaxPerLink       = 100
	DefaultFriendMomentsSyncIntervalHour = 3

	minFriendMomentsRetentionDays    = 7
	maxFriendMomentsRetentionDays    = 365
	minFriendMomentsMaxArticleAgeDay = 7
	maxFriendMomentsMaxArticleAgeDay = 730
	minFriendMomentsMaxPerLink       = 1
	maxFriendMomentsMaxPerLink       = 500
	minFriendMomentsSyncIntervalHour = 1
	maxFriendMomentsSyncIntervalHour = 24

	friendFeedSyncLeaseKey       = "friend_feed:sync_round"
	friendFeedSyncLeaseTTL       = 3 * time.Minute
	friendFeedSingleSyncKey      = "friend_feed:single:"
	friendFeedSingleSyncCooldown = 15 * time.Second
	friendFeedLastRoundAtKey     = "friend_feed:last_round_at"

	friendMomentsFetchTimeout  = 8 * time.Second
	friendMomentsFetchMaxBytes = 512 << 10 // 512 KiB，兼容全文型 RSS/Atom/JSON Feed
	friendFeedWorkers          = 4
	friendFeedSummaryMaxLen    = 220
	friendFeedTitleMaxLen      = 240
	friendFeedAuthorMaxLen     = 120
	friendFeedActiveLimit      = 12
	friendFeedKeywordMaxLen    = 100
)

// AdminGetFriendMomentsSettings 管理员读取朋友圈配置（带服务层管理员权限纵深校验）
func (s *FriendService) AdminGetFriendMomentsSettings(ctx context.Context) (*dto.FriendFeedSettingsDto, *errs.ServiceError) {
	if _, svcerr := requireAdminUser(ctx); svcerr != nil {
		return nil, svcerr
	}
	cfg := GetFriendMomentsSettings()
	return &cfg, nil
}

// GetFriendMomentsSettings 读取朋友圈（友链 RSS 聚合）配置，缺省返回安全默认值
func GetFriendMomentsSettings() dto.FriendFeedSettingsDto {
	cfg := dto.FriendFeedSettingsDto{
		Enabled:           DefaultFriendMomentsEnabled,
		RetentionDays:     DefaultFriendMomentsRetentionDays,
		MaxArticleAgeDays: DefaultFriendMomentsMaxArticleAgeDay,
		MaxPerLink:        DefaultFriendMomentsMaxPerLink,
		SyncIntervalHours: DefaultFriendMomentsSyncIntervalHour,
	}
	raw, err := repo.KV.GetKV(friendMomentsSettingsKVKey)
	if err != nil || raw == nil {
		return cfg
	}
	applyMap := func(m map[string]any) {
		if v, ok := m["enabled"].(bool); ok {
			cfg.Enabled = v
		}
		if v, ok := parseKVInt(m["retention_days"]); ok && v >= minFriendMomentsRetentionDays && v <= maxFriendMomentsRetentionDays {
			cfg.RetentionDays = v
		}
		if v, ok := parseKVInt(m["max_article_age_days"]); ok && v >= minFriendMomentsMaxArticleAgeDay && v <= maxFriendMomentsMaxArticleAgeDay {
			cfg.MaxArticleAgeDays = v
		}
		if v, ok := parseKVInt(m["max_per_link"]); ok && v >= minFriendMomentsMaxPerLink && v <= maxFriendMomentsMaxPerLink {
			cfg.MaxPerLink = v
		}
		if v, ok := parseKVInt(m["sync_interval_hours"]); ok && v >= minFriendMomentsSyncIntervalHour && v <= maxFriendMomentsSyncIntervalHour {
			cfg.SyncIntervalHours = v
		}
	}
	switch val := raw.(type) {
	case dto.FriendFeedSettingsDto:
		cfg = normalizeFriendMomentsSettings(val)
	case map[string]any:
		applyMap(val)
	case model.JSONMap:
		applyMap(map[string]any(val))
	}
	return cfg
}

func normalizeFriendMomentsSettings(in dto.FriendFeedSettingsDto) dto.FriendFeedSettingsDto {
	out := in
	if out.RetentionDays < minFriendMomentsRetentionDays || out.RetentionDays > maxFriendMomentsRetentionDays {
		out.RetentionDays = DefaultFriendMomentsRetentionDays
	}
	if out.MaxArticleAgeDays < minFriendMomentsMaxArticleAgeDay || out.MaxArticleAgeDays > maxFriendMomentsMaxArticleAgeDay {
		out.MaxArticleAgeDays = DefaultFriendMomentsMaxArticleAgeDay
	}
	if out.MaxPerLink < minFriendMomentsMaxPerLink || out.MaxPerLink > maxFriendMomentsMaxPerLink {
		out.MaxPerLink = DefaultFriendMomentsMaxPerLink
	}
	if out.SyncIntervalHours < minFriendMomentsSyncIntervalHour || out.SyncIntervalHours > maxFriendMomentsSyncIntervalHour {
		out.SyncIntervalHours = DefaultFriendMomentsSyncIntervalHour
	}
	return out
}

// UpdateFriendMomentsSettings 更新后台朋友圈配置并刷新缓存标签
func (s *FriendService) UpdateFriendMomentsSettings(ctx context.Context, req *dto.FriendFeedSettingsUpdateReq) (*dto.FriendFeedSettingsDto, *errs.ServiceError) {
	if _, svcerr := requireAdminUser(ctx); svcerr != nil {
		return nil, svcerr
	}
	if req == nil {
		return nil, errs.NewBadRequest("invalid_friend_moments_settings")
	}
	if req.RetentionDays < minFriendMomentsRetentionDays || req.RetentionDays > maxFriendMomentsRetentionDays ||
		req.MaxArticleAgeDays < minFriendMomentsMaxArticleAgeDay || req.MaxArticleAgeDays > maxFriendMomentsMaxArticleAgeDay ||
		req.MaxPerLink < minFriendMomentsMaxPerLink || req.MaxPerLink > maxFriendMomentsMaxPerLink ||
		req.SyncIntervalHours < minFriendMomentsSyncIntervalHour || req.SyncIntervalHours > maxFriendMomentsSyncIntervalHour {
		return nil, errs.NewBadRequest("invalid_friend_moments_settings")
	}
	next := dto.FriendFeedSettingsDto{
		Enabled:           req.Enabled,
		RetentionDays:     req.RetentionDays,
		MaxArticleAgeDays: req.MaxArticleAgeDays,
		MaxPerLink:        req.MaxPerLink,
		SyncIntervalHours: req.SyncIntervalHours,
	}
	if err := repo.KV.SetKV(friendMomentsSettingsKVKey, map[string]any{
		"enabled":              next.Enabled,
		"retention_days":       next.RetentionDays,
		"max_article_age_days": next.MaxArticleAgeDays,
		"max_per_link":         next.MaxPerLink,
		"sync_interval_hours":  next.SyncIntervalHours,
	}); err != nil {
		return nil, errs.Internal("failed_to_save_friend_moments_settings", err)
	}
	// 立即清理超出新窗口的过期条目
	now := time.Now().UTC()
	_, _ = repo.FriendFeed.PurgeExpired(ctx, now, now.AddDate(0, 0, -next.MaxArticleAgeDays))
	invalidateFriendMomentsCaches()
	return &next, nil
}

func invalidateFriendMomentsCaches() {
	repo.TouchCacheTags(repo.CacheTagFriends)
	repo.SitemapGuestCache.Clear()
}

// ---------- RSS / Atom / JSON Feed 完整条目解析 ----------

type parsedFeedEntry struct {
	PublishedAt time.Time
	GUID        string
	Title       string
	Link        string
	Summary     string
	Author      string
	Cover       string
}

func clipFeedRunes(s string, maxRunes int) string {
	if maxRunes <= 0 || utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	runes := []rune(s)
	return strings.TrimSpace(string(runes[:maxRunes])) + "…"
}

// cleanFeedPlainText 使用 HTML tokenizer 提取纯文本：先最多两轮反转义（防双重转义 HTML 还原落库），再跳过 script/style/noscript/iframe/svg 子树
func cleanFeedPlainText(raw string, maxRunes int) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	for range 2 {
		unescaped := html.UnescapeString(s)
		if unescaped == s {
			break
		}
		s = unescaped
	}
	z := xhtml.NewTokenizer(strings.NewReader(s))
	var b strings.Builder
	skipDepth := 0
	isSkipTag := func(tag string) bool {
		switch tag {
		case "script", "style", "noscript", "iframe", "svg":
			return true
		default:
			return false
		}
	}
	for {
		tt := z.Next()
		switch tt {
		case xhtml.ErrorToken:
			out := strings.Join(strings.Fields(b.String()), " ")
			return clipFeedRunes(out, maxRunes)
		case xhtml.StartTagToken:
			tn, _ := z.TagName()
			if isSkipTag(strings.ToLower(string(tn))) {
				skipDepth++
			}
		case xhtml.EndTagToken:
			tn, _ := z.TagName()
			if isSkipTag(strings.ToLower(string(tn))) && skipDepth > 0 {
				skipDepth--
			} else if skipDepth == 0 {
				b.WriteByte(' ')
			}
		case xhtml.TextToken:
			if skipDepth == 0 {
				b.Write(z.Text())
				b.WriteByte(' ')
			}
		}
	}
}

func resolveSafeFeedEntryURL(raw string, base *url.URL) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > 1024 {
		return ""
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return ""
	}
	if !u.IsAbs() {
		if base == nil {
			return ""
		}
		u = base.ResolveReference(u)
	}
	scheme := strings.ToLower(u.Scheme)
	if (scheme != "http" && scheme != "https") || u.Host == "" {
		return ""
	}
	u.Fragment = ""
	res := u.String()
	if len(res) > 1024 {
		return ""
	}
	return res
}

func buildFeedItemGuidHash(guid, link string) string {
	key := strings.TrimSpace(guid)
	if key == "" {
		key = strings.TrimSpace(link)
	}
	sum := sha256.Sum256([]byte(key))
	return hex.EncodeToString(sum[:16])
}

// parseFeedEntries 从 RSS 2.0 / RSS 1.0(RDF) / Atom / JSON Feed 字节流中提取规范化文章条目
func parseFeedEntries(body []byte, baseURL string, now time.Time, maxItems int) []parsedFeedEntry {
	trimmed := bytes.TrimSpace(bytes.TrimPrefix(body, []byte("\xef\xbb\xbf")))
	if len(trimmed) == 0 || !isValidFeedDocument(trimmed) {
		return nil
	}
	var base *url.URL
	if parsed, err := url.Parse(strings.TrimSpace(baseURL)); err == nil && parsed != nil && parsed.IsAbs() {
		base = parsed
	}
	if maxItems <= 0 {
		maxItems = DefaultFriendMomentsMaxPerLink
	}
	if trimmed[0] == '{' {
		return parseJSONFeedEntries(trimmed, base, now, maxItems)
	}
	return parseXMLFeedEntries(trimmed, base, now, maxItems)
}

func parseJSONFeedEntries(trimmed []byte, base *url.URL, now time.Time, maxScan int) []parsedFeedEntry {
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	tok, err := dec.Token()
	if err != nil || tok != json.Delim('{') {
		return nil
	}
	scanLimit := max(friendMaxFeedItemsToScan, maxScan)
	out := make([]parsedFeedEntry, 0, min(32, scanLimit))
	for dec.More() {
		kTok, kErr := dec.Token()
		if kErr != nil {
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
		arrTok, aErr := dec.Token()
		if aErr != nil || arrTok != json.Delim('[') {
			break
		}
		scanned := 0
		for dec.More() && scanned < scanLimit {
			var it struct {
				ID            string `json:"id"`
				URL           string `json:"url"`
				ExternalURL   string `json:"external_url"`
				Title         string `json:"title"`
				Summary       string `json:"summary"`
				ContentText   string `json:"content_text"`
				ContentHTML   string `json:"content_html"`
				Image         string `json:"image"`
				BannerImage   string `json:"banner_image"`
				DatePublished string `json:"date_published"`
				DateModified  string `json:"date_modified"`
				Author        *struct {
					Name string `json:"name"`
				} `json:"author"`
				Authors []struct {
					Name string `json:"name"`
				} `json:"authors"`
			}
			if err := dec.Decode(&it); err != nil {
				break
			}
			scanned++
			link := resolveSafeFeedEntryURL(it.URL, base)
			if link == "" {
				link = resolveSafeFeedEntryURL(it.ExternalURL, base)
			}
			title := cleanFeedPlainText(it.Title, friendFeedTitleMaxLen)
			if link == "" || title == "" {
				continue
			}
			ts, ok := parseFlexibleFeedTime(it.DatePublished, now)
			if !ok {
				ts, ok = parseFlexibleFeedTime(it.DateModified, now)
			}
			if !ok {
				continue
			}
			summaryRaw := it.Summary
			if strings.TrimSpace(summaryRaw) == "" {
				summaryRaw = it.ContentText
			}
			if strings.TrimSpace(summaryRaw) == "" {
				summaryRaw = it.ContentHTML
			}
			author := ""
			if len(it.Authors) > 0 {
				author = cleanFeedPlainText(it.Authors[0].Name, friendFeedAuthorMaxLen)
			} else if it.Author != nil {
				author = cleanFeedPlainText(it.Author.Name, friendFeedAuthorMaxLen)
			}
			cover := resolveSafeFeedEntryURL(it.Image, base)
			if cover == "" {
				cover = resolveSafeFeedEntryURL(it.BannerImage, base)
			}
			out = append(out, parsedFeedEntry{
				GUID:        strings.TrimSpace(it.ID),
				Title:       title,
				Link:        link,
				Summary:     cleanFeedPlainText(summaryRaw, friendFeedSummaryMaxLen),
				Author:      author,
				Cover:       cover,
				PublishedAt: ts,
			})
		}
		break
	}
	return out
}

func parseXMLFeedEntries(trimmed []byte, base *url.URL, now time.Time, maxItems int) []parsedFeedEntry {
	dec := xml.NewDecoder(bytes.NewReader(trimmed))
	dec.Strict = false
	dec.CharsetReader = func(label string, input io.Reader) (io.Reader, error) {
		r, err := charset.NewReaderLabel(label, input)
		if err != nil {
			return input, nil
		}
		return r, nil
	}

	out := make([]parsedFeedEntry, 0, min(32, maxItems))
	inItem := false
	itemDepth := 0
	inAuthor := false
	currentField := ""
	fieldDepth := 0
	var fieldBuf strings.Builder

	var (
		guid          string
		title         string
		link          string
		summary       string
		contentBody   string
		author        string
		cover         string
		itemPublished time.Time
		hasPublished  bool
		itemUpdated   time.Time
		hasUpdated    bool
	)

	resetItem := func() {
		guid = ""
		title = ""
		link = ""
		summary = ""
		contentBody = ""
		author = ""
		cover = ""
		itemPublished = time.Time{}
		hasPublished = false
		itemUpdated = time.Time{}
		hasUpdated = false
		inAuthor = false
		currentField = ""
		fieldBuf.Reset()
	}

	flushItem := func() {
		defer resetItem()
		chosen := itemPublished
		ok := hasPublished
		if !ok {
			chosen = itemUpdated
			ok = hasUpdated
		}
		resolvedLink := resolveSafeFeedEntryURL(link, base)
		cleanTitle := cleanFeedPlainText(title, friendFeedTitleMaxLen)
		if !ok || resolvedLink == "" || cleanTitle == "" {
			return
		}
		sumRaw := summary
		if strings.TrimSpace(sumRaw) == "" {
			sumRaw = contentBody
		}
		out = append(out, parsedFeedEntry{
			GUID:        strings.TrimSpace(guid),
			Title:       cleanTitle,
			Link:        resolvedLink,
			Summary:     cleanFeedPlainText(sumRaw, friendFeedSummaryMaxLen),
			Author:      cleanFeedPlainText(author, friendFeedAuthorMaxLen),
			Cover:       resolveSafeFeedEntryURL(cover, base),
			PublishedAt: chosen,
		})
	}

	attrVal := func(attrs []xml.Attr, name string) string {
		for _, a := range attrs {
			if strings.EqualFold(a.Name.Local, name) {
				return strings.TrimSpace(a.Value)
			}
		}
		return ""
	}

	scanLimit := max(friendMaxFeedItemsToScan, maxItems)
	scanned := 0
	for scanned < scanLimit {
		tok, err := dec.Token()
		if err != nil {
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
					resetItem()
				}
				continue
			}
			itemDepth++
			if itemDepth == 2 {
				switch local {
				case "title":
					currentField = "title"
					fieldDepth = itemDepth
					fieldBuf.Reset()
				case "guid", "id":
					currentField = "guid"
					fieldDepth = itemDepth
					fieldBuf.Reset()
				case "link":
					// Atom <link rel="alternate" href="..."/> 优先取 href
					if href := attrVal(t.Attr, "href"); href != "" {
						rel := strings.ToLower(attrVal(t.Attr, "rel"))
						if link == "" || rel == "" || rel == "alternate" {
							link = href
						}
					} else {
						currentField = "link"
						fieldDepth = itemDepth
						fieldBuf.Reset()
					}
				case "description", "summary":
					currentField = "summary"
					fieldDepth = itemDepth
					fieldBuf.Reset()
				case "encoded", "content":
					// MRSS <media:content> 的 local 也是 "content"，优先按命名空间提取封面图而非误收为正文
					if strings.EqualFold(t.Name.Space, "http://search.yahoo.com/mrss/") {
						if cover == "" {
							med := strings.ToLower(attrVal(t.Attr, "medium"))
							typ := strings.ToLower(attrVal(t.Attr, "type"))
							if med == "image" || strings.HasPrefix(typ, "image/") {
								cover = attrVal(t.Attr, "url")
							}
						}
					} else {
						currentField = "content"
						fieldDepth = itemDepth
						fieldBuf.Reset()
					}
				case "author":
					inAuthor = true
					currentField = "author"
					fieldDepth = itemDepth
					fieldBuf.Reset()
				case "creator":
					currentField = "author"
					fieldDepth = itemDepth
					fieldBuf.Reset()
				case "pubdate", "published", "date", "issued", "created":
					currentField = "published"
					fieldDepth = itemDepth
					fieldBuf.Reset()
				case "updated", "modified":
					currentField = "updated"
					fieldDepth = itemDepth
					fieldBuf.Reset()
				case "enclosure":
					if cover == "" && strings.HasPrefix(strings.ToLower(attrVal(t.Attr, "type")), "image/") {
						cover = attrVal(t.Attr, "url")
					}
				case "thumbnail":
					if cover == "" {
						cover = attrVal(t.Attr, "url")
					}
				}
			} else if itemDepth == 3 && inAuthor && local == "name" {
				currentField = "author_name"
				fieldDepth = itemDepth
				fieldBuf.Reset()
			}
		case xml.CharData:
			if inItem && currentField != "" && itemDepth == fieldDepth {
				limit := 1024
				if currentField == "summary" || currentField == "content" {
					limit = 8192
				} else if currentField == "published" || currentField == "updated" {
					limit = 128
				}
				if fieldBuf.Len() < limit {
					chunk := []byte(t)
					if rem := limit - fieldBuf.Len(); len(chunk) > rem {
						chunk = chunk[:rem]
					}
					fieldBuf.Write(chunk)
				}
			}
		case xml.EndElement:
			if !inItem {
				continue
			}
			if currentField != "" && itemDepth == fieldDepth {
				val := strings.TrimSpace(fieldBuf.String())
				switch currentField {
				case "title":
					if title == "" {
						title = val
					}
				case "guid":
					if guid == "" {
						guid = val
					}
				case "link":
					if link == "" && val != "" {
						link = val
					}
				case "summary":
					if summary == "" && val != "" {
						summary = val
					}
				case "content":
					if contentBody == "" && val != "" {
						contentBody = val
					}
				case "author", "author_name":
					if author == "" && val != "" {
						author = val
					}
				case "published":
					if ts, ok := parseFlexibleFeedTime(val, now); ok && (!hasPublished || ts.After(itemPublished)) {
						itemPublished = ts
						hasPublished = true
					}
				case "updated":
					if ts, ok := parseFlexibleFeedTime(val, now); ok && (!hasUpdated || ts.After(itemUpdated)) {
						itemUpdated = ts
						hasUpdated = true
					}
				}
				currentField = ""
				fieldBuf.Reset()
			}
			if itemDepth == 2 && inAuthor {
				inAuthor = false
			}
			itemDepth--
			if itemDepth == 0 {
				flushItem()
				inItem = false
				scanned++
			}
		}
	}
	return out
}

// ---------- 安全条件抓取与同步 ----------

type feedFetchOutcome struct {
	ETag         string
	LastModified string
	FinalURL     string
	ErrText      string
	Body         []byte
	Status       int
	NotModified  bool
}

func fetchFriendFeedConditional(ctx context.Context, link *model.FriendLink, force bool) feedFetchOutcome {
	trimmed := strings.TrimSpace(link.RSSURL)
	if trimmed == "" {
		return feedFetchOutcome{ErrText: "empty_rss_url"}
	}
	normStr, parsed, err := NormalizeFriendOutboundURL(trimmed)
	if err != nil || parsed == nil {
		return feedFetchOutcome{ErrText: "invalid_rss_url"}
	}

	var ownerHosts []string
	if parsedSite, pErr := url.Parse(strings.TrimSpace(link.URL)); pErr == nil && parsedSite != nil && parsedSite.Hostname() != "" {
		ownerHosts = append(ownerHosts, parsedSite.Hostname())
	}
	primarySelfHosts, aliasSelfHosts, _ := resolveSelfBacklinkHosts()
	allowFeedHost := func(h string) bool {
		if isSelfOrAliasFriendHost(h, primarySelfHosts, aliasSelfHosts) {
			return false
		}
		for _, oh := range ownerHosts {
			if isValidUserFriendFeedHost(oh, h, primarySelfHosts, aliasSelfHosts) {
				return true
			}
		}
		if sharesRootWithSelfOrAlias(h, primarySelfHosts, aliasSelfHosts) {
			return false
		}
		for _, oh := range ownerHosts {
			if isAllowedFriendFeedHost(oh, h) {
				return true
			}
		}
		return false
	}

	if !allowFeedHost(parsed.Hostname()) {
		return feedFetchOutcome{ErrText: "disallowed_feed_host"}
	}

	const feedAccept = "application/rss+xml, application/atom+xml, application/feed+json, application/rdf+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5"
	reqCtx, cancel := context.WithTimeout(ctx, friendMomentsFetchTimeout)
	defer cancel()

	current := parsed
	currentNorm := normStr
	maxRedirects := GetFriendProbeSettings().EffectiveMaxRedirects()
	for hop := 0; hop <= maxRedirects; hop++ {
		req, rErr := http.NewRequestWithContext(reqCtx, http.MethodGet, current.String(), nil)
		if rErr != nil {
			return feedFetchOutcome{ErrText: "build_request_failed"}
		}
		req.Header.Set("User-Agent", linkPreviewUserAgent)
		req.Header.Set("Accept", feedAccept)
		req.Header.Set("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")
		req.Header.Set("Accept-Encoding", "gzip, deflate")
		if !force && hop == 0 {
			if etag := strings.TrimSpace(link.FeedETag); etag != "" {
				req.Header.Set("If-None-Match", etag)
			}
			if lm := strings.TrimSpace(link.FeedLastModified); lm != "" {
				req.Header.Set("If-Modified-Since", lm)
			}
		}

		resp, doErr := friendOutboundRoundTripper.RoundTrip(req)
		if doErr != nil {
			return feedFetchOutcome{ErrText: clipFeedRunes(doErr.Error(), 200)}
		}
		code := resp.StatusCode
		if code == http.StatusMovedPermanently || code == http.StatusFound || code == http.StatusSeeOther ||
			code == http.StatusTemporaryRedirect || code == http.StatusPermanentRedirect {
			loc := resp.Header.Get("Location")
			_ = resp.Body.Close()
			if hop >= maxRedirects || loc == "" {
				return feedFetchOutcome{Status: code, ErrText: "too_many_redirects"}
			}
			nextRaw, pErr := current.Parse(loc)
			if pErr != nil {
				return feedFetchOutcome{Status: code, ErrText: "invalid_redirect"}
			}
			nextNorm, nextParsed, nErr := NormalizeFriendOutboundURL(nextRaw.String())
			if nErr != nil || nextParsed == nil || len(nextNorm) > 512 {
				return feedFetchOutcome{Status: code, ErrText: "unsafe_redirect"}
			}
			if !allowFeedHost(nextParsed.Hostname()) {
				return feedFetchOutcome{Status: code, ErrText: "disallowed_redirect_host"}
			}
			current = nextParsed
			currentNorm = nextNorm
			continue
		}

		etag := strings.TrimSpace(resp.Header.Get("ETag"))
		lm := strings.TrimSpace(resp.Header.Get("Last-Modified"))
		if code == http.StatusNotModified {
			_ = resp.Body.Close()
			if etag == "" {
				etag = link.FeedETag
			}
			if lm == "" {
				lm = link.FeedLastModified
			}
			return feedFetchOutcome{
				Status:       code,
				NotModified:  true,
				ETag:         clipFeedRunes(etag, 240),
				LastModified: clipFeedRunes(lm, 120),
				FinalURL:     currentNorm,
			}
		}

		data, _ := readPreviewHead(resp.Body, resp.Header.Get("Content-Encoding"), friendMomentsFetchMaxBytes, false)
		_ = resp.Body.Close()
		if code < 200 || code >= 300 {
			return feedFetchOutcome{Status: code, ErrText: fmt.Sprintf("http_%d", code)}
		}
		return feedFetchOutcome{
			Status:       code,
			ETag:         clipFeedRunes(etag, 240),
			LastModified: clipFeedRunes(lm, 120),
			FinalURL:     currentNorm,
			Body:         data,
		}
	}
	return feedFetchOutcome{ErrText: "too_many_redirects"}
}

func shouldSkipLinkByBackoff(link *model.FriendLink, now time.Time, baseInterval time.Duration) bool {
	if link.FeedLastFetchedAt == nil || link.FeedLastFetchedAt.IsZero() {
		return false
	}
	elapsed := now.Sub(*link.FeedLastFetchedAt)
	switch {
	case link.FeedFailCount >= 6:
		return elapsed < 48*time.Hour
	case link.FeedFailCount >= 3:
		return elapsed < 12*time.Hour
	default:
		// 未达本轮同步周期时跳过（预留 5 分钟抖动余量）
		if baseInterval > 10*time.Minute && elapsed < baseInterval-5*time.Minute {
			return true
		}
		return false
	}
}

// syncSingleFriendLinkFeed 拉取单条友链 RSS 并写入 friend_feed_items（执行 180 天发布门槛、90 天缓存 TTL 与单友链数量裁剪）
func syncSingleFriendLinkFeed(ctx context.Context, link *model.FriendLink, settings dto.FriendFeedSettingsDto, force bool) (upserted int, notModified bool, failed bool) {
	now := time.Now().UTC()
	expectedRSS := link.RSSURL
	minPublishedAt := now.AddDate(0, 0, -settings.MaxArticleAgeDays)
	cacheExpireAt := now.AddDate(0, 0, settings.RetentionDays)

	out := fetchFriendFeedConditional(ctx, link, force)
	if out.NotModified {
		matched, _ := repo.FriendFeed.UpdateLinkFeedState(ctx, link.ID, expectedRSS, out.ETag, out.LastModified, now, "", 0)
		if matched {
			// 收到 304 说明源站正常但无新文：续期仍在最大发布年龄内的条目缓存，避免低频友链 90 天后被误删
			_, _ = repo.FriendFeed.RefreshLinkItemsExpiry(ctx, link.ID, now, minPublishedAt, cacheExpireAt, settings.MaxArticleAgeDays)
		}
		return 0, true, false
	}
	if out.ErrText != "" || len(out.Body) == 0 {
		errMsg := out.ErrText
		if errMsg == "" {
			errMsg = "empty_response"
		}
		_, _ = repo.FriendFeed.UpdateLinkFeedState(ctx, link.ID, expectedRSS, link.FeedETag, link.FeedLastModified, now, errMsg, link.FeedFailCount+1)
		return 0, false, true
	}

	baseURL := out.FinalURL
	if baseURL == "" {
		baseURL = link.URL
	}
	entries := parseFeedEntries(out.Body, baseURL, now, settings.MaxPerLink)
	if len(entries) == 0 && !isValidFeedDocument(bytes.TrimSpace(bytes.TrimPrefix(out.Body, []byte("\xef\xbb\xbf")))) {
		_, _ = repo.FriendFeed.UpdateLinkFeedState(ctx, link.ID, expectedRSS, link.FeedETag, link.FeedLastModified, now, "invalid_feed_document", link.FeedFailCount+1)
		return 0, false, true
	}

	// 落库前二次核验友链仍存在、仍允许朋友圈同步且 RSS 地址未被并发修改或清空，避免写入孤儿或已关闭源条目
	fresh, fErr := repo.Friend.GetLink(link.ID)
	if fErr != nil || fresh == nil || !fresh.FeedEnabled || fresh.RSSURL != expectedRSS {
		return 0, false, false
	}

	// 按发布时间倒序去重并过滤发布超过 MaxArticleAgeDays（180 天）的旧文章
	slices.SortFunc(entries, func(a, b parsedFeedEntry) int {
		if a.PublishedAt.After(b.PublishedAt) {
			return -1
		}
		if a.PublishedAt.Before(b.PublishedAt) {
			return 1
		}
		return strings.Compare(a.Link, b.Link)
	})

	seenHash := make(map[string]struct{}, len(entries))
	items := make([]model.FriendFeedItem, 0, len(entries))
	var latestPostAt *time.Time
	for _, entry := range entries {
		if latestPostAt == nil || entry.PublishedAt.After(*latestPostAt) {
			ts := entry.PublishedAt
			latestPostAt = &ts
		}
		// 发布超过 180 天（MaxArticleAgeDays）的文章直接不收录
		if entry.PublishedAt.Before(minPublishedAt) {
			continue
		}
		gh := buildFeedItemGuidHash(entry.GUID, entry.Link)
		if _, dup := seenHash[gh]; dup {
			continue
		}
		seenHash[gh] = struct{}{}
		// 缓存到期时间取「抓取后 90 天」与「发布后 180 天」两者更早值
		articleExpireAt := entry.PublishedAt.AddDate(0, 0, settings.MaxArticleAgeDays)
		expiresAt := cacheExpireAt
		if articleExpireAt.Before(expiresAt) {
			expiresAt = articleExpireAt
		}
		items = append(items, model.FriendFeedItem{
			FriendLinkID: link.ID,
			GuidHash:     gh,
			Title:        entry.Title,
			Link:         entry.Link,
			Summary:      entry.Summary,
			Author:       entry.Author,
			Cover:        entry.Cover,
			PublishedAt:  entry.PublishedAt,
			ExpiresAt:    expiresAt,
			FetchedAt:    now,
		})
		if len(items) >= settings.MaxPerLink {
			break
		}
	}

	if len(items) > 0 {
		items = ModerateFriendFeedItems(ctx, fresh, items)
		if err := repo.FriendFeed.UpsertItems(ctx, items); err != nil {
			logrus.Warnf("upsert friend feed items (link_id=%d): %v", link.ID, err)
			_, _ = repo.FriendFeed.UpdateLinkFeedState(ctx, link.ID, expectedRSS, link.FeedETag, link.FeedLastModified, now, "db_upsert_failed", link.FeedFailCount+1)
			return 0, false, true
		}
	}
	_, _ = repo.FriendFeed.TrimLinkItems(ctx, link.ID, settings.MaxPerLink)
	_, _ = repo.FriendFeed.UpdateLinkFeedState(ctx, link.ID, expectedRSS, out.ETag, out.LastModified, now, "", 0)

	// 顺带同步已审核友链的最新发文时间戳与分组活跃度 ZSet（未审核/驳回友链不污染公开 ZSet）
	if fresh.Status == model.FriendStatusApproved && latestPostAt != nil && (fresh.LastPostAt == nil || latestPostAt.After(*fresh.LastPostAt)) {
		_ = repo.DB(ctx).Model(&model.FriendLink{}).Where("id = ? AND rss_url = ?", link.ID, expectedRSS).UpdateColumn("last_post_at", *latestPostAt).Error
		upsertLinkGroupActivityZSet(fresh.GroupID, fresh.ID, *latestPostAt)
	}
	return len(items), false, false
}

// RunFriendFeedSyncRound 执行一轮全量友链 RSS 同步（带分布式租约互斥、租约失效取消、并发控制、过期硬删除与缓存失效）
func RunFriendFeedSyncRound(force bool) dto.FriendFeedSyncSummaryDto {
	summary := dto.FriendFeedSyncSummaryDto{}
	if repo.GetDB() == nil {
		return summary
	}
	settings := GetFriendMomentsSettings()
	if !settings.Enabled && !force {
		return summary
	}

	lease, err := sharedstate.AcquireLease(friendFeedSyncLeaseKey, friendFeedSyncLeaseTTL)
	if err != nil || lease == nil {
		return summary
	}
	defer lease.Release()

	runCtx, cancelRun := context.WithCancel(context.Background())
	defer cancelRun()
	go func() {
		select {
		case <-lease.Lost():
			cancelRun()
		case <-runCtx.Done():
		}
	}()

	links, err := repo.FriendFeed.ListSyncCandidateLinks(runCtx)
	if err != nil {
		logrus.Warnf("list friend feed sync candidates: %v", err)
		return summary
	}
	summary.TotalLinks = len(links)

	now := time.Now().UTC()
	baseInterval := time.Duration(settings.SyncIntervalHours) * time.Hour

	jobs := make(chan model.FriendLink, len(links))
	for _, l := range links {
		if !force && shouldSkipLinkByBackoff(&l, now, baseInterval) {
			continue
		}
		jobs <- l
	}
	close(jobs)

	var mu sync.Mutex
	var wg sync.WaitGroup
	workers := min(friendFeedWorkers, max(1, len(links)))
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for link := range jobs {
				if runCtx.Err() != nil || !lease.Held() {
					return
				}
				l := link
				upserted, notMod, failed := syncSingleFriendLinkFeed(runCtx, &l, settings, force)
				mu.Lock()
				switch {
				case failed:
					summary.FailedLinks++
				case notMod:
					summary.NotModified++
				default:
					summary.SyncedLinks++
					summary.UpsertedItems += upserted
				}
				mu.Unlock()
			}
		}()
	}
	wg.Wait()

	if runCtx.Err() != nil || !lease.Held() {
		return summary
	}
	purged, pErr := repo.FriendFeed.PurgeExpired(runCtx, now, now.AddDate(0, 0, -settings.MaxArticleAgeDays))
	if pErr == nil {
		summary.PurgedItems = int(purged)
	}
	_ = sharedstate.Current().Set(friendFeedLastRoundAtKey, strconv.FormatInt(now.Unix(), 10), 48*time.Hour)
	if summary.UpsertedItems > 0 || summary.PurgedItems > 0 {
		invalidateFriendMomentsCaches()
	}
	return summary
}

// ---------- 前台公开查询与后台管理接口服务 ----------

func encodeFeedCursor(publishedAt time.Time, id uint) string {
	raw := fmt.Sprintf("%d:%d", publishedAt.UTC().UnixMilli(), id)
	return base64.RawURLEncoding.EncodeToString([]byte(raw))
}

func decodeFeedCursor(cursor string) (*time.Time, uint, bool) {
	trimmed := strings.TrimSpace(cursor)
	if trimmed == "" {
		return nil, 0, false
	}
	b, err := base64.RawURLEncoding.DecodeString(trimmed)
	if err != nil {
		return nil, 0, false
	}
	parts := strings.Split(string(b), ":")
	if len(parts) != 2 {
		return nil, 0, false
	}
	ms, err1 := strconv.ParseInt(parts[0], 10, 64)
	id, err2 := strconv.ParseUint(parts[1], 10, 64)
	const (
		minCursorUnixMilli int64 = 0               // 1970-01-01T00:00:00Z
		maxCursorUnixMilli int64 = 253402300799999 // 9999-12-31T23:59:59.999Z，避免超出 Postgres timestamptz 范围触发 500
	)
	if err1 != nil || err2 != nil || id == 0 || ms < minCursorUnixMilli || ms > maxCursorUnixMilli {
		return nil, 0, false
	}
	ts := time.UnixMilli(ms).UTC()
	return &ts, uint(id), true
}

func toFriendFeedFriendDto(row repo.FriendFeedItemWithLink) dto.FriendFeedFriendDto {
	tmp := model.FriendLink{ID: row.FriendLinkID, Avatar: row.FriendAvatar}
	return dto.FriendFeedFriendDto{
		ID:             row.FriendLinkID,
		Name:           row.FriendName,
		URL:            row.FriendURL,
		AvatarURL:      tmp.AvatarCacheURL(),
		ColorKey:       model.NormalizeFriendColorKey(row.FriendColorKey),
		GroupID:        row.GroupID,
		GroupName:      row.GroupName,
		GroupPresetKey: model.NormalizeFriendGroupPreset(row.GroupPresetKey),
	}
}

// ListPublicFriendFeed 获取前台朋友圈游标分页 Feed 流
func (s *FriendService) ListPublicFriendFeed(ctx context.Context, cursor string, size int, groupID, linkID uint, keyword string) (*dto.FriendFeedPublicResp, *errs.ServiceError) {
	settings := GetFriendMomentsSettings()
	resp := &dto.FriendFeedPublicResp{
		Enabled:           settings.Enabled,
		RetentionDays:     settings.RetentionDays,
		MaxArticleAgeDays: settings.MaxArticleAgeDays,
		Groups:            []dto.FriendFeedGroupDto{},
		ActiveFriends:     []dto.FriendFeedActiveFriendDto{},
		Items:             []dto.FriendFeedItemDto{},
	}
	if !settings.Enabled {
		return resp, nil
	}
	if size <= 0 {
		size = 20
	}
	if size > 50 {
		size = 50
	}

	now := time.Now().UTC()
	minPublishedAt := now.AddDate(0, 0, -settings.MaxArticleAgeDays)
	var cursorPublished *time.Time
	var cursorID uint
	if strings.TrimSpace(cursor) != "" {
		ts, id, ok := decodeFeedCursor(cursor)
		if !ok {
			return nil, errs.NewBadRequest("invalid_cursor")
		}
		cursorPublished = ts
		cursorID = id
	}

	rows, err := repo.FriendFeed.ListPublicFeed(ctx, repo.FriendFeedPublicQuery{
		Now:             now,
		MinPublishedAt:  minPublishedAt,
		CursorPublished: cursorPublished,
		CursorID:        cursorID,
		GroupID:         groupID,
		LinkID:          linkID,
		Keyword:         clipRunes(strings.TrimSpace(keyword), friendFeedKeywordMaxLen),
		Limit:           size,
	})
	if err != nil {
		return nil, errs.Internal("failed_to_list_friend_feed", err)
	}

	if len(rows) > size {
		resp.HasMore = true
		rows = rows[:size]
	}
	items := make([]dto.FriendFeedItemDto, 0, len(rows))
	for _, row := range rows {
		items = append(items, dto.FriendFeedItemDto{
			ID:          row.ID,
			Title:       row.Title,
			Link:        row.Link,
			Summary:     row.Summary,
			Author:      row.Author,
			Cover:       row.Cover,
			PublishedAt: row.PublishedAt,
			Friend:      toFriendFeedFriendDto(row),
		})
	}
	resp.Items = items
	if resp.HasMore && len(items) > 0 {
		last := items[len(items)-1]
		resp.NextCursor = encodeFeedCursor(last.PublishedAt, last.ID)
	}

	// 首页无游标请求时附带聚合统计、可筛选分组与活跃友链榜
	if cursorPublished == nil {
		totalItems, activeFriends, updated7d, lastSyncedAt, sErr := repo.FriendFeed.GetPublicFeedStats(ctx, now, minPublishedAt)
		if sErr == nil {
			resp.Stats = dto.FriendFeedStatsDto{
				TotalItems:    totalItems,
				ActiveFriends: activeFriends,
				Updated7d:     updated7d,
				LastSyncedAt:  lastSyncedAt,
			}
		}
		if groupRows, gErr := repo.FriendFeed.ListPublicFeedGroups(ctx, now, minPublishedAt); gErr == nil {
			groups := make([]dto.FriendFeedGroupDto, 0, len(groupRows))
			for _, g := range groupRows {
				groups = append(groups, dto.FriendFeedGroupDto{
					ID:        g.ID,
					PresetKey: model.NormalizeFriendGroupPreset(g.PresetKey),
					Name:      g.Name,
					Slug:      g.Slug,
					ItemCount: g.ItemCount,
				})
			}
			resp.Groups = groups
		}
		if activeRows, aErr := repo.FriendFeed.ListActiveFriends(ctx, now, minPublishedAt, friendFeedActiveLimit); aErr == nil {
			active := make([]dto.FriendFeedActiveFriendDto, 0, len(activeRows))
			for _, a := range activeRows {
				tmp := model.FriendLink{ID: a.ID, Avatar: a.Avatar}
				active = append(active, dto.FriendFeedActiveFriendDto{
					ID:           a.ID,
					Name:         a.Name,
					URL:          a.URL,
					AvatarURL:    tmp.AvatarCacheURL(),
					ColorKey:     model.NormalizeFriendColorKey(a.ColorKey),
					ItemCount:    a.ItemCount,
					LatestPostAt: a.LatestPostAt,
				})
			}
			resp.ActiveFriends = active
		}
	}
	return resp, nil
}

// AdminListFriendFeedItems 后台分页查看朋友圈全部缓存条目
func (s *FriendService) AdminListFriendFeedItems(ctx context.Context, page, size int, linkID uint, hiddenFilter, keyword string) (*dto.FriendFeedAdminListResp, *errs.ServiceError) {
	if _, svcerr := requireAdminUser(ctx); svcerr != nil {
		return nil, svcerr
	}
	if page < 1 {
		page = 1
	}
	if size <= 0 || size > 100 {
		size = 20
	}
	rows, total, err := repo.FriendFeed.ListAdminFeedItems(ctx, page, size, linkID, hiddenFilter, clipRunes(strings.TrimSpace(keyword), friendFeedKeywordMaxLen))
	if err != nil {
		return nil, errs.Internal("failed_to_list_friend_feed", err)
	}
	items := make([]dto.FriendFeedAdminItemDto, 0, len(rows))
	for _, row := range rows {
		items = append(items, dto.FriendFeedAdminItemDto{
			ID:           row.ID,
			FriendLinkID: row.FriendLinkID,
			Title:        row.Title,
			Link:         row.Link,
			Summary:      row.Summary,
			Author:       row.Author,
			Cover:        row.Cover,
			PublishedAt:  row.PublishedAt,
			ExpiresAt:    row.ExpiresAt,
			FetchedAt:    row.FetchedAt,
			Hidden:       row.Hidden,
			Friend:       toFriendFeedFriendDto(row),
		})
	}
	return &dto.FriendFeedAdminListResp{
		Items: items,
		Total: total,
		Page:  page,
		Size:  size,
	}, nil
}

// AdminSetFriendFeedItemHidden 后台隐藏/恢复单条朋友圈条目
func (s *FriendService) AdminSetFriendFeedItemHidden(ctx context.Context, id uint, hidden bool) *errs.ServiceError {
	if _, svcerr := requireAdminUser(ctx); svcerr != nil {
		return svcerr
	}
	if id == 0 {
		return errs.NewBadRequest("invalid_friend_feed_item_id")
	}
	affected, err := repo.FriendFeed.SetItemHidden(ctx, id, hidden)
	if err != nil {
		return errs.Internal("failed_to_update_friend_feed_item", err)
	}
	if affected == 0 {
		return errs.NewNotFound("friend_feed_item_not_found")
	}
	invalidateFriendMomentsCaches()
	return nil
}

// AdminDeleteFriendFeedItem 后台硬删除单条朋友圈条目
func (s *FriendService) AdminDeleteFriendFeedItem(ctx context.Context, id uint) *errs.ServiceError {
	if _, svcerr := requireAdminUser(ctx); svcerr != nil {
		return svcerr
	}
	if id == 0 {
		return errs.NewBadRequest("invalid_friend_feed_item_id")
	}
	affected, err := repo.FriendFeed.DeleteItem(ctx, id)
	if err != nil {
		return errs.Internal("failed_to_delete_friend_feed_item", err)
	}
	if affected == 0 {
		return errs.NewNotFound("friend_feed_item_not_found")
	}
	invalidateFriendMomentsCaches()
	return nil
}

// AdminSyncSingleFriendFeed 手动触发单条友链 RSS 同步
func (s *FriendService) AdminSyncSingleFriendFeed(ctx context.Context, linkID uint) (*dto.FriendFeedSyncSummaryDto, *errs.ServiceError) {
	if _, svcerr := requireAdminUser(ctx); svcerr != nil {
		return nil, svcerr
	}
	link, err := repo.Friend.GetLink(linkID)
	if err != nil || link == nil {
		return nil, errs.NewNotFound("friend_link_not_found")
	}
	if strings.TrimSpace(link.RSSURL) == "" {
		return nil, errs.NewBadRequest("friend_rss_url_empty")
	}
	if !link.FeedEnabled {
		return nil, errs.NewBadRequest("friend_feed_disabled")
	}
	dedupKey := friendFeedSingleSyncKey + strconv.FormatUint(uint64(linkID), 10)
	if ok, _ := sharedstate.Current().SetNX(dedupKey, "1", friendFeedSingleSyncCooldown); !ok {
		return nil, errs.NewTooManyRequests("friend_feed_sync_too_frequent")
	}
	settings := GetFriendMomentsSettings()
	upserted, notMod, failed := syncSingleFriendLinkFeed(ctx, link, settings, true)
	summary := &dto.FriendFeedSyncSummaryDto{
		TotalLinks:    1,
		UpsertedItems: upserted,
	}
	switch {
	case failed:
		summary.FailedLinks = 1
	case notMod:
		summary.NotModified = 1
	default:
		summary.SyncedLinks = 1
	}
	if upserted > 0 {
		invalidateFriendMomentsCaches()
	}
	return summary, nil
}

// AdminSyncAllFriendFeeds 异步触发全量友链 RSS 同步（若本轮正在进行则直接返回）
func (s *FriendService) AdminSyncAllFriendFeeds(ctx context.Context) *errs.ServiceError {
	if _, svcerr := requireAdminUser(ctx); svcerr != nil {
		return svcerr
	}
	go func() {
		defer func() {
			if r := recover(); r != nil {
				logrus.Errorf("friend feed sync round panic: %v", r)
			}
		}()
		RunFriendFeedSyncRound(true)
	}()
	return nil
}
