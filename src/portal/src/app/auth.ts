// Sign-in through Keycloak: authorization code with PKCE (S256), oidc-client-ts (DD-102 item five, note 2026-11-25
// item six).
//
//   * Tokens, the refresh token included, live in memory only (InMemoryWebStorage): nothing a script injected later
//     could read from localStorage, and nothing left behind on a shared console.
//   * Reloading the page therefore loses them by design: the portal sends the browser to Keycloak in a full-page
//     redirect; while the Keycloak session is alive it returns at once with a new code, without a login form.
//     No hidden-frame silent renewal (prompt=none): the portal and Keycloak are different sites, and browsers block
//     the third-party cookie that would need (Mac side, 2026-11-25). The Content-Security-Policy allows no frames
//     anyway.
//   * While the page lives, the access token is renewed with the refresh token -- a token request to Keycloak's
//     token endpoint, no frame. If that fails, the same full-page redirect.
//   * During the redirect the PKCE verifier and the state must survive the round trip: sessionStorage, this tab
//     only; the library removes them on the callback.
import { InMemoryWebStorage, UserManager, WebStorageStateStore, type User } from 'oidc-client-ts'
import type { PortalConfig } from './config'

export interface ReturnState {
  returnTo: string
}

export function createUserManager(cfg: PortalConfig): UserManager {
  const origin = window.location.origin
  return new UserManager({
    authority: cfg.oidc.authority,
    client_id: cfg.oidc.client_id,
    redirect_uri: origin + cfg.oidc.redirect_path,
    post_logout_redirect_uri: origin + '/',
    response_type: 'code',
    scope: 'openid',
    userStore: new WebStorageStateStore({ store: new InMemoryWebStorage() }),
    stateStore: new WebStorageStateStore({ store: window.sessionStorage }),
    automaticSilentRenew: true,
    monitorSession: false,
    loadUserInfo: false,
  })
}

/** Leave for Keycloak, coming back to where the user was. */
export function signIn(um: UserManager): Promise<void> {
  const here = window.location.pathname + window.location.search + window.location.hash
  return um.signinRedirect({ state: { returnTo: here } satisfies ReturnState })
}

/**
 * At start: finish a callback if this is one, otherwise take the user in memory (none after a reload).
 * Resolves to the signed-in user, or to null after a redirect to Keycloak has been started.
 */
export async function bootstrap(um: UserManager, cfg: PortalConfig): Promise<User | null> {
  if (window.location.pathname === cfg.oidc.redirect_path) {
    const user = await um.signinRedirectCallback()
    const back = (user.state as ReturnState | undefined)?.returnTo
    // Only a path of this origin: the state came back through the browser
    const safe = back && back.startsWith('/') && !back.startsWith('//') && !back.startsWith(cfg.oidc.redirect_path)
    window.history.replaceState(null, '', safe ? back : '/')
    return user
  }
  const user = await um.getUser()
  if (user && !user.expired) return user
  await signIn(um)
  return null
}
