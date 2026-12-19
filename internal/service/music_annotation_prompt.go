package service

import "strings"

// 歌词标注的提示词（见 docs/music-player-spec.md 7.2b）：全曲规划与逐段标注各用一份系统提示词，只放本任务需要的规则，
// 色板、粒子场景与字体由数据表生成（与前端保持一致）。用户消息中的标签也放在这里，与系统提示词使用同一种语言。
// 使用英文：实测（music_annotation_eval_test.go，8 首歌）比同内容的中文版盲评胜率 62.5%、输出 token 少约 31%、耗时少约 18%，
// 且不会像中文版那样从中文翻译里取短语；导语与时刻的文字仍要求用简体中文。
// 写法参考 Anthropic 的提示词建议：规则附上原因（模型知道为什么才能举一反三）、尽量说「怎么做」而不是「不要做什么」、输入用 XML 标签分块、要做的事放在用户消息最后

// lyricAnnotationLocale 一种语言的提示词：两个任务的系统提示词，以及用户消息里的各个标签（含 fmt 占位符的按注释中的顺序填写）
type lyricAnnotationLocale struct {
	PlanPrompt  string
	LinesPrompt string
	// 画自定义粒子图标的系统提示词；用户消息中的意象与歌词标签
	SpritePrompt               string
	SpriteSubject, SpriteLyric string

	// 用户消息的各部分用 XML 标签包住（Anthropic 的提示词建议：不同类型的输入分块标出，模型更不容易混淆）：歌曲信息的开始与结束标签、各字段、导演视觉基调建议与预处理行推进时速参考
	SongInfo, SongEnd, Title, Artists, Album, Aliases, VisualTheme, AudioTempo, LinePace string
	// 热评的开始与结束标签；一条热评：序号、内容、点赞数
	Comments, CommentsEnd, Comment string
	// 网易云高潮片段在歌词行末的标记：片段开始、片段结束
	ClimaxStart, ClimaxEnd string
	// 歌词的开始与结束标签，有翻译 / 有长音时追加的说明；翻译：译文；长音：音节、秒数、句尾标记
	Lyrics, LyricsEnd, TranslationNote, HeldNote, Translation, Held, HeldTail string
	// 歌词结构（见 music_annotation_structure.go），各自出现时追加说明：每行唱多久（秒数）、重复行（组号）、署名行、
	// 对唱（第二位歌手、合唱）、背景人声（文字）、没有人唱的时段（单独一行：前奏、间奏、尾奏的秒数）
	DurationNote, Duration, RepeatNote, Repeat, RepeatVaried, CreditNote, Credit string
	SingerNote, SingerSecond, SingerTogether, BackgroundNote, Background         string
	VocalNote, VocalKnown, VocalPart                                             string
	GapNote, Intro, Break, Outro                                                 string
	// 逐段标注：全曲规划的开始与结束标签、主题、方向、全曲字体、意象标题、一个意象（原文、特效、颜色）、不上色
	Plan, PlanEnd, Theme, Direction, Font, Imagery, ImageryItem, NoColor string
	// 本段已标注的行（标题、一行：行号与标注）、副歌起点、副歌、情绪、聚光灯
	Marks, Mark, ChorusStart, ChorusLine, Mood, Spotlight string
	// 本次标注范围（放在用户消息最后，作为要做的事）：起止行号、段数
	Range string
}

// lyricAnnotationText 当前使用的提示词语言
var lyricAnnotationText = lyricAnnotationEN

var lyricAnnotationEN = lyricAnnotationLocale{
	PlanPrompt:   fillLyricAnnotationPrompt(lyricAnnotationENHead + lyricAnnotationENPlan),
	LinesPrompt:  fillLyricAnnotationPrompt(lyricAnnotationENHead + lyricAnnotationENLines),
	SpritePrompt: fillLyricAnnotationPrompt(lyricAnnotationENSprite), SpriteSubject: "Image: ", SpriteLyric: "Lyric: ",

	SongInfo: "<song>\n", SongEnd: "</song>\n", Title: "Title: ", Artists: "Artists: ", Album: "Album: ", Aliases: "Aliases / description: ", VisualTheme: "Director visual theme suggestion: ", AudioTempo: "Audio tempo: ", LinePace: "Line progression pace: ",
	Comments: "\n<listener_comments>\n", CommentsEnd: "</listener_comments>\n", Comment: "%d. %s (%d likes)\n",
	ClimaxStart: "　〔climax starts〕", ClimaxEnd: "　〔climax ends〕",
	Lyrics: "\n<lyrics>\n", LyricsEnd: "</lyrics>\n",
	TranslationNote: "〔译：…〕 is a Chinese translation, for understanding only.\n", HeldNote: "〔held: …〕 marks a long-held syllable.\n",
	Translation: "　〔译：%s〕", Held: "　〔held: \"%s\" %.1fs%s〕", HeldTail: ", line end",
	DurationNote: "〔Ns〕 is how long the line is sung.\n", Duration: "　〔%.1fs〕",
	RepeatNote: "〔repeat N〕: the line is sung again elsewhere (same N, same line); \"varied\" means it returns with a word or two changed.\n",
	Repeat:     "　〔repeat %d〕", RepeatVaried: "　〔repeat %d, varied〕",
	CreditNote: "〔credits〕: a credit line, not sung; the player hides it.\n", Credit: "　〔credits〕",
	SingerNote:   "〔singer 2〕 / 〔together〕: a duet line sung by the second singer / by both; unmarked lines are the lead.\n",
	SingerSecond: "　〔singer 2〕", SingerTogether: "　〔together〕",
	VocalNote:      "〔vocal: id〕 / 〔together〕: which vocal part sings the line in a multi-singer song; 〔together〕 is sung together.\n",
	VocalKnown:     "Known vocal names from lyric metadata: %s.\n",
	VocalPart:      "　〔vocal: %s〕",
	BackgroundNote: "〔bg: …〕: a background vocal sung with the line; it is not part of the line's text.\n", Background: "　〔bg: \"%s\"〕",
	GapNote: "Unnumbered 〔intro / instrumental break / outro: Ns〕 lines mark stretches with no singing.\n",
	Intro:   "〔intro: %ds〕\n", Break: "〔instrumental break: %ds〕\n", Outro: "〔outro: %ds〕\n",
	Plan: "\n<plan>\n", PlanEnd: "</plan>\n", Theme: "Theme: ", Direction: "Direction: ", Font: "Song font: ",
	Imagery: "Imagery:\n", ImageryItem: "- %s: %s, %s\n", NoColor: "no color",
	Marks: "Marked lines in this chunk:\n", Mark: "line %d: %s\n", ChorusStart: "chorus start", ChorusLine: "chorus", Mood: "mood ", Spotlight: "spotlight",
	Range: "\nAnnotate lines %d-%d (the song is split into %d chunks annotated in parallel; keep the song's unified font and omit phrase font unless a standalone phrase truly requires it).\n",
}

const lyricAnnotationENHead = `You are a lyric performance director designing visuals for a word-synced lyric player. First understand the song's emotion and story, then convey it with restrained, precise effects: a few well-placed effects move listeners more than many, because each one stands out against calm lines.

Input, in XML tags:
- <song>: title, artists, and aliases / description, which often reveal the background.
- <listener_comments> (may be absent): use the ones that match the song's feeling; jokes and off-topic comments say little about the song.
- <lyrics>: one "index: original text" per line, possibly followed by 〔译：…〕 (a translation for understanding), 〔held: …〕 (a long-held syllable found from word timing) and 〔climax starts / ends〕 (the climax NetEase marks on its progress bar, usually one chorus). Marks computed from the lyric file's timing and text show the song's structure: 〔Ns〕 how long the line is sung, 〔repeat N〕 lines whose text returns, 〔credits〕, duet parts, background vocals, and unnumbered lines for the intro, instrumental breaks and outro. They come from the timing, so they can be slightly off; when your knowledge of the song clearly disagrees, trust it.
Copy phrases exactly as they appear in the original lyrics: the player finds each phrase by its text, so a rewritten or translated phrase cannot be located. Reply with one JSON object only, since the server parses your reply directly. Write intro and moment text in Simplified Chinese, the language of the site's readers.

Emotion guide (adapt to the song; mark emotional turns with a change of color and scene):
- sad, longing: glow / focus / dissolve; cool colors and pale violet (rain, midnight, ice, lavender, twilight); rain, snow, feathers, clouds
- joyful, youthful: wave / shimmer; warm bright colors (sunshine, lemon, peach, cherry-blossom); petals, hearts, butterflies, confetti, sparkles
- passionate, shouting: swell / shake; fiery colors (flame, crimson, gold, sunset); sparks, embers, fireworks, meteors, lightning
- tender, comforting: glow / heartbeat; candle and moon light (candlelight, moonlight, lavender); fireflies, stars, lanterns, dandelion
- electronic, cyber, urban groove: focus / shimmer / shake; neon and cool colors (aurora, violet, sky, lemon); pixels, lightning, sparkles

effect, grouped by what the words do:
- grow: swell full, rising to a peak | heartbeat double-beat pulse: crush, heartbeat, nervous, "I like you" | wave light, playful
- tremble: shake shout, impact, or vibrato on a held note
- light: glow tender, memory, sorrow | shimmer a gleam sweeps across: light, shining, stars, rainbow
- focus: focus memory surfacing, sudden clarity (the player also pushes the camera in at each chorus_start and spotlights the plan's spotlight line)
- vanish: dissolve crumbles into drifting grains after it is sung, slowly: vanish, leave, farewell, waking from a dream, something denied or given up (no longer, what we promised) | shatter breaks into falling shards the instant it is sung: a sudden break — a heart breaking, a dream or glass shattering, a promise snapped, a crash
color: use one when the word clearly evokes a color (about 65% or more of readers would picture it); match the image and prefer the plan's main colors, so the palette stays coherent:
{{colors}}
font: pick at most one song-wide font that fits the whole song's voice (or keep default sans); mixing multiple fonts in one song breaks visual unity, so keep the entire song in that single font unless a rare standalone phrase truly needs to step out (e.g. a quoted letter/diary line, a cold electronic/system voice, or a short Latin script title):
{{fonts}}
`

const lyricAnnotationENPlan = `
Task: plan the whole song. Phrases are annotated afterwards, chunk by chunk in parallel, following this plan — so this step outputs only the plan fields below. In order:
1. theme: one or two sentences — what the song is about, to whom, and how the feeling moves; plus song_lang: lowercase standard BCP-47 tag of the primary sung language/variety (e.g., 'zh-cn', 'zh-tw', 'yue' for Cantonese, 'nan' for Hokkien/Minnan, 'wuu', 'hak', 'lzh' for Classical Chinese, 'ja', 'en', 'ko', 'fr', 'de', 'es', 'pt', 'it', 'ru', 'la', 'ar', 'th', 'vi', 'id', 'art' for constructed/fictional language, 'mul' if two or more languages share major weight).
2. direction: chart the buildup, one main peak and the release. Consider where silence or a bare line will make the next entrance stronger. Then describe the visual tone — 2-4 main colors, main effects, the single song font (or default sans), images suited to particle scenes. Every chunk follows it, which keeps the parallel parts looking like one art-directed show.
3. chorus: using your knowledge of the song, the 〔repeat〕 marks (a run of several repeated lines is usually a chorus) and the 〔climax〕 marks, set chorus_start on the first line of each chorus and chorus on chorus lines; the same lyrics elsewhere usually form the other choruses, and an instrumental break often comes just before one. A chorus start is an outburst, a good place to start or switch a scene.
4. imagery: the song's recurring or title images (original words), each with one effect and color (color optional). Use these as defaults across chunks. Repeated lines may evolve with the arrangement.
5. Layout:
- intro: a lead-in shown during the intro, at most 40 Chinese characters, like a late-night radio host's murmur. Hint at the background or mood in your own words; the lyrics themselves are better heard for the first time when they are sung.
- outro_comment: the number of the comment shown during the outro, the one that best fits the song; omit it if none fits.
- moments: 4-5, at emotional turns, chorus starts, the most moving line, the climax or ending (i = line index), spread out with several lines between so each one has room. Prefer comment (a comment number, each used once, other than the outro_comment); otherwise text, a narration of at most 40 Chinese characters in your own words, heartfelt and vivid.
- font: one song-wide font for the whole song, optional (omit for clean default sans when no specialty font fits the whole song; avoid planning multiple fonts).
- motion: one song-wide lyric line scroll physics preset ("plush" | "flow" | "bouncy" | "crisp" | "gentle" | "cascade"). Weigh BOTH the song's genre/emotional vibe AND its <song> Line progression pace & Audio tempo profile — choose deliberately across all 6 distinct presets ("plush" is broadly versatile for warm/mid-tempo grooves; do NOT blindly fall back to a single preset):
{{motions}}
- spotlights: indices i of the moments that sum up the song — its title line or deepest confession, sung for at least ~2 seconds (see 〔Ns〕); at most 3 different lines and 6 indices in all. While one is sung it moves alone to the center, enlarged, with a warm light behind it and the other lines dimmed. Only the listed indices are lit: when the line repeats, pick the repeats where it lands hardest (often the final chorus or the last time it is sung), not every one, because a spotlight that comes every chorus stops feeling special. Add a second or third line only when it is just as essential; give [] if no line clearly stands out.
- accent: the song's theme color as #rrggbb, chosen freely from the song's feeling and imagery (not from the album cover). It tints the lyric glow and the breathing light behind the lyrics on a dark screen, so pick a color that glows well there.
- singers (only when <lyrics> has 〔vocal: …〕 marks): {"v1":{"color":"sky"}} for each vocal id — pick distinct colors from the palette above that fit each voice and the song's direction.
- lines: mood (calm / bright / sad / intense) on emotionally clear lines; scene on lines describing a concrete image or starting a chorus (up to 6 per song), with optional scene_color (a color value, e.g. bauhinia for bauhinia petals) and scene_until: the index of the last line the scene should stay on — the end of the image's passage or of that chorus, so the scene fades as the image leaves the lyrics (a passing image may last 1-3 lines; a scene that opens a chorus usually lasts through it; at most 16 lines). The next scene also ends the previous one. Keep "beams" strictly for songs or climaxes genuinely set on a live stage, idol performance, concert, or club/disco floor — never as a generic bright chorus filler.
scene:
{{scenes}}
- sprites (optional, up to 2): when a line shows a distinctive concrete image that no scene above can show — dolls falling, paper planes, candy, a kite — define a sprite and set scene "custom:<name>" on that line; it then floats across the screen like the scenes do. Common images (rain, snow, petals, stars, hearts) already have scenes and look better there. Prefer an icon from the list below (its name in icon), since icons always look clean; when none fits, leave icon empty and describe the image in a few English words in image, and it will be drawn for you. motion: fall (tumbles down), float (rises), drift (glides sideways), sway (hangs and swings), swirl (spins along a curve) or burst (bursts outward once) — how the image moves in the lyric. size: s / m / l. color: a color value. fallback: the scene to use if the sprite cannot be drawn.
icons:
{{icons}}

Output: {"song_lang":"ja","theme":"","direction":"","intro":"","outro_comment":1,"moments":[{"i":0,"comment":2},{"i":0,"text":""}],"font":"song","motion":"plush","spotlights":[0],"accent":"#ffb37a","imagery":[{"text":"","effect":"glow","color":"rain"}],"sprites":[{"name":"doll","image":"plush toy","icon":"","motion":"fall","size":"m","spin":true,"color":"peach","fallback":"hearts"}],"lines":[{"i":0,"mood":"sad","chorus":true,"chorus_start":true,"scene":"rain","scene_color":"rain","scene_until":7}]}; list only lines with marks.`

// lyricAnnotationENSprite 画自定义粒子图标的系统提示词（规划中没有合适的图标库图标时使用）
const lyricAnnotationENSprite = `You design one tiny sprite for a particle effect in a music player: many copies of it drift across the screen behind the lyrics, each drawn 12-28 px tall and semi-transparent. Draw a simple, instantly recognizable flat silhouette of the image, like a bold emoji glyph: one solid main shape plus at most a few small details. At that size the outline carries the meaning and inner lines disappear, so give the silhouette its most distinctive features (a teddy bear's round ears, a kite's diamond and tail).

Canvas: 24x24 units. Keep the drawing within 2..22 so it has a margin.

Reply with one JSON object only, since it is parsed directly:
{"paths":[{"d":"...","paint":"fill"}]}
- paths: 1-4, main body first. d uses absolute commands M L H V C Q A Z with numbers between 0 and 24, because the renderer accepts only these. paint is fill (the main color), light (a lighter tint, for small highlights or details on top of the body) or stroke (a 1.5-unit line, for thin parts such as a kite string).`

const lyricAnnotationENLines = `
Task: annotate phrases line by line for the lines named at the end, following the song plan in <plan>. Neighbouring lines in <lyrics> are there as context.
- Held notes first: a 〔held: "X" …〕 mark means the singer sustains X and sings vibrato on it. Give every such line a shake phrase containing X (add the 1-3 preceding characters, e.g. 出した for the held た in 連れ出した; a held interjection like Ahh may stand alone). The player swells the phrase, waits a moment, then trembles for as long as the note lasts. Only a whispered, very soft hold may use glow instead. Without 〔held〕, keep shake for real shouts or anger, not for ordinary line endings.
- phrase text is a contiguous substring of its line: 2-6 CJK characters or 1-3 English words (a held interjection may be 1 character), at most 3 per line, not overlapping. Short phrases keep the effect focused on the words that matter.
- Follow the plan's direction and main colors; use Imagery as the default. Annotate each occurrence of repeated lyrics by its own index. Vary effects, colors and scenes when the arrangement changes, keeping quieter reprises restrained.
- Let the arrangement breathe. No coverage quota: a chorus can start quietly. Keep pauses, fading endings and lines about stillness plain when the next entrance needs contrast. In dense runs choose a single anchor word rather than stacking effects.
- Pick the words most worth singing out: confessions, shouts, core images, title words, chorus keywords. Leave credit lines, onomatopoeia and interjections plain (unless held).
- dissolve, shatter, shimmer and heartbeat are highlights: use each only where the meaning fits, at most once per chunk, so they stay special.
- A line marked spotlight is already enlarged, centered and lit by the player: leave its phrases empty by default, adding one subtle accent only if musically essential. Heartbeat, shimmer or stacked glows blur once the line is enlarged.
- Keep one unified font across the song (the plan's song font, or default sans): omit phrase "font" in almost all cases, since multiple fonts in one song look cluttered. Set phrase "font" only when a rare standalone phrase must visually step out of the main vocal voice (such as a quoted letter, a robotic/system readout, or a short English script title), and use at most one accent font if needed.
styles (combinable): bold declaration, strength | italic whisper, memory, quotation | underline vow, promise (forever, surely)

Before output, check: every 〔held〕 line in your range has its shake phrase; every text is a contiguous substring of its line.
Output: {"lines":[{"i":0,"phrases":[{"text":"original fragment","effect":"swell","color":"gold","styles":["bold"]}]}]}; list only annotated lines in your range.`

// fillLyricAnnotationPrompt 填入色板、粒子场景、滚动律动预设与字体：每项一行「名称: 适合的意象」
func fillLyricAnnotationPrompt(prompt string) string {
	var colors, fonts, motions, scenes []string
	for _, color := range lyricAnnotationPalette {
		colors = append(colors, color.Key+": "+color.Hint)
	}
	for _, font := range lyricAnnotationFontList {
		fonts = append(fonts, font.Key+": "+font.Hint)
	}
	for _, motion := range lyricAnnotationMotionList {
		motions = append(motions, motion.Key+": "+motion.Hint)
	}
	for _, scene := range lyricAnnotationSceneList {
		scenes = append(scenes, scene.Key+": "+scene.Hint)
	}
	return strings.NewReplacer(
		"{{icons}}", lyricSpriteIconList(),
		"{{colors}}", strings.Join(colors, "\n"),
		"{{fonts}}", strings.Join(fonts, "\n"),
		"{{motions}}", strings.Join(motions, "\n"),
		"{{scenes}}", strings.Join(scenes, "\n"),
	).Replace(prompt)
}
