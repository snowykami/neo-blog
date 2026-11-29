package service

import (
	"strings"
	"sync"
	"sync/atomic"

	"github.com/sirupsen/logrus"
	"github.com/snowykami/neo-blog/internal/config"
	"github.com/snowykami/neo-blog/internal/repo"
	"github.com/snowykami/neo-blog/pkg/sharedstate"
	"github.com/snowykami/neo-blog/pkg/utils"
	"gorm.io/gorm"
)

const (
	OutboundSSRFDomainWhitelistKey = "outbound_ssrf_domain_whitelist"
	OutboundSSRFCIDRWhitelistKey   = "outbound_ssrf_cidr_whitelist"
	OutboundSSRFApplyToFriendsKey  = "outbound_ssrf_apply_to_friends"
)

var (
	emptyOutboundAllowlist       = &utils.OutboundAllowlist{}
	outboundAllowlistCache       atomic.Pointer[utils.OutboundAllowlist]
	friendOutboundAllowlistCache atomic.Pointer[utils.OutboundAllowlist]
	outboundAllowlistBoundDB     atomic.Pointer[gorm.DB]
	outboundSecurityReloadMu     sync.Mutex
	outboundSecurityListenOnce   sync.Once
	closeAllOutboundIdleConns    func()
	closeFriendOutboundIdleConns func()
)

func init() {
	closeAllOutboundIdleConns = func() {
		if linkPreviewTransport != nil {
			linkPreviewTransport.CloseIdleConnections()
		}
		clearLinkPreviewURLSetCache()
	}
	closeFriendOutboundIdleConns = func() {
		if friendOutboundTransport != nil {
			friendOutboundTransport.CloseIdleConnections()
		}
	}
	repo.KV.OnLocalChange(func(key string) {
		if key == "" || IsOutboundSSRFConfigKey(key) {
			ReloadOutboundAllowlist()
		}
	})
}

// IsOutboundSSRFConfigKey 判断配置键是否属于出站防 SSRF 白名单配置组
func IsOutboundSSRFConfigKey(key string) bool {
	return strings.HasPrefix(key, "outbound_ssrf_")
}

// ReloadOutboundAllowlist 从当前配置重新编译出站防 SSRF 白名单并原子替换进程内规则缓存；规则变化时主动关闭相关连接池空闲连接
func ReloadOutboundAllowlist() *utils.OutboundAllowlist {
	outboundSecurityReloadMu.Lock()
	prevAllDigest := outboundAllowlistCache.Load().Digest()
	prevFriendDigest := friendOutboundAllowlistCache.Load().Digest()

	curDB := repo.GetDB()
	if curDB == nil {
		outboundAllowlistBoundDB.Store(nil)
		outboundAllowlistCache.Store(emptyOutboundAllowlist)
		friendOutboundAllowlistCache.Store(emptyOutboundAllowlist)
		outboundSecurityReloadMu.Unlock()
		return emptyOutboundAllowlist
	}

	rawDomains := config.String(OutboundSSRFDomainWhitelistKey)
	rawCIDRs := config.String(OutboundSSRFCIDRWhitelistKey)
	applyToFriends := config.Bool(OutboundSSRFApplyToFriendsKey)

	domains := utils.SplitOutboundAllowlistInput(rawDomains)
	cidrs := utils.SplitOutboundAllowlistInput(rawCIDRs)

	compiled := emptyOutboundAllowlist
	if len(domains) > 0 || len(cidrs) > 0 {
		parsed, err := utils.ParseOutboundAllowlist(domains, cidrs)
		if err != nil {
			// 库内若存在异常脏数据，按最小权限原则安全降级为空白名单
			logrus.Warnf("parse outbound SSRF allowlist failed, falling back to strict public-only policy: %v", err)
		} else if parsed != nil {
			compiled = parsed
		}
	}

	friendCompiled := emptyOutboundAllowlist
	if applyToFriends {
		friendCompiled = compiled
	}

	outboundAllowlistCache.Store(compiled)
	friendOutboundAllowlistCache.Store(friendCompiled)
	outboundAllowlistBoundDB.Store(curDB)
	allChanged := prevAllDigest != compiled.Digest()
	friendChanged := prevFriendDigest != friendCompiled.Digest()
	outboundSecurityReloadMu.Unlock()

	if allChanged && closeAllOutboundIdleConns != nil {
		closeAllOutboundIdleConns()
	}
	if friendChanged && closeFriendOutboundIdleConns != nil {
		closeFriendOutboundIdleConns()
	}
	return compiled
}

func ensureOutboundAllowlistLoaded() {
	curDB := repo.GetDB()
	if curDB == nil {
		return
	}
	if outboundAllowlistCache.Load() != nil && outboundAllowlistBoundDB.Load() == curDB {
		return
	}
	ReloadOutboundAllowlist()
}

// GetOutboundAllowlist 获取外链预览等受控模块生效的出站防 SSRF 白名单快照
func GetOutboundAllowlist() *utils.OutboundAllowlist {
	ensureOutboundAllowlistLoaded()
	if al := outboundAllowlistCache.Load(); al != nil {
		return al
	}
	return emptyOutboundAllowlist
}

// GetFriendOutboundAllowlist 获取友链拨测与头像拉取生效的出站防 SSRF 白名单快照（受 outbound_ssrf_apply_to_friends 开关控制）
func GetFriendOutboundAllowlist() *utils.OutboundAllowlist {
	ensureOutboundAllowlistLoaded()
	if al := friendOutboundAllowlistCache.Load(); al != nil {
		return al
	}
	return emptyOutboundAllowlist
}

func onOutboundSecurityConfigChanged(key string) {
	if key != "" && !IsOutboundSSRFConfigKey(key) {
		return
	}
	if key == "" {
		repo.KV.InvalidateCache()
	} else {
		repo.KV.InvalidateCache(key)
	}
	ReloadOutboundAllowlist()
}

// ListenOutboundSecurityChanges 初始化出站防 SSRF 白名单缓存并订阅跨实例 config_changed 广播
func ListenOutboundSecurityChanges() {
	ReloadOutboundAllowlist()
	outboundSecurityListenOnce.Do(func() {
		sharedstate.OnNotify("config_changed", onOutboundSecurityConfigChanged)
	})
}
