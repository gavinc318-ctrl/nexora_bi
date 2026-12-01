// The metric dictionary (M-04 in LD-05): the metrics my role may read, their versions and where they are computed,
// from GET /v1/metrics. The service lists nothing else (LD-05 2.2: no greyed-out entries for what is out of reach).
// Report pages link here per metric (/metrics#M-C01), for the metric version behind a number.
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Alert, Input, Skeleton, Table, Tag, Typography } from 'antd'
import { useLocation } from '../app/router'
import { useSession } from '../app/session'
import { Bidi } from '../components/Bidi'
import type { MetricInfo } from '../lib/types'

export function MetricDictionary() {
  const { t } = useTranslation()
  const { api, lang } = useSession()
  const { hash } = useLocation()
  const [metrics, setMetrics] = useState<MetricInfo[] | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [q, setQ] = useState('')

  useEffect(() => {
    let live = true
    api.get<{ metrics: MetricInfo[] }>('/metrics', { locale: lang })
      .then((r) => live && setMetrics(r.metrics))
      .catch((e: Error) => live && setError(e))
    return () => {
      live = false
    }
  }, [api, lang])

  useEffect(() => {
    if (metrics && hash) document.getElementById(hash)?.scrollIntoView({ block: 'center' })
  }, [metrics, hash])

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return (metrics ?? []).filter((m) => !needle || m.code.toLowerCase().includes(needle) || m.name.toLowerCase().includes(needle))
  }, [metrics, q])

  if (error) return <Alert type="error" showIcon title={t('metrics.failed')} description={error.message} />
  if (!metrics) return <Skeleton active />
  return (
    <>
      <Typography.Title level={3}>{t('metrics.title')}</Typography.Title>
      <Input.Search className="metric-search no-print" allowClear placeholder={t('metrics.search')} onChange={(e) => setQ(e.target.value)} />
      <Table
        size="small"
        bordered
        pagination={false}
        rowKey="code"
        rowClassName={(m) => (m.code === hash ? 'row-target' : '')}
        dataSource={rows}
        locale={{ emptyText: metrics.length ? undefined : t('metrics.none') }}
        columns={[
          { key: 'code', title: t('metrics.code'), render: (_: unknown, m: MetricInfo) => <span id={m.code}><Bidi>{m.code}</Bidi></span> },
          {
            key: 'name', title: t('metrics.name'),
            render: (_: unknown, m: MetricInfo) => (
              <>
                {m.name}
                {lang === 'ar' && m.name_ar_state !== 'confirmed' && <Tag color="gold" className="cell-tag">{t('common.draftTranslation')}</Tag>}
                {m.depends_unverified && <Tag color="purple" className="cell-tag">{t('meta.unverified')}</Tag>}
              </>
            ),
          },
          { key: 'unit', title: t('metrics.unit'), render: (_: unknown, m: MetricInfo) => (m.unit ? t(`unit.${m.unit}`) : '–') },
          { key: 'agg', title: t('metrics.aggregation'), render: (_: unknown, m: MetricInfo) => t(`aggregation.${m.aggregation}`, { defaultValue: m.aggregation }) },
          { key: 'dims', title: t('metrics.dimensions'), render: (_: unknown, m: MetricInfo) => m.dimensions.map((d) => t(`dimension.${d}`, { defaultValue: d })).join(lang === 'ar' ? '، ' : ', ') },
          {
            key: 'versions', title: t('metrics.versions'),
            render: (_: unknown, m: MetricInfo) => m.versions.map((v) => (
              <div key={v.metric_version}>
                <Bidi>v{v.metric_version}</Bidi> · {v.effective_from ? <>{t('metrics.from')} <Bidi>{v.effective_from}</Bidi></> : t('metrics.fromStart')}
                {' · '}{v.implemented ? <Bidi>{v.mart_table}</Bidi> : <Tag className="cell-tag">{t('metrics.notImplemented')}</Tag>}
              </div>
            )),
          },
        ]}
      />
    </>
  )
}
