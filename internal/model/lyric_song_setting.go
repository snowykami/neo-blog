package model

import "time"

// LyricSongSetting 一首歌的歌词人工设置（与按来源保存的 LyricSetting 同属「歌词的人工设置」，见 docs/music-player-spec.md 7.2n）：
// PinnedKind 为管理员选定的全站默认歌词来源（ttml / ncm / qq / kugou），所有读者默认显示这一来源，读者仍可在本地临时切换；
// PinnedTTMLFile 为当 PinnedKind == "ttml" 时可选指定的 AMLL raw-lyrics 副本文件名（为空时按默认优先级自动选择）
type LyricSongSetting struct {
	UpdatedAt      time.Time
	PinnedKind     string `gorm:"type:varchar(16);not null;default:''"`
	PinnedTTMLFile string `gorm:"type:varchar(128);not null;default:''"`
	ID             uint   `gorm:"primaryKey"`
	SongID         int64  `gorm:"not null;uniqueIndex"`
}
