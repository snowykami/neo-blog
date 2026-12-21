package service

import (
	"encoding/base64"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"math"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"

	"github.com/snowykami/neo-blog/internal/dto"
)

// 全站歌词版本的歌词行（见 docs/music-player-spec.md 7.2o）：选择全站版本（按质量排序）与生成歌词标注都从这里取一个来源的歌词，
// 送去标注的行必须与前端显示这一来源时的行一致（前端按归一化后的行文本匹配标注，空白、标点与大小写不影响）。
// - 平台歌词（LRC / YRC / QRC，酷狗的 KRC 已由后端转换为 QRC）用 lyricTimedLines
// - TTML 只取主唱行：跳过背景人声（x-bg）与翻译、音译（x-translation / x-roman），规则与前端 parse-ttml.ts 一致
// 等级与「自带的翻译、音译项数」与前端 resolve.ts 的 lyricTier / lyricExtras 一致，两边选出的版本相同

var (
	// QQ 音乐、酷狗音乐纯音乐的占位歌词（与前端 from-platform.ts 一致）
	lyricInstrumentalRe = regexp.MustCompile(`纯音乐，请您?欣赏`)
	lyricCJKRe          = regexp.MustCompile(`[\p{Han}\p{Hiragana}\p{Katakana}\p{Hangul}]`)
	lyricLatinRe        = regexp.MustCompile(`\p{Latin}`)
	ttmlMsRe            = regexp.MustCompile(`^\d+(?:\.\d+)?ms$`)
	ttmlSecondsRe       = regexp.MustCompile(`^\d+(?:\.\d+)?s$`)
	ttmlClockRe         = regexp.MustCompile(`^\d+(?::\d+){0,2}(?:\.\d+)?$`)
)

// lyricTTMLAgent TTML <ttm:agent> 解析出的非群组独唱声部：id 与可选的原生名称（<ttm:name>）
type lyricTTMLAgent struct {
	ID   string
	Name string
}

// lyricVersionLines 一个来源按前端规则得到的歌词：具体来源（与前端 ResolvedLyrics.source 一致）、各行（开始时间、文字与长音）、
// 逐行翻译（送给模型的上下文，没有时为 nil）、多声部独唱列表与来源自带的翻译、音译项数（0～2，排序用）
type lyricVersionLines struct {
	Source       string
	Timed        []lyricTimedLine
	Translations []string
	Agents       []lyricTTMLAgent
	Extras       int
	WordTimed    bool
}

// Texts 各行的文字（送去标注的歌词）
func (v *lyricVersionLines) Texts() []string {
	texts := make([]string, len(v.Timed))
	for i, line := range v.Timed {
		texts[i] = line.Text
	}
	return texts
}

// lyricVersionOf 快照中某一来源（ttml / ncm / qq / kugou）的歌词；没有可显示的歌词时返回 nil
func lyricVersionOf(kind string, snapshot *dto.MusicLyricCacheDto) *lyricVersionLines {
	if snapshot == nil {
		return nil
	}
	switch kind {
	case "ttml":
		return ttmlVersion(snapshot)
	case "ncm":
		return ncmVersion(snapshot.Ncm)
	case "qq":
		if qq := snapshot.QQ; qq != nil {
			return platformVersion(qq.Format, qq.Lyric, qq.Translation, qq.Romanization, "qq-qrc", "qq-lrc")
		}
	case "kugou":
		if kugou := snapshot.Kugou; kugou != nil {
			return platformVersion(kugou.Format, kugou.Lyric, kugou.Translation, kugou.Romanization, "kugou-krc", "kugou-lrc")
		}
	}
	return nil
}

// ncmVersion 网易云：有逐字歌词时用逐字（ncm-yrc），否则用逐行（ncm-lrc）；翻译取同一来源（与原来的标注规则一致，行与哈希不变）
func ncmVersion(lyric *dto.MusicLyricDto) *lyricVersionLines {
	if lyric == nil {
		return nil
	}
	version := &lyricVersionLines{}
	if lyric.Yrc != nil {
		version.Timed = lyricTimedLines(lyric.Yrc.Lyric, lyricAnnotationMaxLines)
		version.Source, version.WordTimed = "ncm-yrc", true
	}
	if len(version.Timed) == 0 && lyric.Lrc != nil {
		version.Timed = lyricTimedLines(lyric.Lrc.Lyric, lyricAnnotationMaxLines)
		version.Source, version.WordTimed = "ncm-lrc", false
	}
	if len(version.Timed) == 0 {
		return nil
	}
	version.Translations = alignLyricTranslations(version.Timed, lyricTranslationSource(lyric, version.WordTimed))
	// 排序时前端不分逐字与逐行，翻译取逐字翻译或逐行翻译中先有的一种
	if lyricHasExtra(version.Timed, firstLyricPart(lyric.Ytlrc, lyric.Tlyric), false) {
		version.Extras++
	}
	if lyricHasExtra(version.Timed, firstLyricPart(lyric.Yromalrc, lyric.Romalrc), false) {
		version.Extras++
	}
	return version
}

// platformVersion QQ 音乐 / 酷狗音乐：format 为 qrc 时为逐字；全是纯音乐占位时没有歌词；音译跳过含中日韩文字的行（多为说明文字）
func platformVersion(format, lyric, translation, romanization, wordSource, lineSource string) *lyricVersionLines {
	timed := lyricTimedLines(lyric, lyricAnnotationMaxLines)
	instrumental := true
	for _, line := range timed {
		instrumental = instrumental && lyricInstrumentalRe.MatchString(line.Text)
	}
	if len(timed) == 0 || instrumental {
		return nil
	}
	version := &lyricVersionLines{Source: lineSource, Timed: timed, Translations: alignLyricTranslations(timed, translation)}
	if format == "qrc" {
		version.Source, version.WordTimed = wordSource, true
	}
	if lyricHasExtra(timed, translation, false) {
		version.Extras++
	}
	if lyricHasExtra(timed, romanization, true) {
		version.Extras++
	}
	return version
}

// ttmlVersion TTML：按网易云歌曲收录的优先（自定义源为 ttml-custom），其次是按匹配到的 QQ 歌曲收录的（与前端一致，记为 ttml-amll）；
// 没有自带翻译时向网易云借（只作为模型的上下文，不算排序的翻译项）
func ttmlVersion(snapshot *dto.MusicLyricCacheDto) *lyricVersionLines {
	text, source := "", "ttml-amll"
	switch {
	case snapshot.TTML != nil && snapshot.TTML.TTML != "":
		text = snapshot.TTML.TTML
		if snapshot.TTML.Source == musicTTMLSourceCustom {
			source = "ttml-custom"
		}
	case snapshot.QQ != nil && snapshot.QQ.TTML != "":
		text = snapshot.QQ.TTML
	default:
		return nil
	}
	parsed := parseTTMLLyrics(text)
	if len(parsed.Lines) == 0 {
		return nil
	}
	version := &lyricVersionLines{Source: source, WordTimed: parsed.WordTimed, Timed: parsed.Lines, Agents: parsed.Agents}
	if parsed.HasTranslation {
		version.Extras++
	}
	if parsed.hasMainTranslation {
		version.Translations = parsed.Translations
	} else if snapshot.Ncm != nil {
		version.Translations = alignLyricTranslations(parsed.Lines, firstLyricPart(snapshot.Ncm.Ytlrc, snapshot.Ncm.Tlyric))
	}
	if parsed.HasRomanization {
		version.Extras++
	}
	return version
}

// firstLyricPart 第一种不为空的歌词文本
func firstLyricPart(parts ...*dto.MusicLyricPart) string {
	for _, part := range parts {
		if part != nil && strings.TrimSpace(part.Lyric) != "" {
			return part.Lyric
		}
	}
	return ""
}

// lyricHasExtra 翻译 / 音译（raw）是否至少有一行能按开始时间挂到歌词上（容差同 alignLyricTranslations，网易云的「//」与原文相同的不算）；
// noCJK 时跳过含中日韩文字的行
func lyricHasExtra(lines []lyricTimedLine, raw string, noCJK bool) bool {
	if strings.TrimSpace(raw) == "" {
		return false
	}
	for _, extra := range lyricTimedLines(raw, 0) {
		if extra.Start < 0 || extra.Text == "//" || (noCJK && lyricCJKRe.MatchString(extra.Text)) {
			continue
		}
		for _, line := range lines {
			if line.Start >= 0 && math.Abs(float64(extra.Start-line.Start)) <= lyricTranslationTolerance && extra.Text != line.Text {
				return true
			}
		}
	}
	return false
}

// ttmlLyrics TTML 的主唱行与逐行翻译（与 Lines 一一对应，没有翻译的行为空字符串），以及是否自带翻译、音译、逐字时间与多声部独唱列表
type ttmlLyrics struct {
	Lines              []lyricTimedLine
	Translations       []string
	Agents             []lyricTTMLAgent
	HasTranslation     bool
	hasMainTranslation bool
	HasRomanization    bool
	WordTimed          bool
}

// ttmlNode 解析 TTML 用的极简文档树：元素（本地名、属性与子节点）或文本节点（name 为空）
type ttmlNode struct {
	name     string
	attrs    []xml.Attr
	text     string
	children []*ttmlNode
}

// ttmlWord 一个音节：文字与开始、结束时间（毫秒）
type ttmlWord struct {
	text       string
	start, end int64
}

// parseTTMLLyrics 解析 TTML 的主唱行（规则见文件开头）：p 为一行，带时间的 span 为音节，span 之间的空白归到前一个音节；
// 没有音节时间的行整行为一个音节；支持祖先 body/div 上的 ttd:agents / ttm:agent 继承（ttd:agents 优先于 ttm:agent）；
// 行按开始时间排序（与前端预处理一致），行数与每行长度的上限同 lyricTimedLines
func parseTTMLLyrics(raw string) ttmlLyrics {
	var result ttmlLyrics
	root := parseTTMLTree(raw)
	if root == nil {
		return result
	}
	translations := ttmlKeyedTexts(root)
	romanized := ttmlKeyedRomanizations(root)
	resolver := newTTMLAgentResolver(root)

	type line struct {
		translation string
		timed       lyricTimedLine
	}
	var lines []line
	walkTTMLWithAgent(root, "", "", func(p *ttmlNode, inheritedAgent string) bool {
		if p.name != "p" {
			return true
		}
		begin, beginOK := parseTTMLTime(ttmlAttr(p, "begin"))
		end, endOK := parseTTMLTime(ttmlAttr(p, "end"))
		words, background, translation, bgHasTranslation, romanization := readTTMLLine(p)
		if len(words) == 0 {
			if text := collapseLyricSpace(ttmlUntimedText(p)); text != "" && beginOK && endOK {
				words = []ttmlWord{{text: text, start: begin, end: end}}
			}
		}
		if key := ttmlAttr(p, "key"); key != "" {
			if translation == "" {
				translation = translations[key]
			}
			romanization = romanization || romanized[key]
		}
		if !beginOK || !endOK || len(words) == 0 {
			return false
		}
		timed, wordTimed, ok := ttmlTimedLine(words, begin, end)
		if !ok {
			return false
		}
		timed.Singer, timed.Agent = resolver.resolve(inheritedAgent)
		timed.Background = ttmlBackground(background, begin)
		lines = append(lines, line{timed: timed, translation: translation})
		result.hasMainTranslation = result.hasMainTranslation || translation != ""
		result.HasTranslation = result.HasTranslation || translation != "" || bgHasTranslation
		result.HasRomanization = result.HasRomanization || romanization
		result.WordTimed = result.WordTimed || wordTimed
		return false
	})
	sort.SliceStable(lines, func(a, b int) bool { return lines[a].timed.Start < lines[b].timed.Start })
	if len(lines) > lyricAnnotationMaxLines {
		lines = lines[:lyricAnnotationMaxLines]
	}
	agents := resolver.finalize()
	result.Agents = agents
	defaultSolo := ""
	if len(agents) > 0 {
		defaultSolo = agents[0].ID
	}
	for _, item := range lines {
		switch {
		case item.timed.Agent == lyricSingerTogether:
			item.timed.Singer = lyricSingerTogether
			if len(agents) == 0 {
				item.timed.Agent = ""
			}
		case len(agents) == 0:
			item.timed.Singer = ""
			item.timed.Agent = ""
		default:
			if item.timed.Agent == "" {
				item.timed.Agent = defaultSolo
			}
			if item.timed.Agent == defaultSolo && !resolver.others[item.timed.Agent] {
				item.timed.Singer = ""
			} else {
				item.timed.Singer = lyricSingerSecond
			}
		}
		result.Lines = append(result.Lines, item.timed)
		result.Translations = append(result.Translations, item.translation)
	}
	return result
}

// ttmlTimedLine 一行的开始时间、文字与长音，以及这一行是否有逐字时间；全是空白时 ok 为 false
func ttmlTimedLine(words []ttmlWord, begin, end int64) (timed lyricTimedLine, wordTimed bool, ok bool) {
	var b strings.Builder
	start, finish := begin, end
	var held *lyricHeldNote
	heldIndex, lastIndex := -1, -1
	for i, word := range words {
		b.WriteString(word.text)
		// AMLL 导出的 00:00.000 占位音节不参与行时间与长音（前端按前后音节补上时间，补出的时长与相邻音节相同）
		if word.start == 0 && word.end == 0 && begin > 0 {
			continue
		}
		start, finish = min(start, word.start), max(finish, word.end)
		if strings.TrimSpace(word.text) == "" {
			continue
		}
		lastIndex = i
		if duration := word.end - word.start; duration >= lyricHeldNoteMs && (held == nil || duration > held.Duration) {
			held, heldIndex = &lyricHeldNote{Text: strings.TrimSpace(word.text), Duration: duration}, i
		}
	}
	text := collapseLyricSpace(b.String())
	if text == "" {
		return timed, false, false
	}
	if held != nil {
		held.Tail = heldIndex == lastIndex
	}
	if runes := []rune(text); len(runes) > lyricAnnotationMaxLineRunes {
		text = string(runes[:lyricAnnotationMaxLineRunes])
	}
	wordTimed = len(words) > 1
	for _, word := range words {
		wordTimed = wordTimed || (word.end > word.start && (word.start != start || word.end != finish))
	}
	return lyricTimedLine{Start: start, End: finish, Text: text, Held: held}, wordTimed, true
}

// 对唱中这一行的歌手（lyricTimedLine.Singer）
const (
	lyricSingerSecond   = "second"
	lyricSingerTogether = "together"
)

// ttmlAgentResolver TTML <ttm:agent> 与行演唱者解析器：
// - Singer 保持向后兼容（主唱 "" / 第二位及后续独唱 lyricSingerSecond / 合唱 lyricSingerTogether）
// - Agent 记录原始独唱声部 ID（或 lyricSingerTogether），仅当整首存在多声部（独唱 ≥ 2 或有合唱且有独唱）时由 finalize 返回 Agents 列表
type ttmlAgentResolver struct {
	groups      map[string]bool
	others      map[string]bool
	names       map[string]string
	soloSet     map[string]bool
	usedSolo    map[string]bool
	soloOrder   []string
	hasDeclared bool
	usedGroup   bool
}

func isConventionalTTMLGroupID(id string) bool {
	return strings.EqualFold(id, "v1000") || strings.EqualFold(id, "v2000")
}

func readTTMLAgentName(agentNode *ttmlNode) string {
	var full, fallback []string
	walkTTML(agentNode, func(child *ttmlNode) bool {
		if child.name != "name" {
			return true
		}
		if text := collapseLyricSpace(ttmlTextContent(child)); text != "" {
			if ttmlAttr(child, "type") == "full" {
				full = append(full, text)
			} else {
				fallback = append(fallback, text)
			}
		}
		return false
	})
	if len(full) > 0 {
		return strings.Join(full, " ")
	}
	return strings.Join(fallback, " ")
}

func newTTMLAgentResolver(root *ttmlNode) *ttmlAgentResolver {
	r := &ttmlAgentResolver{
		groups:   map[string]bool{},
		others:   map[string]bool{},
		names:    map[string]string{},
		soloSet:  map[string]bool{},
		usedSolo: map[string]bool{},
	}
	walkTTML(root, func(node *ttmlNode) bool {
		if node.name != "agent" {
			return true
		}
		id := strings.TrimSpace(ttmlAttr(node, "id"))
		if id == "" {
			return false
		}
		r.hasDeclared = true
		if name := readTTMLAgentName(node); name != "" {
			r.names[id] = name
		}
		agentType := strings.TrimSpace(ttmlAttr(node, "type"))
		if agentType == "group" {
			r.groups[id] = true
		} else {
			if agentType == "other" {
				r.others[id] = true
			}
			if !r.soloSet[id] {
				r.soloSet[id] = true
				r.soloOrder = append(r.soloOrder, id)
			}
		}
		return false
	})
	return r
}

func (r *ttmlAgentResolver) isGroupID(id string) bool {
	return r.groups[id] || (r.hasDeclared && isConventionalTTMLGroupID(id))
}

func (r *ttmlAgentResolver) resolve(attr string) (singer, agentID string) {
	ids := strings.Fields(attr)
	if len(ids) == 0 || !r.hasDeclared {
		return "", ""
	}
	if len(ids) > 1 || slices.ContainsFunc(ids, r.isGroupID) {
		r.usedGroup = true
		if len(ids) > 1 {
			for _, id := range ids {
				if r.isGroupID(id) {
					continue
				}
				if !r.soloSet[id] {
					r.soloSet[id] = true
					r.soloOrder = append(r.soloOrder, id)
				}
				r.usedSolo[id] = true
			}
		}
		return lyricSingerTogether, lyricSingerTogether
	}
	id := ids[0]
	if !r.soloSet[id] {
		r.soloSet[id] = true
		r.soloOrder = append(r.soloOrder, id)
	}
	r.usedSolo[id] = true
	if len(r.soloOrder) > 0 && id == r.soloOrder[0] {
		return "", id
	}
	return lyricSingerSecond, id
}

func (r *ttmlAgentResolver) finalize() []lyricTTMLAgent {
	if len(r.usedSolo) < 2 && !(r.usedGroup && len(r.usedSolo) >= 1) {
		return nil
	}
	agents := make([]lyricTTMLAgent, 0, len(r.soloOrder))
	for _, id := range r.soloOrder {
		if r.usedSolo[id] {
			agents = append(agents, lyricTTMLAgent{ID: id, Name: r.names[id]})
		}
	}
	if len(agents) == 0 {
		return nil
	}
	return agents
}

const ttmlExplicitEmptyAgent = "\x00"

// walkTTMLWithAgent 按文档顺序遍历元素，传递继承自 body / div / p 的 ttd:agents 与 ttm:agent 属性（ttd:agents 含空串优先于 ttm:agent）
func walkTTMLWithAgent(node *ttmlNode, inheritedAgents, inheritedAgent string, visit func(*ttmlNode, string) bool) {
	for _, child := range node.children {
		if child.name == "" {
			continue
		}
		nextAgents, nextAgent := inheritedAgents, inheritedAgent
		if child.name == "body" || child.name == "div" || child.name == "p" {
			if ttmlHasAttr(child, "agents") {
				own := strings.TrimSpace(ttmlAttr(child, "agents"))
				if own == "" {
					nextAgents = ttmlExplicitEmptyAgent
				} else {
					nextAgents = own
				}
			}
			if own := strings.TrimSpace(ttmlAttr(child, "agent")); own != "" {
				nextAgent = own
			}
		}
		effective := ""
		switch {
		case nextAgents == ttmlExplicitEmptyAgent:
			effective = ""
		case nextAgents != "":
			effective = nextAgents
		default:
			effective = nextAgent
		}
		if visit(child, effective) {
			walkTTMLWithAgent(child, nextAgents, nextAgent, visit)
		}
	}
}

// ttmlBackground 一行的背景人声：文字与起止时间取各音节（跳过 AMLL 的 00:00.000 占位音节，同 ttmlTimedLine）；没有文字时为 nil
func ttmlBackground(words []ttmlWord, lineBegin int64) *lyricBackground {
	var b strings.Builder
	start, end := int64(-1), int64(-1)
	for _, word := range words {
		b.WriteString(word.text)
		if word.start == 0 && word.end == 0 && lineBegin > 0 {
			continue
		}
		if start < 0 || word.start < start {
			start = word.start
		}
		end = max(end, word.end)
	}
	text := collapseLyricSpace(b.String())
	if text == "" || start < 0 {
		return nil
	}
	return &lyricBackground{Text: text, Start: start, End: end}
}

// readTTMLLine 一行的音节、背景人声（x-bg，不算进这一行的音节）的音节、翻译（x-translation）、背景人声是否自带翻译与是否有音译（x-roman）
func readTTMLLine(p *ttmlNode) (words, background []ttmlWord, translation string, bgHasTranslation, romanization bool) {
	appendText := func(text string) {
		if len(words) > 0 {
			words[len(words)-1].text += text
		}
	}
	for _, child := range p.children {
		if child.name == "" {
			// span 之间的文字：空白作为词间空格挂到前一个音节，其余文字也挂到前一个音节
			if text := child.text; text != "" && strings.TrimSpace(text) == "" {
				appendText(" ")
			} else {
				appendText(text)
			}
			continue
		}
		if child.name != "span" {
			continue
		}
		switch ttmlAttr(child, "role") {
		case "x-translation":
			if translation == "" {
				translation = collapseLyricSpace(ttmlTextContent(child))
			}
			continue
		case "x-roman":
			romanization = romanization || collapseLyricSpace(ttmlTextContent(child)) != ""
			continue
		case "x-bg":
			bgWords, _, bgTr, nestedBgTr, bgRom := readTTMLLine(child)
			if background == nil {
				background = bgWords
			}
			bgHasTranslation = bgHasTranslation || bgTr != "" || nestedBgTr
			romanization = romanization || bgRom
			continue
		}
		start, startOK := parseTTMLTime(ttmlAttr(child, "begin"))
		end, endOK := parseTTMLTime(ttmlAttr(child, "end"))
		if !startOK || !endOK {
			appendText(ttmlTextContent(child))
			continue
		}
		words = append(words, ttmlWord{text: ttmlTextContent(child), start: start, end: max(start, end)})
	}
	return words, background, translation, bgHasTranslation, romanization
}

// ttmlUntimedText 没有音节时间的行：直接的文字与没有 role 的子元素的文字
func ttmlUntimedText(p *ttmlNode) string {
	var b strings.Builder
	for _, child := range p.children {
		if child.name == "" {
			b.WriteString(child.text)
		} else if ttmlAttr(child, "role") == "" {
			b.WriteString(ttmlTextContent(child))
		}
	}
	return b.String()
}

// ttmlKeyedTexts head 中按 itunes:key 提供的翻译（Apple Music 格式），同一行取第一条
func ttmlKeyedTexts(root *ttmlNode) map[string]string {
	texts := map[string]string{}
	walkTTML(root, func(block *ttmlNode) bool {
		if block.name != "translations" {
			return true
		}
		walkTTML(block, func(text *ttmlNode) bool {
			if text.name != "text" {
				return true
			}
			key, content := ttmlAttr(text, "for"), collapseLyricSpace(ttmlTextContent(text))
			if _, seen := texts[key]; key != "" && content != "" && !seen {
				texts[key] = content
			}
			return false
		})
		return false
	})
	return texts
}

// ttmlKeyedRomanizations head 中按 itunes:key 提供的音译：只算拉丁字母、不含中日韩文字的（只有假名的读音不当音译）
func ttmlKeyedRomanizations(root *ttmlNode) map[string]bool {
	keys := map[string]bool{}
	walkTTML(root, func(block *ttmlNode) bool {
		if block.name != "transliteration" {
			return true
		}
		walkTTML(block, func(text *ttmlNode) bool {
			if text.name != "text" {
				return true
			}
			content := collapseLyricSpace(ttmlTextContent(text))
			if key := ttmlAttr(text, "for"); key != "" && lyricLatinRe.MatchString(content) && !lyricCJKRe.MatchString(content) {
				keys[key] = true
			}
			return false
		})
		return false
	})
	return keys
}

// parseTTMLTree 把 TTML 解析为文档树；不是格式正确的 XML 时返回 nil
func parseTTMLTree(raw string) *ttmlNode {
	decoder := xml.NewDecoder(strings.NewReader(raw))
	root := &ttmlNode{name: "#document"}
	stack := []*ttmlNode{root}
	for {
		token, err := decoder.Token()
		if errors.Is(err, io.EOF) {
			return root
		}
		if err != nil {
			return nil
		}
		parent := stack[len(stack)-1]
		switch t := token.(type) {
		case xml.StartElement:
			node := &ttmlNode{name: t.Name.Local, attrs: t.Attr}
			parent.children = append(parent.children, node)
			stack = append(stack, node)
		case xml.EndElement:
			if len(stack) > 1 {
				stack = stack[:len(stack)-1]
			}
		case xml.CharData:
			parent.children = append(parent.children, &ttmlNode{text: string(t)})
		}
	}
}

// walkTTML 按文档顺序访问 node 之下的元素；visit 返回 false 时不再进入该元素的子节点
func walkTTML(node *ttmlNode, visit func(*ttmlNode) bool) {
	for _, child := range node.children {
		if child.name != "" && visit(child) {
			walkTTML(child, visit)
		}
	}
}

// ttmlAttr 按本地名读取属性（ttm:role、itunes:key 等带前缀的属性在不同文件中前缀可能不同）
func ttmlAttr(node *ttmlNode, local string) string {
	for _, attr := range node.attrs {
		if attr.Name.Local == local {
			return attr.Value
		}
	}
	return ""
}

// ttmlHasAttr 判断元素是否声明了指定本地名属性（含空串值）
func ttmlHasAttr(node *ttmlNode, local string) bool {
	for _, attr := range node.attrs {
		if attr.Name.Local == local {
			return true
		}
	}
	return false
}

// ttmlTextContent 元素之下所有文字
func ttmlTextContent(node *ttmlNode) string {
	if node.name == "" {
		return node.text
	}
	var b strings.Builder
	for _, child := range node.children {
		b.WriteString(ttmlTextContent(child))
	}
	return b.String()
}

// parseTTMLTime TTML 时间：hh:mm:ss.fff / mm:ss.fff / ss.fff / 12.3s / 1234ms，返回毫秒
func parseTTMLTime(value string) (int64, bool) {
	text := strings.TrimSpace(value)
	switch {
	case ttmlMsRe.MatchString(text):
		ms, _ := strconv.ParseFloat(strings.TrimSuffix(text, "ms"), 64)
		return int64(math.Round(ms)), true
	case ttmlSecondsRe.MatchString(text):
		seconds, _ := strconv.ParseFloat(strings.TrimSuffix(text, "s"), 64)
		return int64(math.Round(seconds * 1000)), true
	case ttmlClockRe.MatchString(text):
		total := 0.0
		for _, part := range strings.Split(text, ":") {
			value, _ := strconv.ParseFloat(part, 64)
			total = total*60 + value
		}
		return int64(math.Round(total * 1000)), true
	}
	return 0, false
}

// collapseLyricSpace 合并连续空白并去掉首尾空白
func collapseLyricSpace(text string) string {
	return strings.TrimSpace(whitespaceRe.ReplaceAllString(text, " "))
}

// 以下是统一 TTML 富文本解析器（合并翻译 / 音译读音 / 多声部注释共用的 XML/head/x-bg/starry:extensions 提取逻辑）

type lyricSingerDeclaredAgent struct {
	ID       string
	Name     string
	Type     string // "person" | "other" | "group"
	Role     string // "person" | "group"
	Position string // "" | "left" | "right" | "center"
	ColorHex string
	Members  []string
	IsGroup  bool
}

type ttmlStarryExtLine struct {
	AgentAttr   string
	BgAgentAttr string
	HasAgent    bool
	HasBgAgent  bool
}

type ttmlStarryExtensions struct {
	LinesByKey map[string]ttmlStarryExtLine
	Agents     []lyricSingerDeclaredAgent
}

type ttmlKeyedLangPair struct {
	main string
	bg   string
}

type ttmlRichLineItem struct {
	BuiltInByLang map[string]string
	Text          string
	RawAgent      string
	OwnRoman      string
	Words         []string
	Start         int64
	Bg            bool
	WordTimed     bool
}

type ttmlRichDoc struct {
	Lines           []ttmlRichLineItem
	Agents          []lyricSingerDeclaredAgent
	Songwriters     []string
	CreditLines     []string
	HasSeparatedPos bool
	WordTimed       bool
}

type ttmlRichParsedNode struct {
	inlineTr   map[string]string
	bg         *ttmlRichParsedNode
	text       string
	roman      string
	words      []string
	start, end int64
	hasTiming  bool
	wordTimed  bool
	bgFirst    bool
}

func parseTTMLDeclaredPosition(value string) string {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "primary", "left":
		return "left"
	case "secondary", "right":
		return "right"
	case "duet", "center":
		return "center"
	default:
		return ""
	}
}

func hasNativeTTMLStarryExtensions(root *ttmlNode) bool {
	found := false
	walkTTML(root, func(node *ttmlNode) bool {
		if found {
			return false
		}
		if node.name == "tt" {
			for _, attr := range node.attrs {
				if (attr.Name.Space == "xmlns" || attr.Name.Local == "xmlns") && strings.HasPrefix(attr.Value, "urn:ttml:extensions:") {
					found = true
					return false
				}
			}
		}
		for _, attrName := range []string{"position", "agents", "color", "members", "rubyGroup"} {
			if ttmlHasAttr(node, attrName) {
				found = true
				return false
			}
		}
		return true
	})
	return found
}

func parseStarryExtColorRaw(raw json.RawMessage) string {
	if len(raw) == 0 || string(raw) == "null" {
		return ""
	}
	var s string
	if err := json.Unmarshal(raw, &s); err == nil {
		return strings.TrimSpace(s)
	}
	var obj struct {
		Hex   string  `json:"hex"`
		Red   float64 `json:"red"`
		Green float64 `json:"green"`
		Blue  float64 `json:"blue"`
	}
	if err := json.Unmarshal(raw, &obj); err == nil {
		if hexStr := strings.TrimSpace(obj.Hex); hexStr != "" {
			return hexStr
		}
		if strings.Contains(string(raw), `"red"`) {
			clamp := func(v float64) int {
				return min(255, max(0, int(math.Round(v))))
			}
			return fmt.Sprintf("#%02x%02x%02x", clamp(obj.Red), clamp(obj.Green), clamp(obj.Blue))
		}
	}
	return ""
}

func readTTMLStarryExtensions(root *ttmlNode) *ttmlStarryExtensions {
	if hasNativeTTMLStarryExtensions(root) {
		return nil
	}
	encodedV2, encodedV1 := "", ""
	walkTTML(root, func(node *ttmlNode) bool {
		if node.name != "meta" {
			return true
		}
		switch ttmlAttr(node, "key") {
		case "starry:extensions:v2":
			if encodedV2 == "" {
				encodedV2 = strings.TrimSpace(ttmlAttr(node, "value"))
			}
		case "starry:extensions:v1":
			if encodedV1 == "" {
				encodedV1 = strings.TrimSpace(ttmlAttr(node, "value"))
			}
		}
		return true
	})
	if ext := decodeTTMLStarryExtensions(encodedV2); ext != nil {
		return ext
	}
	return decodeTTMLStarryExtensions(encodedV1)
}

func decodeTTMLStarryExtensions(encoded string) *ttmlStarryExtensions {
	if encoded == "" {
		return nil
	}
	rawBytes, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		rawBytes, err = base64.RawStdEncoding.DecodeString(encoded)
		if err != nil {
			return nil
		}
	}
	var payload struct {
		Version int `json:"version"`
		Agents  []struct {
			ID    string `json:"id"`
			Kind  string `json:"kind"`
			Names []struct {
				Text string `json:"text"`
				Kind string `json:"kind"`
			} `json:"names"`
			Color     json.RawMessage `json:"color"`
			MemberIDs []string        `json:"memberIDs"`
		} `json:"agents"`
		Lines []struct {
			Key        string    `json:"key"`
			AgentIDs   *[]string `json:"agentIDs"`
			Background *struct {
				AgentIDs *[]string `json:"agentIDs"`
			} `json:"background"`
		} `json:"lines"`
	}
	if err := json.Unmarshal(rawBytes, &payload); err != nil || (payload.Version != 1 && payload.Version != 2) {
		return nil
	}
	ext := &ttmlStarryExtensions{
		Agents:     make([]lyricSingerDeclaredAgent, 0, len(payload.Agents)),
		LinesByKey: make(map[string]ttmlStarryExtLine, len(payload.Lines)),
	}
	for _, entry := range payload.Agents {
		id := strings.TrimSpace(entry.ID)
		if id == "" {
			continue
		}
		name := ""
		for _, n := range entry.Names {
			if strings.TrimSpace(n.Text) != "" {
				if n.Kind == "full" || name == "" {
					name = strings.TrimSpace(n.Text)
				}
				if n.Kind == "full" {
					break
				}
			}
		}
		kind := strings.TrimSpace(entry.Kind)
		if kind == "" {
			kind = "person"
		}
		isGroup := strings.EqualFold(kind, "group") || isConventionalTTMLGroupID(id)
		var members []string
		if isGroup {
			for _, m := range entry.MemberIDs {
				if trimmed := strings.TrimSpace(m); trimmed != "" {
					members = append(members, trimmed)
				}
			}
		}
		role := "person"
		if isGroup {
			role = "group"
		}
		ext.Agents = append(ext.Agents, lyricSingerDeclaredAgent{
			ID:       id,
			Name:     name,
			Type:     kind,
			Role:     role,
			ColorHex: parseStarryExtColorRaw(entry.Color),
			Members:  members,
			IsGroup:  isGroup,
		})
	}
	joinPtrIDs := func(ids *[]string) (string, bool) {
		if ids == nil {
			return "", false
		}
		cleaned := make([]string, 0, len(*ids))
		for _, s := range *ids {
			if trimmed := strings.TrimSpace(s); trimmed != "" {
				cleaned = append(cleaned, trimmed)
			}
		}
		return strings.Join(cleaned, " "), true
	}
	for _, line := range payload.Lines {
		key := strings.TrimSpace(line.Key)
		if key == "" {
			continue
		}
		if _, exists := ext.LinesByKey[key]; exists {
			continue
		}
		agentAttr, hasAgent := joinPtrIDs(line.AgentIDs)
		var bgAgentAttr string
		var hasBgAgent bool
		if line.Background != nil {
			bgAgentAttr, hasBgAgent = joinPtrIDs(line.Background.AgentIDs)
		}
		ext.LinesByKey[key] = ttmlStarryExtLine{
			AgentAttr:   agentAttr,
			HasAgent:    hasAgent,
			BgAgentAttr: bgAgentAttr,
			HasBgAgent:  hasBgAgent,
		}
	}
	return ext
}

func readTTMLBgAgentAttr(p *ttmlNode) (string, bool) {
	var found bool
	var out string
	var visit func(node *ttmlNode)
	visit = func(node *ttmlNode) {
		if found {
			return
		}
		for _, ch := range node.children {
			if ch.name == "" {
				continue
			}
			if ch.name == "span" && ttmlAttr(ch, "role") == "x-bg" {
				found = true
				if ttmlHasAttr(ch, "agents") {
					out = strings.TrimSpace(ttmlAttr(ch, "agents"))
				} else {
					out = strings.TrimSpace(ttmlAttr(ch, "agent"))
				}
				return
			}
			visit(ch)
			if found {
				return
			}
		}
	}
	visit(p)
	return out, found && (out != "" || ttmlHasAttrPrefixBg(p))
}

func ttmlHasAttrPrefixBg(p *ttmlNode) bool {
	has := false
	walkTTML(p, func(node *ttmlNode) bool {
		if has {
			return false
		}
		if node.name == "span" && ttmlAttr(node, "role") == "x-bg" {
			has = ttmlHasAttr(node, "agents")
			return false
		}
		return true
	})
	return has
}

func filterTTMLCarrierAgents(rawAgent string, carrierIDs map[string]bool) string {
	fields := strings.Fields(rawAgent)
	if len(fields) == 0 {
		return ""
	}
	kept := make([]string, 0, len(fields))
	seen := map[string]bool{}
	for _, id := range fields {
		if carrierIDs[id] || seen[id] {
			continue
		}
		seen[id] = true
		kept = append(kept, id)
	}
	return strings.Join(kept, " ")
}

func ttmlTextWithoutRuby(node *ttmlNode) string {
	if node.name == "" {
		return node.text
	}
	ruby := ttmlAttr(node, "ruby")
	if ruby == "text" || ruby == "textContainer" || ruby == "delimiter" {
		return ""
	}
	var b strings.Builder
	for _, ch := range node.children {
		b.WriteString(ttmlTextWithoutRuby(ch))
	}
	return b.String()
}

func readTTMLKeyedPairNode(textNode *ttmlNode) (ttmlKeyedLangPair, bool) {
	var mainB strings.Builder
	var bgText string
	for _, ch := range textNode.children {
		if ch.name == "" {
			mainB.WriteString(ch.text)
			continue
		}
		if ch.name == "span" && ttmlAttr(ch, "role") == "x-bg" {
			if bgText == "" {
				bgText = collapseLyricSpace(ttmlTextWithoutRuby(ch))
			}
			continue
		}
		mainB.WriteString(ttmlTextWithoutRuby(ch))
	}
	mainText := collapseLyricSpace(mainB.String())
	if mainText == "" && bgText == "" {
		return ttmlKeyedLangPair{}, false
	}
	return ttmlKeyedLangPair{main: mainText, bg: bgText}, true
}

// ttmlHeadTranslationsByLang 读取 head 中各语种的 itunes:key 翻译块；返回按归一化语言标签分组的 map
func ttmlHeadTranslationsByLang(root *ttmlNode) map[string]map[string]ttmlKeyedLangPair {
	out := map[string]map[string]ttmlKeyedLangPair{}
	readTextNode := func(tag string, textNode *ttmlNode) {
		key := ttmlAttr(textNode, "for")
		if key == "" {
			return
		}
		if _, ok := out[tag]; !ok {
			out[tag] = map[string]ttmlKeyedLangPair{}
		}
		if _, exists := out[tag][key]; exists {
			return
		}
		if pair, ok := readTTMLKeyedPairNode(textNode); ok {
			out[tag][key] = pair
		}
	}

	walkTTML(root, func(block *ttmlNode) bool {
		if block.name != "translations" {
			return true
		}
		defaultTag := normalizeLyricLangTag(ttmlAttr(block, "lang"))
		walkTTML(block, func(transNode *ttmlNode) bool {
			if transNode.name == "text" {
				tag := normalizeLyricLangTag(ttmlAttr(transNode, "lang"))
				if tag == "" {
					tag = defaultTag
				}
				readTextNode(tag, transNode)
				return false
			}
			if transNode.name != "translation" {
				return true
			}
			tag := normalizeLyricLangTag(ttmlAttr(transNode, "lang"))
			if tag == "" {
				tag = defaultTag
			}
			walkTTML(transNode, func(textNode *ttmlNode) bool {
				if textNode.name != "text" {
					return true
				}
				readTextNode(tag, textNode)
				return false
			})
			return false
		})
		return false
	})
	return out
}

func ttmlHeadRomanizations(root *ttmlNode) map[string]ttmlKeyedLangPair {
	out := map[string]ttmlKeyedLangPair{}
	walkTTML(root, func(block *ttmlNode) bool {
		if block.name != "transliteration" {
			return true
		}
		walkTTML(block, func(textNode *ttmlNode) bool {
			if textNode.name != "text" {
				return true
			}
			key := ttmlAttr(textNode, "for")
			if key == "" {
				return false
			}
			if _, exists := out[key]; exists {
				return false
			}
			if pair, ok := readTTMLKeyedPairNode(textNode); ok {
				out[key] = pair
			}
			return false
		})
		return false
	})
	return out
}

func readTTMLRichParsedNode(p *ttmlNode) ttmlRichParsedNode {
	var res ttmlRichParsedNode
	var buf strings.Builder
	res.start, res.end = int64(math.MaxInt64), -1
	pendingSpace := false
	bgSeen := false
	hasMainContent := false

	appendBufText := func(s string) {
		if s == "" {
			return
		}
		if strings.TrimSpace(s) == "" {
			if buf.Len() > 0 {
				buf.WriteByte(' ')
			}
			return
		}
		buf.WriteString(s)
		hasMainContent = true
	}

	flushWordSpace := func() {
		if !pendingSpace {
			return
		}
		pendingSpace = false
		if len(res.words) > 0 {
			res.words[len(res.words)-1] += " "
		}
	}
	appendWordText := func(text string) {
		if text == "" {
			return
		}
		flushWordSpace()
		if len(res.words) > 0 {
			res.words[len(res.words)-1] += text
		}
	}

	var collectChild func(node *ttmlNode, direct bool)
	collectChild = func(node *ttmlNode, direct bool) {
		if node.name == "" {
			appendBufText(node.text)
			if direct {
				if node.text != "" && strings.TrimSpace(node.text) == "" {
					pendingSpace = len(res.words) > 0
				} else {
					appendWordText(node.text)
				}
			}
			return
		}
		if node.name != "span" {
			for _, ch := range node.children {
				collectChild(ch, false)
			}
			return
		}
		ruby := ttmlAttr(node, "ruby")
		if ruby == "text" || ruby == "textContainer" || ruby == "delimiter" {
			return
		}
		switch ttmlAttr(node, "role") {
		case "x-translation":
			trText := collapseLyricSpace(ttmlTextWithoutRuby(node))
			if trText != "" {
				tag := normalizeLyricLangTag(ttmlAttr(node, "lang"))
				if res.inlineTr == nil {
					res.inlineTr = map[string]string{}
				}
				if _, exists := res.inlineTr[tag]; !exists {
					res.inlineTr[tag] = trText
				}
			}
			return
		case "x-roman":
			if direct && res.roman == "" {
				res.roman = collapseLyricSpace(ttmlTextWithoutRuby(node))
			}
			return
		case "x-bg":
			if res.bg == nil {
				if !hasMainContent && !bgSeen {
					res.bgFirst = true
				}
				bgSeen = true
				parsedBg := readTTMLRichParsedNode(node)
				if len(parsedBg.words) == 0 {
					if pt := collapseLyricSpace(ttmlTextWithoutRuby(node)); pt != "" {
						if parsedBg.text == "" {
							parsedBg.text = pt
						}
						parsedBg.words = []string{pt}
					}
				}
				res.bg = &parsedBg
			}
			return
		}

		txt := ttmlTextWithoutRuby(node)
		st, stOK := parseTTMLTime(ttmlAttr(node, "begin"))
		ed, edOK := parseTTMLTime(ttmlAttr(node, "end"))
		if stOK && edOK && !(st == 0 && ed == 0) {
			res.hasTiming = true
			res.start = min(res.start, st)
			res.end = max(res.end, max(st, ed))
		}
		if direct {
			if !stOK || !edOK {
				appendWordText(txt)
			} else {
				if txt != "" {
					flushWordSpace()
				}
				res.words = append(res.words, txt)
			}
		}
		if strings.TrimSpace(txt) != "" {
			buf.WriteString(txt)
			hasMainContent = true
		}
	}

	for _, ch := range p.children {
		collectChild(ch, true)
	}
	res.text = collapseLyricSpace(buf.String())
	if res.text == "" {
		if plain := collapseLyricSpace(ttmlUntimedText(p)); plain != "" {
			res.text = plain
		}
	}
	if runes := []rune(res.text); len(runes) > lyricTranslationMaxLineRunes {
		res.text = string(runes[:lyricTranslationMaxLineRunes])
	}
	res.wordTimed = len(res.words) > 1
	return res
}

// parseTTMLRichDoc 统一解析 TTML 声部声明、创作者署名、主唱/x-bg 行、逐字词元、音译及多语种翻译
func parseTTMLRichDoc(raw string) *ttmlRichDoc {
	root := parseTTMLTree(raw)
	if root == nil {
		return nil
	}

	starryExt := readTTMLStarryExtensions(root)
	headByLang := ttmlHeadTranslationsByLang(root)
	headRomans := ttmlHeadRomanizations(root)

	var xmlDeclared []lyricSingerDeclaredAgent
	xmlSeen := map[string]bool{}
	var songwriters []string
	walkTTML(root, func(node *ttmlNode) bool {
		if node.name == "songwriter" {
			if name := collapseLyricSpace(ttmlTextContent(node)); name != "" {
				songwriters = append(songwriters, name)
			}
			return false
		}
		if node.name != "agent" {
			return true
		}
		id := strings.TrimSpace(ttmlAttr(node, "id"))
		if id == "" || xmlSeen[id] {
			return false
		}
		xmlSeen[id] = true
		agType := strings.TrimSpace(ttmlAttr(node, "type"))
		if agType == "" {
			agType = "person"
		}
		isGroup := strings.EqualFold(agType, "group") || isConventionalTTMLGroupID(id)
		role := "person"
		if isGroup {
			role = "group"
		}
		xmlDeclared = append(xmlDeclared, lyricSingerDeclaredAgent{
			ID:       id,
			Name:     readTTMLAgentName(node),
			Type:     agType,
			Role:     role,
			Position: parseTTMLDeclaredPosition(ttmlAttr(node, "position")),
			ColorHex: strings.TrimSpace(ttmlAttr(node, "color")),
			Members:  strings.Fields(ttmlAttr(node, "members")),
			IsGroup:  isGroup,
		})
		return false
	})

	declaredList := make([]lyricSingerDeclaredAgent, 0, len(xmlDeclared))
	declaredSeen := map[string]bool{}
	if starryExt != nil && len(starryExt.Agents) > 0 {
		for _, ag := range starryExt.Agents {
			if !declaredSeen[ag.ID] {
				declaredSeen[ag.ID] = true
				declaredList = append(declaredList, ag)
			}
		}
	}
	for _, ag := range xmlDeclared {
		if !declaredSeen[ag.ID] {
			declaredSeen[ag.ID] = true
			declaredList = append(declaredList, ag)
		}
	}

	hasPerformerDecl := false
	for _, ag := range declaredList {
		if ag.Position == "" || ag.Name != "" || ag.ColorHex != "" || len(ag.Members) > 0 {
			hasPerformerDecl = true
			break
		}
	}
	carrierIDs := map[string]bool{}
	agents := make([]lyricSingerDeclaredAgent, 0, len(declaredList))
	hasDeclaredPos := false
	for _, ag := range declaredList {
		if ag.Position != "" {
			hasDeclaredPos = true
		}
		if hasPerformerDecl && ag.Position != "" && ag.Name == "" && ag.ColorHex == "" && len(ag.Members) == 0 {
			carrierIDs[ag.ID] = true
			continue
		}
		agents = append(agents, ag)
	}

	doc := &ttmlRichDoc{
		Agents:          agents,
		Songwriters:     songwriters,
		HasSeparatedPos: starryExt != nil || hasDeclaredPos,
	}

	walkTTMLWithAgent(root, "", "", func(p *ttmlNode, inheritedAgent string) bool {
		if p.name != "p" {
			return true
		}
		if ttmlHasAttr(p, "agents") || ttmlHasAttr(p, "position") {
			doc.HasSeparatedPos = true
		}
		pBegin, pBeginOK := parseTTMLTime(ttmlAttr(p, "begin"))
		_, pEndOK := parseTTMLTime(ttmlAttr(p, "end"))
		rich := readTTMLRichParsedNode(p)
		if !pBeginOK && rich.hasTiming {
			pBegin, pBeginOK = rich.start, true
		}
		if !pEndOK && rich.hasTiming && rich.end >= 0 {
			pEndOK = true
		}
		if !pBeginOK || !pEndOK {
			return false
		}
		mainStart := pBegin
		if rich.hasTiming && rich.start < math.MaxInt64 {
			mainStart = rich.start
		}

		key := strings.TrimSpace(ttmlAttr(p, "key"))
		mainBuiltIn := map[string]string{}
		for tag, text := range rich.inlineTr {
			mainBuiltIn[tag] = text
		}
		bgBuiltIn := map[string]string{}
		if rich.bg != nil {
			for tag, text := range rich.bg.inlineTr {
				bgBuiltIn[tag] = text
			}
		}
		mainRoman := rich.roman
		bgRoman := ""
		if rich.bg != nil {
			bgRoman = rich.bg.roman
		}
		if key != "" {
			for tag, keyed := range headByLang {
				if pair, ok := keyed[key]; ok {
					if pair.main != "" && mainBuiltIn[tag] == "" {
						mainBuiltIn[tag] = pair.main
					}
					if pair.bg != "" && bgBuiltIn[tag] == "" {
						bgBuiltIn[tag] = pair.bg
					}
				}
			}
			if pair, ok := headRomans[key]; ok {
				if mainRoman == "" && pair.main != "" {
					mainRoman = pair.main
				}
				if bgRoman == "" && pair.bg != "" {
					bgRoman = pair.bg
				}
			}
		}

		mainRaw := inheritedAgent
		var extLine ttmlStarryExtLine
		var hasExtLine bool
		if starryExt != nil && key != "" {
			extLine, hasExtLine = starryExt.LinesByKey[key]
			if hasExtLine && extLine.HasAgent {
				mainRaw = extLine.AgentAttr
			}
		}
		mainRaw = filterTTMLCarrierAgents(mainRaw, carrierIDs)

		hasMain := rich.text != ""
		hasBg := rich.bg != nil && rich.bg.text != ""
		if !hasMain && !hasBg {
			return false
		}

		bgRaw := mainRaw
		if hasBg {
			if hasExtLine && extLine.HasBgAgent {
				bgRaw = filterTTMLCarrierAgents(extLine.BgAgentAttr, carrierIDs)
			} else if ownBg, ok := readTTMLBgAgentAttr(p); ok {
				bgRaw = filterTTMLCarrierAgents(ownBg, carrierIDs)
			}
		}

		doc.WordTimed = doc.WordTimed || rich.wordTimed
		if !hasMain && hasBg {
			bgStart := pBegin
			if rich.bg.hasTiming && rich.bg.start < math.MaxInt64 {
				bgStart = rich.bg.start
			}
			doc.WordTimed = doc.WordTimed || rich.bg.wordTimed
			if isLyricCreditText(rich.bg.text) {
				doc.CreditLines = append(doc.CreditLines, rich.bg.text)
			}
			doc.Lines = append(doc.Lines, ttmlRichLineItem{
				Start:         bgStart,
				Text:          rich.bg.text,
				Bg:            false,
				RawAgent:      bgRaw,
				Words:         rich.bg.words,
				WordTimed:     rich.bg.wordTimed,
				OwnRoman:      bgRoman,
				BuiltInByLang: bgBuiltIn,
			})
			return false
		}

		if isLyricCreditText(rich.text) {
			doc.CreditLines = append(doc.CreditLines, rich.text)
		}
		mainItem := ttmlRichLineItem{
			Start:         mainStart,
			Text:          rich.text,
			Bg:            false,
			RawAgent:      mainRaw,
			Words:         rich.words,
			WordTimed:     rich.wordTimed,
			OwnRoman:      mainRoman,
			BuiltInByLang: mainBuiltIn,
		}
		if !hasBg {
			doc.Lines = append(doc.Lines, mainItem)
			return false
		}

		bgStart := pBegin
		if rich.bg.hasTiming && rich.bg.start < math.MaxInt64 {
			bgStart = rich.bg.start
		}
		doc.WordTimed = doc.WordTimed || rich.bg.wordTimed
		bgItem := ttmlRichLineItem{
			Start:         bgStart,
			Text:          rich.bg.text,
			Bg:            true,
			RawAgent:      bgRaw,
			Words:         rich.bg.words,
			WordTimed:     rich.bg.wordTimed,
			OwnRoman:      bgRoman,
			BuiltInByLang: bgBuiltIn,
		}
		if rich.bgFirst && bgStart <= mainStart {
			doc.Lines = append(doc.Lines, bgItem, mainItem)
		} else {
			doc.Lines = append(doc.Lines, mainItem, bgItem)
		}
		return false
	})

	sort.SliceStable(doc.Lines, func(i, j int) bool { return doc.Lines[i].Start < doc.Lines[j].Start })
	return doc
}
