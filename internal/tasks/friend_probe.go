package tasks

import (
	"time"

	"github.com/snowykami/neo-blog/internal/service"
)

const friendProbeInterval = 6 * time.Hour

// StartFriendLinksProbe 定期拨测已公开友链的可达性与延迟，并按低频周期复核反链状态（多副本每轮仅一个实例执行）
func StartFriendLinksProbe() {
	// 首次引入星图时独立认领一轮，避免旧版巡检的跨副本冷却挡住首次采集。
	runPeriodically("friend_links_probe:v2", friendProbeInterval, func() {
		// 滚动更新时旧副本可能仍持有租约，不能把首轮采集委托给旧版本。
		done := stopDone()
		for attempt := 0; ; attempt++ {
			if service.TryRunFriendLinksProbeRound(false) {
				return
			}
			if attempt == 20 {
				return
			}
			select {
			case <-done:
				return
			case <-time.After(30 * time.Second):
			}
		}
	})
}
