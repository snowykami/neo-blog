package config

import (
	_ "embed"
	"encoding/json"
	"math"
	"strings"
	"unicode"

	"github.com/google/jsonschema-go/jsonschema"
)

// 由 web/src/components/blog-home/scenery/scene.ts 的 Zod 定义生成。
//
//go:embed hero_scene.schema.json
var heroSceneSchema []byte

var heroSceneValidator = func() *jsonschema.Resolved {
	var schema jsonschema.Schema
	if err := json.Unmarshal(heroSceneSchema, &schema); err != nil {
		panic(err)
	}
	resolved, err := schema.Resolve(nil)
	if err != nil {
		panic(err)
	}
	return resolved
}()

// 与浏览器 String.trim 的空白范围一致。长度由 JSON Schema 按 Unicode 码点校验。
func blankSceneName(name any) bool {
	return strings.TrimFunc(name.(string), func(r rune) bool {
		return r == 0xfeff || (r != 0x85 && unicode.IsSpace(r))
	}) == ""
}

// 与前端 layerCost 一致，防止小体积 JSON 展开出过多 SVG 节点。
func sceneLayerCost(layer map[string]any) int {
	switch layer["type"] {
	case "skyline":
		scale, ok := layer["scale"].(float64)
		if !ok {
			scale = 1
		}
		return int(math.Ceil(36 / scale))
	case "stairs":
		return 60
	case "garden":
		return 46
	case "tree":
		return 31
	case "cape":
		return 14
	default:
		return 6
	}
}

// 保留原始 JSON 字符串，避免站点配置的键名转换改写场景字段。
func decodeHeroScene(raw any) (any, bool) {
	source, ok := raw.(string)
	if !ok || len(source) > 64<<10 {
		return nil, false
	}
	if source == "" {
		return "", true
	}
	var scene map[string]any
	if json.Unmarshal([]byte(source), &scene) != nil || heroSceneValidator.Validate(scene) != nil {
		return nil, false
	}
	if blankSceneName(scene["name"]) || int(scene["time"].(float64)) >= len(scene["times"].([]any)) {
		return nil, false
	}
	for _, slot := range scene["times"].([]any) {
		if blankSceneName(slot.(map[string]any)["name"]) {
			return nil, false
		}
	}
	cost := 0
	for i, item := range scene["layers"].([]any) {
		layer := item.(map[string]any)
		cost += sceneLayerCost(layer)
		if cost > 320 || (i == 0 && layer["type"] != "sky") || (layer["type"] == "path" && (layer["d"] == nil || layer["fill"] == nil)) {
			return nil, false
		}
	}
	return source, true
}
