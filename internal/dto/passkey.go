package dto

import (
	"encoding/json"
	"time"
)

// PasskeyDto 前端展示的单个通行密钥摘要（不含公钥字节）
type PasskeyDto struct {
	LastUsedAt     *time.Time `json:"last_used_at"`
	CreatedAt      time.Time  `json:"created_at"`
	Name           string     `json:"name"`
	Transports     []string   `json:"transports"`
	ID             uint       `json:"id"`
	BackupEligible bool       `json:"backup_eligible"`
	BackupState    bool       `json:"backup_state"`
	CloneWarning   bool       `json:"clone_warning"`
}

// ListPasskeysResp 用户的通行密钥列表
type ListPasskeysResp struct {
	Passkeys []PasskeyDto `json:"passkeys"`
}

// PasskeyBeginResp 注册 / 登录开始接口返回：包含服务端 challenge 会话令牌与标准 WebAuthn Options
type PasskeyBeginResp struct {
	SessionKey string `json:"session_key"`
	Options    any    `json:"options"`
}

// PasskeyRegisterFinishReq 完成通行密钥注册（全部经 JSON Body 传递，避免 session_key 与设备名进入代理 URL 日志）
type PasskeyRegisterFinishReq struct {
	SessionKey string          `json:"session_key"`
	Name       string          `json:"name"`
	Credential json.RawMessage `json:"credential"`
}

// PasskeyLoginBeginReq 开始通行密钥登录（可选传用户名，空字符串表示无用户名 Discoverable Passkey 一键登录）
type PasskeyLoginBeginReq struct {
	Username string `json:"username"`
}

// PasskeyLoginFinishReq 完成通行密钥登录（全部经 JSON Body 传递）
type PasskeyLoginFinishReq struct {
	SessionKey string          `json:"session_key"`
	Credential json.RawMessage `json:"credential"`
	RememberMe bool            `json:"remember_me"`
}

// RenamePasskeyReq 重命名通行密钥
type RenamePasskeyReq struct {
	Name string `json:"name"`
	ID   uint   `path:"id"`
}
