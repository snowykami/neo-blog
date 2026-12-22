// 个人 API Token 的权限范围：与后端 constant.APITokenScopes 对应
export const API_TOKEN_SCOPES = ['posts:read', 'posts:write', 'posts:publish', 'files:write', 'ai_agents:read', 'ai_agents:write', 'friends:read', 'friends:write', 'pages:read', 'pages:write', 'pages:publish', 'navigation:write', 'translations:read', 'translations:write', 'taxonomy:write'] as const

export type APITokenScope = (typeof API_TOKEN_SCOPES)[number]

// 未列入以下两组的权限范围对所有登录用户开放（与后端 RoleAllowsScope 一致）
export const EDITOR_ONLY_SCOPES: readonly APITokenScope[] = ['posts:write', 'posts:publish', 'pages:write', 'pages:publish', 'translations:read', 'translations:write']
export const ADMIN_ONLY_SCOPES: readonly APITokenScope[] = ['ai_agents:read', 'ai_agents:write', 'friends:read', 'friends:write', 'navigation:write', 'taxonomy:write']

export interface APIToken {
  id: number
  name: string
  prefix: string // 明文开头几位，用于辨认
  scopes: APITokenScope[]
  expiresAt: string | null // 为空表示永不过期
  lastUsedAt: string | null
  revokedAt: string | null
  createdAt: string
}
