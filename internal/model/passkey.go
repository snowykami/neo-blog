package model

import (
	"encoding/base64"
	"strings"
	"time"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/snowykami/neo-blog/internal/dto"
	"gorm.io/gorm"
)

// UserPasskey 用户的通行密钥（WebAuthn / FIDO2 凭据）
type UserPasskey struct {
	gorm.Model
	LastUsedAt      *time.Time
	Name            string `gorm:"type:varchar(64);not null;default:''"`         // 用户自定义设备名（如 "MacBook Pro"）
	CredentialID    string `gorm:"type:varchar(512);not null;uniqueIndex"`       // Base64URL Raw 编码的凭据 ID
	PublicKey       []byte `gorm:"not null"`                                     // COSE 公钥字节（由 GORM 按方言映射为 SQLite blob / Postgres bytea）
	AttestationType string `gorm:"type:varchar(64);not null;default:''"`         // none / packed / ...
	AAGUID          []byte                                                       // 认证器型号标识（16 字节，由 GORM 按方言映射为 blob / bytea）
	Transports      string `gorm:"type:varchar(128);not null;default:''"`        // 逗号分隔的传输方式（internal,hybrid,usb...）
	UserID          uint   `gorm:"not null;index"`                               // 所属用户 ID
	SignCount       uint32 `gorm:"not null;default:0"`                           // 签名计数器（防克隆重放）
	BackupEligible  bool   `gorm:"not null;default:false"`                       // 是否支持云端同步（Passkey 标识）
	BackupState     bool   `gorm:"not null;default:false"`                       // 当前是否已备份同步
	CloneWarning    bool   `gorm:"not null;default:false"`                       // 是否检测到计数器回退风险
}

// ToWebAuthnCredential 转换为 go-webauthn 可验证的 Credential 结构
func (p *UserPasskey) ToWebAuthnCredential() (webauthn.Credential, error) {
	credID, err := base64.RawURLEncoding.DecodeString(p.CredentialID)
	if err != nil {
		return webauthn.Credential{}, err
	}
	var transports []protocol.AuthenticatorTransport
	if p.Transports != "" {
		for _, part := range strings.Split(p.Transports, ",") {
			if t := strings.TrimSpace(part); t != "" {
				transports = append(transports, protocol.AuthenticatorTransport(t))
			}
		}
	}
	return webauthn.Credential{
		ID:              credID,
		PublicKey:       p.PublicKey,
		AttestationType: p.AttestationType,
		Transport:       transports,
		Flags: webauthn.CredentialFlags{
			BackupEligible: p.BackupEligible,
			BackupState:    p.BackupState,
		},
		Authenticator: webauthn.Authenticator{
			AAGUID:       p.AAGUID,
			SignCount:    p.SignCount,
			CloneWarning: p.CloneWarning,
		},
	}, nil
}

// EncodeCredentialID 将原始字节凭据 ID 编码为无填充 Base64URL 字符串
func EncodeCredentialID(raw []byte) string {
	return base64.RawURLEncoding.EncodeToString(raw)
}

// JoinTransports 将认证器传输方式切片序列化为逗号分隔字符串
func JoinTransports(transports []protocol.AuthenticatorTransport) string {
	if len(transports) == 0 {
		return ""
	}
	parts := make([]string, 0, len(transports))
	for _, t := range transports {
		if s := strings.TrimSpace(string(t)); s != "" {
			parts = append(parts, s)
		}
	}
	return strings.Join(parts, ",")
}

// ToDto 转为前端安全设置页展示用的精简结构（不暴露公钥等内部字节）
func (p *UserPasskey) ToDto() dto.PasskeyDto {
	var transports []string
	if p.Transports != "" {
		for _, part := range strings.Split(p.Transports, ",") {
			if t := strings.TrimSpace(part); t != "" {
				transports = append(transports, t)
			}
		}
	}
	return dto.PasskeyDto{
		ID:             p.ID,
		Name:           p.Name,
		Transports:     transports,
		BackupEligible: p.BackupEligible,
		BackupState:    p.BackupState,
		CloneWarning:   p.CloneWarning,
		LastUsedAt:     p.LastUsedAt,
		CreatedAt:      p.CreatedAt,
	}
}
