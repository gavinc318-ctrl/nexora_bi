// Routes of the portal. Anything not listed is "not found" in the portal; whether a report may be seen is the
// service's answer on the report page (a refusal looks the same as a report that does not exist). The console pages
// (/admin/...) are routed for everyone: the administration API refuses anyone but an administrator (admin_only), and
// the page shows that refusal -- the portal does not decide it.
import { useTranslation } from 'react-i18next'
import { Result } from 'antd'
import { Link, useLocation } from './app/router'
import { Catalogue } from './pages/Catalogue'
import { Home } from './pages/Home'
import { MetricDictionary } from './pages/MetricDictionary'
import { ReportView } from './pages/ReportView'
import { Agents } from './pages/admin/Agents'
import { Clarifications } from './pages/admin/Clarifications'
import { Labels } from './pages/admin/Labels'
import { Quarantine } from './pages/admin/Quarantine'
import { QuarantineBatch } from './pages/admin/QuarantineBatch'
import { SourceDetail } from './pages/admin/SourceDetail'
import { Shell } from './pages/Shell'

export function App() {
  const { t } = useTranslation()
  const { path } = useLocation()
  const report = /^\/reports\/([A-Za-z0-9-]{1,16})$/.exec(path)
  const source = /^\/admin\/sources\/([a-z][a-z0-9_]{0,62})$/.exec(path)
  const batch = /^\/admin\/quarantine\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([1-9][0-9]{0,9})$/.exec(path)
  let page
  if (path === '/') page = <Home />
  else if (path === '/reports') page = <Catalogue />
  else if (report) page = <ReportView key={report[1]} reportId={report[1]} />
  else if (path === '/metrics') page = <MetricDictionary />
  else if (source) page = <SourceDetail key={source[1]} sourceId={source[1]} />
  else if (path === '/admin/quarantine') page = <Quarantine />
  else if (batch) page = <QuarantineBatch key={path} runId={batch[1]} batchSeq={Number(batch[2])} />
  else if (path === '/admin/clarifications') page = <Clarifications />
  else if (path === '/admin/labels') page = <Labels />
  else if (path === '/admin/agents') page = <Agents />
  else page = <Result status="404" title={t('notFound.title')} extra={<Link to="/">{t('nav.home')}</Link>} />
  return <Shell>{page}</Shell>
}
