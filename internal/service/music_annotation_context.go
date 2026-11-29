package service

import (
	"context"
	"fmt"
	"math"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/tools"
	"github.com/snowykami/neo-blog/pkg/errs"
	"golang.org/x/sync/singleflight"
)

// 歌词标注的上下文（见 docs/music-player-spec.md 7.2b）：除歌词原文外，再给模型歌曲信息、逐行中文翻译与网易云热评，
// 帮助它理解歌曲的背景与情绪。翻译与热评只作参考，不参与歌词文本哈希；热评只在生成时拉取，失败时不带

const (
	// 翻译与原文按时间对齐的容差（毫秒）：逐字歌词与逐行翻译的时间戳常有几百毫秒的偏差
	lyricTranslationTolerance = 1000
	// 给模型挑选的热评条数：尾奏与关键节点的「时刻」都优先用热评
	lyricAnnotationComments = 12
	lyricCommentMaxRunes    = 140
	// 长音：逐字歌词中不短于这个时长（毫秒）的音节在歌词行末标出，供模型设计颤音（shake）。
	// 实测普通音节中位数 0.2～0.4 秒，真正拖长的音多在 1.5～6 秒
	lyricHeldNoteMs = 1500
	// 向其他平台借长音时，行开始时间的容差（毫秒）：各平台的时间轴常有一两秒的偏差，文字还须一致
	lyricHeldBorrowTolerance = 3000
)

var (
	// 行头时间：LRC 的 [mm:ss.xx] 或 YRC / QRC 的 [开始,时长]，取第一个
	lyricLRCTimeRe  = regexp.MustCompile(`^\[(\d+):(\d+)(?:[.:](\d+))?\]`)
	lyricSpanTimeRe = regexp.MustCompile(`^\[(\d+),(\d+)\]`)
	whitespaceRe    = regexp.MustCompile(`\s+`)
)

// lyricAnnotationInfo 送给模型的上下文；Translations 与歌词行一一对应（没有翻译的行为空字符串），整首没有翻译时为 nil
type lyricAnnotationInfo struct {
	Title       string
	Album       string
	VisualTheme string
	// 歌词所属的全站歌词版本（具体来源，如 ttml-amll、ncm-yrc），随标注保存
	Source       string
	Artists      []string
	Aliases      []string
	Translations []string
	Comments     []lyricAnnotationComment
	// 网易云标出的副歌片段对应的歌词行（副歌起点的参考），生成时根据 Timed 换算
	Chorus []lyricChorusRange
	// 歌词各行的开始时间（与歌词行一一对应）
	Timed []lyricTimedLine
	// 多声部 TTML 解析出的独唱声部列表（用于提示词标出各声部 id 与原生名称）
	Agents []lyricTTMLAgent
	// 歌曲时长（毫秒，用于算尾奏）；未知时为 0
	Duration int64
	// 音频节拍分析得到的 BPM（置信度达标时附带进提示词辅助判断滚动弹性）；未知时为 0
	BPM float64
	// 歌词有逐字时间（长音直接从中找出）；没有时在生成时向 QQ 音乐 / 酷狗的逐字歌词借（borrowHeldNotes）
	WordTimed bool
}

// lyricAnnotationComment 一条网易云热评
type lyricAnnotationComment struct {
	Content string
	Liked   int64
}

// lyricTimedLine 歌词的一行：开始时间（毫秒，没有时间时为 -1）与文字
type lyricTimedLine struct {
	// 这一行唱得最长的音节（逐字歌词中不短于 lyricHeldNoteMs 时），没有时为 nil
	Held *lyricHeldNote
	// TTML 中与这一行一起唱的背景人声（x-bg），没有时为 nil
	Background *lyricBackground
	Text       string
	// TTML 的对唱：lyricSingerSecond 为第二位歌手，lyricSingerTogether 为合唱（与前端 parse-ttml.ts 的判断一致）；主唱与其他来源为空
	Singer string
	// 多声部 TTML 的原始声部标识（如 v1、v2、v3 或 together）；单歌手或平台歌词为空
	Agent string
	Start int64
	// 这一行唱完的时间（毫秒）：逐字歌词为行头的「开始 + 时长」，TTML 为行与音节时间的最晚者（与前端一致）；
	// 逐行歌词没有时为 0（不晚于 Start 即视为未知）
	End int64
}

// lyricBackground 背景人声：文字与演唱的起止时间（毫秒）
type lyricBackground struct {
	Text       string
	Start, End int64
}

// lyricHeldNote 一个长音：音节文字、时长（毫秒），以及是否为这一行的最后一个音节（尾音）
type lyricHeldNote struct {
	Text     string
	Duration int64
	Tail     bool
}

// lyricTimedLines 歌词正文（LRC / YRC / QRC）中每一行的开始时间与文字；跳过元信息、无歌词占位与空行，
// maxLines 大于 0 时限制行数，每行长度有上限
func lyricTimedLines(raw string, maxLines int) []lyricTimedLine {
	var lines []lyricTimedLine
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimSpace(line)
		head := lyricLineHeadRe.FindString(line)
		if head == "" {
			continue
		}
		text := strings.TrimSpace(lyricWordTagRe.ReplaceAllString(line[len(head):], ""))
		if text == "" || text == "no_lyric" || text == "pure_music_without_lyric" {
			continue
		}
		if runes := []rune(text); len(runes) > lyricAnnotationMaxLineRunes {
			text = string(runes[:lyricAnnotationMaxLineRunes])
		}
		start, end := lyricHeadSpan(head)
		lines = append(lines, lyricTimedLine{Start: start, End: end, Text: text, Held: lyricHeldNoteOf(line[len(head):])})
		if maxLines > 0 && len(lines) >= maxLines {
			break
		}
	}
	return lines
}

// lyricHeldNoteOf 逐字歌词一行（去掉行头后）中唱得最长的音节，不短于 lyricHeldNoteMs 时返回；
// YRC 的时间标签在字前，QRC 的在字后；逐行歌词没有逐字时间，返回 nil
func lyricHeldNoteOf(body string) *lyricHeldNote {
	tags := lyricWordTagRe.FindAllStringSubmatchIndex(body, -1)
	if len(tags) == 0 {
		return nil
	}
	yrc := tags[0][4] >= 0
	var held *lyricHeldNote
	heldIndex, lastIndex := -1, -1
	for i, tag := range tags {
		var text string
		if yrc {
			end := len(body)
			if i+1 < len(tags) {
				end = tags[i+1][0]
			}
			text = body[tag[1]:end]
		} else {
			start := 0
			if i > 0 {
				start = tags[i-1][1]
			}
			text = body[start:tag[0]]
		}
		if text = strings.TrimSpace(text); text == "" {
			continue
		}
		lastIndex = i
		duration, _ := strconv.ParseInt(body[tag[2]:tag[3]], 10, 64)
		if duration >= lyricHeldNoteMs && (held == nil || duration > held.Duration) {
			held, heldIndex = &lyricHeldNote{Text: text, Duration: duration}, i
		}
	}
	if held != nil {
		held.Tail = heldIndex == lastIndex
	}
	return held
}

// borrowHeldNotes 逐行歌词没有逐字时间：向同一首歌的逐字歌词（QQ 音乐 / 酷狗的 QRC）借长音，
// 开始时间在容差内且文字一致（忽略空白与标点）的行才借（宁缺勿错），歌词文字不变
func borrowHeldNotes(lines []lyricTimedLine, raw string) []lyricTimedLine {
	if strings.TrimSpace(raw) == "" {
		return lines
	}
	source := lyricTimedLines(raw, 0)
	borrowed := slices.Clone(lines)
	for i, line := range borrowed {
		if line.Start < 0 || line.Held != nil {
			continue
		}
		text := normalizeLyricMatch(line.Text)
		for _, other := range source {
			if other.Held != nil && math.Abs(float64(other.Start-line.Start)) <= lyricHeldBorrowTolerance && normalizeLyricMatch(other.Text) == text {
				borrowed[i].Held = other.Held
				break
			}
		}
	}
	return borrowed
}

// lyricHeadSpan 行头的开始与结束时间（毫秒）：YRC / QRC 的 [开始,时长] 两者都有，LRC 只有开始（结束为 0）；无法解析时开始为 -1
func lyricHeadSpan(head string) (start, end int64) {
	if m := lyricSpanTimeRe.FindStringSubmatch(head); m != nil {
		start, _ = strconv.ParseInt(m[1], 10, 64)
		duration, _ := strconv.ParseInt(m[2], 10, 64)
		return start, start + duration
	}
	return lyricHeadStart(head), 0
}

// lyricHeadStart 行头的开始时间（毫秒）；无法解析时为 -1
func lyricHeadStart(head string) int64 {
	if m := lyricSpanTimeRe.FindStringSubmatch(head); m != nil {
		start, _ := strconv.ParseInt(m[1], 10, 64)
		return start
	}
	m := lyricLRCTimeRe.FindStringSubmatch(head)
	if m == nil {
		return -1
	}
	minutes, _ := strconv.ParseInt(m[1], 10, 64)
	seconds, _ := strconv.ParseInt(m[2], 10, 64)
	ms := int64(0)
	if frac := m[3]; frac != "" {
		// 小数部分按位数换算：.5 → 500、.50 → 500、.500 → 500
		frac = (frac + "000")[:3]
		ms, _ = strconv.ParseInt(frac, 10, 64)
	}
	return (minutes*60+seconds)*1000 + ms
}

// alignLyricTranslations 按开始时间为每行歌词找最接近的翻译（容差内）；没有任何一行对上时返回 nil
func alignLyricTranslations(lines []lyricTimedLine, raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var candidates []lyricTimedLine
	for _, line := range lyricTimedLines(raw, 0) {
		// 网易云用「//」表示这一行没有翻译
		if line.Start >= 0 && line.Text != "//" {
			candidates = append(candidates, line)
		}
	}
	result := make([]string, len(lines))
	found := false
	for i, line := range lines {
		if line.Start < 0 {
			continue
		}
		best, bestDiff := "", int64(math.MaxInt64)
		for _, candidate := range candidates {
			diff := candidate.Start - line.Start
			if diff < 0 {
				diff = -diff
			}
			if diff < bestDiff {
				best, bestDiff = candidate.Text, diff
			}
		}
		if bestDiff <= lyricTranslationTolerance && best != line.Text {
			result[i] = best
			found = true
		}
	}
	if !found {
		return nil
	}
	return result
}

// lyricTranslationSource 与所选歌词来源对应的翻译：网易云逐字歌词优先用逐字翻译，否则用逐行翻译
func lyricTranslationSource(lyric *dto.MusicLyricDto, wordTimed bool) string {
	if wordTimed && lyric.Ytlrc != nil && strings.TrimSpace(lyric.Ytlrc.Lyric) != "" {
		return lyric.Ytlrc.Lyric
	}
	if lyric.Tlyric != nil {
		return lyric.Tlyric.Lyric
	}
	return ""
}

const (
	musicHotCommentCacheTTL    = time.Hour
	musicHotCommentEmptyTTL    = 5 * time.Minute
	musicHotCommentMaxCached   = 512
	musicHotCommentFetchWindow = 10 * time.Second
)

type cachedHotComments struct {
	fetchedAt time.Time
	baseURL   string
	comments  []lyricAnnotationComment
}

var (
	musicHotCommentCache = struct {
		sync.Mutex
		items map[int64]cachedHotComments
	}{items: map[int64]cachedHotComments{}}
	musicHotCommentGroup singleflight.Group
)

func hotCommentEntryFresh(entry cachedHotComments, baseURL string, now time.Time) bool {
	if entry.baseURL != baseURL {
		return false
	}
	ttl := musicHotCommentCacheTTL
	if len(entry.comments) == 0 {
		ttl = musicHotCommentEmptyTTL
	}
	return now.Sub(entry.fetchedAt) < ttl
}

func getCachedHotComments(id int64, baseURL string) ([]lyricAnnotationComment, bool) {
	now := time.Now()
	musicHotCommentCache.Lock()
	defer musicHotCommentCache.Unlock()
	entry, ok := musicHotCommentCache.items[id]
	if !ok || !hotCommentEntryFresh(entry, baseURL, now) {
		return nil, false
	}
	return slices.Clone(entry.comments), true
}

func setCachedHotComments(id int64, baseURL string, comments []lyricAnnotationComment) {
	now := time.Now()
	musicHotCommentCache.Lock()
	defer musicHotCommentCache.Unlock()
	if len(musicHotCommentCache.items) >= musicHotCommentMaxCached {
		for k, v := range musicHotCommentCache.items {
			if !hotCommentEntryFresh(v, v.baseURL, now) {
				delete(musicHotCommentCache.items, k)
			}
		}
		if len(musicHotCommentCache.items) >= musicHotCommentMaxCached {
			clear(musicHotCommentCache.items)
		}
	}
	musicHotCommentCache.items[id] = cachedHotComments{
		baseURL:   baseURL,
		comments:  slices.Clone(comments),
		fetchedAt: now,
	}
}

// GetSongHotComment 独立读取网易云精选热评（按点赞排序并过滤灌水/广告后的第一条）；
// 仅对歌单或公开文章/页面引用的歌曲开放，供切歌时首屏立即显示，不等待歌词特效与 AI 生成。
func (s *MusicService) GetSongHotComment(ctx context.Context, id int64) (*dto.MusicLyricAnnotationComment, *errs.ServiceError) {
	if !(id > 0 && s.songPublic(ctx, id)) {
		return nil, errs.NewNotFound("music_song_not_found")
	}
	comments := fetchNCMHotComments(ctx, id)
	if len(comments) == 0 {
		return nil, nil
	}
	return &dto.MusicLyricAnnotationComment{
		Content: comments[0].Content,
		Liked:   comments[0].Liked,
	}, nil
}

// fetchNCMHotComments 网易云热评（按点赞数取前几条），带进程内缓存与 singleflight 合并，未配置 API 或请求失败时返回 nil
func fetchNCMHotComments(ctx context.Context, id int64) []lyricAnnotationComment {
	cfg := tools.GetNCMConfig()
	if !(id > 0 && validMusicAPIBaseURL(cfg.BaseURL)) {
		return nil
	}
	if cached, ok := getCachedHotComments(id, cfg.BaseURL); ok {
		return cached
	}
	key := cfg.BaseURL + ":" + strconv.FormatInt(id, 10)
	value, err, _ := musicHotCommentGroup.Do(key, func() (any, error) {
		if cached, ok := getCachedHotComments(id, cfg.BaseURL); ok {
			return cached, nil
		}
		var raw struct {
			HotComments []struct {
				Content    string `json:"content"`
				LikedCount int64  `json:"likedCount"`
			} `json:"hotComments"`
		}
		// 多取一些：过滤掉灌水与广告后仍有足够的评论给模型挑
		params := url.Values{"id": {strconv.FormatInt(id, 10)}, "type": {"0"}, "limit": {"50"}}
		// 独立超时 + WithoutCancel：避免单个前台请求取消连带中止正在等待的后台 AI 任务
		fetchCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), musicHotCommentFetchWindow)
		defer cancel()
		// 热评不需要登录，不携带 Cookie
		if err := ncmGet(fetchCtx, tools.NCMConfig{BaseURL: cfg.BaseURL}, "/comment/hot", params, &raw); err != nil {
			return nil, err
		}
		comments := make([]lyricAnnotationComment, 0, len(raw.HotComments))
		for _, item := range raw.HotComments {
			comments = append(comments, lyricAnnotationComment{Content: item.Content, Liked: item.LikedCount})
		}
		picked := pickHotComments(comments)
		setCachedHotComments(id, cfg.BaseURL, picked)
		return picked, nil
	})
	if err != nil {
		return nil
	}
	picked, _ := value.([]lyricAnnotationComment)
	return slices.Clone(picked)
}

// pickHotComments 按点赞数从高到低取前几条：合并空白、截断过长的评论，过滤灌水与广告（见 isLowQualityComment）
func pickHotComments(comments []lyricAnnotationComment) []lyricAnnotationComment {
	var picked []lyricAnnotationComment
	for _, comment := range comments {
		content := strings.TrimSpace(whitespaceRe.ReplaceAllString(comment.Content, " "))
		if isLowQualityComment(content) {
			continue
		}
		if utf8.RuneCountInString(content) > lyricCommentMaxRunes {
			content = string([]rune(content)[:lyricCommentMaxRunes]) + "…"
		}
		picked = append(picked, lyricAnnotationComment{Content: content, Liked: comment.Liked})
	}
	sort.SliceStable(picked, func(i, j int) bool { return picked[i].Liked > picked[j].Liked })
	if len(picked) > lyricAnnotationComments {
		picked = picked[:lyricAnnotationComments]
	}
	return picked
}

var (
	// 网易云表情（[大哭]）、@某人
	commentEmojiRe   = regexp.MustCompile(`\[[^\[\]]{1,6}\]`)
	commentMentionRe = regexp.MustCompile(`@\S+`)
	// 笑声与刷屏：哈哈哈、hhh、233、666
	commentLaughRe = regexp.MustCompile(`(?i)(哈{2,}|呵{2,}|嘿{2,}|h{3,}|2{1}3{2,}|6{3,})`)
	// 广告、引流与链接：出现即过滤
	commentAdRe = regexp.MustCompile(`(?i)(https?://|www\.|微信|v信|vx|加群|qq群|关注我|私信我|代刷|淘宝|招租|广告|推广|兼职)`)
	// 抢楼、打卡等灌水：评论较短时过滤
	commentSpamRe = regexp.MustCompile(`(前排|沙发|板凳|地板|打卡|签到|第[一1]个?|来了来了|路过|留名|考古|有人吗|顶顶|楼主|冲冲冲|mark)`)
)

// 去掉表情与 @ 后至少这么多字才有内容；灌水词只在评论短于 commentSpamMaxRunes 时过滤
const (
	commentMinRunes     = 6
	commentSpamMaxRunes = 20
)

// isLowQualityComment 是否为灌水、刷屏或广告评论：这些评论不交给模型，也就不会出现在时刻与尾奏中
func isLowQualityComment(content string) bool {
	if commentAdRe.MatchString(content) {
		return true
	}
	text := strings.TrimSpace(commentMentionRe.ReplaceAllString(commentEmojiRe.ReplaceAllString(content, ""), ""))
	runes := []rune(strings.Join(strings.Fields(text), ""))
	if len(runes) < commentMinRunes {
		return true
	}
	// 几乎只由一两种字组成（啊啊啊啊、。。。。）
	distinct := map[rune]bool{}
	for _, r := range runes {
		distinct[r] = true
	}
	if len(distinct) <= 2 {
		return true
	}
	// 笑声、刷屏占了大半
	laugh := 0
	for _, match := range commentLaughRe.FindAllString(text, -1) {
		laugh += utf8.RuneCountInString(match)
	}
	if laugh*2 >= len(runes) {
		return true
	}
	return len(runes) < commentSpamMaxRunes && commentSpamRe.MatchString(strings.ToLower(text))
}

// buildLyricAnnotationPrompt 全曲规划的用户消息：歌曲信息、热评（低可信度参考）与带行号的完整歌词（行末标出网易云的高潮片段）
func buildLyricAnnotationPrompt(info lyricAnnotationInfo, lines []string) string {
	text := lyricAnnotationText
	var b strings.Builder
	writeLyricAnnotationSong(&b, info, true)
	if len(info.Comments) > 0 {
		b.WriteString(text.Comments)
		for i, comment := range info.Comments {
			fmt.Fprintf(&b, text.Comment, i+1, comment.Content, comment.Liked)
		}
		b.WriteString(text.CommentsEnd)
	}
	writeLyricAnnotationLines(&b, info, lines, 0, len(lines)-1)
	return b.String()
}

// writeLyricAnnotationSong 歌曲信息：歌名、歌手、（全曲规划时）专辑与别名 / 描述
func writeLyricAnnotationSong(b *strings.Builder, info lyricAnnotationInfo, album bool) {
	text := lyricAnnotationText
	b.WriteString(text.SongInfo)
	if info.Title != "" {
		b.WriteString(text.Title + info.Title + "\n")
	}
	if len(info.Artists) > 0 {
		b.WriteString(text.Artists + strings.Join(info.Artists, " / ") + "\n")
	}
	if album && info.Album != "" {
		b.WriteString(text.Album + info.Album + "\n")
	}
	if len(info.Aliases) > 0 {
		b.WriteString(text.Aliases + strings.Join(info.Aliases, "; ") + "\n")
	}
	if album && info.VisualTheme != "" {
		b.WriteString(text.VisualTheme + info.VisualTheme + "\n")
	}
	if album && info.BPM >= 45 {
		fmt.Fprintf(b, "%s~%.0f BPM\n", text.AudioTempo, info.BPM)
	}
	if album {
		if pace := lyricPaceSummaryOf(info).format(); pace != "" {
			b.WriteString(text.LinePace + pace + "\n")
		}
	}
	b.WriteString(text.SongEnd)
}

// writeLyricAnnotationLines 带行号的歌词（第 from～to 行，行号为全曲行号）：有翻译时在行末附上翻译，逐字歌词中唱得特别长的音节附上长音标记，
// 网易云高潮片段的第一行与最后一行附上开始 / 结束标记（模型据此找到副歌，再认出其余重复的副歌）；
// 再附上从时间轴与文字算出的结构（见 music_annotation_structure.go）：每行唱多久、重复行、署名行、对唱与背景人声，
// 前奏、间奏与尾奏单独成行（不带行号）
func writeLyricAnnotationLines(b *strings.Builder, info lyricAnnotationInfo, lines []string, from, to int) {
	text := lyricAnnotationText
	from, to = max(0, from), min(len(lines)-1, to)
	timed := func(i int) *lyricTimedLine {
		if i < len(info.Timed) {
			return &info.Timed[i]
		}
		return nil
	}
	var structure lyricStructure
	if len(info.Timed) == len(lines) {
		structure = lyricStructureOf(info)
	}
	at := func(values []int64, i int) int64 {
		if i < len(values) {
			return values[i]
		}
		return 0
	}
	sung := func(i int) bool {
		line := timed(i)
		return line != nil && line.End > line.Start && line.Start >= 0 && !(i < len(structure.Credit) && structure.Credit[i])
	}
	hasAgents := len(info.Agents) > 0
	var hasTranslation, hasHeld, hasDuration, hasRepeat, hasGap, hasSinger, hasVocal, hasBackground, hasCredit bool
	for i := from; i <= to; i++ {
		line := timed(i)
		hasTranslation = hasTranslation || (i < len(info.Translations) && info.Translations[i] != "")
		hasHeld = hasHeld || (line != nil && line.Held != nil)
		hasDuration = hasDuration || sung(i)
		hasRepeat = hasRepeat || (i < len(structure.Repeat) && structure.Repeat[i] > 0)
		hasGap = hasGap || at(structure.GapBefore, i) > 0
		if hasAgents {
			hasVocal = hasVocal || (line != nil && line.Agent != "")
		} else {
			hasSinger = hasSinger || (line != nil && line.Singer != "")
		}
		hasBackground = hasBackground || (line != nil && line.Background != nil)
		hasCredit = hasCredit || (i < len(structure.Credit) && structure.Credit[i])
	}
	var knownVocals []string
	if hasVocal {
		for _, agent := range info.Agents {
			if agent.Name != "" {
				knownVocals = append(knownVocals, fmt.Sprintf("%s=%q", agent.ID, agent.Name))
			}
		}
	}
	hasGap = hasGap || (to == len(lines)-1 && structure.Outro > 0)
	b.WriteString(text.Lyrics)
	for _, note := range []struct {
		show bool
		text string
	}{
		{hasTranslation, text.TranslationNote}, {hasHeld, text.HeldNote}, {hasDuration, text.DurationNote}, {hasRepeat, text.RepeatNote},
		{hasCredit, text.CreditNote}, {hasSinger, text.SingerNote}, {hasVocal, text.VocalNote},
		{len(knownVocals) > 0, fmt.Sprintf(text.VocalKnown, strings.Join(knownVocals, ", "))},
		{hasBackground, text.BackgroundNote}, {hasGap, text.GapNote},
	} {
		if note.show {
			b.WriteString(note.text)
		}
	}
	// 前奏：这一段之前只有署名行（或没有行）
	introAt := -1
	for i := range lines {
		if sung(i) {
			introAt = i
			break
		}
	}
	for i := from; i <= to; i++ {
		if gap := at(structure.GapBefore, i); gap > 0 {
			if i == introAt {
				fmt.Fprintf(b, text.Intro, lyricSeconds(gap))
			} else {
				fmt.Fprintf(b, text.Break, lyricSeconds(gap))
			}
		}
		fmt.Fprintf(b, "%d: %s", i, lines[i])
		line := timed(i)
		if i < len(structure.Credit) && structure.Credit[i] {
			b.WriteString(text.Credit)
		} else if sung(i) {
			fmt.Fprintf(b, text.Duration, float64(line.End-line.Start)/1000)
		}
		if i < len(structure.Repeat) && structure.Repeat[i] > 0 {
			if structure.Varied[i] {
				fmt.Fprintf(b, text.RepeatVaried, structure.Repeat[i])
			} else {
				fmt.Fprintf(b, text.Repeat, structure.Repeat[i])
			}
		}
		if line != nil {
			if hasAgents && line.Agent != "" {
				if line.Agent == lyricSingerTogether {
					b.WriteString(text.SingerTogether)
				} else {
					fmt.Fprintf(b, text.VocalPart, line.Agent)
				}
			} else if !hasAgents {
				switch line.Singer {
				case lyricSingerSecond:
					b.WriteString(text.SingerSecond)
				case lyricSingerTogether:
					b.WriteString(text.SingerTogether)
				}
			}
		}
		if i < len(info.Translations) && info.Translations[i] != "" {
			fmt.Fprintf(b, text.Translation, info.Translations[i])
		}
		if line != nil && line.Held != nil {
			tail := ""
			if line.Held.Tail {
				tail = text.HeldTail
			}
			fmt.Fprintf(b, text.Held, line.Held.Text, float64(line.Held.Duration)/1000, tail)
		}
		if line != nil && line.Background != nil {
			fmt.Fprintf(b, text.Background, truncateRunes(line.Background.Text, lyricBackgroundMaxRunes))
		}
		for _, climax := range info.Chorus {
			if climax.From == i {
				b.WriteString(text.ClimaxStart)
			}
			if climax.To == i {
				b.WriteString(text.ClimaxEnd)
			}
		}
		b.WriteString("\n")
	}
	if to == len(lines)-1 && structure.Outro > 0 {
		fmt.Fprintf(b, text.Outro, lyricSeconds(structure.Outro))
	}
	b.WriteString(text.LyricsEnd)
}

// 背景人声在提示词中最多显示的字数
const lyricBackgroundMaxRunes = 40

// lyricSeconds 毫秒换成整秒（四舍五入）
func lyricSeconds(ms int64) int64 {
	return (ms + 500) / 1000
}
