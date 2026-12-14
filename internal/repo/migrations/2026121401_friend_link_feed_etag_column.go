package migrations

import (
	"github.com/go-gormigrate/gormigrate/v2"
	"gorm.io/gorm"
)

type friendLink2026121401 struct {
	FeedETag string `gorm:"column:feed_etag;type:varchar(256);not null;default:''"`
}

func (friendLink2026121401) TableName() string { return "friend_links" }

// friendLinkFeedETagColumn 修正历史 AutoMigrate 将 FriendLink.FeedETag 建为 feed_e_tag 的列名偏差：
// 采用 expand-contract 策略保证多副本滚动发布期间零报错：
// - 若缺少 feed_etag 列，先新增 feed_etag（NOT NULL DEFAULT ”）
// - 归一化可能存在的 NULL 值（如人工加过可空列），避免随后的 AutoMigrate 执行 SET NOT NULL 报错
// - 若存在旧列 feed_e_tag，将其非空值回填到 feed_etag；本次暂保留 feed_e_tag 供滚动窗口内的旧副本平滑下线，下个版本再清理
func friendLinkFeedETagColumn() *gormigrate.Migration {
	return &gormigrate.Migration{
		ID: "2026121401_friend_link_feed_etag_column",
		Migrate: func(tx *gorm.DB) error {
			m := tx.Migrator()
			if !m.HasTable("friend_links") {
				return nil
			}
			if !m.HasColumn("friend_links", "feed_etag") {
				if err := m.AddColumn(&friendLink2026121401{}, "FeedETag"); err != nil {
					return err
				}
			}
			if m.HasColumn("friend_links", "feed_e_tag") {
				if err := tx.Exec("UPDATE friend_links SET feed_etag = feed_e_tag WHERE (feed_etag = '' OR feed_etag IS NULL) AND feed_e_tag IS NOT NULL AND feed_e_tag <> ''").Error; err != nil {
					return err
				}
			}
			return tx.Exec("UPDATE friend_links SET feed_etag = '' WHERE feed_etag IS NULL").Error
		},
	}
}
