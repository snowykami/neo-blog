package service

import (
	"bytes"
	"context"
	"errors"
	"net"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/sirupsen/logrus"
	"github.com/snowykami/neo-blog/internal/config"
	"github.com/snowykami/neo-blog/internal/ctxutils"
	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/repo"
	"github.com/snowykami/neo-blog/internal/tools"
	"github.com/snowykami/neo-blog/pkg/errs"
	"github.com/snowykami/neo-blog/pkg/sharedstate"
	"github.com/snowykami/neo-blog/pkg/utils"
	"gorm.io/gorm"
)

const (
	passkeySessionTTL        = 5 * time.Minute
	passkeyMaxPerUser        = 20
	passkeyNameMaxRunes      = 64
	passkeyRegRateLimit      = 20
	passkeyBeginLoginIPLimit = 120
	passkeyRegLockTTL        = 10 * time.Second
	passkeyRegPrefix         = "passkey:reg:"
	passkeyLoginPrefix       = "passkey:login:"
	passkeyRegLockPrefix     = "passkey:reg_lock:"
	passkeyUserHandlePrefix  = "user:"
)

// PasskeyService 通行密钥（WebAuthn / FIDO2）注册、管理与免密登录服务
type PasskeyService struct{}

func NewPasskeyService() *PasskeyService {
	return &PasskeyService{}
}

type passkeyRegSession struct {
	Session webauthn.SessionData `json:"session"`
	UserID  uint                 `json:"user_id"`
}

type passkeyLoginSession struct {
	Session      webauthn.SessionData `json:"session"`
	UserID       uint                 `json:"user_id"` // 0 表示无用户名发现式登录（Discoverable）
	Discoverable bool                 `json:"discoverable"`
}

type passkeyWebAuthnUser struct {
	user        *model.User
	credentials []webauthn.Credential
}

func (u *passkeyWebAuthnUser) WebAuthnID() []byte {
	return []byte(passkeyUserHandlePrefix + strconv.FormatUint(uint64(u.user.ID), 10))
}

func (u *passkeyWebAuthnUser) WebAuthnName() string {
	return u.user.Username
}

func (u *passkeyWebAuthnUser) WebAuthnDisplayName() string {
	if strings.TrimSpace(u.user.Nickname) != "" {
		return u.user.Nickname
	}
	return u.user.Username
}

func (u *passkeyWebAuthnUser) WebAuthnCredentials() []webauthn.Credential {
	return u.credentials
}

func parsePasskeyUserHandle(handle []byte) (uint, bool) {
	s := string(handle)
	if !strings.HasPrefix(s, passkeyUserHandlePrefix) {
		return 0, false
	}
	id, err := strconv.ParseUint(strings.TrimPrefix(s, passkeyUserHandlePrefix), 10, 64)
	if err != nil || id == 0 {
		return 0, false
	}
	return uint(id), true
}

func buildWebAuthnInstance(requestOrigin string) (*webauthn.WebAuthn, *errs.ServiceError) {
	displayName := strings.TrimSpace(config.String("site_name"))
	if displayName == "" {
		displayName = "Neo Blog"
	}

	var rpID string
	var origins []string
	addOrigin := func(raw string) {
		u, err := url.Parse(strings.TrimSpace(raw))
		if err != nil || u.Scheme == "" || u.Host == "" {
			return
		}
		origin := strings.ToLower(u.Scheme) + "://" + strings.ToLower(u.Host)
		for _, existing := range origins {
			if existing == origin {
				return
			}
		}
		origins = append(origins, origin)
		if rpID == "" {
			rpID = strings.ToLower(u.Hostname())
		}
	}

	if baseURL := strings.TrimSpace(tools.GetBaseUrl()); baseURL != "" {
		addOrigin(baseURL)
	}
	if reqOrig := strings.TrimSpace(requestOrigin); reqOrig != "" {
		u, err := url.Parse(reqOrig)
		if err == nil && u.Host != "" {
			host := strings.ToLower(u.Hostname())
			scheme := strings.ToLower(u.Scheme)
			isHTTP := scheme == "http" || scheme == "https"
			isLocal := host == "localhost" || host == "127.0.0.1" || host == "::1"
			if rpID == "" && utils.IsDevMode && isHTTP && isLocal {
				// 仅在开发模式下且未配置 base_url 时允许从本机回环 Origin 推导 RPID；生产必须配置 base_url
				addOrigin(reqOrig)
			} else if isHTTP && isLocal && (rpID == "localhost" || rpID == "127.0.0.1" || rpID == "::1") {
				// 本地开发允许 localhost 不同端口调试
				addOrigin(reqOrig)
			}
		}
	}

	// WebAuthn 规范不允许裸 IP 作为 RPID（127.0.0.1 仅作开发兜底，生产必须配合法域名）
	if rpID == "" || len(origins) == 0 {
		return nil, errs.NewBadRequest("passkey_origin_not_configured")
	}
	if ip := net.ParseIP(rpID); ip != nil && !ip.IsLoopback() {
		return nil, errs.NewBadRequest("passkey_origin_not_configured")
	}

	wa, err := webauthn.New(&webauthn.Config{
		RPDisplayName: displayName,
		RPID:          rpID,
		RPOrigins:     origins,
		Timeouts: webauthn.TimeoutsConfig{
			Login: webauthn.TimeoutConfig{
				Enforce:    true,
				Timeout:    passkeySessionTTL,
				TimeoutUVD: passkeySessionTTL,
			},
			Registration: webauthn.TimeoutConfig{
				Enforce:    true,
				Timeout:    passkeySessionTTL,
				TimeoutUVD: passkeySessionTTL,
			},
		},
	})
	if err != nil {
		logrus.Errorf("init webauthn instance failed (rpID=%q, origins=%v): %v", rpID, origins, err)
		return nil, errs.Internal("passkey_init_failed", err)
	}
	return wa, nil
}

func requireBrowserSessionUser(ctx context.Context) (*model.User, *errs.ServiceError) {
	currentUser, ok := ctxutils.GetCurrentUser(ctx)
	if !ok {
		return nil, errs.NewUnauthorized("login_required")
	}
	if _, viaToken := ctxutils.GetAPIToken(ctx); viaToken || currentUser.IsAI {
		return nil, errs.NewForbidden("permission_denied")
	}
	return currentUser, nil
}

func loadWebAuthnUser(ctx context.Context, user *model.User) (*passkeyWebAuthnUser, []model.UserPasskey, *errs.ServiceError) {
	rows, err := repo.Passkey.ListByUser(ctx, user.ID)
	if err != nil {
		return nil, nil, errs.Internal("failed_to_get_target", err).WithResource("passkey")
	}
	creds := make([]webauthn.Credential, 0, len(rows))
	for i := range rows {
		cred, convErr := rows[i].ToWebAuthnCredential()
		if convErr != nil {
			logrus.Warnf("skip corrupted passkey %d for user %d: %v", rows[i].ID, user.ID, convErr)
			continue
		}
		creds = append(creds, cred)
	}
	return &passkeyWebAuthnUser{user: user, credentials: creds}, rows, nil
}

// List 列出当前登录用户的全部通行密钥
func (s *PasskeyService) List(ctx context.Context) (*dto.ListPasskeysResp, *errs.ServiceError) {
	currentUser, svcerr := requireBrowserSessionUser(ctx)
	if svcerr != nil {
		return nil, svcerr
	}
	rows, err := repo.Passkey.ListByUser(ctx, currentUser.ID)
	if err != nil {
		return nil, errs.Internal("failed_to_get_target", err).WithResource("passkey")
	}
	out := make([]dto.PasskeyDto, 0, len(rows))
	for i := range rows {
		out = append(out, rows[i].ToDto())
	}
	return &dto.ListPasskeysResp{Passkeys: out}, nil
}

// BeginRegistration 为当前登录用户生成 Passkey 注册挑战（存入 sharedstate，多副本一致）
func (s *PasskeyService) BeginRegistration(ctx context.Context, requestOrigin string) (*dto.PasskeyBeginResp, *errs.ServiceError) {
	currentUser, svcerr := requireBrowserSessionUser(ctx)
	if svcerr != nil {
		return nil, svcerr
	}
	if !utils.AllowRequest("passkey_reg_u:"+strconv.FormatUint(uint64(currentUser.ID), 10), passkeyRegRateLimit, loginLimitWindow) {
		return nil, errs.NewTooManyRequests("too_many_requests")
	}
	count, err := repo.Passkey.CountByUser(ctx, currentUser.ID)
	if err != nil {
		return nil, errs.Internal("failed_to_get_target", err).WithResource("passkey")
	}
	if count >= passkeyMaxPerUser {
		return nil, errs.NewBadRequest("passkey_limit_reached")
	}

	wa, svcerr := buildWebAuthnInstance(requestOrigin)
	if svcerr != nil {
		return nil, svcerr
	}
	waUser, _, svcerr := loadWebAuthnUser(ctx, currentUser)
	if svcerr != nil {
		return nil, svcerr
	}

	excludeList := make([]protocol.CredentialDescriptor, 0, len(waUser.credentials))
	for _, cred := range waUser.credentials {
		excludeList = append(excludeList, cred.Descriptor())
	}

	creation, sessionData, err := wa.BeginRegistration(
		waUser,
		webauthn.WithExclusions(excludeList),
		webauthn.WithAuthenticatorSelection(protocol.AuthenticatorSelection{
			ResidentKey:        protocol.ResidentKeyRequirementRequired,
			RequireResidentKey: protocol.ResidentKeyRequired(),
			UserVerification:   protocol.VerificationPreferred,
		}),
		webauthn.WithConveyancePreference(protocol.PreferNoAttestation),
	)
	if err != nil {
		logrus.Errorf("passkey begin registration failed for user %d: %v", currentUser.ID, err)
		return nil, errs.Internal("passkey_register_failed", err)
	}

	sessionKey := utils.Strings.GenerateRandomString(32)
	if err := sharedstate.SetJSON(passkeyRegPrefix+sessionKey, &passkeyRegSession{
		Session: *sessionData,
		UserID:  currentUser.ID,
	}, passkeySessionTTL); err != nil {
		return nil, errs.Internal("failed_to_create_target", err).WithResource("passkey")
	}

	return &dto.PasskeyBeginResp{
		SessionKey: sessionKey,
		Options:    creation.Response,
	}, nil
}

// FinishRegistration 校验浏览器返回的 Attestation 并落库保存新通行密钥
func (s *PasskeyService) FinishRegistration(ctx context.Context, req *dto.PasskeyRegisterFinishReq, requestOrigin string) (*dto.PasskeyDto, *errs.ServiceError) {
	currentUser, svcerr := requireBrowserSessionUser(ctx)
	if svcerr != nil {
		return nil, svcerr
	}
	if req == nil {
		return nil, errs.NewBadRequest("invalid_request_parameters")
	}
	sessionKey := strings.TrimSpace(req.SessionKey)
	if sessionKey == "" || len(req.Credential) == 0 {
		return nil, errs.NewBadRequest("invalid_request_parameters")
	}

	var stored passkeyRegSession
	ok, err := sharedstate.TakeJSON(passkeyRegPrefix+sessionKey, &stored)
	if err != nil {
		return nil, errs.Internal("passkey_register_failed", err)
	}
	if !ok || stored.UserID != currentUser.ID {
		return nil, errs.NewBadRequest("passkey_session_expired")
	}

	wa, svcerr := buildWebAuthnInstance(requestOrigin)
	if svcerr != nil {
		return nil, svcerr
	}
	waUser, _, svcerr := loadWebAuthnUser(ctx, currentUser)
	if svcerr != nil {
		return nil, svcerr
	}

	parsed, err := protocol.ParseCredentialCreationResponseBody(bytes.NewReader(req.Credential))
	if err != nil {
		return nil, errs.NewBadRequest("passkey_verification_failed")
	}
	cred, err := wa.CreateCredential(waUser, stored.Session, parsed)
	if err != nil {
		logrus.Warnf("passkey create credential failed for user %d: %v", currentUser.ID, err)
		return nil, errs.NewBadRequest("passkey_verification_failed")
	}

	// 按用户加分布式互斥锁，防止并发或预申请多 session_key 绕过单用户数量上限
	release, lockErr := sharedstate.Lock(ctx, passkeyRegLockPrefix+strconv.FormatUint(uint64(currentUser.ID), 10), passkeyRegLockTTL)
	if lockErr != nil {
		return nil, errs.Internal("passkey_register_failed", lockErr)
	}
	defer release()

	count, err := repo.Passkey.CountByUser(ctx, currentUser.ID)
	if err != nil {
		return nil, errs.Internal("failed_to_get_target", err).WithResource("passkey")
	}
	if count >= passkeyMaxPerUser {
		return nil, errs.NewBadRequest("passkey_limit_reached")
	}

	credID := model.EncodeCredentialID(cred.ID)
	existing, err := repo.Passkey.GetByCredentialID(ctx, credID)
	if err != nil {
		return nil, errs.Internal("failed_to_get_target", err).WithResource("passkey")
	}
	if existing != nil {
		return nil, errs.NewBadRequest("passkey_already_registered")
	}

	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = "Passkey"
	}
	if utf8.RuneCountInString(name) > passkeyNameMaxRunes {
		runes := []rune(name)
		name = string(runes[:passkeyNameMaxRunes])
	}

	row := &model.UserPasskey{
		UserID:          currentUser.ID,
		Name:            name,
		CredentialID:    credID,
		PublicKey:       cred.PublicKey,
		AttestationType: cred.AttestationType,
		AAGUID:          cred.Authenticator.AAGUID,
		Transports:      model.JoinTransports(cred.Transport),
		SignCount:       cred.Authenticator.SignCount,
		BackupEligible:  cred.Flags.BackupEligible,
		BackupState:     cred.Flags.BackupState,
		CloneWarning:    cred.Authenticator.CloneWarning,
	}
	if err := repo.Passkey.Create(ctx, row); err != nil {
		return nil, errs.Internal("failed_to_create_target", err).WithResource("passkey")
	}
	out := row.ToDto()
	return &out, nil
}

// BeginLogin 生成通行密钥登录挑战（支持无用户名一键发现式登录，或按用户名指定凭据登录）
func (s *PasskeyService) BeginLogin(ctx context.Context, req *dto.PasskeyLoginBeginReq, clientIP, requestOrigin string) (*dto.PasskeyBeginResp, *errs.ServiceError) {
	username := ""
	if req != nil {
		username = strings.TrimSpace(req.Username)
	}
	discoverable := username == ""
	// 无用户名发现式预取（含 Conditional UI 自动填充）使用独立较宽松限流，避免打满真实登录核验配额
	if discoverable {
		if !utils.AllowRequest("passkey_begin_ip:"+clientIP, passkeyBeginLoginIPLimit, loginLimitWindow) {
			return nil, errs.NewTooManyRequests("too_many_requests")
		}
	} else {
		if !utils.AllowRequest("passkey_login_ip:"+clientIP, loginIPLimit, loginLimitWindow) {
			return nil, errs.NewTooManyRequests("too_many_requests")
		}
	}

	wa, svcerr := buildWebAuthnInstance(requestOrigin)
	if svcerr != nil {
		return nil, svcerr
	}

	var assertion *protocol.CredentialAssertion
	var sessionData *webauthn.SessionData
	var err error
	var targetUserID uint

	if discoverable {
		assertion, sessionData, err = wa.BeginDiscoverableLogin(
			webauthn.WithUserVerification(protocol.VerificationPreferred),
		)
	} else {
		user, uErr := repo.User.GetUserByUsernameOrEmail(username)
		if uErr != nil && !errors.Is(uErr, gorm.ErrRecordNotFound) {
			return nil, errs.Internal("failed_to_get_target", uErr).WithResource("user")
		}
		// 合并账号不存在、AI 账号、禁用状态与无 Passkey 的错误码，避免未登录探测邮箱与禁用状态
		if user == nil || uErr != nil || user.IsAI || user.Disabled {
			return nil, errs.NewBadRequest("passkey_not_found")
		}
		waUser, rows, lErr := loadWebAuthnUser(ctx, user)
		if lErr != nil {
			return nil, lErr
		}
		if len(rows) == 0 {
			return nil, errs.NewBadRequest("passkey_not_found")
		}
		targetUserID = user.ID
		assertion, sessionData, err = wa.BeginLogin(
			waUser,
			webauthn.WithUserVerification(protocol.VerificationPreferred),
		)
	}
	if err != nil {
		logrus.Errorf("passkey begin login failed: %v", err)
		return nil, errs.Internal("passkey_login_failed", err)
	}

	sessionKey := utils.Strings.GenerateRandomString(32)
	if err := sharedstate.SetJSON(passkeyLoginPrefix+sessionKey, &passkeyLoginSession{
		Session:      *sessionData,
		UserID:       targetUserID,
		Discoverable: discoverable,
	}, passkeySessionTTL); err != nil {
		return nil, errs.Internal("failed_to_create_target", err).WithResource("passkey")
	}

	return &dto.PasskeyBeginResp{
		SessionKey: sessionKey,
		Options:    assertion.Response,
	}, nil
}

// FinishLogin 校验浏览器返回的 Assertion，更新使用计数并签发双 Token 登录态
func (s *PasskeyService) FinishLogin(ctx context.Context, req *dto.PasskeyLoginFinishReq, clientIP, requestOrigin string) (*dto.UserLoginResp, *errs.ServiceError) {
	if !utils.AllowRequest("passkey_login_ip:"+clientIP, loginIPLimit, loginLimitWindow) {
		return nil, errs.NewTooManyRequests("too_many_requests")
	}
	if req == nil {
		return nil, errs.NewBadRequest("invalid_request_parameters")
	}
	sessionKey := strings.TrimSpace(req.SessionKey)
	if sessionKey == "" || len(req.Credential) == 0 {
		return nil, errs.NewBadRequest("invalid_request_parameters")
	}

	var stored passkeyLoginSession
	ok, err := sharedstate.TakeJSON(passkeyLoginPrefix+sessionKey, &stored)
	if err != nil {
		return nil, errs.Internal("passkey_login_failed", err)
	}
	if !ok {
		return nil, errs.NewBadRequest("passkey_session_expired")
	}

	wa, svcerr := buildWebAuthnInstance(requestOrigin)
	if svcerr != nil {
		return nil, svcerr
	}

	parsed, err := protocol.ParseCredentialRequestResponseBody(bytes.NewReader(req.Credential))
	if err != nil {
		return nil, errs.NewBadRequest("passkey_verification_failed")
	}

	var matchedUser *model.User
	var matchedCred *webauthn.Credential

	if stored.Discoverable {
		var validatedUser *model.User
		handler := func(rawID, userHandle []byte) (webauthn.User, error) {
			var uid uint
			if parsedUID, ok := parsePasskeyUserHandle(userHandle); ok {
				uid = parsedUID
			} else if row, rErr := repo.Passkey.GetByCredentialID(ctx, model.EncodeCredentialID(rawID)); rErr == nil && row != nil {
				uid = row.UserID
			}
			if uid == 0 {
				return nil, errors.New("passkey user not found")
			}
			u, uErr := repo.User.GetUserByID(uid)
			if uErr != nil {
				return nil, uErr
			}
			waUser, _, lErr := loadWebAuthnUser(ctx, u)
			if lErr != nil {
				return nil, errors.New(lErr.Message)
			}
			validatedUser = u
			return waUser, nil
		}
		cred, vErr := wa.ValidateDiscoverableLogin(handler, stored.Session, parsed)
		if vErr != nil || validatedUser == nil {
			logrus.Warnf("passkey discoverable login failed (ip=%s): %v", clientIP, vErr)
			return nil, errs.NewBadRequest("passkey_verification_failed")
		}
		matchedUser = validatedUser
		matchedCred = cred
	} else {
		u, uErr := repo.User.GetUserByID(stored.UserID)
		if uErr != nil {
			return nil, errs.NewBadRequest("passkey_verification_failed")
		}
		waUser, _, lErr := loadWebAuthnUser(ctx, u)
		if lErr != nil {
			return nil, lErr
		}
		cred, vErr := wa.ValidateLogin(waUser, stored.Session, parsed)
		if vErr != nil {
			logrus.Warnf("passkey login failed for user %d: %v", u.ID, vErr)
			return nil, errs.NewBadRequest("passkey_verification_failed")
		}
		matchedUser = u
		matchedCred = cred
	}

	if matchedUser.IsAI {
		return nil, errs.NewBadRequest("invalid_credentials")
	}
	if matchedUser.Disabled {
		return nil, errs.NewForbidden("user_disabled")
	}

	// 更新凭据签名计数、备份状态与最近使用时间；检测到硬件密钥克隆告警时先落库标记并无条件拒绝本次登录
	if matchedCred != nil {
		credID := model.EncodeCredentialID(matchedCred.ID)
		if row, rErr := repo.Passkey.GetByCredentialID(ctx, credID); rErr == nil && row != nil {
			if err := repo.Passkey.UpdateUsage(
				ctx,
				row.ID,
				matchedCred.Authenticator.SignCount,
				matchedCred.Flags.BackupEligible,
				matchedCred.Flags.BackupState,
				matchedCred.Authenticator.CloneWarning,
				time.Now(),
			); err != nil {
				logrus.Errorf("update passkey usage failed for user %d credential %d: %v", matchedUser.ID, row.ID, err)
			}
		}
		if matchedCred.Authenticator.CloneWarning {
			logrus.Warnf("passkey clone warning detected and login rejected for user %d credential %s", matchedUser.ID, credID)
			return nil, errs.NewForbidden("passkey_clone_detected")
		}
	}

	// 签发双 Token 并持久化会话（与 UserLogin 完全一致）
	sessionID := utils.Strings.GenerateRandomString(32)
	if err := repo.Session.CreateSession(&model.Session{
		UserID:    matchedUser.ID,
		SessionID: sessionID,
		UserIP:    utils.NewIPRecord(clientIP),
	}); err != nil {
		return nil, errs.Internal("failed_to_create_target", err).WithResource("session")
	}
	token, refreshToken, err := utils.Jwt.New2Tokens(matchedUser.ID, sessionID, req.RememberMe)
	if err != nil {
		logrus.Errorf("passkey generate jwt tokens failed for user %d: %v", matchedUser.ID, err)
		return nil, errs.Internal("failed_to_create_target", err).WithResource("user")
	}

	return &dto.UserLoginResp{
		Token:        token,
		RefreshToken: refreshToken,
		User:         matchedUser.ToDto(),
	}, nil
}

// Rename 重命名当前用户的指定通行密钥
func (s *PasskeyService) Rename(ctx context.Context, req *dto.RenamePasskeyReq) *errs.ServiceError {
	currentUser, svcerr := requireBrowserSessionUser(ctx)
	if svcerr != nil {
		return svcerr
	}
	if req == nil || req.ID == 0 {
		return errs.NewBadRequest("invalid_request_parameters")
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		return errs.NewBadRequest("passkey_name_required")
	}
	if utf8.RuneCountInString(name) > passkeyNameMaxRunes {
		return errs.NewBadRequest("passkey_name_too_long")
	}
	affected, err := repo.Passkey.UpdateName(ctx, req.ID, currentUser.ID, name)
	if err != nil {
		return errs.Internal("failed_to_update_target", err).WithResource("passkey")
	}
	if affected == 0 {
		return errs.NewNotFound("passkey_not_found")
	}
	return nil
}

// Delete 移除当前用户的指定通行密钥
func (s *PasskeyService) Delete(ctx context.Context, id uint) *errs.ServiceError {
	currentUser, svcerr := requireBrowserSessionUser(ctx)
	if svcerr != nil {
		return svcerr
	}
	if id == 0 {
		return errs.NewBadRequest("invalid_request_parameters")
	}
	affected, err := repo.Passkey.DeleteByIDAndUser(ctx, id, currentUser.ID)
	if err != nil {
		return errs.Internal("failed_to_delete_target", err).WithResource("passkey")
	}
	if affected == 0 {
		return errs.NewNotFound("passkey_not_found")
	}
	return nil
}
