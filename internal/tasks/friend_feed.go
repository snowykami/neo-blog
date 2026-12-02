package tasks

import (
	"time"

	"github.com/snowykami/neo-blog/internal/service"
)

// 每 1 小时唤醒检查一次；具体是否拉取每个友链由后台配置的 sync_interval_hours（默认 3h）及失败退避决定
const friendFeedTickInterval = 1 * time.Hour

// StartFriendFeedSync 定期同步已公开友链的 RSS 文章缓存并清理到期条目（多副本每轮仅一个实例执行）
func StartFriendFeedSync() {
	runPeriodically("friend_feed_sync", friendFeedTickInterval, func() {
		service.RunFriendFeedSyncRound(false)
	})
}
