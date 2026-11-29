// Routes of the portal. Anything not listed is "not found" in the portal; whether a report may be seen is the
// service's answer on the report page (a refusal looks the same as a report that does not exist).
import { useTranslation } from 'react-i18next'
import { Result } from 'antd'
import { Link, useLocation } from './app/router'
import { Catalogue } from './pages/Catalogue'
import { Home } from './pages/Home'
import { MetricDictionary } from './pages/MetricDictionary'
import { ReportView } from './pages/ReportView'
import { Shell } from './pages/Shell'

export function App() {
  const { t } = useTranslation()
  const { path } = useLocation()
  const report = /^\/reports\/([A-Za-z0-9-]{1,16})$/.exec(path)
  let page
  if (path === '/') page = <Home />
  else if (path === '/reports') page = <Catalogue />
  else if (report) page = <ReportView key={report[1]} reportId={report[1]} />
  else if (path === '/metrics') page = <MetricDictionary />
  else page = <Result status="404" title={t('notFound.title')} extra={<Link to="/">{t('nav.home')}</Link>} />
  return <Shell>{page}</Shell>
}
