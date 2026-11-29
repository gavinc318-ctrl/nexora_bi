// Entry point: settings -> sign-in (or the redirect to Keycloak) -> who the service says I am -> the portal.
// The stylesheet order matters: Ant Design's extracted styles first, the portal's tokens and pages after them.
import './generated/antd.css'
import './theme/typeface'
import './theme/tokens.css'
import './app.css'
import './theme/print.css'
import { StrictMode, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button, Result } from 'antd'
import type { UserManager } from 'oidc-client-ts'
import { AntdRoot } from './antd-root'
import { App } from './App'
import { createApi } from './app/api'
import { bootstrap, createUserManager, signIn } from './app/auth'
import { loadConfig } from './app/config'
import { ANTD_LOCALE, applyLang, initI18n, initialLang, rememberLang } from './app/i18n'
import { SessionContext, type Session } from './app/session'
import type { Lang, Me } from './lib/types'

const root = createRoot(document.getElementById('root')!)

function Portal(props: { um: UserManager; apiBase: string; me: Me; lang: Lang }) {
  const [lang, setLangState] = useState<Lang>(props.lang)
  const api = useMemo(() => createApi(props.um, props.apiBase), [props.um, props.apiBase])
  const session: Session = useMemo(() => ({
    api, um: props.um, me: props.me, lang,
    setLang: (l: Lang) => {
      rememberLang(l)
      applyLang(l)
      setLangState(l)
    },
  }), [api, props.um, props.me, lang])
  return (
    <AntdRoot direction={lang === 'ar' ? 'rtl' : 'ltr'} locale={ANTD_LOCALE[lang]}>
      <SessionContext.Provider value={session}>
        <App />
      </SessionContext.Provider>
    </AntdRoot>
  )
}

function Failure(props: { lang: Lang; message: string; um?: UserManager }) {
  const ar = props.lang === 'ar'
  return (
    <AntdRoot direction={ar ? 'rtl' : 'ltr'} locale={ANTD_LOCALE[props.lang]}>
      <Result
        status="error"
        title={ar ? 'تعذّر فتح البوابة' : 'The portal could not start'}
        subTitle={props.message}
        extra={props.um && <Button type="primary" onClick={() => void signIn(props.um!)}>{ar ? 'تسجيل الدخول' : 'Sign in'}</Button>}
      />
    </AntdRoot>
  )
}

async function start() {
  const lang = initialLang()
  initI18n(lang)
  let um: UserManager | undefined
  try {
    const cfg = await loadConfig()
    um = createUserManager(cfg)
    // a failed renewal with the refresh token: the same full-page redirect as a reload
    um.events.addSilentRenewError(() => void signIn(um!))
    const user = await bootstrap(um, cfg)
    if (!user) return   // on the way to Keycloak
    const me = await createApi(um, cfg.api_base).get<Me>('/me')
    root.render(<StrictMode><Portal um={um} apiBase={cfg.api_base} me={me} lang={lang} /></StrictMode>)
  } catch (e) {
    root.render(<Failure lang={lang} message={(e as Error).message} um={um} />)
  }
}

void start()
