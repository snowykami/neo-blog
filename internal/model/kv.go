package model

type KV struct {
	Value  JSONMap
	Key    string `gorm:"primaryKey;type:varchar(64);not null;comment:键"`
	Secret bool   `gorm:"not null;default:false;comment:是否为敏感键"`
}
