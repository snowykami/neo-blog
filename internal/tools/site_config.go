package tools

import (
	"cmp"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/snowykami/neo-blog/internal/config"
	"github.com/snowykami/neo-blog/pkg/constant"
	"github.com/snowykami/neo-blog/pkg/utils"
)

// 以下配置的类型、默认值、取值范围与可覆盖它的环境变量统一在 internal/config 中声明，读取顺序为环境变量 > 后台配置 > 默认值；
// 这里按业务需要组合与规整（如去掉地址末尾的斜杠）

func GetSiteName() string        { return config.String("site_name") }
func GetSiteIcon() string        { return config.String("site_icon") }
func GetSiteDescription() string { return config.String("site_description") }

// RSS 频道信息：后台「SEO → RSS」单独填写的优先，留空时沿用站点名称、站点简介、站长名称、页脚版权与站点图标
func GetRssEnabled() bool { return config.Bool("rss_enabled") }
func GetRssTitle() string { return cmp.Or(config.String("site_title"), GetSiteName()) }
func GetRssDescription() string {
	return cmp.Or(config.String("rss_description"), GetSiteDescription())
}
func GetRssAuthor() string    { return cmp.Or(config.String("site_author"), config.String("owner_name")) }
func GetRssImage() string     { return cmp.Or(config.String("site_image"), GetSiteIcon()) }
func GetRssFullContent() bool { return config.Bool("rss_full_content") }

// GetRssCopyright 都没填写时沿用以往的默认协议
func GetRssCopyright() string {
	return cmp.Or(config.String("site_copyright"), config.String("copyright"), config.String("footer_text"), "CC BY-NC-SA 4.0")
}

// GetPostDefaultCover 获取首张默认文章封面（未配置时返回空串，不在零配置站点硬编码外部地址）
func GetPostDefaultCover() string {
	covers := config.Strings("default_cover")
	for _, c := range covers {
		if trimmed := strings.TrimSpace(c); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

// SEO 索引、站点地图与 IndexNow 开关
func GetSEOAllowIndexing() bool { return config.Bool("seo_allow_indexing") }
func GetSEOSitemapEnabled() bool {
	return config.Bool("seo_allow_indexing") && config.Bool("seo_sitemap_enabled")
}

// IndexNowConfig IndexNow 主动推送配置（Bing / Yandex / Naver 等搜索引擎共享协议）
type IndexNowConfig struct {
	Key    string
	Enable bool
}

// Enabled 全站允许索引、IndexNow 开启且密钥格式合法
func (c IndexNowConfig) Enabled() bool {
	return c.Enable && c.Key != ""
}

// NormalizeIndexNowKey 校验并规整 IndexNow 密钥（协议规定 8~128 位，仅允许 a-z、A-Z、0-9 与连字符 -）
func NormalizeIndexNowKey(raw string) string {
	return config.NormalizeIndexNowKey(raw)
}

// GetIndexNowConfig 读取生效的 IndexNow 配置（需同时开启全站 seo_allow_indexing 与 seo_indexnow_enabled，与后台配置页展示严格一致）
func GetIndexNowConfig() IndexNowConfig {
	if !GetSEOAllowIndexing() {
		return IndexNowConfig{}
	}
	return IndexNowConfig{
		Enable: config.Bool("seo_indexnow_enabled"),
		Key:    config.NormalizeIndexNowKey(config.String("seo_indexnow_key")),
	}
}

// GetBaseUrl 站点地址：环境变量 BASE_URL 优先，其次后台配置
func GetBaseUrl() string {
	return strings.TrimSuffix(config.String("base_url"), "/")
}

// ResolveExternalBaseURL 解析对外基准地址（供 OAuth 元数据发现与 401 WWW-Authenticate 使用）：
//  1. 若环境变量 BASE_URL 已显式设置且合法，直接锁定使用（防御伪造 Host / X-Forwarded-Host 投毒）
//  2. 若后台已配置非默认占位值（非 http://localhost:3000）的合法站点地址，直接锁定使用
//  3. 未配置站点地址（如本地开发、随机端口集成测试或零配置初期）时，严格校验并采用 X-Forwarded-Proto + X-Forwarded-Host / Host
func ResolveExternalBaseURL(forwardedProto, forwardedHost, reqHost string, isTLS bool) string {
	if it := config.Lookup("base_url"); it != nil {
		if env, ok := it.EnvValue(); ok {
			if normalized, valid := normalizeExternalOrigin(env); valid {
				return normalized
			}
		}
	}
	if configured := GetBaseUrl(); configured != "" && !strings.EqualFold(configured, constant.DefaultBaseUrl) {
		if normalized, valid := normalizeExternalOrigin(configured); valid {
			return normalized
		}
	}

	scheme := "http"
	if isTLS {
		scheme = "https"
	}
	if proto, _, _ := strings.Cut(forwardedProto, ","); strings.TrimSpace(proto) != "" {
		switch strings.ToLower(strings.TrimSpace(proto)) {
		case "https":
			scheme = "https"
		case "http":
			scheme = "http"
		}
	}

	host := parseSafeHeaderHost(forwardedHost)
	if host == "" {
		host = parseSafeHeaderHost(reqHost)
	}
	if host != "" {
		return scheme + "://" + host
	}
	return GetBaseUrl()
}

func normalizeExternalOrigin(raw string) (string, bool) {
	trimmed := strings.TrimSpace(strings.TrimRight(strings.TrimSpace(raw), "/"))
	if trimmed == "" || strings.ContainsAny(trimmed, " \t\r\n#?") {
		return "", false
	}
	u, err := url.Parse(trimmed)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return "", false
	}
	if portText := u.Port(); portText != "" {
		port, err := strconv.Atoi(portText)
		if err != nil || port < 1 || port > 65535 {
			return "", false
		}
	}
	u.Scheme = strings.ToLower(u.Scheme)
	u.Host = strings.ToLower(u.Host)
	u.Path = strings.TrimRight(u.Path, "/")
	return strings.TrimRight(u.String(), "/"), true
}

func parseSafeHeaderHost(raw string) string {
	first, _, _ := strings.Cut(raw, ",")
	candidate := strings.TrimSpace(first)
	if candidate == "" || len(candidate) > 255 || strings.ContainsAny(candidate, "/\\?# \t\r\n@") {
		return ""
	}
	for _, r := range candidate {
		if unicode.IsControl(r) || unicode.IsSpace(r) {
			return ""
		}
	}
	u, err := url.Parse("http://" + candidate)
	if err != nil || u.Host == "" || u.Hostname() == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" {
		return ""
	}
	if portText := u.Port(); portText != "" {
		port, err := strconv.Atoi(portText)
		if err != nil || port < 1 || port > 65535 {
			return ""
		}
	}
	return strings.ToLower(u.Host)
}

func GetAllowRegister() bool         { return config.Bool("enable_register") }
func GetAllowRegisterFromOidc() bool { return config.Bool("enable_register_from_oidc") }

// InteractionEnabled 是否启用全站互动功能（评论与点赞总开关）
func InteractionEnabled() bool { return config.Bool("enable_interaction") }

// CommentEnabled 评论功能是否实际生效（需同时开启互动总开关与评论开关）
func CommentEnabled() bool { return config.Bool("enable_interaction") && config.Bool("enable_comment") }

// LikeEnabled 点赞功能是否实际生效（需同时开启互动总开关与点赞开关）
func LikeEnabled() bool { return config.Bool("enable_interaction") && config.Bool("enable_like") }

// GetVisitFingerprintAttribution 用户登录后，是否按浏览器指纹与 IP 段把其他访客登录前的匿名访问也补记到该用户
func GetVisitFingerprintAttribution() bool { return config.Bool("visit_fingerprint_attribution") }

// GetErrorReportEnabled 是否接收错误报告（浏览器、Next.js 服务端与 Go 后端）
func GetErrorReportEnabled() bool { return config.Bool("error_report_enabled") }

// GetErrorReportRetentionDays 错误报告的保留天数
func GetErrorReportRetentionDays() int { return config.Int("error_report_retention_days") }

// GetVisitLogRetentionDays 访问记录保留天数
func GetVisitLogRetentionDays() int { return max(config.Int("visit_log_retention_days"), 1) }

// GetVerifyCodeCoolDown 验证码发送冷却秒数
func GetVerifyCodeCoolDown() int { return config.Int("verify_code_cool_down") }

// AIWritingStyleMaxRunes 站点写作风格的长度上限，超出部分不放进提示词，避免挤占正文的上下文
const AIWritingStyleMaxRunes = 4000

// GetAIWritingStyle 站点写作风格：管理员在全局配置中填写，编辑器 AI 帮写与外部 AI（MCP）写作时遵循
func GetAIWritingStyle() string {
	style := []rune(config.String("ai_writing_style"))
	return string(style[:min(len(style), AIWritingStyleMaxRunes)])
}

// AIConfig OpenAI 兼容接口配置（仅后端使用，不对外公开）
type AIConfig struct {
	BaseURL     string
	APIKey      string
	Model       string
	Concurrency int // 同时进行的摘要生成任务数上限
}

// Configured 三项均已填写
func (c AIConfig) Configured() bool {
	return c.BaseURL != "" && c.APIKey != "" && c.Model != ""
}

func GetAIConfig() AIConfig {
	return AIConfig{
		BaseURL:     strings.TrimRight(config.String("ai_api_base_url"), "/"),
		APIKey:      config.String("ai_api_key"),
		Model:       config.String("ai_model"),
		Concurrency: GetAISummaryConcurrency(),
	}
}

// GetAISummaryConcurrency AI 摘要同时进行的任务数
func GetAISummaryConcurrency() int { return config.Int("ai_summary_concurrency") }

// GetAIVisionEnabled 是否启用识图：AI 摘要与 AI 用户读文章时把正文中的图片一并发给模型（模型需支持图片输入）
func GetAIVisionEnabled() bool { return config.Bool("ai_vision_enabled") }

// GetAIMonthlyTokenBudget 全站 AI 月度 token 预算，0 为不限
func GetAIMonthlyTokenBudget() int64 { return int64(config.Int("ai_monthly_token_budget")) }

// GetAILyricTranslationThinking 歌词翻译 Stage 2 的思考强度（"" / "none" / "low" / "medium" / "high"）
func GetAILyricTranslationThinking() string { return config.String("ai_thinking_lyric_translation") }

// GetAILyricAnnotationThinking 歌词视觉与动效标注的思考强度
func GetAILyricAnnotationThinking() string { return config.String("ai_thinking_lyric_annotation") }

// GetAILyricPronunciationThinking 歌词注音的思考强度
func GetAILyricPronunciationThinking() string {
	return config.String("ai_thinking_lyric_pronunciation")
}

// GetAIWritingThinking 编辑器 AI 写作助手的思考强度
func GetAIWritingThinking() string { return config.String("ai_thinking_writing") }

// GetAICommentTranslateThinking 评论即时翻译的思考强度
func GetAICommentTranslateThinking() string { return config.String("ai_thinking_comment_translate") }

// GetAIContentTranslateThinking 文章 / 页面翻译的思考强度（默认 none，避免推理输出抬高长文翻译成本）
func GetAIContentTranslateThinking() string { return config.String("ai_thinking_content_translate") }

// GetAIContentTranslationEnabled 是否启用文章 / 页面级 AI 多语言翻译
func GetAIContentTranslationEnabled() bool { return config.Bool("ai_content_translation_enabled") }

// GetAIContentTranslationAllowAnonymous 是否允许未登录匿名访客在前台按需触发文章 / 页面 AI 翻译（默认关闭，防止刷爆 AI 预算）
func GetAIContentTranslationAllowAnonymous() bool {
	return GetAIContentTranslationEnabled() && config.Bool("ai_content_translation_allow_anonymous")
}

// GetAICommentModerationThinking 评论 AI 内容审查的思考强度
func GetAICommentModerationThinking() string { return config.String("ai_thinking_comment_moderation") }

// GetAIModerationEnabled 全站 AI 内容合规审查总开关（关闭后所有子审查均暂停）
func GetAIModerationEnabled() bool { return config.Bool("ai_moderation_enabled") }

// GetAICommentModerationEnabled 是否启用评论 AI 内容审查（需总开关与子开关同时开启，且已配置全站 AI 接口才会实际执行）
func GetAICommentModerationEnabled() bool {
	return GetAIModerationEnabled() && config.Bool("ai_comment_moderation_enabled")
}

// GetAICommentModerationHidePending 是否开启「审核后展示」：开启后待审评论（pending）在前台隐藏，审核通过后再展示；默认关闭
func GetAICommentModerationHidePending() bool {
	return GetAICommentModerationEnabled() && config.Bool("ai_comment_moderation_hide_pending")
}

// GetAIUserProfileModerationEnabled 是否启用用户公开资料（用户名、昵称、性别、头像、背景）AI 合规审查
func GetAIUserProfileModerationEnabled() bool {
	return GetAIModerationEnabled() && config.Bool("ai_user_profile_moderation_enabled")
}

// GetAIFriendFeedModerationEnabled 是否启用朋友圈 RSS 抓取条目 AI 合规审查
func GetAIFriendFeedModerationEnabled() bool {
	return GetAIModerationEnabled() && config.Bool("ai_friend_feed_moderation_enabled")
}

// GetAICommentModerationPrompt 站点补充的评论审查规则说明（为空时只使用内置通用准则）
func GetAICommentModerationPrompt() string { return config.String("ai_comment_moderation_prompt") }

// GetAISummaryThinking 文章 AI 摘要生成的思考强度
func GetAISummaryThinking() string { return config.String("ai_thinking_summary") }

// NCMConfig 网易云音乐 API（NeteaseCloudMusicApi Enhanced）配置（仅后端使用，Cookie 不对外公开）
type NCMConfig struct {
	BaseURL    string
	Cookie     string
	Level      string // 播放音质，见 NCMSongLevels
	PlaylistID int64  // 作为博客歌单的网易云歌单 ID
}

// NCMSongLevels 可选的播放音质，从低到高
var NCMSongLevels = config.NCMSongLevels

// Configured 已填写 API 地址并选择了歌单
func (c NCMConfig) Configured() bool {
	return c.BaseURL != "" && c.PlaylistID > 0
}

func GetNCMConfig() NCMConfig {
	return NCMConfig{
		BaseURL:    strings.TrimRight(config.String("ncm_api_base_url"), "/"),
		Cookie:     config.String("ncm_cookie"),
		PlaylistID: int64(config.Int("ncm_playlist_id")),
		Level:      config.String("ncm_song_level"),
	}
}

// GetMusicTTMLSources 自定义 TTML 歌词源，按探测顺序排列
func GetMusicTTMLSources() []config.MusicTTMLSource {
	sources, _ := config.Value("music_ttml_sources").([]config.MusicTTMLSource)
	return sources
}

// GetCaptchaConfig 人机验证配置，每次请求时读取，后台修改后立即生效
func GetCaptchaConfig() *utils.CaptchaConfig {
	return &utils.CaptchaConfig{
		Type:      config.String("captcha_provider"),
		SiteKey:   config.String("captcha_site_key"),
		SecretKey: config.String("captcha_secret_key"),
	}
}

// GetEmailConfig 发信（SMTP）配置
func GetEmailConfig() *utils.EmailConfig {
	return &utils.EmailConfig{
		Enable:   config.Bool("email_enable"),
		Host:     config.String("email_host"),
		Port:     config.Int("email_port"),
		SSL:      config.Bool("email_ssl"),
		Username: config.String("email_username"),
		Password: config.String("email_password"),
		Address:  config.String("email_address"),
	}
}

// QWeatherConfig 和风天气配置（仅后端使用，Key 不对外公开）；Host 为和风天气控制台中的专属 API Host
type QWeatherConfig struct {
	Host string // 规范化后的 scheme://host
	Key  string
}

// Configured Host 与 Key 均已填写；未配置时天气使用 Open-Meteo
func (c QWeatherConfig) Configured() bool {
	return c.Host != "" && c.Key != ""
}

func GetQWeatherConfig() QWeatherConfig {
	return QWeatherConfig{
		Host: normalizeAPIHost(config.String("qweather_api_host")),
		Key:  config.String("qweather_api_key"),
	}
}

// normalizeAPIHost 只保留 scheme 与 host（未写 scheme 时按 https），不合法时返回空字符串
func normalizeAPIHost(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	if !strings.Contains(raw, "://") {
		raw = "https://" + raw
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") {
		return ""
	}
	return u.Scheme + "://" + u.Host
}

func GetMaximumReplyDepth() int { return config.Int("max_reply_depth") }

// GetCommentMaxLength 单条评论的字符上限（后台可配置，默认 500）
func GetCommentMaxLength() int {
	if n := config.Int("comment_max_length"); n > 0 {
		return n
	}
	return config.CommentMaxLengthDefault
}

// GetCommentCollapsedLines 评论正文超过多少行时先折叠，其余展开阅读（后台可配置，默认 6）
func GetCommentCollapsedLines() int {
	if n := config.Int("comment_collapsed_lines"); n > 0 {
		return n
	}
	return config.CommentCollapsedLinesDefault
}

// GetRssLimit RSS 输出的文章数
func GetRssLimit() int { return config.Int("rss_limit") }

// GetSitemapLimit 站点地图中每类条目（文章、页面等）的数量上限
func GetSitemapLimit() int { return config.Int("sitemap_limit") }

// 每篇文章 / 页面最多保留的历史版本数，超出的旧版本自动清理
const (
	RevisionMaxKeepDefault = config.RevisionMaxKeepDefault
	RevisionMaxKeepMin     = config.RevisionMaxKeepMin
	RevisionMaxKeepMax     = config.RevisionMaxKeepMax
)

// GetRevisionMaxKeep 历史版本保留上限
func GetRevisionMaxKeep() int { return config.Int("revision_max_keep") }

// GetAuthDurations 访问令牌与刷新令牌的有效期：环境变量 TOKEN_DURATION / REFRESH_TOKEN_DURATION / REFRESH_TOKEN_DURATION_WITH_REMEMBER（秒）优先，
// 其次是后台配置 token_duration（秒）、refresh_token_days、refresh_token_remember_days（天），都没有时用默认值（300 秒 / 7 天 / 30 天）；
// 超出取值范围时取边界值（环境变量也按配置的范围换算后截断）
func GetAuthDurations() utils.JwtDurations {
	day := 24 * time.Hour
	pick := func(key string, unit time.Duration) time.Duration {
		item := config.Lookup(key)
		if env, ok := item.EnvValue(); ok {
			if seconds, _ := strconv.Atoi(env); seconds > 0 {
				lo, hi := time.Duration(*item.Min)*unit, time.Duration(*item.Max)*unit
				return min(max(time.Duration(seconds)*time.Second, lo), hi)
			}
		}
		return time.Duration(config.Int(key)) * unit
	}
	return utils.JwtDurations{
		Access:          pick("token_duration", time.Second),
		Refresh:         pick("refresh_token_days", day),
		RefreshRemember: pick("refresh_token_remember_days", day),
	}
}

// AIAgentConfig AI 用户的全站配置
type AIAgentConfig struct {
	ModelAmbient       string // 留空时使用 ai_model
	ModelExpert        string
	QuietHours         string
	LLMCallsPerHour    int
	MonthlyTokenBudget int // 0 为不限
	CommentsPerDay     int
	LikesPerDay        int
	CommentsPerPost    int
	AIRatio            float64
	RepliesPerHuman    int // 每条真人评论最多被 AI 直接回复几次（单独计数，不占单篇的 AI 评论名额）
	PublishFanout      int
	MaxChainDepth      int
	PairExchanges      int
	MentionsPerPair    int // 同一用户每天 @ 同一个 AI 最多唤醒几次（管理员不受限）
	MentionsPerUser    int // 同一用户每小时 @ 全部 AI 最多唤醒几次（管理员不受限）
	MemoryDaysAmbient  int
	MemoryDaysExpert   int
	RunRetentionDays   int
	Enabled            bool
	ProfileSelfEdit    bool
}

// GetAIAgentConfig 读取 AI 用户的全站配置
func GetAIAgentConfig() AIAgentConfig {
	return AIAgentConfig{
		Enabled:            config.Bool("ai_agents_enabled"),
		ModelAmbient:       strings.TrimSpace(config.String("ai_agent_model_ambient")),
		ModelExpert:        strings.TrimSpace(config.String("ai_agent_model_expert")),
		LLMCallsPerHour:    config.Int("ai_agents_llm_calls_per_hour"),
		MonthlyTokenBudget: config.Int("ai_agents_monthly_token_budget"),
		CommentsPerDay:     config.Int("ai_agents_comments_per_day"),
		LikesPerDay:        config.Int("ai_agents_likes_per_day"),
		CommentsPerPost:    config.Int("ai_agents_comments_per_post"),
		AIRatio:            config.Float("ai_agents_ai_ratio"),
		RepliesPerHuman:    config.Int("ai_agents_replies_per_human_comment"),
		PublishFanout:      config.Int("ai_agents_publish_fanout"),
		QuietHours:         strings.TrimSpace(config.String("ai_agents_quiet_hours")),
		MaxChainDepth:      config.Int("ai_agents_max_chain_depth"),
		PairExchanges:      config.Int("ai_agents_pair_exchanges"),
		MentionsPerPair:    config.Int("ai_agents_mentions_per_pair_per_day"),
		MentionsPerUser:    config.Int("ai_agents_mentions_per_user_per_hour"),
		ProfileSelfEdit:    config.Bool("ai_agents_profile_self_edit"),
		MemoryDaysAmbient:  config.Int("ai_agents_memory_days_ambient"),
		MemoryDaysExpert:   config.Int("ai_agents_memory_days_expert"),
		RunRetentionDays:   config.Int("ai_agents_run_retention_days"),
	}
}

// MeilisearchConfig Meilisearch 搜索服务配置（仅后端使用，APIKey 不对外公开）
type MeilisearchConfig struct {
	URL         string
	APIKey      string
	IndexPrefix string
	Enable      bool
}

// Enabled 已开启且服务地址合法
func (c MeilisearchConfig) Enabled() bool {
	return c.Enable && c.URL != ""
}

// IndexUID 带前缀的完整索引名
func (c MeilisearchConfig) IndexUID(name string) string {
	return c.IndexPrefix + name
}

// NormalizeMeilisearchPrefix 规整索引前缀（Meilisearch 索引 UID 只允许字母、数字、连字符与下划线）
func NormalizeMeilisearchPrefix(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "neo_"
	}
	var b strings.Builder
	for _, r := range raw {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_' || r == '-' {
			b.WriteRune(r)
		}
	}
	if b.Len() == 0 {
		return "neo_"
	}
	return b.String()
}

// NormalizeMeilisearchURL 规整 Meilisearch 服务地址（保留可选子路径，去掉末尾斜杠）
func NormalizeMeilisearchURL(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	if !strings.Contains(raw, "://") {
		raw = "http://" + raw
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return ""
	}
	u.RawQuery = ""
	u.Fragment = ""
	return strings.TrimRight(u.String(), "/")
}

// GetMeilisearchConfig 读取生效的 Meilisearch 配置：
// 环境变量优先；若通过环境变量设置了 MEILISEARCH_URL 而未显式设置 MEILISEARCH_ENABLE，则默认视为启用
func GetMeilisearchConfig() MeilisearchConfig {
	enable := config.Bool("meilisearch_enable")
	if _, hasEnableEnv := config.Lookup("meilisearch_enable").EnvValue(); !hasEnableEnv {
		if urlEnv, hasURLEnv := config.Lookup("meilisearch_url").EnvValue(); hasURLEnv && NormalizeMeilisearchURL(urlEnv) != "" {
			enable = true
		}
	}
	return MeilisearchConfig{
		Enable:      enable,
		URL:         NormalizeMeilisearchURL(config.String("meilisearch_url")),
		APIKey:      strings.TrimSpace(config.String("meilisearch_api_key")),
		IndexPrefix: NormalizeMeilisearchPrefix(config.String("meilisearch_index_prefix")),
	}
}
