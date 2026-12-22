package constant

type Role string

const (
	RoleUser   Role = "user"   // 普通用户 仅有阅读和评论权限
	RoleEditor Role = "editor" // 能够发布和管理自己内容的用户
	RoleAdmin  Role = "admin"
)

const (
	CaptchaTypeDisable         = "disable"   // 禁用验证码
	CaptchaTypeHCaptcha        = "hcaptcha"  // HCaptcha验证码
	CaptchaTypeTurnstile       = "turnstile" // Turnstile验证码
	CaptchaTypeReCaptcha       = "recaptcha" // ReCaptcha验证码
	ModeDev                    = "dev"
	ModeProd                   = "prod"
	KVKeyEmailVerificationCode = "email_verification_code:" // KV存储：邮箱验证码
	ApiPrefix                  = "/api/v1"                  // API版本前缀
	OidcUri                    = "/user/oidc/login"         // OIDC登录URI
	OidcAuthorizeUri           = "/user/oidc/authorize"     // 点击第三方登录时访问，生成 state 后跳转到身份提供商
	LoginPagePath              = "/auth/login"              // 前端登录页，第三方登录失败时带上错误码回到这里
	FileUriPrefix              = "/file/f"                  // 文件访问URI前缀
	PageHTMLUriPrefix          = "/page-html"               // HTML 页面静态文件访问URI前缀
	DefaultCaptchaDevPasscode  = "dev_passcode"
	DefaultBaseUrl             = "http://localhost:3000" // 默认BaseUrl
	DefaultPasswordSalt        = "default_salt_114514"
	DefaultRssLimit            = 20
	DefaultSitemapLimit        = 5000
	TargetTypePost             = "post"
	TargetTypePage             = "page"
	TargetTypePageMeta         = "page_meta" // 非正文页面的标题与简介，切换页面类型时与正文译文隔离
	TargetTypeComment          = "comment"
	TargetTypeLabel            = "label"
	TargetTypeCategory         = "category"
	OrderByCreatedAt           = "created_at"    // 按创建时间排序
	OrderByUpdatedAt           = "updated_at"    // 按更新时间排序
	OrderByLikeCount           = "like_count"    // 按点赞数排序
	OrderByCommentCount        = "comment_count" // 按评论数排序
	OrderByViewCount           = "view_count"    // 按浏览量排序
	OrderByHeat                = "heat"
	MaxReplyDepthDefault       = 3          // 默认最大回复深度
	PageLimitDefault           = 20         // 默认分页大小
	DefaultMaxRequestBodySize  = 1000 << 20 // 默认请求体上限 1000MiB
)

// 站内互动通知的事件类型：谁对什么做了什么，点分小写，与 AgentTrigger* 同一命名风格
const (
	NotificationTypeCommentCreated       = "comment.created"        // 评论了你的文章 / 页面
	NotificationTypeCommentReplied       = "comment.replied"        // 回复了你的评论
	NotificationTypePostLiked            = "post.liked"             // 赞了你的文章
	NotificationTypeCommentLiked         = "comment.liked"          // 赞了你的评论
	NotificationTypeCommentThreadReplied = "comment.thread_replied" // 你参与的评论线程里有人互相回复
	NotificationTypeCommentMentioned     = "comment.mentioned"      // 在评论里 @ 了你
)

// 通知邮件渠道的状态机：pending 等发信，attached 只能搭下一封重要邮件的车（永不自己发信）
const (
	NotificationEmailStatePending  = "pending"
	NotificationEmailStateAttached = "attached"
	NotificationEmailStateSending  = "sending"
	NotificationEmailStateSent     = "sent"
	NotificationEmailStateFailed   = "failed"
	NotificationEmailStateSkipped  = "skipped"
)

// HTML 页面上传的默认上限与保留的版本数
const (
	DefaultPageHTMLMaxTotalSize = 100 << 20 // 单个版本解压后的总大小 100MiB
	DefaultPageHTMLMaxFiles     = 1000      // 单个版本的文件数
	DefaultPageHTMLMaxFileSize  = 50 << 20  // 单个文件 50MiB
	PageHTMLKeepVersions        = 5         // 每个页面保留最近的版本数（当前生效的版本始终保留）
)

var (
	OrderByEnumPost    = []string{OrderByCreatedAt, OrderByUpdatedAt, OrderByLikeCount, OrderByCommentCount, OrderByViewCount, OrderByHeat} // 帖子可用的排序方式
	OrderByEnumComment = []string{OrderByCreatedAt, OrderByUpdatedAt, OrderByCommentCount, OrderByLikeCount}                                // 评论可用的排序方式
	OrderByEnumPage    = []string{OrderByCreatedAt, OrderByUpdatedAt, "nav_order", "title"}                                                 // 页面可用的排序方式
	OrderByEnumFile    = []string{OrderByCreatedAt, OrderByUpdatedAt, "name", "size"}                                                       // 文件可用的排序方式
	OrderByEnumUser    = []string{OrderByCreatedAt, OrderByUpdatedAt, "id", "username"}                                                     // 用户可用的排序方式
)

// 访客记录中的行为类型：访问之外的站内互动也记入同一条时间线
const (
	VisitActionVisit   = "visit"   // 访问页面
	VisitActionLike    = "like"    // 点赞文章或评论
	VisitActionComment = "comment" // 评论文章/页面，目标为评论时即回复
)

// 错误报告的来源：浏览器（含页面进程崩溃）、Next.js 服务端、Go 后端
const (
	ErrorSourceBrowser = "browser"
	ErrorSourceServer  = "server"
	ErrorSourceBackend = "backend"
)

// 错误报告的类型：抛出的错误、页面进程崩溃（或在后台被系统回收）、其他消息
const (
	ErrorKindError     = "error"
	ErrorKindCrash     = "crash"
	ErrorKindDiscarded = "discarded" // 页面在后台时被系统回收（内存紧张时常见），严重程度低于崩溃
	ErrorKindMessage   = "message"
)

// 错误问题的处理状态
const (
	ErrorStatusUnresolved = "unresolved"
	ErrorStatusResolved   = "resolved" // 已解决：再次出现时自动回到未处理
	ErrorStatusIgnored    = "ignored"  // 忽略：继续计数，但不再提醒
)

// 访问记录的用户归属来源：登录前的匿名访问在登录后补记到该用户，访问时已登录的记录为空
const (
	VisitUserSourceBrowser     = "browser"     // 同一浏览器（访客 Cookie）之后登录了该用户
	VisitUserSourceFingerprint = "fingerprint" // 按浏览器指纹与 IP 段推断为同一人
)

// 访问的可信度结论：由浏览器信号、请求头与 IP 归属地的一致性检测得出
const (
	VisitTrustTrusted = "trusted" // 各项信号互相吻合
	VisitTrustProxy   = "proxy"   // IP 与时区、语言矛盾或属于机房，多半经过代理
	VisitTrustSpoofed = "spoofed" // 浏览器自报信息互相矛盾
	VisitTrustBot     = "bot"     // 存在自动化特征，不计入浏览量与访客数
	VisitTrustUnknown = "unknown" // 开启请勿追踪或缺少浏览器信号
)

// 页面内事件类型，由兼容 Plausible 的上报接口写入
const (
	VisitEventOutbound = "outbound"  // 点击外链
	VisitEventDownload = "download"  // 下载文件
	VisitEventWebVital = "web_vital" // Web Vitals 性能指标
)

// 资产库列表范围与类型筛选
const (
	FileScopeMine = "mine"
	FileScopeAll  = "all"

	FileTypeImage = "image"
	FileTypeVideo = "video"
	FileTypeAudio = "audio"
	FileTypeOther = "other"
)

// 管理员用户列表的状态筛选
const (
	UserStatusActive   = "active"
	UserStatusDisabled = "disabled"
)

// 个人 API Token 与 OAuth 2.1 令牌：供外部 AI 工具（MCP）等以用户身份调用，权限为令牌权限范围与用户角色的交集
const (
	APITokenPrefix          = "nbp_"      // 个人 API Token 明文前缀，便于识别与密钥扫描
	OAuthAccessTokenPrefix  = "nbo_"      // OAuth Access Token 明文前缀
	OAuthRefreshTokenPrefix = "nbr_"      // OAuth Refresh Token 明文前缀
	OAuthAuthCodePrefix     = "nbc_"      // OAuth 一次性授权码前缀
	OAuthClientIDPrefix     = "nbclient_" // OAuth 动态注册客户端 ID 前缀
	OAuthClientSecretPrefix = "nbsecret_" // OAuth 动态注册客户端密钥前缀

	ScopePostsRead    = "posts:read"    // 读取文章（含本人 / 管理员可见的草稿）
	ScopePostsWrite   = "posts:write"   // 创建文章、写入草稿；不会改动任何公开可见的内容
	ScopePostsPublish = "posts:publish" // 发布 / 取消发布，以及修改公开文章的元信息
	ScopeFilesWrite   = "files:write"   // 上传图片

	ScopeAIAgentsRead  = "ai_agents:read"  // 查找、读取 AI 用户的资料、性格档案与运行记录（仅管理员）
	ScopeAIAgentsWrite = "ai_agents:write" // 按导入文件新建或更新 AI 用户、试运行（仅管理员）

	ScopePagesRead         = "pages:read"         // 读取公开页面及有权查看的私密页面和草稿
	ScopePagesWrite        = "pages:write"        // 创建私密页面、编辑页面草稿与元信息
	ScopePagesPublish      = "pages:publish"      // 发布或取消发布页面、修改公开页面元信息
	ScopeNavigationWrite   = "navigation:write"   // 管理导航显示、文件夹、链接和顺序（立即生效）
	ScopeTranslationsRead  = "translations:read"  // 读取有权编辑的内容译文
	ScopeTranslationsWrite = "translations:write" // 保存或删除人工译文（公开内容立即生效）
	ScopeTaxonomyWrite     = "taxonomy:write"     // 新增、修改或删除全站标签与分类

	ScopeFriendsRead  = "friends:read"  // 跨站读取友链（含非公开私有分组，仅管理员）
	ScopeFriendsWrite = "friends:write" // 管理友链与分组（仅管理员）
)

// APITokenScopes 全部可选的 API Token 权限范围
var APITokenScopes = []string{
	ScopePostsRead, ScopePostsWrite, ScopePostsPublish, ScopeFilesWrite,
	ScopeAIAgentsRead, ScopeAIAgentsWrite, ScopeFriendsRead, ScopeFriendsWrite,
	ScopePagesRead, ScopePagesWrite, ScopePagesPublish, ScopeNavigationWrite, ScopeTranslationsRead, ScopeTranslationsWrite, ScopeTaxonomyWrite,
}

// AI 用户：由 Agent 驱动、与普通用户同权限的账号（users.is_ai = true）
const (
	// 以下权限范围只授予执行中的 AI 用户运行，不出现在个人 API Token 的可选范围里
	ScopeCommentsWrite = "comments:write" // 发表评论 / 回复
	ScopeLikesWrite    = "likes:write"    // 点赞 / 取消点赞
	ScopeProfileWrite  = "profile:write"  // 修改自己的昵称、头像、背景、主题色

	AIAgentTierAmbient = "ambient" // 氛围型：一次调用给出操作列表
	AIAgentTierExpert  = "expert"  // 专业型：可多步阅读（只读工具）后给出操作列表

	AIAgentStatusActive = "active"
	AIAgentStatusPaused = "paused"

	AgentRunKindBrowse = "browse"  // 时间引擎唤醒，主动浏览
	AgentRunKindEvent  = "event"   // 事件触发：新文章、被回复
	AgentRunKindDryRun = "dry_run" // 后台试运行：只输出操作列表，不执行
	// 后台任务（记忆整理、人设生成）的模型调用：不由 worker 执行，只为把用量计入全站预算而记一条运行记录
	AgentRunKindBackground = "background"

	AgentTriggerBrowse            = "browse"
	AgentTriggerPostPublished     = "post.published"
	AgentTriggerCommentReplied    = "comment.replied"
	AgentTriggerCommentMentioned  = "comment.mentioned" // 评论里被 @ 了
	AgentTriggerDryRun            = "dry_run"
	AgentTriggerMemoryConsolidate = "memory.consolidate" // 后台任务：夜间整理记忆
	AgentTriggerGroupGenerate     = "group.generate"     // 后台任务：人设工厂生成人设

	AgentRunStatusQueued  = "queued"
	AgentRunStatusLeased  = "leased"
	AgentRunStatusDone    = "done"
	AgentRunStatusSkipped = "skipped"
	AgentRunStatusFailed  = "failed"

	AgentActionLike          = "like"
	AgentActionComment       = "comment"
	AgentActionReply         = "reply"
	AgentActionUpdateProfile = "update_profile"
	AgentActionSetAvatar     = "set_avatar"

	AgentMemoryKindEpisode   = "episode"   // 情景记忆：一次互动
	AgentMemoryKindMilestone = "milestone" // 里程碑：如成为熟人
)

// 模型调用的用途：所有调用模型的入口都按用途记一条用量（llm_usages）
const (
	LLMPurposeSummary           = "summary"            // 文章 AI 摘要
	LLMPurposeWriting           = "writing"            // 编辑器 AI 写作（帮写 / 润色）
	LLMPurposeTranslation       = "translation"        // 评论翻译
	LLMPurposeCommentModeration = "comment_moderation" // 评论 AI 内容审查（含二阶错误归因）
	LLMPurposeFriendLink        = "friend_link"        // 友链 AI 自动填写与初审
	LLMPurposeLyricAnnotation   = "lyric_annotation"   // 歌词标注
	LLMPurposeAIAgent           = "ai_agent"           // AI 用户的运行（worker 调用）
	LLMPurposeAIAgentMemory     = "ai_agent_memory"    // AI 用户的记忆整理（后台任务）
	LLMPurposeAIAgentPersona    = "ai_agent_persona"   // AI 用户的人设生成（后台任务）
	LLMPurposeOther             = "other"              // 未标明用途的调用（不应出现，出现时说明有入口漏标）
)

// LLMPurposes 全部用途，用量统计按此顺序输出
var LLMPurposes = []string{
	LLMPurposeSummary, LLMPurposeWriting, LLMPurposeTranslation, LLMPurposeCommentModeration, LLMPurposeFriendLink, LLMPurposeLyricAnnotation,
	LLMPurposeAIAgent, LLMPurposeAIAgentMemory, LLMPurposeAIAgentPersona, LLMPurposeOther,
}

// 评论 AI 内容审查状态、判定来源与违规分类
const (
	CommentModerationPending  = "pending"  // 已发表先展示，等待后台 AI 审查
	CommentModerationApproved = "approved" // 审查通过（或管理员恢复展示）
	CommentModerationRejected = "rejected" // 违规已屏蔽（仅后台管理员可见，不删库）

	CommentModerationSourceAI            = "ai"                // 常规一阶 AI 内容审查判定
	CommentModerationSourceUpstreamBlock = "ai_upstream_block" // 一阶报错/拒答后经二阶审查归因为输入内容触发上游风控
	CommentModerationSourceManual        = "manual"            // 管理员手动操作
	CommentModerationSourceAdminExempt   = "admin_exempt"      // 管理员本人评论豁免 AI 审查，后台任务直接放行

	CommentModerationCategoryPolitics = "politics" // 政治敏感
	CommentModerationCategoryTrolling = "trolling" // 恶意引战 / 辱骂网暴 / 歧视
	CommentModerationCategoryPorn     = "porn"     // 色情低俗
	CommentModerationCategoryViolence = "violence" // 暴力血腥 / 恐怖极端 / 自残教唆
	CommentModerationCategoryScam     = "scam"     // 诈骗钓鱼 / 赌博灰产 / 垃圾引流
	CommentModerationCategoryOther    = "other"    // 其他违规
)

var CommentModerationCategories = []string{
	CommentModerationCategoryPolitics,
	CommentModerationCategoryTrolling,
	CommentModerationCategoryPorn,
	CommentModerationCategoryViolence,
	CommentModerationCategoryScam,
	CommentModerationCategoryOther,
}

// IsAIAgentLLMPurpose AI 用户相关的调用：有自己的预算（ai_agents_monthly_token_budget），不受全站 AI 预算拦截
func IsAIAgentLLMPurpose(purpose string) bool {
	return purpose == LLMPurposeAIAgent || purpose == LLMPurposeAIAgentMemory || purpose == LLMPurposeAIAgentPersona
}
