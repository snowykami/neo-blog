package service

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/snowykami/neo-blog/internal/ctxutils"
	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/pkg/cache"
	"github.com/snowykami/neo-blog/pkg/errs"
	"golang.org/x/sync/singleflight"
)

var (
	bilibiliID     = regexp.MustCompile(`^BV[A-Za-z0-9]{10}$`)
	bilibiliCache  = cache.NewTiered("bilibili:video", 256, 2<<20)
	bilibiliGroup  singleflight.Group
	bilibiliClient = &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
)

func bilibiliURL(id string) string { return "https://www.bilibili.com/video/" + id + "/" }

// 复用正文外链白名单。查询权限先于缓存，草稿预览不会为访客放开解析。
func GetBilibiliVideo(ctx context.Context, req dto.BilibiliVideoReq) (*dto.BilibiliVideoDto, *errs.ServiceError) {
	if !bilibiliID.MatchString(req.BVID) {
		return nil, errs.NewBadRequest("invalid_request_parameters")
	}
	if !(ctxutils.IsAdmin(ctx) || ctxutils.IsEditor(ctx) || isURLAllowedForTarget(req.TargetType, req.TargetID, bilibiliURL(req.BVID))) {
		return nil, errs.NewForbidden("link_preview_not_allowed")
	}
	if video, ok := cache.GetJSON[dto.BilibiliVideoDto](bilibiliCache, req.BVID); ok {
		return &video, nil
	}
	result, err, _ := bilibiliGroup.Do(req.BVID, func() (any, error) {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 8*time.Second)
		defer cancel()
		video, err := fetchBilibiliVideo(ctx, bilibiliClient, req.BVID)
		if err == nil {
			cache.SetJSON(bilibiliCache, req.BVID, video, 5*time.Minute)
		}
		return video, err
	})
	if err != nil {
		return nil, errs.New(http.StatusBadGateway, "failed_to_get_target", err)
	}
	return result.(*dto.BilibiliVideoDto), nil
}

// 固定请求 B 站 JSON 接口，不携带登录信息，不跟随跳转，不请求媒体地址。
func bilibiliQuery(ctx context.Context, client *http.Client, path string, params url.Values, data any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.bilibili.com/x/"+path+"?"+params.Encode(), nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "neo-blog/1.0")
	req.Header.Set("Accept", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return errors.New("bilibili: " + resp.Status)
	}
	var body struct {
		Code int
		Data json.RawMessage
	}
	if json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(&body) != nil || body.Code != 0 {
		return errors.New("bilibili: unavailable")
	}
	return json.Unmarshal(body.Data, data)
}

func bilibiliAsset(raw, domain string) string {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.Port() != "" || !strings.HasSuffix(u.Hostname(), "."+domain) || (u.Scheme != "https" && u.Scheme != "http") {
		return ""
	}
	u.Scheme = "https"
	return u.String()
}

func fetchBilibiliVideo(ctx context.Context, client *http.Client, id string) (*dto.BilibiliVideoDto, error) {
	var info struct {
		Title, Pic string
		Pages      []struct {
			CID       int64
			Duration  int
			Dimension struct{ Width, Height, Rotate int }
		}
	}
	if err := bilibiliQuery(ctx, client, "web-interface/view", url.Values{"bvid": {id}}, &info); err != nil {
		return nil, err
	}
	if len(info.Pages) == 0 || info.Pages[0].CID <= 0 {
		return nil, errors.New("bilibili: missing video")
	}
	// BV 号对应第一分 P，不能用整部多 P 视频的总时长做剪辑上限。
	page := info.Pages[0]
	var play struct {
		Timelength int64
		Durl       []struct{ URL string }
	}
	params := url.Values{"bvid": {id}, "cid": {strconv.FormatInt(page.CID, 10)}, "platform": {"html5"}, "fnval": {"1"}, "qn": {"64"}}
	if err := bilibiliQuery(ctx, client, "player/playurl", params, &play); err != nil {
		return nil, err
	}
	if len(play.Durl) != 1 {
		return nil, errors.New("bilibili: no single MP4")
	}
	src := bilibiliAsset(play.Durl[0].URL, "bilivideo.com")
	if play.Timelength > 0 {
		page.Duration = int((play.Timelength + 999) / 1000)
	}
	if src == "" || page.Duration <= 0 {
		return nil, errors.New("bilibili: invalid media")
	}
	w, h := page.Dimension.Width, page.Dimension.Height
	if page.Dimension.Rotate == 1 {
		w, h = h, w
	}
	return &dto.BilibiliVideoDto{Title: info.Title, Cover: bilibiliAsset(info.Pic, "hdslb.com"), Width: w, Height: h, Duration: page.Duration, Src: src}, nil
}
