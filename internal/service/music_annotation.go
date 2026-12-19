package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/sirupsen/logrus"
	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/llmclient"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/repo"
	"github.com/snowykami/neo-blog/internal/tools"
	"github.com/snowykami/neo-blog/pkg/errs"
	"github.com/snowykami/neo-blog/pkg/sharedstate"
	"github.com/snowykami/neo-blog/pkg/utils"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// 歌词标注（见 docs/music-player-spec.md 7.2b）：读者第一次播放某首歌时，用站点配置的大模型对歌词文本做一次标注——
// 哪些词句值得强调、用什么特效、每行的情绪基调、哪些是副歌——按「歌曲 id + 歌词文本哈希」永久保存，之后直接读取。
// - 标注只引用歌词原文（行号与行内的连续片段），不含也不改变任何时间；后端逐条校验，引用不到原文的标注一律丢弃
// - 只为博客歌单内的歌曲生成（避免公开接口被拿来消耗模型额度），与 AI 摘要共用全局并发限制
// - 生成是后台任务：接口立即返回 pending，前端稍后再取；失败后 30 分钟内不重试
// - 有效期可在后台配置（默认 7 天）：过期后先返回旧结果（stale），同时在后台重新生成；管理员可手动刷新单首歌

const (
	lyricAnnotationStatusReady   = "ready"
	lyricAnnotationStatusPending = "pending"

	lyricAnnotationTimeout       = 2 * time.Minute
	lyricAnnotationRetryAfter    = 30 * time.Minute
	lyricAnnotationJobTTL        = time.Minute // 生成中的租约，执行期间自动续期
	lyricAnnotationMaxLines      = 150
	lyricAnnotationMaxLineRunes  = 120
	lyricAnnotationMaxPhraseRune = 12
	lyricAnnotationMaxPerLine    = 3
	lyricAnnotationMaxScenes     = 6
	// 粒子场景的持续行数上限（含开始的一行）：模型给出结束行，换算成行数保存
	lyricAnnotationMaxSceneLines = 16
	// 导语最长字数（提示词要求 40 字以内，留些余量）
	lyricAnnotationMaxIntroRunes = 60
	// 关键节点「时刻」的数量上限
	lyricAnnotationMaxMoments = 5
	// 换字体的短语上限（且全曲至多允许一种短语级强调字体）：太多或混用多种字体会破坏阅读一致性
	lyricAnnotationMaxPhraseFonts = 3
	// 消散、破碎、流光、心跳每种的上限
	lyricAnnotationMaxSpecialEffect = 3
	// 聚光灯的上限：不同的句子最多 3 句，选定的出现次数（同一句重复时可以只选其中几次）合计最多 6 处
	lyricAnnotationMaxSpotlights     = 3
	lyricAnnotationMaxSpotlightLines = 6
	// 多声部歌手标注上限：最多声部数与单个声部名称长度上限
	lyricAnnotationMaxSingers     = 12
	lyricAnnotationMaxSingerRunes = 24
	// 标注的温度：调高让演出设计更大胆
	lyricAnnotationTemperature = 0.9
)

var (
	lyricAnnotationMoods = map[string]bool{"calm": true, "bright": true, "sad": true, "intense": true}
	// 主题色：#rrggbb
	lyricAccentPattern = regexp.MustCompile(`^#[0-9a-f]{6}$`)
	// 多声部 TTML agent ID 校验
	lyricSingerIDPattern = regexp.MustCompile(`^[A-Za-z0-9_.:+-]{1,32}$`)
	// 消散、破碎、流光、心跳全曲每种最多 lyricAnnotationMaxSpecialEffect 处，超出的换成相近的常规特效（破碎换成同样有冲击感的 shake）
	lyricAnnotationSpecialEffects = map[string]string{"dissolve": "glow", "shatter": "shake", "shimmer": "glow", "heartbeat": "swell"}
	lyricAnnotationEffects        = map[string]bool{"swell": true, "glow": true, "wave": true, "shake": true, "focus": true, "dissolve": true, "shatter": true, "shimmer": true, "heartbeat": true}
	// 行级全屏粒子场景（只在播放器页演出）
	lyricAnnotationScenes = func() map[string]bool {
		scenes := make(map[string]bool, len(lyricAnnotationSceneList))
		for _, scene := range lyricAnnotationSceneList {
			scenes[scene.Key] = true
		}
		return scenes
	}()
	// 短语可选的颜色：只允许 lyricAnnotationPalette 中的名称（具体色值由前端决定，保证在深浅背景上都清晰）
	lyricAnnotationColors = func() map[string]bool {
		colors := make(map[string]bool, len(lyricAnnotationPalette))
		for _, color := range lyricAnnotationPalette {
			colors[color.Key] = true
		}
		return colors
	}()
	// 旧版 8 色的名称：映射到新色板中最接近的颜色，已保存的标注与模型偶尔输出的旧名称仍然可用
	lyricAnnotationLegacyColors = map[string]string{"red": "crimson", "orange": "amber", "green": "forest", "cyan": "lake", "blue": "ocean", "pink": "cherry-blossom"}
	// 歌词行头：LRC 的 [mm:ss.xx]（可有多个）或 YRC / QRC 的 [开始,时长]
	lyricLineHeadRe = regexp.MustCompile(`^(?:\[(?:\d+:\d+(?:[.:]\d+)?|\d+,\d+)\])+`)
	// 逐字时间标签：YRC 的 (开始,时长,0)（在字前）、QRC 的 (开始,时长)（在字后）；第 1 组为时长，第 2 组只有 YRC 有
	lyricWordTagRe = regexp.MustCompile(`\(\d+,(\d+)(,\d+)?\)`)
)

// lyricAnnotationColor 色板中的一种颜色：名称（模型输出与前端色值的键）与适合的意象（英文，写进提示词供模型挑选）
type lyricAnnotationColor struct {
	Key, Hint string
}

// lyricAnnotationPalette 歌词上色的语义化色板（与前端 web/src/lib/lyrics/colors.ts 保持一致）
var lyricAnnotationPalette = []lyricAnnotationColor{
	{"crimson", "passion, heartbeat, blood, red itself"},
	{"rose", "roses, love, confession, kiss"},
	{"flame", "fire, burning, passion, battle"},
	{"sunset", "dusk, sunset glow, parting"},
	{"coral", "coral, seaside, midsummer"},
	{"maple", "maple leaves, late autumn"},
	{"amber", "autumn, nostalgia, lamplight, old times"},
	{"peach", "blushing, sweetness, crush, shyness"},
	{"cherry-blossom", "cherry blossoms, spring, first love"},
	{"bauhinia", "bauhinia flowers, Hong Kong"},
	{"sunshine", "sunshine, sunny days, summer, hope"},
	{"gold", "glory, dreams, radiance, treasure, gold"},
	{"lemon", "fresh, youth, playful, lively"},
	{"candlelight", "candlelight, warmth, home, embrace, company"},
	{"spring-green", "sprouts, new life, growing"},
	{"forest", "forests, trees, grass, nature"},
	{"mint", "cool, breeze, summer afternoon"},
	{"jade", "jade, gems, lake light, classical"},
	{"aurora", "aurora, fantasy, the far north"},
	{"lake", "lakes, streams, clarity, reflection"},
	{"sky", "clear sky, freedom, flying, far away"},
	{"ocean", "sea, harbor, waves, voyage"},
	{"starry-blue", "starry sky, night, universe, dreams"},
	{"midnight", "late night, longing, silence, insomnia"},
	{"ice", "ice and snow, cold, winter, distance"},
	{"rain", "rainy days, gloom, tears, overcast"},
	{"lavender", "lavender, romance, gentle longing"},
	{"violet", "violets, mystery, nobility, purple itself"},
	{"twilight", "after dusk, ambiguity, haze"},
	{"wisteria", "wisteria, softness, waiting"},
	{"moonlight", "moon, moonlight, purity"},
	{"silver", "milky way, metal, calm, passing time"},
}

// lyricAnnotationScene 全屏粒子场景：名称（模型输出与前端绘制的键）与适合的画面（英文，写进提示词供模型挑选）
type lyricAnnotationScene struct {
	Key, Hint string
}

// lyricAnnotationSceneList 全屏粒子场景（与前端 web/src/lib/lyrics/stage-particles.ts 保持一致）
var lyricAnnotationSceneList = []lyricAnnotationScene{
	{"petals", "flowers, falling petals, spring"},
	{"sparks", "light, sparks, shining, hope"},
	{"snow", "snow, winter, cold"},
	{"stars", "stars, night sky, universe"},
	{"bubbles", "underwater, seabed, soda, dreamy"},
	{"rain", "rainy days, gloom, tears, overcast"},
	{"leaves", "falling leaves, autumn, withering, parting"},
	{"fireflies", "fireflies, summer nights, fields, childhood"},
	{"feathers", "feathers, wings, angels, lightness"},
	{"hearts", "love, crush, confession, sweetness"},
	{"confetti", "celebration, party, birthday, cheering"},
	{"fireworks", "fireworks, festivals, new year, brilliant but brief"},
	{"dandelion", "dandelions, drifting with the wind, wandering"},
	{"butterflies", "butterflies, gardens, transformation, freedom"},
	{"meteors", "meteors, wishes, fleeting"},
	{"clouds", "clouds, mist, sky, haze"},
	{"ripples", "lake surface, rain on water, a stirred heart"},
	{"notes", "singing, melody, music itself"},
	{"pixels", "digital pixels, glitch blocks, electronic, Vocaloid, 8-bit, cyberpunk, sci-fi"},
	{"lightning", "lightning arcs, electric bolts, thunderstorm, rock/metal climax, fateful clash"},
	{"lanterns", "sky lanterns floating up, wishes, classical/ancient style, warm reunion or farewell"},
	{"embers", "drifting embers, burning ash, battlefield, tragic epic, smoldering resolve"},
	{"sparkles", "four-point starlight sparkles, dazzling stage, magical, idol chorus, radiant"},
	{"beams", "concert stage light beams (overhead & floor spotlights) — reserve strictly for true live stage, idol performance, concert hall, or club/disco climaxes"},
}

// lyricAnnotationFont 字体：名称（模型输出与前端字体栈的键）与字体及适合的气质（英文，写进提示词供模型挑选）
type lyricAnnotationFont struct {
	Key, Hint string
}

// lyricAnnotationFontList 可选字体（与前端 web/src/lib/lyrics/lyric-player.css 的字体栈保持一致）
var lyricAnnotationFontList = []lyricAnnotationFont{
	{"song", "Song serif — classical, literary, poetic, nostalgic"},
	{"kai", "Kai — letters, handwriting, ancient style, whispers"},
	{"xingkai", "running script — calligraphy, heroic, freehand"},
	{"fangsong", "FangSong — old times, old film subtitles, diaries"},
	{"round", "rounded — cute, childlike, sweet"},
	{"mono", "monospace — electronic, mechanical, sci-fi, cold"},
	{"script", "English script — romantic, elegant (Latin letters only)"},
}

// lyricAnnotationMotion 全曲歌词滚动律动预设：键值与适合的曲风/推进速度区间（英文，写进全曲规划提示词供模型挑选）
type lyricAnnotationMotion struct {
	Key, Hint string
}

// lyricAnnotationMotionList 全曲可选的 6 档滚动物理预设（与前端 web/src/lib/lyrics/config.ts 及 macOS StageSpringEngine 严格 1:1 对齐，
// 数值区间经线上 798 首歌单实测分布标定，消除单一默认偏置）
var lyricAnnotationMotionList = []lyricAnnotationMotion{
	{"plush", "warm cloud slow-bounce (k=90, ζ=0.64, ~7.3% cushioned slow rebound, 66ms stagger) — versatile warm groove suited to many mid/mid-slow pop, R&B, City Pop, healing acoustic/synth-pop, and tender ACG tracks; empirical range: median 3.0–5.4s/line, ≤8% rapid <1.5s steps"},
	{"flow", "smooth elastic wave (k=142, ζ=0.78, 60ms cascade + 8px fluid arc, zero bounce) — steady forward narrative momentum for classic J-Pop/C-Pop, melodic rock, and steady story-driven pop; empirical range: median 2.6–3.8s/line, balanced step cadence"},
	{"bouncy", "playful crisp-bounce (k=165, ζ=0.63, ~7.8% snappy single hop + lively syllable lift) — cute, denpa, idol, upbeat dance-pop, joyful youth/anime OP; empirical range: median 2.2–3.5s/line or p25 ≤2.2s, lively phrasing"},
	{"crisp", "snappy magnetic lock (k=360, ζ=0.90, 14ms tight stagger + 30ms instant focus, zero overshoot) — fast rap, electronic/EDM, intense rock, cyberpunk, rapid-fire vocaloid; empirical range: median ≤2.30s/line, p25 ≤1.60s, ≥22% rapid <1.5s steps, or ≥3.9 vocal units/s"},
	{"gentle", "soft breathing glide (k=68, ζ=0.96, 85ms overdamped float + misty focus) — slow piano/strings ballad, lullaby, classical/poetic lzh, quiet solitude/sorrow; empirical range: median ≥4.55s/line with p25 ≥3.25s, ≤5% rapid steps, or ≥20% held ≥1.5s notes"},
	{"cascade", "cinematic fan-in push (k=162, ζ=0.74, 16px fan arc + 1.7° tilt) — theatrical/musical, jazz/waltz, grand orchestral OST, or songs with dramatic calm-verse-to-surging-chorus contrast; empirical range: step CV ≥0.45 or median/p25 surge ≥1.65x"},
}

var (
	lyricAnnotationFonts = func() map[string]bool {
		fonts := make(map[string]bool, len(lyricAnnotationFontList))
		for _, font := range lyricAnnotationFontList {
			fonts[font.Key] = true
		}
		return fonts
	}()
	lyricAnnotationMotions = func() map[string]bool {
		motions := make(map[string]bool, len(lyricAnnotationMotionList))
		for _, m := range lyricAnnotationMotionList {
			motions[m.Key] = true
		}
		return motions
	}()
	// 短语字形：粗体、斜体、下划线（下划线在演唱时逐字画出）；删除线已去掉（被否定、放弃的词改用 dissolve 消散），旧标注中的 strike 校验时丢弃
	lyricAnnotationStyles = map[string]bool{"bold": true, "italic": true, "underline": true}
)

// normalizeLyricColor 规范化颜色名：旧版名称映射到新色板，不在色板中的返回空字符串（不上色）
func normalizeLyricColor(color string) string {
	if mapped, ok := lyricAnnotationLegacyColors[color]; ok {
		return mapped
	}
	if lyricAnnotationColors[color] {
		return color
	}
	return ""
}

// 生成任务的状态在共享状态中，多副本时各实例都能看到：生成中为执行实例持有的租约（实例退出后最多 lyricAnnotationJobTTL 释放，
// 下次有人来看时重新生成），失败后的冷却期为带过期时间的标记
type lyricAnnotationService struct {
	limiter *llmclient.Limiter
	// complete 调用大模型，测试时可替换
	complete func(ctx context.Context, cfg tools.AIConfig, system, user string) (string, error)
	// hotComments / chorus 生成时拉取热评与网易云副歌片段，可为 nil（测试时不拉取）
	hotComments func(ctx context.Context, id int64) []lyricAnnotationComment
	chorus      func(ctx context.Context, id int64) []dto.MusicChorusDto
	// wordTimed 生成时取 QQ 音乐 / 酷狗的逐字歌词（送去标注的歌词没有逐字时间时，向它借长音），可为 nil
	wordTimed   func(ctx context.Context, id int64) string
	concurrency func() int
	// done 任务结束时调用（测试用），可为 nil
	done     func()
	name     string // 任务状态的键前缀；为空时使用随机前缀（测试中各个实例互不影响）
	initOnce sync.Once
	mu       sync.Mutex // 本实例内「检查是否在生成 → 开始生成」串行；跨实例由租约保证只有一个在生成
}

var lyricAnnotations = &lyricAnnotationService{
	name:    "lyric_annotation",
	limiter: llmclient.DefaultLimiter,
	complete: func(ctx context.Context, cfg tools.AIConfig, system, user string) (string, error) {
		return chatCompletionWithReasoning(ctx, cfg, system, user, lyricAnnotationTemperature, tools.GetAILyricAnnotationThinking())
	},
	hotComments: fetchNCMHotComments,
	chorus:      fetchSongChorus,
	wordTimed:   fetchWordTimedLyric,
	concurrency: tools.GetAISummaryConcurrency,
}

// fetchWordTimedLyric QQ 音乐或酷狗的逐字歌词（QRC，均有缓存；按前端的来源顺序先 QQ 音乐），都没有时为空
func fetchWordTimedLyric(ctx context.Context, id int64) string {
	s := NewMusicService()
	if qq, svcerr := s.cachedQQLyric(ctx, id); svcerr == nil && qq.Format == "qrc" {
		return qq.Lyric
	}
	if kugou, svcerr := s.cachedKugouLyric(ctx, id); svcerr == nil && kugou.Format == "qrc" {
		return kugou.Lyric
	}
	return ""
}

// GetLyricAnnotations 取一首歌的歌词标注；还没有时开始生成并返回 pending，生成后长期有效（仅在管理员手动重新生成或词源更换后重算）
// 全站歌词版本还没有选出时先开始选择、稍等片刻，等不到就返回 pending（前端会轮询），绝不改用其他来源的歌词
func (s *MusicService) GetLyricAnnotations(ctx context.Context, id int64) (*dto.MusicLyricAnnotationsDto, *errs.ServiceError) {
	lines, info, cfg, svcerr := s.prepareLyricAnnotations(withLyricVersionWait(ctx, lyricVersionPollWait), id)
	if svcerr == errLyricVersionPending {
		return &dto.MusicLyricAnnotationsDto{Status: lyricAnnotationStatusPending, Lines: []dto.MusicLyricAnnotationLine{}}, nil
	}
	if svcerr != nil {
		return nil, svcerr
	}
	result, svcerr := lyricAnnotations.get(id, lines, info, cfg)
	if result != nil {
		result.Source = info.Source
	}
	return result, svcerr
}

// RefreshLyricAnnotations 管理员手动重新生成一首歌的歌词标注（忽略有效期与失败冷却），旧结果在新结果生成前继续使用
func (s *MusicService) RefreshLyricAnnotations(ctx context.Context, id int64) (*dto.MusicLyricAnnotationsDto, *errs.ServiceError) {
	lines, info, cfg, svcerr := s.prepareLyricAnnotations(ctx, id)
	if svcerr != nil {
		return nil, svcerr
	}
	if svcerr := checkSiteAIBudget(time.Now()); svcerr != nil {
		return nil, svcerr
	}
	return lyricAnnotations.refresh(id, lines, info, cfg), nil
}

// prepareLyricAnnotations 校验能否为这首歌生成标注，并取出送去标注的歌词文本、上下文（热评在生成时再取）与模型配置
func (s *MusicService) prepareLyricAnnotations(ctx context.Context, id int64) ([]string, lyricAnnotationInfo, tools.AIConfig, *errs.ServiceError) {
	if id <= 0 {
		return nil, lyricAnnotationInfo{}, tools.AIConfig{}, errs.NewBadRequest("invalid_request_parameters")
	}
	cfg := tools.GetAIConfig()
	if !cfg.Configured() {
		return nil, lyricAnnotationInfo{}, cfg, errs.NewNotFound("lyric_annotations_unavailable")
	}
	lines, info, svcerr := s.annotationLines(ctx, id)
	if svcerr != nil {
		return nil, lyricAnnotationInfo{}, cfg, svcerr
	}
	return lines, info, cfg, nil
}

// annotationLines 可以标注的歌曲（见 annotatableTrack）送去标注的歌词文本与上下文；后台手动编辑也用它，不要求配置大模型
func (s *MusicService) annotationLines(ctx context.Context, id int64) ([]string, lyricAnnotationInfo, *errs.ServiceError) {
	track := s.annotatableTrack(ctx, id)
	if track == nil {
		return nil, lyricAnnotationInfo{}, errs.NewNotFound("lyric_annotations_unavailable")
	}
	return s.annotationSource(ctx, track)
}

// annotatableTrack 可以生成标注的歌曲：博客歌单中的歌曲，或公开文章与页面引用的歌曲（取单曲信息，见 music_whitelist.go）；
// 不随登录身份放开，避免消耗过多大模型额度
func (s *MusicService) annotatableTrack(ctx context.Context, id int64) *dto.MusicTrackDto {
	if track := s.playlistTrack(ctx, id); track != nil {
		return track
	}
	if !tools.GetNCMConfig().Configured() || !articleSongReferenced(id) {
		return nil
	}
	song, svcerr := s.GetSong(ctx, id)
	if svcerr != nil {
		return nil
	}
	return &dto.MusicTrackDto{ID: song.ID, Name: song.Name, Artists: song.Artists, Album: song.Album, AlbumPic: song.AlbumPic, Link: song.Link, Duration: song.Duration}
}

// playlistTrack 博客歌单中的这首歌；未配置网易云歌单或歌单取不到时视为不在歌单内（返回 nil）
func (s *MusicService) playlistTrack(ctx context.Context, id int64) *dto.MusicTrackDto {
	if !tools.GetNCMConfig().Configured() {
		return nil
	}
	tracks, svcerr := s.GetPlaylist(ctx)
	if svcerr != nil {
		return nil
	}
	for i := range tracks {
		if tracks[i].ID == id {
			return &tracks[i]
		}
	}
	return nil
}

// annotationSource 送去标注的歌词文本（每行一句，去掉时间标签）与上下文（歌曲信息、逐行中文翻译）：只取全站歌词版本
// （见 music_lyric_version.go：送去标注的行与前端显示这一版本时的行一致，时间与长音也取自它；还没有选出时返回 errLyricVersionPending，
// 绝不改用其他来源）。标注按歌词文本哈希保存，版本更换后文本不同即重新生成，旧版本的标注保留。
// 前端只给逐字歌词叠加特效，全站版本是逐行歌词时不生成（不消耗模型额度）
func (s *MusicService) annotationSource(ctx context.Context, track *dto.MusicTrackDto) ([]string, lyricAnnotationInfo, *errs.ServiceError) {
	version, svcerr := s.siteLyricVersion(ctx, track.ID)
	if svcerr != nil {
		return nil, lyricAnnotationInfo{}, svcerr
	}
	if !version.Lines.WordTimed {
		return nil, lyricAnnotationInfo{}, errs.NewNotFound("lyric_annotations_unavailable")
	}
	info := lyricAnnotationInfo{
		Title:        track.Name,
		Artists:      track.Artists,
		Album:        track.Album,
		Aliases:      track.Aliases,
		Translations: version.Lines.Translations,
		Timed:        version.Lines.Timed,
		Agents:       version.Lines.Agents,
		WordTimed:    version.Lines.WordTimed,
		Source:       version.Lines.Source,
		Duration:     track.Duration,
	}
	return version.Lines.Texts(), info, nil
}

// lyricTextLines 歌词正文（LRC / YRC / QRC）中每一行的文字；跳过元信息、无歌词占位与空行，行数与每行长度有上限
func lyricTextLines(raw string) []string {
	timed := lyricTimedLines(raw, lyricAnnotationMaxLines)
	lines := make([]string, len(timed))
	for i, line := range timed {
		lines[i] = line.Text
	}
	return lines
}

func lyricAnnotationKey(id int64, lines []string) (key, hash string) {
	sum := sha256.Sum256([]byte(strings.Join(lines, "\n")))
	hash = hex.EncodeToString(sum[:])
	return strconv.FormatInt(id, 10) + ":" + hash, hash
}

func (a *lyricAnnotationService) get(id int64, lines []string, info lyricAnnotationInfo, cfg tools.AIConfig) (*dto.MusicLyricAnnotationsDto, *errs.ServiceError) {
	key, hash := lyricAnnotationKey(id, lines)
	var record model.LyricAnnotation
	err := repo.GetDB().Where("song_id = ? AND lyric_hash = ?", id, hash).First(&record).Error
	if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, errs.Internal("failed_to_get_target", err)
	}
	found := err == nil

	a.mu.Lock()
	defer a.mu.Unlock()
	running, coolingDown := a.jobState(key)

	if found {
		data := parseLyricAnnotationData(record.Data)
		result := &dto.MusicLyricAnnotationsDto{Status: lyricAnnotationStatusReady, SongLang: data.SongLang, Font: data.Font, Motion: data.Motion, Intro: data.Intro, Outro: data.Outro, Moments: data.Moments, Spotlights: data.spotlightsFor(lines), Accent: data.Accent, Lines: data.Lines, Sprites: data.Sprites, Singers: data.Singers, Edited: record.EditedAt != nil}
		result.Stale = running
		return result, nil
	}

	if running {
		if partial := a.loadPartial(key, lines); partial != nil {
			return partial, nil
		}
		return &dto.MusicLyricAnnotationsDto{Status: lyricAnnotationStatusPending, Lines: []dto.MusicLyricAnnotationLine{}}, nil
	}
	if coolingDown {
		return nil, errs.NewNotFound("lyric_annotations_failed")
	}
	if svcerr := checkSiteAIBudget(time.Now()); svcerr != nil {
		return nil, svcerr
	}
	a.startLocked(key, id, hash, lines, info, cfg, false)
	return &dto.MusicLyricAnnotationsDto{Status: lyricAnnotationStatusPending, Lines: []dto.MusicLyricAnnotationLine{}}, nil
}

// refresh 强制开始重新生成（已在生成时不重复开始），立即返回 pending；管理员明确要求，覆盖生成开始前的手动编辑
func (a *lyricAnnotationService) refresh(id int64, lines []string, info lyricAnnotationInfo, cfg tools.AIConfig) *dto.MusicLyricAnnotationsDto {
	key, hash := lyricAnnotationKey(id, lines)
	a.mu.Lock()
	defer a.mu.Unlock()
	if running, _ := a.jobState(key); !running {
		a.startLocked(key, id, hash, lines, info, cfg, true)
	}
	return &dto.MusicLyricAnnotationsDto{Status: lyricAnnotationStatusPending, Lines: []dto.MusicLyricAnnotationLine{}}
}

// prefix 共享状态键的前缀
func (a *lyricAnnotationService) prefix() string {
	a.initOnce.Do(func() {
		if a.name == "" {
			a.name = "lyric_annotation_" + utils.Strings.GenerateRandomString(8)
		}
	})
	return a.name
}

func (a *lyricAnnotationService) stateKeys(key string) (job, failed string) {
	return a.prefix() + ":job:" + key, a.prefix() + ":failed:" + key
}

func (a *lyricAnnotationService) partialKey(key string) string {
	return a.prefix() + ":partial:" + key
}

func (a *lyricAnnotationService) savePartial(key string, data lyricAnnotationData) {
	if key == "" {
		return
	}
	if err := sharedstate.SetJSON(a.partialKey(key), data, lyricAnnotationTimeout+time.Minute); err != nil {
		logrus.Warnf("save partial lyric annotation %s: %v", key, err)
	}
}

func (a *lyricAnnotationService) loadPartial(key string, lines []string) *dto.MusicLyricAnnotationsDto {
	if key == "" {
		return nil
	}
	var data lyricAnnotationData
	found, err := sharedstate.GetJSON(a.partialKey(key), &data)
	if err != nil || !found {
		return nil
	}
	if data.Lines == nil {
		data.Lines = []dto.MusicLyricAnnotationLine{}
	}
	return &dto.MusicLyricAnnotationsDto{
		Status:     lyricAnnotationStatusPending,
		SongLang:   data.SongLang,
		Font:       data.Font,
		Motion:     data.Motion,
		Intro:      data.Intro,
		Outro:      data.Outro,
		Moments:    data.Moments,
		Spotlights: data.spotlightsFor(lines),
		Accent:     data.Accent,
		Lines:      data.Lines,
		Singers:    data.Singers,
	}
}

// jobState 这份歌词文本是否正在生成标注（包括在其他实例上）、是否在失败后的冷却期内
func (a *lyricAnnotationService) jobState(key string) (running, coolingDown bool) {
	jobKey, failedKey := a.stateKeys(key)
	values, err := sharedstate.Current().GetMany(jobKey, failedKey)
	if err != nil {
		logrus.Warnf("read lyric annotation state %s: %v", key, err)
		return false, false
	}
	_, running = values[jobKey]
	_, coolingDown = values[failedKey]
	return running, coolingDown
}

// startLocked 开始后台生成任务，调用方须持有 a.mu；其他实例刚好抢先开始时不重复生成。overwrite 见 saveGenerated
func (a *lyricAnnotationService) startLocked(key string, id int64, hash string, lines []string, info lyricAnnotationInfo, cfg tools.AIConfig, overwrite bool) {
	jobKey, failedKey := a.stateKeys(key)
	lease, err := sharedstate.AcquireLease(jobKey, lyricAnnotationJobTTL)
	if err != nil || lease == nil {
		if err != nil {
			logrus.Warnf("start lyric annotation %s: %v", key, err)
		}
		return
	}
	_ = sharedstate.Current().Delete(failedKey)
	go a.run(lease, key, id, hash, lines, info, cfg, overwrite)
}

func (a *lyricAnnotationService) run(lease *sharedstate.Lease, key string, id int64, hash string, lines []string, info lyricAnnotationInfo, cfg tools.AIConfig, overwrite bool) {
	_ = a.execute(lease, key, id, hash, lines, info, cfg, overwrite)
}

// execute 持有任务租约生成并保存一首歌的标注，结束时释放租约；失败时先记下冷却期（期间读者访问不自动重试）再释放，
// 查询方不会在两者之间看到「没有在生成」而立即重试。结果因手动编辑或删除而不写回（errLyricAnnotationEdited / errLyricAnnotationDeleted）不算失败
func (a *lyricAnnotationService) execute(lease *sharedstate.Lease, key string, id int64, hash string, lines []string, info lyricAnnotationInfo, cfg tools.AIConfig, overwrite bool) (err error) {
	startedAt := time.Now()
	defer func() {
		if r := recover(); r != nil {
			logrus.Errorf("lyric annotation panic for song %d: %v", id, r)
			err = fmt.Errorf("panic: %v", r)
		}
		if err != nil && !errors.Is(err, errLyricAnnotationEdited) && !errors.Is(err, errLyricAnnotationDeleted) {
			_, failedKey := a.stateKeys(key)
			if setErr := sharedstate.Current().Set(failedKey, "1", lyricAnnotationRetryAfter); setErr != nil {
				logrus.Warnf("save lyric annotation failure %s: %v", key, setErr)
			}
		}
		_ = sharedstate.Current().Delete(a.partialKey(key))
		lease.Release()
		if a.done != nil {
			a.done()
		}
	}()

	// 热评、副歌与借长音并行拉取，互相不阻塞；每次模型调用各自排队等待并发名额（见 generateWithPartial）
	ctx, cancel := context.WithTimeout(context.Background(), lyricAnnotationTimeout)
	defer cancel()
	var (
		wg        sync.WaitGroup
		comments  []lyricAnnotationComment
		chorus    []dto.MusicChorusDto
		wordTimed string
	)
	if a.hotComments != nil {
		wg.Add(1)
		go func() {
			defer wg.Done()
			comments = a.hotComments(ctx, id)
		}()
	}
	if a.chorus != nil {
		wg.Add(1)
		go func() {
			defer wg.Done()
			chorus = a.chorus(ctx, id)
		}()
	}
	if a.wordTimed != nil && !info.WordTimed {
		wg.Add(1)
		go func() {
			defer wg.Done()
			wordTimed = a.wordTimed(ctx, id)
		}()
	}
	wg.Wait()
	if a.hotComments != nil {
		info.Comments = comments
	}
	if a.chorus != nil {
		info.Chorus = chorusLineRanges(info.Timed, chorus)
	}
	if a.wordTimed != nil && !info.WordTimed {
		info.Timed = borrowHeldNotes(info.Timed, wordTimed)
	}
	if info.VisualTheme == "" {
		info.VisualTheme = lookupLyricDirectorVisualTheme(id, lines)
	}
	if info.BPM <= 0 {
		info.BPM = lookupCachedSongBPM(id)
	}
	raw, err := a.generateWithPartial(key, id, cfg, info, lines)
	if err != nil {
		logrus.Warnf("lyric annotation failed for song %d: %v", id, err)
		return err
	}
	annotated, err := sanitizeLyricAnnotations(lines, info.Comments, raw)
	if err != nil {
		logrus.Warnf("lyric annotation for song %d is invalid: %v", id, err)
		return err
	}
	if annotated.Motion == "" {
		annotated.Motion = suggestHeuristicLyricMotion(info)
	}
	data, _ := json.Marshal(annotated)
	record := &model.LyricAnnotation{SongID: id, LyricHash: hash, Data: string(data), Model: cfg.Model, Source: info.Source, Phrases: lyricAnnotationPhraseCount(annotated.Lines), CreatedAt: time.Now()}
	preserveManualMotion, err := a.saveGenerated(record, &annotated, startedAt, overwrite)
	if err != nil {
		if errors.Is(err, errLyricAnnotationEdited) || errors.Is(err, errLyricAnnotationDeleted) {
			logrus.Infof("lyric annotation for song %d discarded: %v", id, err)
		} else {
			logrus.Errorf("save lyric annotation for song %d failed: %v", id, err)
		}
		return err
	}
	if !preserveManualMotion && annotated.Motion != "" {
		syncLyricMotionFromAnnotation(id, hash, info.Source, cfg.Model, annotated.Motion)
	}
	return nil
}

const (
	// 写回生成结果与批量删除互斥的锁：持有上限与等待上限
	lyricAnnotationWriteLockTTL  = 30 * time.Second
	lyricAnnotationWriteLockWait = 30 * time.Second
	// 删除记录保留多久：生成开始后被删除的歌曲，结果不写回；须长于一次生成可能的耗时
	lyricAnnotationDeletedTTL = time.Hour
)

var (
	// errLyricAnnotationEdited 这份标注手动编辑过（不覆盖时），或在生成期间被手动编辑：生成结果不写回，以手动编辑为准
	errLyricAnnotationEdited = errors.New("lyric annotation edited")
	// errLyricAnnotationDeleted 生成期间管理员删除了这首歌的标注：生成结果不写回
	errLyricAnnotationDeleted = errors.New("lyric annotation deleted")
)

func (a *lyricAnnotationService) writeLockKey() string { return a.prefix() + ":write" }
func (a *lyricAnnotationService) deletedKey() string   { return a.prefix() + ":deleted" }

// saveGenerated 写回生成结果（见 docs/music-player-spec.md 7.2b「手动编辑」）：
//   - 与批量删除互斥（共享状态中的锁）：生成开始后这首歌的标注被删除时不写回（errLyricAnnotationDeleted）
//   - 已有记录时只覆盖没有手动编辑过的；overwrite（管理员明确要求重新生成：单首「AI 重新生成」或批量勾选覆盖）时也覆盖
//     生成开始前的手动编辑。生成期间保存的手动编辑一律保留（errLyricAnnotationEdited），由数据库条件保证，不依赖事先检查
func (a *lyricAnnotationService) saveGenerated(record *model.LyricAnnotation, annotated *lyricAnnotationData, startedAt time.Time, overwrite bool) (bool, error) {
	ctx, cancel := context.WithTimeout(context.Background(), lyricAnnotationWriteLockWait)
	defer cancel()
	release, err := sharedstate.Lock(ctx, a.writeLockKey(), lyricAnnotationWriteLockTTL)
	if err != nil {
		return false, err
	}
	defer release()
	var deleted map[int64]int64
	if _, err := sharedstate.GetJSON(a.deletedKey(), &deleted); err != nil {
		return false, err
	}
	if at, ok := deleted[record.SongID]; ok && at >= startedAt.UnixNano() {
		return false, errLyricAnnotationDeleted
	}
	preserveManualMotion := false
	var existingMotion model.LyricMotion
	if repo.GetDB().Where("song_id = ? AND lyric_hash = ?", record.SongID, record.LyricHash).First(&existingMotion).Error == nil {
		if existingMotion.Model == "manual" && lyricAnnotationMotions[existingMotion.Motion] && (!overwrite || existingMotion.UpdatedAt.After(startedAt)) {
			preserveManualMotion = true
			if annotated != nil && annotated.Motion != existingMotion.Motion {
				annotated.Motion = existingMotion.Motion
				if raw, mErr := json.Marshal(annotated); mErr == nil {
					record.Data = string(raw)
				}
			}
		}
	}
	condition := clause.Expr{SQL: "lyric_annotations.edited_at IS NULL"}
	if overwrite {
		condition = clause.Expr{SQL: "(lyric_annotations.edited_at IS NULL OR lyric_annotations.edited_at <= ?)", Vars: []any{startedAt}}
	}
	// 覆盖时清空 edited_at（重新生成后不再算手动编辑）
	upsert := clause.OnConflict{
		Columns:   []clause.Column{{Name: "song_id"}, {Name: "lyric_hash"}},
		DoUpdates: clause.AssignmentColumns([]string{"data", "model", "source", "phrases", "created_at", "edited_at"}),
		Where:     clause.Where{Exprs: []clause.Expression{condition}},
	}
	result := repo.GetDB().Clauses(upsert).Create(record)
	if result.Error != nil {
		return false, result.Error
	}
	if result.RowsAffected == 0 {
		return false, errLyricAnnotationEdited
	}
	return preserveManualMotion, nil
}

// deleteSongs 删除这些歌曲所有歌词版本的标注，返回删除了标注的歌曲数与记录数。与写回生成结果互斥，并记下删除时间：
// 正在进行的生成（读者触发、单首或批量重新生成）结束后不再把结果写回
func (a *lyricAnnotationService) deleteSongs(ctx context.Context, ids []int64) (songs, records int64, err error) {
	release, err := sharedstate.Lock(ctx, a.writeLockKey(), lyricAnnotationWriteLockTTL)
	if err != nil {
		return 0, 0, err
	}
	defer release()
	deleted := map[int64]int64{}
	if _, err := sharedstate.GetJSON(a.deletedKey(), &deleted); err != nil {
		return 0, 0, err
	}
	now := time.Now()
	for id, at := range deleted {
		if now.Sub(time.Unix(0, at)) > lyricAnnotationDeletedTTL {
			delete(deleted, id)
		}
	}
	for _, id := range ids {
		deleted[id] = now.UnixNano()
	}
	if err := sharedstate.SetJSON(a.deletedKey(), deleted, lyricAnnotationDeletedTTL); err != nil {
		return 0, 0, err
	}
	db := repo.GetDB().WithContext(ctx)
	if err := db.Model(&model.LyricAnnotation{}).Where("song_id IN ?", ids).Distinct("song_id").Count(&songs).Error; err != nil {
		return 0, 0, err
	}
	result := db.Where("song_id IN ?", ids).Delete(&model.LyricAnnotation{})
	if result.Error == nil {
		_ = db.Where("song_id IN ?", ids).Delete(&model.LyricMotion{}).Error
	}
	return songs, result.RowsAffected, result.Error
}

// lyricAnnotationPhraseCount 各行短语的总数（写入时存到 phrases 列，后台列表不读 Data）
func lyricAnnotationPhraseCount(lines []dto.MusicLyricAnnotationLine) int {
	count := 0
	for _, line := range lines {
		count += len(line.Phrases)
	}
	return count
}

// lyricAnnotationWaitPoll 批量任务等待同一首歌的另一次生成结束时，查询状态的间隔
var lyricAnnotationWaitPoll = 2 * time.Second

// errLyricAnnotationFailed 等待的另一次生成（其他实例或读者触发的）没有成功
var errLyricAnnotationFailed = errors.New("lyric annotation failed")

// regenerate 同步重新生成一首歌的标注（批量任务用）：与后台任务共用同一个任务租约，这份歌词已经在生成时等它结束，
// 以它的结果为准（成功即算完成，不重复调用模型）。overwrite 见 saveGenerated
func (a *lyricAnnotationService) regenerate(ctx context.Context, id int64, lines []string, info lyricAnnotationInfo, cfg tools.AIConfig, overwrite bool) error {
	key, hash := lyricAnnotationKey(id, lines)
	jobKey, failedKey := a.stateKeys(key)
	for {
		lease, err := sharedstate.AcquireLease(jobKey, lyricAnnotationJobTTL)
		if err != nil {
			return err
		}
		if lease != nil {
			_ = sharedstate.Current().Delete(failedKey)
			return a.execute(lease, key, id, hash, lines, info, cfg, overwrite)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(lyricAnnotationWaitPoll):
		}
		if running, coolingDown := a.jobState(key); !running {
			if coolingDown {
				return errLyricAnnotationFailed
			}
			return nil
		}
	}
}

// sanitizeLyricAnnotations 校验模型输出：行号必须存在、短语必须是该行原文的连续片段（忽略空白、标点与大小写）、
// 情绪、特效、颜色与场景只能取允许的值（旧版颜色名映射到新色板，未知颜色与场景丢弃，场景全曲最多 4 处），每行最多 2 个短语，全曲短语总数有上限；只合并同一行号的标注
// lyricAnnotationData 保存到数据库的标注结果（旧版记录只有 lines 数组，读取时兼容）
type lyricAnnotationData struct {
	Outro           *dto.MusicLyricAnnotationComment    `json:"outro,omitempty"`
	LegacySpotlight *dto.MusicLyricAnnotationSpotlight  `json:"spotlight,omitempty"`
	SongLang        string                              `json:"song_lang,omitempty"`
	Font            string                              `json:"font,omitempty"`
	Motion          string                              `json:"motion,omitempty"`
	Intro           string                              `json:"intro,omitempty"`
	Accent          string                              `json:"accent,omitempty"`
	Moments         []dto.MusicLyricAnnotationMoment    `json:"moments,omitempty"`
	Spotlights      []dto.MusicLyricAnnotationSpotlight `json:"spotlight_lines,omitempty"`
	Lines           []dto.MusicLyricAnnotationLine      `json:"lines"`
	Sprites         []dto.MusicLyricSprite              `json:"sprites,omitempty"`
	Singers         []dto.MusicLyricAnnotationSinger    `json:"singers,omitempty"`
	// 旧版聚光灯：只记句子（每次出现都放大），或更早的只有一句的一次出现；读取后由 spotlightsFor 按歌词换算
	LegacySpotlightTexts []string `json:"spotlights,omitempty"`
}

// spotlightsFor 聚光灯的各处出现：新版直接使用；旧版只记句子的展开为这句在歌词中的每一次出现（旧版的效果，合计不超过
// lyricAnnotationMaxSpotlightLines 处，后台编辑器读回再保存时才能通过校验），更早的单句保留原来那一次
func (d lyricAnnotationData) spotlightsFor(lines []string) []dto.MusicLyricAnnotationSpotlight {
	if len(d.Spotlights) > 0 {
		return d.Spotlights
	}
	var spots []dto.MusicLyricAnnotationSpotlight
	for _, text := range d.LegacySpotlightTexts {
		count := 0
		for _, line := range lines {
			if line == text && len(spots) < lyricAnnotationMaxSpotlightLines {
				spots = append(spots, dto.MusicLyricAnnotationSpotlight{Text: text, Occurrence: count})
				count++
			}
		}
	}
	if len(spots) == 0 && d.LegacySpotlight != nil && d.LegacySpotlight.Text != "" {
		spots = append(spots, *d.LegacySpotlight)
	}
	return spots
}

// parseLyricAnnotationData 读取保存的标注：新版为对象，旧版为 lines 数组
func parseLyricAnnotationData(data string) lyricAnnotationData {
	result := lyricAnnotationData{Lines: []dto.MusicLyricAnnotationLine{}}
	trimmed := strings.TrimSpace(data)
	var err error
	if strings.HasPrefix(trimmed, "[") {
		err = json.Unmarshal([]byte(trimmed), &result.Lines)
	} else {
		err = json.Unmarshal([]byte(trimmed), &result)
	}
	if err != nil || result.Lines == nil {
		result.Lines = []dto.MusicLyricAnnotationLine{}
	}
	normalizeLegacyLyricLines(result.Lines)
	normalizeLegacyLyricSingers(&result.Singers)
	return result
}

func normalizeLegacyLyricSingers(singers *[]dto.MusicLyricAnnotationSinger) {
	if singers == nil || len(*singers) == 0 {
		return
	}
	kept := (*singers)[:0]
	for _, s := range *singers {
		s.ID = strings.TrimSpace(s.ID)
		s.Color = normalizeLyricColor(s.Color)
		if s.ID == "" || (s.Name == "" && s.Color == "") {
			continue
		}
		kept = append(kept, s)
	}
	if len(kept) == 0 {
		*singers = nil
		return
	}
	*singers = kept
}

// normalizeLegacyLyricLines 兼容旧版标注：旧版颜色名映射到新色板，已下线的内置粒子场景（如 bokeh）与字形（删除线 strike）去掉。
// 读取时统一处理（播放器、后台编辑器与保存时保留的旧数据都经过这里），否则编辑器读回旧值再保存会被校验拒绝
func normalizeLegacyLyricLines(lines []dto.MusicLyricAnnotationLine) {
	for i := range lines {
		if lines[i].Scene != "" && !strings.HasPrefix(lines[i].Scene, "custom:") && !lyricAnnotationScenes[lines[i].Scene] {
			lines[i].Scene = ""
			lines[i].SceneColor = ""
			lines[i].SceneLines = 0
		} else {
			lines[i].SceneColor = normalizeLyricColor(lines[i].SceneColor)
		}
		for j := range lines[i].Phrases {
			phrase := &lines[i].Phrases[j]
			phrase.Color = normalizeLyricColor(phrase.Color)
			phrase.Styles = slices.DeleteFunc(phrase.Styles, func(style string) bool { return !lyricAnnotationStyles[style] })
			if len(phrase.Styles) == 0 {
				phrase.Styles = nil
			}
		}
	}
}

// lyricSpotlightLines 聚光灯的各处：按模型给出的行号取原文与第几次出现（同一句重复时只放大选中的那几次）；
// 行号无效、重复的丢弃，不同的句子最多 lyricAnnotationMaxSpotlights 句、合计最多 lyricAnnotationMaxSpotlightLines 处
func lyricSpotlightLines(lines []string, indices []int) []dto.MusicLyricAnnotationSpotlight {
	var spots []dto.MusicLyricAnnotationSpotlight
	texts := map[string]bool{}
	for _, i := range indices {
		if len(spots) >= lyricAnnotationMaxSpotlightLines {
			break
		}
		if i < 0 || i >= len(lines) || strings.TrimSpace(lines[i]) == "" {
			continue
		}
		spot := dto.MusicLyricAnnotationSpotlight{Text: lines[i], Occurrence: lyricOccurrence(lines, i)}
		if slices.Contains(spots, spot) || (!texts[spot.Text] && len(texts) >= lyricAnnotationMaxSpotlights) {
			continue
		}
		texts[spot.Text] = true
		spots = append(spots, spot)
	}
	return spots
}

// lyricOccurrence 第 i 行的文字在它之前出现过几次（即这一行是这句的第几次出现，从 0 开始）
func lyricOccurrence(lines []string, i int) int {
	count := 0
	for j := 0; j < i; j++ {
		if lines[j] == lines[i] {
			count++
		}
	}
	return count
}

// lyricSceneLines 场景的持续行数：结束行号 until 减开始行号 start 再加一，限制在 1～lyricAnnotationMaxSceneLines；
// 没有给出或早于开始行时为 0（由播放器按默认行数结束）
func lyricSceneLines(start int, until *int) int {
	if until == nil || *until < start {
		return 0
	}
	return min(*until-start+1, lyricAnnotationMaxSceneLines)
}

// sanitizeLyricAccent 主题色只接受 #rrggbb（模型可自由选色），统一为小写；无效时为空（前端回退到封面主色）
func sanitizeLyricAccent(accent string) string {
	accent = strings.ToLower(strings.TrimSpace(accent))
	if !lyricAccentPattern.MatchString(accent) {
		return ""
	}
	return accent
}

func sanitizeLyricAnnotations(lines []string, comments []lyricAnnotationComment, raw string) (lyricAnnotationData, error) {
	start, end := strings.Index(raw, "{"), strings.LastIndex(raw, "}")
	if start < 0 || end <= start {
		return lyricAnnotationData{}, errors.New("no json object in response")
	}
	// theme 与 direction 是 SOP 中先写下的分析，只用于引导模型，不保存
	var parsed struct {
		SongLang     string               `json:"song_lang"`
		Font         string               `json:"font"`
		Motion       string               `json:"motion"`
		Spotlights   []int                `json:"spotlights"` // 聚光灯的行号（选定的那几次出现）
		Accent       string               `json:"accent"`     // 主题色 #rrggbb
		Sprites      []lyricSpriteRequest `json:"sprites"`
		Singers      json.RawMessage      `json:"singers"`
		Intro        string               `json:"intro"`
		OutroComment int                  `json:"outro_comment"`
		Moments      []struct {
			I       int    `json:"i"`
			Comment int    `json:"comment"`
			Text    string `json:"text"`
		} `json:"moments"`
		Imagery []struct {
			Text   string `json:"text"`
			Effect string `json:"effect"`
			Color  string `json:"color"`
		} `json:"imagery"`
		Lines []struct {
			I           int    `json:"i"`
			Mood        string `json:"mood"`
			Chorus      bool   `json:"chorus"`
			ChorusStart bool   `json:"chorus_start"`
			Scene       string `json:"scene"`
			SceneColor  string `json:"scene_color"`
			SceneUntil  *int   `json:"scene_until"` // 场景停留到的最后一行的行号（含）
			Phrases     []struct {
				Text   string   `json:"text"`
				Effect string   `json:"effect"`
				Color  string   `json:"color"`
				Font   string   `json:"font"`
				Styles []string `json:"styles"`
			} `json:"phrases"`
		} `json:"lines"`
	}
	if err := json.Unmarshal([]byte(raw[start:end+1]), &parsed); err != nil {
		return lyricAnnotationData{}, err
	}

	// 每行最多 3 个短语，总数上限只防止异常输出（太紧会砍掉歌尾副歌的短语）
	maxPhrases := len(lines)*2 + 6
	phraseCount := 0
	// 同一意象全曲一致：规划的意象对照表优先，其次是同一短语第一次出现时的特效与颜色
	styles := map[string]dto.MusicLyricAnnotationPhrase{}
	for _, item := range parsed.Imagery {
		if key := normalizeLyricMatch(item.Text); key != "" && lyricAnnotationEffects[item.Effect] {
			styles[key] = dto.MusicLyricAnnotationPhrase{Effect: item.Effect, Color: normalizeLyricColor(item.Color)}
		}
	}
	specialCount := map[string]int{}
	sceneCount := 0
	// 自定义粒子：先校验，行的 custom:<name> 场景指向被丢弃的粒子时改用它的备用场景
	sprites, spriteFallbacks := sanitizeLyricSprites(parsed.Sprites)
	// 先解析全曲统一字体；短语级字体仅允许与全曲字体不同的至多 1 种强调字体，防止多段混用不同字体
	font := ""
	if lyricAnnotationFonts[parsed.Font] {
		font = parsed.Font
	}
	motion := ""
	if m := strings.ToLower(strings.TrimSpace(parsed.Motion)); lyricAnnotationMotions[m] {
		motion = m
	}
	accentFont := ""
	phraseFontCount := 0
	result := []dto.MusicLyricAnnotationLine{}
	byIndex := map[int]int{}
	counts := map[string]int{}
	occurrences := make([]int, len(lines))
	for i, text := range lines {
		occurrences[i] = counts[text]
		counts[text]++
	}
	for _, item := range parsed.Lines {
		if item.I < 0 || item.I >= len(lines) {
			continue
		}
		text := lines[item.I]
		index, seen := byIndex[item.I]
		if !seen {
			result = append(result, dto.MusicLyricAnnotationLine{Text: text, Phrases: []dto.MusicLyricAnnotationPhrase{}})
			index = len(result) - 1
			byIndex[item.I] = index
		}
		line := &result[index]
		line.Occurrence = &occurrences[item.I]
		if line.Mood == "" && lyricAnnotationMoods[item.Mood] {
			line.Mood = item.Mood
		}
		line.Chorus = line.Chorus || item.Chorus || item.ChorusStart
		line.ChorusStart = line.ChorusStart || item.ChorusStart
		if scene := lyricSpriteScene(item.Scene, sprites, spriteFallbacks); line.Scene == "" && scene != "" && sceneCount < lyricAnnotationMaxScenes {
			line.Scene = scene
			line.SceneColor = normalizeLyricColor(item.SceneColor)
			line.SceneLines = lyricSceneLines(item.I, item.SceneUntil)
			sceneCount++
		}
		normalizedLine := normalizeLyricMatch(text)
		for _, phrase := range item.Phrases {
			phraseText := strings.TrimSpace(phrase.Text)
			normalized := normalizeLyricMatch(phraseText)
			if normalized == "" || utf8.RuneCountInString(phraseText) > lyricAnnotationMaxPhraseRune || !strings.Contains(normalizedLine, normalized) {
				continue
			}
			if len(line.Phrases) >= lyricAnnotationMaxPerLine || phraseCount >= maxPhrases {
				break
			}
			duplicate := false
			for _, existing := range line.Phrases {
				duplicate = duplicate || normalizeLyricMatch(existing.Text) == normalized
			}
			if duplicate {
				continue
			}
			effect, color := phrase.Effect, normalizeLyricColor(phrase.Color)
			if !lyricAnnotationEffects[effect] {
				effect = "swell"
			}
			// 重复演唱的行可随编排改变动效，不能被第一次的颜色和动效覆盖。
			if style, ok := styles[normalized]; ok && counts[text] == 1 {
				effect, color = style.Effect, style.Color
			} else {
				// 消散、破碎、流光、心跳是点睛之笔，全曲每种最多几处，超出的换成相近的常规特效
				if fallback, special := lyricAnnotationSpecialEffects[effect]; special {
					if specialCount[effect] >= lyricAnnotationMaxSpecialEffect {
						effect = fallback
					} else {
						specialCount[effect]++
					}
				}
				if counts[text] == 1 {
					styles[normalized] = dto.MusicLyricAnnotationPhrase{Effect: effect, Color: color}
				}
			}
			annotated := dto.MusicLyricAnnotationPhrase{Text: phraseText, Effect: effect, Color: color}
			if pf := phrase.Font; lyricAnnotationFonts[pf] && pf != font && (accentFont == "" || pf == accentFont) && phraseFontCount < lyricAnnotationMaxPhraseFonts {
				accentFont = pf
				annotated.Font = pf
				phraseFontCount++
			}
			for _, style := range phrase.Styles {
				if lyricAnnotationStyles[style] && !slices.Contains(annotated.Styles, style) {
					annotated.Styles = append(annotated.Styles, style)
				}
			}
			line.Phrases = append(line.Phrases, annotated)
			phraseCount++
		}
	}
	// 去掉没有任何标注的行
	kept := result[:0]
	for _, line := range result {
		if line.Mood != "" || line.Chorus || line.Scene != "" || len(line.Phrases) > 0 {
			kept = append(kept, line)
		}
	}
	songLang := validateSongLangWithTexts(parsed.SongLang, lines)
	data := lyricAnnotationData{SongLang: songLang, Font: font, Motion: motion, Intro: sanitizeLyricIntro(parsed.Intro), Lines: kept, Sprites: lyricUsedSprites(sprites, kept)}
	// outro_comment 为热评在提示词中的编号（从 1 开始），超出范围时不展示
	usedComments := map[int]bool{}
	if n := parsed.OutroComment; n >= 1 && n <= len(comments) {
		data.Outro = &dto.MusicLyricAnnotationComment{Content: comments[n-1].Content, Liked: comments[n-1].Liked}
		usedComments[n] = true
	}
	data.Moments = sanitizeLyricMoments(lines, comments, parsed.Moments, usedComments)
	data.Spotlights = lyricSpotlightLines(lines, parsed.Spotlights)
	data.Accent = sanitizeLyricAccent(parsed.Accent)
	data.Singers = sanitizeLyricSingers(parsed.Singers)
	return data, nil
}

func sanitizeLyricSingerName(name string) string {
	name = strings.TrimSpace(whitespaceRe.ReplaceAllString(name, " "))
	name = strings.Trim(name, "\"'“”「」『』 ")
	if runes := []rune(name); len(runes) > lyricAnnotationMaxSingerRunes {
		name = string(runes[:lyricAnnotationMaxSingerRunes])
	}
	return name
}

// sanitizeLyricSingers 校验模型输出的多声部视觉信息（兼容对象 {"v1":{"name":"","color":"sky"}} 与数组两种格式），
// 过滤非法 id、未知颜色与全空项，按 id 排序，最多保留 lyricAnnotationMaxSingers 个；无有效项时返回 nil
func sanitizeLyricSingers(raw json.RawMessage) []dto.MusicLyricAnnotationSinger {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return nil
	}
	var candidates []dto.MusicLyricAnnotationSinger
	switch trimmed[0] {
	case '{':
		var obj map[string]struct {
			Name  string `json:"name"`
			Color string `json:"color"`
		}
		if json.Unmarshal([]byte(trimmed), &obj) != nil {
			return nil
		}
		for id, val := range obj {
			candidates = append(candidates, dto.MusicLyricAnnotationSinger{ID: id, Name: val.Name, Color: val.Color})
		}
	case '[':
		if json.Unmarshal([]byte(trimmed), &candidates) != nil {
			return nil
		}
	default:
		return nil
	}
	byID := map[string]dto.MusicLyricAnnotationSinger{}
	for _, c := range candidates {
		id := strings.TrimSpace(c.ID)
		if !lyricSingerIDPattern.MatchString(id) {
			continue
		}
		name := sanitizeLyricSingerName(c.Name)
		color := normalizeLyricColor(strings.TrimSpace(c.Color))
		if name == "" && color == "" {
			continue
		}
		if prev, seen := byID[id]; seen {
			if prev.Name == "" {
				prev.Name = name
			}
			if prev.Color == "" {
				prev.Color = color
			}
			byID[id] = prev
			continue
		}
		byID[id] = dto.MusicLyricAnnotationSinger{ID: id, Name: name, Color: color}
	}
	if len(byID) == 0 {
		return nil
	}
	ids := make([]string, 0, len(byID))
	for id := range byID {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	if len(ids) > lyricAnnotationMaxSingers {
		ids = ids[:lyricAnnotationMaxSingers]
	}
	out := make([]dto.MusicLyricAnnotationSinger, len(ids))
	for i, id := range ids {
		out[i] = byID[id]
	}
	return out
}

// sanitizeLyricMoments 关键节点的「时刻」：行号必须存在、每行最多一个、最多 lyricAnnotationMaxMoments 个，按行号排序；
// 优先使用热评（编号有效且没被用过），否则使用模型写的旁白；同一条热评不重复使用（含尾奏）
func sanitizeLyricMoments(lines []string, comments []lyricAnnotationComment, items []struct {
	I       int    `json:"i"`
	Comment int    `json:"comment"`
	Text    string `json:"text"`
}, usedComments map[int]bool,
) []dto.MusicLyricAnnotationMoment {
	type moment struct {
		value dto.MusicLyricAnnotationMoment
		index int
	}
	var picked []moment
	usedLines := map[int]bool{}
	for _, item := range items {
		if len(picked) >= lyricAnnotationMaxMoments {
			break
		}
		if item.I < 0 || item.I >= len(lines) || usedLines[item.I] {
			continue
		}
		value := dto.MusicLyricAnnotationMoment{Text: lines[item.I]}
		if n := item.Comment; n >= 1 && n <= len(comments) && !usedComments[n] {
			value.Content, value.Liked, value.Source = comments[n-1].Content, comments[n-1].Liked, "comment"
			usedComments[n] = true
		} else if text := sanitizeLyricIntro(item.Text); text != "" {
			value.Content, value.Source = text, "ai"
		} else {
			continue
		}
		// 这一行的文字在第几次出现（副歌常有重复的行，前端按文字匹配到第几次出现的那一行）
		for i := 0; i < item.I; i++ {
			if lines[i] == lines[item.I] {
				value.Occurrence++
			}
		}
		usedLines[item.I] = true
		picked = append(picked, moment{index: item.I, value: value})
	}
	if len(picked) == 0 {
		return nil
	}
	sort.Slice(picked, func(a, b int) bool { return picked[a].index < picked[b].index })
	result := make([]dto.MusicLyricAnnotationMoment, len(picked))
	for i, item := range picked {
		result[i] = item.value
	}
	return result
}

// sanitizeLyricIntro 导语：合并空白、去掉首尾引号，过长时截断
func sanitizeLyricIntro(intro string) string {
	intro = strings.TrimSpace(whitespaceRe.ReplaceAllString(intro, " "))
	intro = strings.Trim(intro, "\"'“”「」『』 ")
	if runes := []rune(intro); len(runes) > lyricAnnotationMaxIntroRunes {
		intro = string(runes[:lyricAnnotationMaxIntroRunes]) + "…"
	}
	return intro
}
