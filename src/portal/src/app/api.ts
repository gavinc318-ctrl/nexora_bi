// Calls to the query API, under the same origin (HAProxy routes /v1/ to the service layer). Every call carries the
// access token; a 401 means the session is gone: back to Keycloak. Every other refusal is the service's decision
// and is shown as such -- the portal never decides on its own that something is not permitted.
import type { UserManager } from 'oidc-client-ts'
import type { ApiErrorBody } from '../lib/types'
import { signIn } from './auth'

export class ApiError extends Error {
  readonly status: number
  readonly body: ApiErrorBody
  constructor(status: number, body: ApiErrorBody) {
    super(body.message)
    this.status = status
    this.body = body
  }
}

export interface Api {
  get<T>(path: string, params?: Record<string, string | string[] | undefined>): Promise<T>
  post<T>(path: string, body: unknown): Promise<T>
}

export function createApi(um: UserManager, base: string): Api {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const user = await um.getUser()
    if (!user || user.expired) {
      await signIn(um)
      throw new ApiError(401, { error: 'unauthenticated', message: 'signing in again' })
    }
    const res = await fetch(base + path, {
      method,
      headers: {
        Authorization: `Bearer ${user.access_token}`,
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    })
    if (res.status === 401) {
      await signIn(um)
      throw new ApiError(401, { error: 'unauthenticated', message: 'signing in again' })
    }
    const text = await res.text()
    let data: unknown = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = null
    }
    if (!res.ok) {
      const err = (data as ApiErrorBody | null) ?? { error: 'http_error', message: `HTTP ${res.status}` }
      throw new ApiError(res.status, err)
    }
    return data as T
  }
  return {
    get: (path, params) => {
      const q = new URLSearchParams()
      for (const [k, v] of Object.entries(params ?? {})) {
        if (v === undefined) continue
        for (const one of Array.isArray(v) ? v : [v]) q.append(k, one)
      }
      const qs = q.toString()
      return call('GET', qs ? `${path}?${qs}` : path)
    },
    post: (path, body) => call('POST', path, body),
  }
}
