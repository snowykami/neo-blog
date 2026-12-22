package service

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/snowykami/neo-blog/internal/dto"
)

func TestBilibiliVideo(t *testing.T) {
	const id = "BV1tnSAzFEhX"
	for _, test := range []struct {
		id     string
		status int
	}{{"../view", 400}, {id, 403}} {
		if _, err := GetBilibiliVideo(context.Background(), dto.BilibiliVideoReq{BVID: test.id}); err == nil || err.Code != test.status {
			t.Fatalf("unexpected access: %v", err)
		}
	}
	urls := ExtractContentExternalURLs(`<div data-component="bilibiliVideo" data-props="{&quot;bvid&quot;:&quot;BV1tnSAzFEhX&quot;}"></div>`)
	if _, ok := urls[bilibiliURL(id)]; !ok {
		t.Fatal("missing video reference")
	}
	calls := 0
	client := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.URL.Host != "api.bilibili.com" || r.URL.Query().Get("bvid") != id || r.Header.Get("Cookie") != "" {
			t.Fatal("unexpected request")
		}
		var raw string
		switch r.URL.Path {
		case "/x/web-interface/view":
			raw = `{"code":0,"data":{"duration":500,"pages":[{"cid":42,"duration":243,"dimension":{"width":1080,"height":1920}}]}}`
		case "/x/player/playurl":
			if r.URL.Query().Get("cid") != "42" || r.URL.Query().Get("platform") != "html5" {
				t.Fatal("wrong source")
			}
			raw = `{"code":0,"data":{"timelength":242816,"durl":[{"url":"https://cdn.bilivideo.com/movie.mp4?x=1&y=2"}]}}`
		default:
			t.Fatal("unexpected media request")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(raw))}, nil
	})}
	v, err := fetchBilibiliVideo(context.Background(), client, id)
	if err != nil || calls != 2 || v.Duration != 243 || v.Width != 1080 || v.Height != 1920 || v.Src != "https://cdn.bilivideo.com/movie.mp4?x=1&y=2" {
		t.Fatalf("video=%+v err=%v", v, err)
	}
	for _, raw := range []string{"https://cdn.bilivideo.com.example.com", "https://x@cdn.bilivideo.com", "file://cdn.bilivideo.com/x"} {
		if bilibiliAsset(raw, "bilivideo.com") != "" {
			t.Fatal("unsafe source")
		}
	}
}
