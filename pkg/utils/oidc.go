package utils

import (
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"net/url"
	"strings"
)

type oidcUtils struct{}

var Oidc = oidcUtils{}

const (
	OidcTokenAuthMethodClientSecretPost  = "client_secret_post"
	OidcTokenAuthMethodClientSecretBasic = "client_secret_basic"
)

// PkceChallenge 按 S256 由 code_verifier 计算 code_challenge（RFC 7636）
func (u *oidcUtils) PkceChallenge(codeVerifier string) string {
	sum := sha256.Sum256([]byte(codeVerifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

// RequestToken 用授权码换取令牌；codeVerifier 为发起授权时生成的 PKCE 校验码，为空时不发送
func (u *oidcUtils) RequestToken(tokenEndpoint, clientID, clientSecret, code, redirectUri, authMethod, codeVerifier string) (*TokenResponse, error) {
	tokenResp := TokenResponse{}
	formData := map[string]string{
		"grant_type":   "authorization_code",
		"code":         code,
		"redirect_uri": redirectUri,
	}
	if codeVerifier != "" {
		formData["code_verifier"] = codeVerifier
	}
	req := client.R().
		SetHeader("Accept", "application/json").
		SetResult(&tokenResp)

	if authMethod == "" {
		authMethod = OidcTokenAuthMethodClientSecretPost
	}
	switch authMethod {
	case OidcTokenAuthMethodClientSecretBasic:
		credentials := url.QueryEscape(clientID) + ":" + url.QueryEscape(clientSecret)
		req.SetHeader("Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte(credentials)))
	case OidcTokenAuthMethodClientSecretPost:
		formData["client_id"] = clientID
		formData["client_secret"] = clientSecret
	default:
		return nil, fmt.Errorf("unsupported token endpoint auth method: %s", authMethod)
	}

	resp, err := req.SetFormData(formData).Post(tokenEndpoint)

	if err != nil {
		return nil, err
	}
	if resp.StatusCode() != 200 {
		return nil, fmt.Errorf("状态码: %d，响应: %s", resp.StatusCode(), strings.TrimSpace(resp.String()))
	}
	return &tokenResp, nil
}

// RequestUserinfo 请求用户信息
func (u *oidcUtils) RequestUserinfo(userInfoEndpoint, accessToken string) (*Userinfo, error) {
	userinfoResp := &Userinfo{}
	resp, err := client.R().
		SetHeader("Authorization", "Bearer "+accessToken).
		SetHeader("Accept", "application/json").
		SetResult(userinfoResp).
		Get(userInfoEndpoint)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode() != 200 {
		return nil, fmt.Errorf("状态码: %d，响应: %s", resp.StatusCode(), resp.String())
	}
	return userinfoResp, nil
}

// RequestGitHubUserVerifiedEmails 请求用户邮箱列表（适用于GitHub等需要单独请求邮箱的OIDC提供商）
func (u *oidcUtils) RequestGitHubUserVerifiedEmails(accessToken string) ([]string, error) {
	var emails []struct {
		Email      string `json:"email"`
		Primary    bool   `json:"primary"`
		Verified   bool   `json:"verified"`
		Visibility string `json:"visibility"`
	}

	resp, err := client.R().
		SetHeader("Authorization", "Bearer "+accessToken).
		SetHeader("Accept", "application/vnd.github+json").
		SetResult(&emails).
		Get("https://api.github.com/user/emails")

	if err != nil {
		return nil, err
	}

	if resp.StatusCode() != 200 {
		return nil, fmt.Errorf("状态码: %d，响应: %s", resp.StatusCode(), resp.String())
	}

	emailList := make([]string, 0)
	for _, e := range emails {
		if e.Verified {
			emailList = append(emailList, e.Email)
		}
	}

	return emailList, nil
}

// RequestMisskeyToken 请求 Misskey 访问令牌
func (u *oidcUtils) RequestMisskeyToken(tokenEndpoint, session string) (*TokenResponse, error) {
	tokenResp := TokenResponse{}
	resp, err := client.R().
		SetHeader("Accept", "application/json").
		SetResult(&tokenResp).
		Post(tokenEndpoint + "/" + session + "/" + "check")
	if err != nil {
		return nil, err
	}
	if resp.StatusCode() != 200 {
		return nil, fmt.Errorf("状态码: %d，响应: %s", resp.StatusCode(), resp.String())
	}
	return &tokenResp, nil
}

type TokenResponse struct {
	AccessToken  string `json:"access_token"`
	TokenType    string `json:"token_type"`
	IDToken      string `json:"id_token,omitempty"`
	RefreshToken string `json:"refresh_token,omitempty"`
	Error        string `json:"error,omitempty"`
	// Misskey 特例
	Token     string          `json:"token,omitempty"`
	User      MisskeyUserInfo `json:"user,omitempty"`
	ExpiresIn int             `json:"expires_in"`
}

// Userinfo 定义用户信息结构
type Userinfo struct {
	EmailVerified     any      `json:"email_verified"` // 部分提供商返回字符串 "true"
	Sub               string   `json:"sub"`
	Name              string   `json:"name"`
	Email             string   `json:"email"`
	Picture           string   `json:"picture,omitempty"`
	PreferredUsername string   `json:"preferred_username"`
	Login             string   `json:"login"`            // GitHub兜底字段，OIDC标准没有定义Login字段
	AvatarUrl         string   `json:"avatar_url"`       // GitHub兜底字段，OIDC标准没有定义AvatarUrl字段
	Groups            []string `json:"groups,omitempty"` // 可选字段，OIDC提供的用户组信息
	ID                int64    `json:"id"`               // GitHub兜底字段，OIDC标准没有定义ID字段
	VerifiedByServer  bool     `json:"-"`                // 邮箱由服务端额外确认过（如 GitHub 已验证邮箱接口）
}

// IsEmailVerified 邮箱是否经过身份提供商验证；未验证的邮箱不能用来关联本地账户
func (u *Userinfo) IsEmailVerified() bool {
	if u.VerifiedByServer {
		return true
	}
	switch v := u.EmailVerified.(type) {
	case bool:
		return v
	case string:
		return v == "true"
	}
	return false
}

type MisskeyUserInfo struct {
	AvatarUrl   string `json:"avatarUrl"`   // 头像URL
	Username    string `json:"username"`    // 用户名
	ID          string `json:"id"`          // 用户ID
	Name        string `json:"name"`        // 昵称
	Email       string `json:"email"`       // 邮箱
	IsSuspended bool   `json:"isSuspended"` // 是否被封禁
}
