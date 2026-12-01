// The report catalogue: what the service lists for this role (GET /v1/reports), grouped by domain.
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Alert, Card, Empty, Flex, List, Skeleton, Tag, Typography } from 'antd'
import { Link } from '../app/router'
import { useSession } from '../app/session'
import { Bidi } from '../components/Bidi'
import type { ReportSummary } from '../lib/types'

export function useCatalogue(): { reports: ReportSummary[] | null; error: Error | null } {
  const { api, lang } = useSession()
  const [reports, setReports] = useState<ReportSummary[] | null>(null)
  const [error, setError] = useState<Error | null>(null)
  useEffect(() => {
    let live = true
    api.get<{ reports: ReportSummary[] }>('/reports', { locale: lang })
      .then((r) => live && setReports(r.reports))
      .catch((e: Error) => live && setError(e))
    return () => {
      live = false
    }
  }, [api, lang])
  return { reports, error }
}

export function Catalogue() {
  const { t } = useTranslation()
  const { lang } = useSession()
  const { reports, error } = useCatalogue()
  if (error) return <Alert type="error" showIcon title={t('catalogue.failed')} description={error.message} />
  if (!reports) return <Skeleton active />
  const domains = [...new Set(reports.map((r) => r.domain))]
  return (
    <Flex vertical gap="large">
      <Typography.Title level={3}>{t('catalogue.title')}</Typography.Title>
      {/* The page says what it is even when empty: a dispatcher's catalogue is empty until the CAD reports */}
      {!reports.length && <Empty description={t('catalogue.none')} />}
      {domains.map((d) => (
        <Card key={d} title={t(`domain.${d}`, { defaultValue: d })} size="small">
          <List
            dataSource={reports.filter((r) => r.domain === d)}
            renderItem={(r) => (
              <List.Item>
                <Link to={`/reports/${r.id}`} className="catalogue-link">
                  <Tag className="report-id"><Bidi>{r.id}</Bidi></Tag> {r.title}
                </Link>
                <span>
                  <Tag>{t(`kind.${r.kind}`)}</Tag>
                  {lang === 'ar' && r.title_ar_state === 'draft' && <Tag color="gold">{t('common.draftTranslation')}</Tag>}
                </span>
              </List.Item>
            )}
          />
        </Card>
      ))}
    </Flex>
  )
}
