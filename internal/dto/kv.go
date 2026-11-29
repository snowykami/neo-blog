package dto

type KVDto struct {
	Value    any    `json:"value"`
	Key      string `json:"key"`
	Secret   bool   `json:"secret,omitempty"`
	HasValue bool   `json:"has_value,omitempty"`
}

type SetKVReq struct {
	Value       any    `json:"value"`
	UpdateValue *bool  `json:"update_value,omitempty"`
	Secret      *bool  `json:"secret,omitempty"`
	Key         string `path:"key" json:"key"`
}

// SaveConfigReq 后台全局配置的修改，只包含改动的项
type SaveConfigReq struct {
	Items []KVDto `json:"items"`
}
