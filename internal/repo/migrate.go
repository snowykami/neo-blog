package repo

import (
	"context"
	"fmt"

	"github.com/go-gormigrate/gormigrate/v2"
	"github.com/snowykami/neo-blog/internal/model"
	"github.com/snowykami/neo-blog/internal/repo/migrations"
	"gorm.io/gorm"
)

const (
	// migrationTable 记录已执行版本迁移的表
	migrationTable = "schema_migrations"
	// migrationLockKey Postgres 咨询锁的键，多实例同时启动时串行执行迁移
	migrationLockKey int64 = 0x6e656f626c6f67 // "neoblog"
)

// runMigrationsUnlocked 在已持有迁移咨询锁的前提下执行未执行的版本迁移，再由 AutoMigrate 补齐纯增量的表、列和索引
//   - 全新库：直接按最新模型建表，并把全部版本迁移标记为已执行
//   - 旧库（有表但没有迁移记录）：从第一条版本迁移开始执行
//   - 已记录版本的库：只执行未执行的版本迁移；库中有当前代码不认识的迁移（如回退到旧版本）时拒绝启动
func runMigrationsUnlocked() error {
	if GetDB().Dialector.Name() == "postgres" {
		// Postgres 连接默认带会话级 statement_timeout；迁移和建索引可能耗时较长，在独立连接上临时放宽并在归还连接池前恢复
		return GetDB().Connection(func(tx *gorm.DB) error {
			_ = tx.Exec("SET statement_timeout = 0").Error
			defer tx.Exec("RESET statement_timeout")
			return runMigrationsOnDB(tx)
		})
	}
	return runMigrationsOnDB(GetDB())
}

func runMigrationsOnDB(tx *gorm.DB) error {
	m := gormigrate.New(tx, &gormigrate.Options{
		TableName:                 migrationTable,
		UseTransaction:            true,
		ValidateUnknownMigrations: true,
	}, migrations.List())
	if isFreshDatabase(tx) {
		m.InitSchema(autoMigrateModels)
	}
	if err := m.Migrate(); err != nil {
		return fmt.Errorf("run migrations: %w", err)
	}
	if err := autoMigrateModels(tx); err != nil {
		return err
	}
	return createQueryIndexesWithDB(tx)
}

// isFreshDatabase 既没有迁移记录也没有业务表时视为全新库
func isFreshDatabase(tx *gorm.DB) bool {
	migrator := tx.Migrator()
	return !migrator.HasTable(migrationTable) && !migrator.HasTable(&model.User{})
}

// lockMigration Postgres 下在独立连接上持有咨询锁直到迁移结束；SQLite 只支持单实例，无需加锁
func lockMigration() (func(), error) {
	if GetDB().Dialector.Name() != "postgres" {
		return func() {}, nil
	}
	sqlDB, err := GetDB().DB()
	if err != nil {
		return nil, err
	}
	ctx := context.Background()
	conn, err := sqlDB.Conn(ctx)
	if err != nil {
		return nil, err
	}
	// 等待其他副本执行长迁移时不能被默认会话级 statement_timeout (15s) 强杀
	_, _ = conn.ExecContext(ctx, "SET statement_timeout = 0")
	if _, err := conn.ExecContext(ctx, "SELECT pg_advisory_lock($1)", migrationLockKey); err != nil {
		_, _ = conn.ExecContext(ctx, "RESET statement_timeout")
		_ = conn.Close()
		return nil, fmt.Errorf("acquire migration lock: %w", err)
	}
	return func() {
		_, _ = conn.ExecContext(ctx, "SELECT pg_advisory_unlock($1)", migrationLockKey)
		_, _ = conn.ExecContext(ctx, "RESET statement_timeout")
		_ = conn.Close()
	}, nil
}

// autoMigrateModels 按最新模型补齐表和列（只做增量，不删列、不改名）
func autoMigrateModels(tx *gorm.DB) error {
	return tx.AutoMigrate(models...)
}
