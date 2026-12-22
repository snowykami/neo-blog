package dto

type BilibiliVideoReq struct {
	BVID       string `query:"bvid"`
	TargetType string `query:"target_type"`
	TargetID   uint   `query:"target_id"`
}

// BilibiliVideoDto 仅返回公开信息和临时直链，时长单位为秒。
type BilibiliVideoDto struct {
	Title    string `json:"title"`
	Cover    string `json:"cover"`
	Src      string `json:"src"`
	Width    int    `json:"width"`
	Height   int    `json:"height"`
	Duration int    `json:"duration"`
}
