package v1

import (
	"context"
	"encoding/json"
	"io"
	"net/http"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/cloudwego/hertz/pkg/common/utils"
	"github.com/snowykami/neo-blog/internal/ctxutils"
	"github.com/snowykami/neo-blog/internal/dto"
	"github.com/snowykami/neo-blog/internal/service"
	"github.com/snowykami/neo-blog/pkg/resps"
)

// passkeyMaxBodyBytes 限制 Passkey JSON 请求体最大 64 KiB，防止未鉴权接口被超大请求体耗尽内存
const passkeyMaxBodyBytes = 64 * 1024

type PasskeyController struct {
	service *service.PasskeyService
}

func NewPasskeyController() *PasskeyController {
	return &PasskeyController{service: service.NewPasskeyService()}
}

func readLimitedPasskeyBody(c *app.RequestContext) ([]byte, bool) {
	if cl := c.Request.Header.ContentLength(); cl > passkeyMaxBodyBytes {
		resps.Custom(c, http.StatusRequestEntityTooLarge, "request_body_too_large", nil)
		return nil, false
	}
	if stream := c.RequestBodyStream(); stream != nil {
		data, err := io.ReadAll(io.LimitReader(stream, passkeyMaxBodyBytes+1))
		if err != nil {
			resps.BadRequest(c, resps.ErrParamInvalid)
			return nil, false
		}
		if len(data) > passkeyMaxBodyBytes {
			resps.Custom(c, http.StatusRequestEntityTooLarge, "request_body_too_large", nil)
			return nil, false
		}
		if len(data) > 0 {
			return data, true
		}
	}
	body := c.Request.Body()
	if len(body) > passkeyMaxBodyBytes {
		resps.Custom(c, http.StatusRequestEntityTooLarge, "request_body_too_large", nil)
		return nil, false
	}
	return body, true
}

func (p *PasskeyController) List(ctx context.Context, c *app.RequestContext) {
	resp, svcerr := p.service.List(ctx)
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, resp)
}

func (p *PasskeyController) BeginRegistration(ctx context.Context, c *app.RequestContext) {
	resp, svcerr := p.service.BeginRegistration(ctx, string(c.GetHeader("Origin")))
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, resp)
}

func (p *PasskeyController) FinishRegistration(ctx context.Context, c *app.RequestContext) {
	body, ok := readLimitedPasskeyBody(c)
	if !ok {
		return
	}
	var req dto.PasskeyRegisterFinishReq
	if err := json.Unmarshal(body, &req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	resp, svcerr := p.service.FinishRegistration(ctx, &req, string(c.GetHeader("Origin")))
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, resp)
}

func (p *PasskeyController) BeginLogin(ctx context.Context, c *app.RequestContext) {
	body, ok := readLimitedPasskeyBody(c)
	if !ok {
		return
	}
	var req dto.PasskeyLoginBeginReq
	if len(body) > 0 {
		_ = json.Unmarshal(body, &req)
	}
	resp, svcerr := p.service.BeginLogin(ctx, &req, c.ClientIP(), string(c.GetHeader("Origin")))
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, resp)
}

func (p *PasskeyController) FinishLogin(ctx context.Context, c *app.RequestContext) {
	body, ok := readLimitedPasskeyBody(c)
	if !ok {
		return
	}
	var req dto.PasskeyLoginFinishReq
	if err := json.Unmarshal(body, &req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	resp, svcerr := p.service.FinishLogin(ctx, &req, c.ClientIP(), string(c.GetHeader("Origin")))
	if svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	ctxutils.Set2Tokens(c, resp.Token, resp.RefreshToken)
	resps.Ok(c, resps.Success, utils.H{
		"token": resp.Token,
		"user":  resp.User,
	})
}

func (p *PasskeyController) Rename(ctx context.Context, c *app.RequestContext) {
	var req dto.RenamePasskeyReq
	if err := c.BindAndValidate(&req); err != nil {
		resps.BadRequest(c, resps.ErrParamInvalid)
		return
	}
	if svcerr := p.service.Rename(ctx, &req); svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, nil)
}

func (p *PasskeyController) Delete(ctx context.Context, c *app.RequestContext) {
	if svcerr := p.service.Delete(ctx, ctxutils.GetIDParam(c).Uint); svcerr != nil {
		resps.Error(c, svcerr)
		return
	}
	resps.Ok(c, resps.Success, nil)
}
