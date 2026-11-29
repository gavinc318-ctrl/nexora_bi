// What every page needs: the API, who is signed in (as the service sees it: GET /v1/me), the language.
import { createContext, useContext } from 'react'
import type { UserManager } from 'oidc-client-ts'
import type { Lang, Me } from '../lib/types'
import type { Api } from './api'

export interface Session {
  api: Api
  um: UserManager
  me: Me
  lang: Lang
  setLang: (lang: Lang) => void
}

export const SessionContext = createContext<Session | null>(null)

export function useSession(): Session {
  const s = useContext(SessionContext)
  if (!s) throw new Error('useSession outside the session provider')
  return s
}
