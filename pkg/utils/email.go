package utils

import (
	"bytes"
	"crypto/tls"
	"errors"
	"fmt"
	"html/template"

	"gopkg.in/gomail.v2"
)

type emailUtils struct{}

var Email = emailUtils{}

type EmailConfig struct {
	Username string // 邮箱用户名
	Address  string // 邮箱地址
	Host     string // 邮箱服务器地址
	Password string // 邮箱密码
	Port     int    // 邮箱服务器端口
	Enable   bool   // 邮箱启用状态
	SSL      bool   // 是否使用SSL
}

// Usable 邮件服务是否可用：已启用且填写了服务器与发件地址（只说明配置齐全，不保证 SMTP 一定连得上）
func (c *EmailConfig) Usable() bool {
	return c != nil && c.Enable && c.Host != "" && c.Address != ""
}

func (e *emailUtils) RenderTemplate(htmlTemplate string, data map[string]interface{}) (string, error) {
	// 使用Go的模板系统处理HTML模板
	tmpl, err := template.New("email").Parse(htmlTemplate)
	if err != nil {
		return "", fmt.Errorf("解析模板失败: %w", err)
	}
	var buf bytes.Buffer
	if err := tmpl.Execute(&buf, data); err != nil {
		return "", fmt.Errorf("执行模板失败: %w", err)
	}
	return buf.String(), nil
}

// SendEmail 使用gomail库发送邮件
func (e *emailUtils) SendEmail(emailConfig *EmailConfig, target, subject, content string, isHTML bool) error {
	return e.SendEmailWithHeaders(emailConfig, target, subject, content, isHTML, nil)
}

// SendEmailWithHeaders 同 SendEmail，额外写入自定义邮件头（如通知批量标识，方便排查重复投递）
func (e *emailUtils) SendEmailWithHeaders(emailConfig *EmailConfig, target, subject, content string, isHTML bool, headers map[string]string) error {
	if emailConfig == nil || !emailConfig.Enable {
		return errors.New("邮箱服务未启用")
	}
	// 创建新邮件
	m := gomail.NewMessage()
	m.SetHeader("From", emailConfig.Address)
	m.SetHeader("To", target)
	m.SetHeader("Subject", subject)
	for key, value := range headers {
		if key != "" && value != "" {
			m.SetHeader(key, value)
		}
	}
	// 设置内容类型
	if isHTML {
		m.SetBody("text/html", content)
	} else {
		m.SetBody("text/plain", content)
	}
	// 创建发送器
	d := gomail.NewDialer(emailConfig.Host, emailConfig.Port, emailConfig.Username, emailConfig.Password)
	// 配置SSL/TLS
	if emailConfig.SSL {
		d.SSL = true
	} else {
		// 对于非SSL但需要STARTTLS的情况，校验证书与主机名并要求 TLS 1.2+
		d.TLSConfig = &tls.Config{
			ServerName: emailConfig.Host,
			MinVersion: tls.VersionTLS12,
		}
	}
	// 发送邮件
	if err := d.DialAndSend(m); err != nil {
		return fmt.Errorf("发送邮件失败: %w", err)
	}
	return nil
}
