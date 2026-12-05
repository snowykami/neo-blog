package model

import (
	"gorm.io/gorm"
)

type File struct {
	gorm.Model
	Hash       string `gorm:"not null"` // 文件哈希值 File hash
	Group      string // 分组名称
	Name       string // 文件名，为空显示未hash
	MimeType   string `gorm:"index"`                    // 文件 MIME 类型 File MIME type
	UserID     uint   `gorm:"not null;index"`           // 上传者ID Uploader ID
	ProviderID uint   `gorm:"not null;default:1;index"` // 存储提供商ID Storage provider ID,默认是第一个
	Size       int64  `gorm:"index"`                    // 文件大小 File size
}

func (f *File) ToDto() map[string]any {
	return map[string]any{
		"id":          f.ID,
		"hash":        f.Hash,
		"user_id":     f.UserID,
		"provider_id": f.ProviderID,
		"group":       f.Group,
		"name":        f.Name,
		"size":        f.Size,
		"created_at":  f.CreatedAt,
		"updated_at":  f.UpdatedAt,
		"mime_type":   f.MimeType,
	}
}

type StorageProviderModelAndDto struct {
	gorm.Model
	Name string `gorm:"not null" json:"name"` // 存储提供商名称 Storage provider name
	Type string `gorm:"not null" json:"type"` // 存储提供商类型 local/webdav/s3/sftp等
	StorageProviderConfig
	ID                 uint  `gorm:"primaryKey" path:"id" json:"id"`                                            // 主键 ID
	IsDefault          bool  `gorm:"index:unique_default_partial,where:is_default;default:0" json:"is_default"` // 是否为默认存储提供者 Only one provider can be default
	MirrorOfID         *uint `gorm:"index" json:"mirror_of_id"`                                                 // 绑定的主存储 ID（非空表示该存储为从存储/备份存储）
	MirrorSyncDelete   bool  `gorm:"default:false" json:"mirror_sync_delete"`                                   // 主存储物理删除对象时是否同步删除从存储副本
	MirrorReadFallback bool  `gorm:"default:true" json:"mirror_read_fallback"`                                  // 读取主存储失败时是否自动降级从从存储回读
}

// IsMirror 是否为绑定在某个主存储下的从存储（备份存储）
func (sp *StorageProviderModelAndDto) IsMirror() bool {
	return sp != nil && sp.MirrorOfID != nil && *sp.MirrorOfID > 0
}

func (sp *StorageProviderModelAndDto) TableName() string {
	return "storage_providers"
}

// 这部分dto和model共用
type StorageProviderConfig struct {
	// for local & webdav storage provider
	BaseDir string `json:"base_dir"` // 本地存储目录 Local storage directory
	// for s3 storage provider
	S3Region          string `json:"s3_region"`            // S3区域 S3 region
	S3Bucket          string `json:"s3_bucket"`            // S3桶名 S3 bucket name
	S3Prefix          string `json:"s3_prefix"`            // S3对象前缀 S3 object prefix
	S3AccessKeyID     string `json:"s3_access_key_id"`     // AWS访问密钥ID AWS Access Key ID
	S3SecretAccessKey string `json:"s3_secret_access_key"` // AWS访问密钥 AWS Secret Access Key
	S3Endpoint        string `json:"s3_endpoint"`          // 自定义端点 Custom endpoint (for S3-compatible services)
	S3BaseURL         string `json:"s3_base_url"`          // 用于生成公开访问URL的基础URL Base URL for generating public access URLs
	// for webdav only
	WebDAVEndpoint       string `json:"webdav_endpoint"`                             // WebDAV服务器基础URL WebDAV server base URL
	WebDAVUsername       string `json:"webdav_username"`                             // WebDAV用户名 WebDAV username
	WebDAVPassword       string `json:"webdav_password"`                             // WebDAV密码 WebDAV password
	HasS3SecretAccessKey bool   `gorm:"-" json:"has_s3_secret_access_key,omitempty"` // 是否已保存 S3 密钥（读取接口脱敏后用该标记告知前端）
	S3PathStyle          bool   `json:"s3_path_style"`                               // 是否使用路径风格URL Whether to use path-style URLs
	HasWebDAVPassword    bool   `gorm:"-" json:"has_webdav_password,omitempty"`      // 是否已保存 WebDAV 密码（读取接口脱敏后用该标记告知前端）
	// for sftp only
}

// SanitizeSecrets 清空返回给客户端的敏感凭据明文，仅保留布尔已配置标记
func (sp *StorageProviderModelAndDto) SanitizeSecrets() {
	if sp == nil {
		return
	}
	sp.HasS3SecretAccessKey = sp.S3SecretAccessKey != ""
	sp.HasWebDAVPassword = sp.WebDAVPassword != ""
	sp.S3SecretAccessKey = ""
	sp.WebDAVPassword = ""
}
