import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/browser'
import type { BaseResponse } from '@/models/resp'
import type { User } from '@/models/user'
import axiosClient from './client'

export interface PasskeyItem {
  id: number
  name: string
  transports: string[]
  backupEligible: boolean
  backupState: boolean
  cloneWarning: boolean
  lastUsedAt: string | null
  createdAt: string
}

export interface PasskeyRegisterBeginResp {
  sessionKey: string
  options: PublicKeyCredentialCreationOptionsJSON
}

export interface PasskeyLoginBeginResp {
  sessionKey: string
  options: PublicKeyCredentialRequestOptionsJSON
}

export async function listPasskeys(): Promise<BaseResponse<{ passkeys: PasskeyItem[] }>> {
  const res = await axiosClient.get('/user/passkeys')
  return res.data
}

export async function beginPasskeyRegistration(): Promise<BaseResponse<PasskeyRegisterBeginResp>> {
  const res = await axiosClient.post('/user/passkeys/register/begin')
  return res.data
}

/**
 * 完成 Passkey 注册：通过 JSON Body 传递 session_key、name 与原始 credential，
 * 以字符串形式发送绕过 axiosClient 的 camelToSnakeObj，既避免令牌进入 URL 日志，又保留 W3C 标准字段名。
 */
export async function finishPasskeyRegistration(
  sessionKey: string,
  name: string,
  attestation: RegistrationResponseJSON,
): Promise<BaseResponse<PasskeyItem>> {
  const res = await axiosClient.post(
    '/user/passkeys/register/finish',
    JSON.stringify({
      session_key: sessionKey,
      name,
      credential: attestation,
    }),
    {
      headers: { 'Content-Type': 'application/json' },
    },
  )
  return res.data
}

export async function renamePasskey(id: number, name: string): Promise<BaseResponse<null>> {
  const res = await axiosClient.patch(`/user/passkeys/${id}`, { name })
  return res.data
}

export async function deletePasskey(id: number): Promise<BaseResponse<null>> {
  const res = await axiosClient.delete(`/user/passkeys/${id}`)
  return res.data
}

export async function beginPasskeyLogin(username?: string): Promise<BaseResponse<PasskeyLoginBeginResp>> {
  const res = await axiosClient.post('/user/passkeys/login/begin', username ? { username } : {})
  return res.data
}

/**
 * 完成 Passkey 登录：通过 JSON Body 传递 session_key、remember_me 与原始 assertion。
 */
export async function finishPasskeyLogin(
  sessionKey: string,
  assertion: AuthenticationResponseJSON,
  rememberMe = false,
): Promise<BaseResponse<{ token: string, user: User }>> {
  const res = await axiosClient.post(
    '/user/passkeys/login/finish',
    JSON.stringify({
      session_key: sessionKey,
      remember_me: rememberMe,
      credential: assertion,
    }),
    {
      headers: { 'Content-Type': 'application/json' },
    },
  )
  return res.data
}
