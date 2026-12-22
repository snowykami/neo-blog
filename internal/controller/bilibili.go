package v1

import (
	"context"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/service"
	"github.com/snowykami/neo-blog/pkg/resps"
)

func GetBilibiliVideo(ctx context.Context, c *app.RequestContext) {
	c.Response.Header.Set("Cache-Control", "private, no-store")
	var req dto.BilibiliVideoReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	video, svcerr := service.GetBilibiliVideo(ctx, req)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, video)
}
