package config

import (
	"strings"
	"testing"
)

func TestHeroSceneRoundTrip(t *testing.T) {
	setupDB(t)
	const source = `{"version":"svg-1","name":"test","focusX":800,"seed":0,"time":0,"times":[{"name":"t","sky":"aaaaaa bbbbbb cccccc","sea":"aaaaaa bbbbbb cccccc","cloud":"aaaaaa bbbbbb cccccc dddddd","hill":"aaaaaa bbbbbb cccccc","leaf":"aaaaaa bbbbbb cccccc dddddd eeeeee","ink":"aaaaaa","sunX":0,"sunY":0,"night":false,"lights":false}],"layers":[{"type":"sky","x":0,"y":0}]}`
	if err := Save([]Change{{Key: "home_hero_image", Value: "https://example.org/banner.png"}, {Key: "home_hero_scene", Value: source}}); err != nil {
		t.Fatal(err)
	}
	if _, ok := decodeHeroScene(strings.Replace(source, "test", strings.Repeat("🌙", 32), 1)); !ok {
		t.Fatal("valid Unicode name rejected")
	}
	for _, bad := range []string{
		strings.Replace(source, "test", "  ", 1),
		strings.Replace(source, `"name":"t"`, `"name":"  "`, 1),
		strings.Replace(source, "test", strings.Repeat("🌙", 33), 1),
		strings.Replace(source, `"y":0}`, `"y":0},{"type":"skyline","x":0,"y":151,"scale":0.1}`, 1),
		strings.Replace(source, `"y":0}`, `"y":0}`+strings.Repeat(`,{"type":"tree","x":0,"y":0}`, 11), 1),
		strings.Replace(source, `"time":0`, `"time":1`, 1), strings.Replace(source, `"type":"sky"`, `"type":"sky","onclick":"run"`, 1), strings.Replace(source, "aaaaaa", "url(x)", 1), "null", source + strings.Repeat(" ", 65536),
	} {
		if err := Save([]Change{{Key: "home_hero_scene", Value: bad}}); err == nil {
			t.Fatal("invalid scene accepted")
		}
	}
	if got := SiteInfo()["home_hero"].(map[string]any)["scene"]; got != source {
		t.Fatalf("unexpected scene: %v", got)
	}
	if err := Save([]Change{{Key: "home_hero_scene", Value: ""}}); err != nil {
		t.Fatal(err)
	}
	hero := SiteInfo()["home_hero"].(map[string]any)
	if hero["scene"] != "" || hero["image"] != "https://example.org/banner.png" {
		t.Fatal(hero)
	}
}
