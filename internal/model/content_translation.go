package model

import (
	"regexp"
	"strings"
	"time"
	"unicode"
)

// ContentTranslation 文章 / 独立页面的多语言译文缓存：
// 每条内容每种目标语言一条，并与翻译时原文（标题 + 简介 + 正文）的 SHA-256 哈希绑定；
// 原文更新后不自动删除旧译文，由接口层通过 SourceHash 对比标记 is_stale，便于保留人工精修译文并提示管理员核对。
type ContentTranslation struct {
	CreatedAt   time.Time
	UpdatedAt   time.Time
	TargetType  string `gorm:"type:varchar(16);not null;uniqueIndex:idx_content_translation_target_lang"` // post | page
	TargetLang  string `gorm:"type:varchar(16);not null;uniqueIndex:idx_content_translation_target_lang"` // zh | zh-tw | en | ja | ko
	SourceLang  string `gorm:"type:varchar(16);not null;default:''"`                                      // 识别出的源语言
	SourceHash  string `gorm:"type:varchar(64);not null"`                                                 // 翻译时原文（标题/简介/正文）的 SHA-256
	Title       string `gorm:"type:text;not null;default:''"`
	Description string `gorm:"type:text;not null;default:''"`
	Content     string `gorm:"type:text;not null;default:''"`
	ID          uint   `gorm:"primaryKey"`
	TargetID    uint   `gorm:"not null;uniqueIndex:idx_content_translation_target_lang"`
	IsManual    bool   `gorm:"not null;default:false"` // 是否人工编辑/精修过
}

// ContentTranslationSourceHash 计算文章或独立页面可翻译字段的统一内容摘要（SHA-256）
func ContentTranslationSourceHash(title, description, content string) string {
	return HashContent(title + "\x00" + description + "\x00" + content)
}

var (
	reDetectLangStripPre       = regexp.MustCompile(`(?is)<pre\b[^>]*>.*?</pre>`)
	reDetectLangStripCode      = regexp.MustCompile(`(?is)<code\b[^>]*>.*?</code>`)
	reDetectLangStripScript    = regexp.MustCompile(`(?is)<script\b[^>]*>.*?</script>`)
	reDetectLangStripStyle     = regexp.MustCompile(`(?is)<style\b[^>]*>.*?</style>`)
	reDetectLangStripSVG       = regexp.MustCompile(`(?is)<svg\b[^>]*>.*?</svg>`)
	reDetectLangStripMath      = regexp.MustCompile(`(?is)<math\b[^>]*>.*?</math>`)
	reDetectLangStripComponent = regexp.MustCompile(`(?is)<div\b[^>]*\bdata-component\s*=[^>]*>.*?</div>`)
	reDetectLangStripTag       = regexp.MustCompile(`<[^>]+>`)
	reDetectLangStripURL       = regexp.MustCompile(`(?i)(https?://\S+|www\.\S+|[\w.-]+\.(com|org|net|io|cn|me|dev|app|xyz|edu|gov)/\S*)`)
)

// 严格互斥的简繁高频特征字（零交集），用于在汉字文本中低成本区分简体中文（zh）与繁体中文（zh-tw）
const (
	traditionalHintRunes = "體國與為這說時會經學發對過們讓點關機網頁譯資訊實業動書長門問題應當從來開裡邊麼還無後從電腦軟體網絡開發設計記錄"
	simplifiedHintRunes  = "体国与为这说时会经学发对过们让点关机网页译资讯实业动书长门问题应当从来开里边么还无后从电脑软件网络开发设计记录"
)

// DetectContentLanguage 根据标题与正文（剔除代码块、组件降级链接、URL 与 HTML 标签后）做零成本的轻量语言识别，
// 返回规范语言代码：zh / zh-tw / en / ja / ko，无法判断时返回空字符串。
func DetectContentLanguage(title, content string) string {
	plain := content
	for _, re := range []*regexp.Regexp{
		reDetectLangStripPre,
		reDetectLangStripCode,
		reDetectLangStripScript,
		reDetectLangStripStyle,
		reDetectLangStripSVG,
		reDetectLangStripMath,
		reDetectLangStripComponent,
		reDetectLangStripTag,
		reDetectLangStripURL,
	} {
		plain = re.ReplaceAllString(plain, " ")
	}
	cleanTitle := reDetectLangStripURL.ReplaceAllString(title, " ")
	text := cleanTitle + " " + plain

	var kana, hangul, han, latin, tradHint, simpHint int
	for _, r := range text {
		switch {
		case (r >= 0x3040 && r <= 0x309F) || (r >= 0x30A0 && r <= 0x30FF):
			kana++
		case (r >= 0xAC00 && r <= 0xD7AF) || (r >= 0x1100 && r <= 0x11FF):
			hangul++
		case unicode.Is(unicode.Han, r):
			han++
			if strings.ContainsRune(traditionalHintRunes, r) {
				tradHint++
			} else if strings.ContainsRune(simplifiedHintRunes, r) {
				simpHint++
			}
		case (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z'):
			latin++
		}
	}

	totalCJK := kana + hangul + han
	totalLetters := totalCJK + latin
	if totalLetters < 4 {
		return ""
	}
	if kana >= 4 && kana*100 >= (kana+han)*12 {
		return "ja"
	}
	if hangul >= 4 && hangul*100 >= totalLetters*15 {
		return "ko"
	}
	if han >= 4 && han*100 >= totalLetters*10 {
		if tradHint >= 3 && tradHint > simpHint*2 {
			return "zh-tw"
		}
		return "zh"
	}
	if latin >= 8 {
		return "en"
	}
	return ""
}
