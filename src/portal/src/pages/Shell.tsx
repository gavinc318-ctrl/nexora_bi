// The frame of every page: navigation, language, who is signed in, sign-out; the notices link in the footer.
// Navigation shows only what the role has (LD-05 2.2: no greyed-out entries); the service refuses the rest anyway.
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, Dropdown, Layout, Menu, Segmented, Typography } from 'antd'
import { FileTextOutlined, LogoutOutlined, UserOutlined } from '@ant-design/icons'
import { Link, useLocation } from '../app/router'
import { useSession } from '../app/session'
import { Bidi } from '../components/Bidi'
import type { Lang } from '../lib/types'

export function Shell(props: { children: ReactNode }) {
  const { t } = useTranslation()
  const { me, lang, setLang, um } = useSession()
  const { path } = useLocation()
  const selected = path === '/' ? 'home' : path.startsWith('/reports') ? 'reports' : path.startsWith('/metrics') ? 'metrics' : ''
  const items = [
    { key: 'home', label: <Link to="/">{t('nav.home')}</Link> },
    { key: 'reports', label: <Link to="/reports">{t('nav.reports')}</Link> },
    { key: 'metrics', label: <Link to="/metrics">{t('nav.metrics')}</Link> },
  ]
  return (
    <Layout className="page">
      <Layout.Header className="page-header no-print">
        <Link to="/" className="brand">OSS911 BI</Link>
        <Menu className="page-nav" mode="horizontal" theme="dark" selectedKeys={[selected]} items={items} />
        <Segmented<Lang>
          className="lang-switch"
          aria-label={t('nav.language')}
          value={lang}
          onChange={setLang}
          options={[{ value: 'ar', label: 'العربية' }, { value: 'en', label: 'English' }]}
        />
        <Dropdown
          trigger={['click']}
          menu={{
            items: [
              { key: 'who', disabled: true, label: <>{t(`role.${me.role}`, { defaultValue: me.role })}{me.agent_no && <> · <Bidi>{me.agent_no}</Bidi></>}</> },
              { type: 'divider' },
              // MIT and Apache-2.0 require the notices to travel with the code (generated at build time,
              // scripts/licenses.mjs). Reachable, not on every page: users seldom need it
              { key: 'notices', icon: <FileTextOutlined />, label: <a href="/third-party-notices.txt">{t('nav.notices')}</a> },
              { key: 'out', icon: <LogoutOutlined />, label: t('nav.signOut'), onClick: () => void um.signoutRedirect() },
            ],
          }}
        >
          <Button type="text" className="user-button" icon={<UserOutlined />}><Bidi>{me.user}</Bidi></Button>
        </Dropdown>
      </Layout.Header>
      <Layout.Content className="page-content">
        {/* Every Arabic text is a draft until one review at the end of development (Gavin 2026-12-01): interface
            texts, metric names, report titles, source notes, member names. Said once per page, on screen and in print */}
        {lang === 'ar' && <Typography.Paragraph className="draft-arabic">{t('common.arabicDraft')}</Typography.Paragraph>}
        {me.problems.length > 0 && (
          <Typography.Paragraph type="warning" className="me-problems">{t('me.problems')}: {me.problems.join('; ')}</Typography.Paragraph>
        )}
        {props.children}
      </Layout.Content>
    </Layout>
  )
}
