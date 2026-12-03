package service

import (
	"context"
	"testing"

	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/repo"
)

func TestPasskeyLifecycleAndSecurityBoundaries(t *testing.T) {
	authorCtx, adminCtx, _, samplePost, _ := setupEditTest(t)
	if err := repo.KV.SetKV("base_url", "https://blog.example.com"); err != nil {
		t.Fatalf("set base_url: %v", err)
	}
	s := NewPasskeyService()

	// 1. 未登录不能读取或注册 Passkey
	if _, svcerr := s.List(context.Background()); svcerr == nil || svcerr.Code != 401 {
		t.Fatalf("expected 401 for anonymous List, got: %v", svcerr)
	}
	if _, svcerr := s.BeginRegistration(context.Background(), "https://blog.example.com"); svcerr == nil || svcerr.Code != 401 {
		t.Fatalf("expected 401 for anonymous BeginRegistration, got: %v", svcerr)
	}

	// 2. 已登录用户生成注册 challenge，且 session_key 只能消费一次（防重放）
	beginResp, svcerr := s.BeginRegistration(authorCtx, "https://blog.example.com")
	if svcerr != nil || beginResp.SessionKey == "" || beginResp.Options == nil {
		t.Fatalf("BeginRegistration failed: resp=%+v err=%v", beginResp, svcerr)
	}
	// 伪造请求体应失败并消费掉 session_key
	if _, svcerr := s.FinishRegistration(authorCtx, &dto.PasskeyRegisterFinishReq{
		SessionKey: beginResp.SessionKey,
		Name:       "MacBook Pro",
		Credential: []byte(`{"id":"invalid"}`),
	}, "https://blog.example.com"); svcerr == nil || svcerr.Message != "passkey_verification_failed" {
		t.Fatalf("expected passkey_verification_failed, got: %v", svcerr)
	}
	// 再次使用同一 session_key 必须报 session_expired（已被一次性原子消费）
	if _, svcerr := s.FinishRegistration(authorCtx, &dto.PasskeyRegisterFinishReq{
		SessionKey: beginResp.SessionKey,
		Name:       "MacBook Pro",
		Credential: []byte(`{"id":"invalid"}`),
	}, "https://blog.example.com"); svcerr == nil || svcerr.Message != "passkey_session_expired" {
		t.Fatalf("expected passkey_session_expired on replay, got: %v", svcerr)
	}

	// 3. 插入一条属于 author 的 Passkey，验证 List / Rename / Delete 与跨用户防越权
	row := &model.UserPasskey{
		UserID:       samplePost.UserID,
		Name:         "My Touch ID",
		CredentialID: model.EncodeCredentialID([]byte("cred-123456")),
		PublicKey:    []byte("pk-bytes"),
	}
	if err := repo.Passkey.Create(context.Background(), row); err != nil {
		t.Fatalf("create passkey: %v", err)
	}

	listResp, svcerr := s.List(authorCtx)
	if svcerr != nil || len(listResp.Passkeys) != 1 || listResp.Passkeys[0].Name != "My Touch ID" {
		t.Fatalf("unexpected list response: %+v err=%v", listResp, svcerr)
	}

	// 其他用户（admin）不能重命名或删除 author 的 Passkey
	if svcerr := s.Rename(adminCtx, &dto.RenamePasskeyReq{ID: row.ID, Name: "Stolen"}); svcerr == nil || svcerr.Code != 404 {
		t.Fatalf("expected 404 when renaming other user's passkey, got: %v", svcerr)
	}
	if svcerr := s.Delete(adminCtx, row.ID); svcerr == nil || svcerr.Code != 404 {
		t.Fatalf("expected 404 when deleting other user's passkey, got: %v", svcerr)
	}

	// 本人可正常重命名与删除
	if svcerr := s.Rename(authorCtx, &dto.RenamePasskeyReq{ID: row.ID, Name: "Work MacBook"}); svcerr != nil {
		t.Fatalf("Rename failed: %v", svcerr)
	}
	if svcerr := s.Delete(authorCtx, row.ID); svcerr != nil {
		t.Fatalf("Delete failed: %v", svcerr)
	}

	// 4. Discoverable 无用户名登录 BeginLogin 正常生成 challenge
	loginBegin, svcerr := s.BeginLogin(context.Background(), &dto.PasskeyLoginBeginReq{}, "198.51.100.10", "https://blog.example.com")
	if svcerr != nil || loginBegin.SessionKey == "" || loginBegin.Options == nil {
		t.Fatalf("BeginLogin discoverable failed: %+v err=%v", loginBegin, svcerr)
	}

	// 5. buildWebAuthnInstance 拒绝公网裸 IP，且非开发模式下 base_url 为空时拒绝伪造 Origin
	if err := repo.KV.SetKV("base_url", "http://203.0.113.5:8080"); err != nil {
		t.Fatalf("set ip base_url: %v", err)
	}
	if _, svcerr := buildWebAuthnInstance("http://203.0.113.5:8080"); svcerr == nil || svcerr.Message != "passkey_origin_not_configured" {
		t.Fatalf("expected passkey_origin_not_configured for non-loopback IP, got: %v", svcerr)
	}
	if err := repo.KV.SetKV("base_url", ""); err != nil {
		t.Fatalf("clear base_url: %v", err)
	}
	if _, svcerr := buildWebAuthnInstance("https://evil.example.com"); svcerr == nil || svcerr.Message != "passkey_origin_not_configured" {
		t.Fatalf("expected passkey_origin_not_configured when base_url is empty, got: %v", svcerr)
	}
}
