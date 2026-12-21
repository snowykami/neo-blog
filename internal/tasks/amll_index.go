package tasks

import (
	"context"
	"time"

	"github.com/sirupsen/logrus"
	"github.com/snowykami/neo-blog/internal/service"
)

// amllIndexSyncInterval 定期检查 AMLL TTML DB version.json 的周期：
// commit 未变时仅一次几百字节探测即跳过；多副本部署时每轮由单个实例执行并广播其余实例热重载。
const amllIndexSyncInterval = 6 * time.Hour

// StartAMLLIndexSync 启动 AMLL 多副本索引周期同步任务
func StartAMLLIndexSync() {
	runPeriodically("music_amll_index_sync", amllIndexSyncInterval, func() {
		if err := service.SyncAMLLIndex(context.Background()); err != nil {
			logrus.Warnf("sync amll index failed: %v", err)
		}
	})
}
