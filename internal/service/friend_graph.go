package service

import (
	"encoding/json"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/repo"
	"github.com/snowykami/neo-blog/pkg/errs"
	"github.com/snowykami/neo-blog/pkg/sharedstate"
	"golang.org/x/net/html"
)

const graphSnapshotTTL = 21 * 24 * time.Hour

func graphKey(l *model.FriendLink) string {
	return fmt.Sprintf("friends:graph:v1:%d:%d:%s", l.ID, l.GroupID, model.FriendAvatarHash(l.URL+"|"+l.BacklinkURL))
}

// 每次从当前公开、审核通过的集合取交集，删除、转组、改地址后旧快照不会再返回。
func (s *FriendService) PublicGraph() ([]dto.FriendGraphSource, *errs.ServiceError) {
	groups, err := repo.Friend.ListGroups(true, "")
	if err != nil {
		return nil, errs.Internal("failed_to_get_target", err).WithResource("friend_group")
	}
	var ids []uint
	for _, g := range groups {
		if !g.SkipBacklinkCheck {
			ids = append(ids, g.ID)
		}
	}
	links, err := repo.Friend.ListApprovedByGroupIDs(ids, model.FriendSortModeManual)
	if err != nil {
		return nil, errs.Internal("failed_to_get_target", err).WithResource("friend_link")
	}
	out := []dto.FriendGraphSource{}
	var keys []string
	for i := range links {
		if links[i].BacklinkURL != "" {
			keys = append(keys, graphKey(&links[i]))
		}
	}
	if len(keys) == 0 {
		return out, nil
	}
	values, err := sharedstate.Current().GetMany(keys...)
	if err != nil {
		return nil, errs.Internal("failed_to_get_target", err).WithResource("friend_link")
	}
	for _, key := range keys {
		var entry dto.FriendGraphSource
		if raw := values[key]; raw != "" && json.Unmarshal([]byte(raw), &entry) == nil {
			out = append(out, entry)
		}
	}
	return out, nil
}

var graphExcluded = regexp.MustCompile(`(?i)comment|copyright|social|powered|composer|share-button|link-rss|flink-name`)
var graphSemantics = regexp.MustCompile(`(?i)friend|flink|link-card|links-card|link-grid|feed-card|link-navigation`)
var graphResource = regexp.MustCompile(`(?i)/(atom|rss|feed|share|intent|notes|blog/[^/]+/[^/]+)(/|\.|$)|\.(xml|json)$`)

func graphTarget(base *url.URL, href string) string {
	if href == "" || len(href) > 512 || strings.Contains(href, "\\") {
		return ""
	}
	u, err := base.Parse(strings.TrimSpace(href))
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil || u.Port() != "" {
		return ""
	}
	host := normalizeExactASCIIHost(u.Hostname())
	if !isValidPublicDomainASCII(host) || host == normalizeExactASCIIHost(base.Hostname()) {
		return ""
	}
	if isStaticAssetPath(u.Path) || isLikelyArticleDetailPath(u.Path) || graphResource.MatchString(u.Path) || strings.Contains(u.RawQuery, base.Hostname()) {
		return ""
	}
	u.Host = host
	u.RawQuery = ""
	u.ForceQuery = false
	u.Fragment = ""
	return strings.TrimRight(u.String(), "/")
}

// 只读当前卡片子树，不额外请求目标站点。保留短文本，忽略脚本与隐藏内容。
func graphCard(n *html.Node, target string, page *url.URL) dto.FriendSiteCardDto {
	card := dto.FriendSiteCardDto{URL: target}
	var alt, first, second string
	var walk func(*html.Node, bool, bool)
	walk = func(el *html.Node, name, desc bool) {
		if el.Type == html.TextNode {
			text := strings.Join(strings.Fields(el.Data), " ")
			if text == "" {
				return
			}
			switch {
			case desc:
				if card.Description == "" {
					card.Description = text
				}
			case name:
				if card.Name == "" {
					card.Name = text
				}
			case first == "":
				first = text
			case second == "":
				second = text
			}
			return
		}
		if el.Type != html.ElementNode {
			return
		}
		switch el.Data {
		case "script", "style", "template", "noscript", "svg":
			return
		}
		for _, a := range el.Attr {
			if a.Key == "hidden" || (a.Key == "aria-hidden" && a.Val == "true") {
				return
			}
		}
		class := strings.ToLower(attrValue(el, "class"))
		name = name || strings.Contains(class, "name") || strings.Contains(class, "title") || el.Data == "h3" || el.Data == "h4"
		desc = desc || strings.Contains(class, "desc") || strings.Contains(class, "intro") || el.Data == "small"
		if el.Data == "img" && card.Avatar == "" {
			alt = attrValue(el, "alt")
			for _, key := range []string{"data-src", "data-original", "src"} {
				src := attrValue(el, key)
				if src == "" || len(src) > 512 || strings.Contains(src, `\`) {
					continue
				}
				u, err := page.Parse(src)
				if err != nil || u.Scheme != "https" || u.User != nil || u.Port() != "" || !isValidPublicDomainASCII(u.Hostname()) {
					continue
				}
				u.Fragment = ""
				u.RawQuery = ""
				u.ForceQuery = false
				card.Avatar = u.String()
				break
			}
		}
		for child := el.FirstChild; child != nil; child = child.NextSibling {
			walk(child, name, desc)
		}
	}
	walk(n, false, false)
	if card.Name == "" {
		card.Name = first
		first = second
	}
	if card.Name == "" {
		card.Name = alt
	}
	if card.Name == "" {
		card.Name = attrValue(n, "title")
	}
	if card.Description == "" && first != card.Name {
		card.Description = first
	}
	if card.Description == card.Name {
		card.Description = ""
	}
	limit := func(s string, maxLen int) string {
		r := []rune(strings.Join(strings.Fields(s), " "))
		return string(r[:min(len(r), maxLen)])
	}
	card.Name = limit(card.Name, 64)
	card.Description = limit(card.Description, 160)
	return card
}

// 卡片自带主链接时忽略内部头像、RSS 等附属链接。
func extractGraphLinks(raw, site, pageURL string) []dto.FriendSiteCardDto {
	page, err := url.Parse(pageURL)
	if err != nil {
		return nil
	}
	base, err := url.Parse(site)
	if err != nil || raw == "" {
		return nil
	}
	doc, err := html.Parse(strings.NewReader(raw))
	if err != nil {
		return nil
	}
	const maxCandidates = 1600
	type candidate struct {
		node          *html.Node
		target, shape string
		strong, card  bool
	}
	var candidates []candidate
	groups := map[string]map[string]bool{}
	// 后序遍历记录含头像或标题的容器，避免对每个外链重复扫描同一子树。
	visual := make(map[*html.Node]bool)
	var mark func(*html.Node)
	mark = func(n *html.Node) {
		if n.Type == html.ElementNode {
			switch n.Data {
			case "img", "h2", "h3", "h4":
				visual[n] = true
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			mark(c)
			if visual[c] {
				visual[n] = true
			}
		}
	}
	mark(doc)
	var visit func(*html.Node, bool, string, string, bool)
	visit = func(n *html.Node, content bool, parent, grand string, grid bool) {
		if n.Type != html.ElementNode || len(candidates) >= maxCandidates {
			return
		}
		switch n.Data {
		case "script", "style", "nav", "header", "footer", "aside", "form", "pre", "code", "noscript", "template":
			return
		}
		content = content || n.Data == "main" || n.Data == "article"
		var class, href, dataHref, dataURL string
		for _, a := range n.Attr {
			switch a.Key {
			case "class":
				class = a.Val
			case "href":
				if n.Data == "a" {
					href = a.Val
				}
			case "data-href":
				dataHref = a.Val
			case "data-url":
				dataURL = a.Val
			case "id":
				if graphExcluded.MatchString(a.Val) {
					return
				}
			}
		}
		if graphExcluded.MatchString(class) {
			return
		}
		first, _, _ := strings.Cut(strings.TrimSpace(class), " ")
		// 祖先签名会被每张卡片复用，限制长度避免超长标签和类名被反复复制。
		sig := n.Data[:min(len(n.Data), 32)] + "." + first[:min(len(first), 96)]
		if dataHref != "" {
			href = dataHref
		} else if href == "" {
			href = dataURL
		}
		if target := graphTarget(base, href); target != "" {
			shape := sig + " " + parent + " " + grand
			context := class + " " + parent + " " + grand
			card := (content && (visual[n.Parent] || dataURL != "")) || grid || strings.Contains(context, "card") || strings.Contains(context, "grid") || strings.HasPrefix(parent, "li.")
			strong := graphSemantics.MatchString(context) || (content && grid && strings.Contains(class, "card"))
			if groups[shape] == nil {
				groups[shape] = map[string]bool{}
			}
			groups[shape][target] = true
			candidates = append(candidates, candidate{n, target, shape, strong, card})
			return
		}
		childGrid := strings.Contains(class, "grid")
		for child := n.FirstChild; child != nil && len(candidates) < maxCandidates; child = child.NextSibling {
			visit(child, content, sig, parent, childGrid)
		}
	}
	for n := doc.FirstChild; n != nil; n = n.NextSibling {
		visit(n, false, "", "", false)
	}
	seen := map[string]bool{}
	var result []dto.FriendSiteCardDto
	for _, v := range candidates {
		if !v.strong && (!v.card || len(groups[v.shape]) < 3) {
			continue
		}
		if seen[v.target] {
			continue
		}
		seen[v.target] = true
		result = append(result, graphCard(v.node, v.target, page))
		if len(result) >= 400 {
			break
		}
	}
	return result
}
