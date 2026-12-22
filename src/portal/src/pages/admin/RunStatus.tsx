// The run status page: the administrator's home page (NOTES 2026-11-30 item ①; LD-06 3.1 "at a glance: is the data
// coming in, and is it complete"). From GET /v1/admin/status: the alerts Prometheus holds, one row per source, the
// latest closed day per mart table, the latest dbt result per DAG. Late or failing is the alert rules' judgment;
// the page shows the alerts as they are and the facts beside them, and says so plainly when the alert states are
// unknown -- never "no alerts" for "could not ask".
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Alert, Button, Card, Flex, Skeleton, Table, Tag, Typography } from 'antd'
import { ReloadOutlined } from '@ant-design/icons'
import { Link } from '../../app/router'
import { useSession } from '../../app/session'
import { Bidi } from '../../components/Bidi'
import { ageSeconds, humanSeconds, type StatusResponse, type StatusSource } from '../../lib/admin'
import { formatMoment } from '../../lib/format'

const REFRESH_SECONDS = 60

export function outcomeColor(outcome: string | undefined): string {
  return outcome === 'success' ? 'green' : outcome === 'partial' ? 'gold' : outcome === 'failed' ? 'red' : 'default'
}

/** The alert names held for one source, each once with how many: one source can hold the same alert for several
 * scopes (eight reference scopes, say) */
export function alertCounts(names: string[]): [string, number][] {
  const counts = new Map<string, number>()
  for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1)
  return [...counts.entries()]
}

export function RunStatus() {
  const { t } = useTranslation()
  const units = { d: t('admin.unit.d'), h: t('admin.unit.h'), min: t('admin.unit.min'), s: t('admin.unit.s') }
  const { api } = useSession()
  const [status, setStatus] = useState<StatusResponse | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [loading, setLoading] = useState(false)

  const load = useCallback(() => {
    setLoading(true)
    api.get<StatusResponse>('/admin/status')
      .then((s) => { setStatus(s); setError(null) })
      .catch((e: Error) => setError(e))
      .finally(() => setLoading(false))
  }, [api])

  useEffect(() => {
    load()
    const timer = window.setInterval(load, REFRESH_SECONDS * 1000)
    return () => window.clearInterval(timer)
  }, [load])

  if (error && !status) return <Alert type="error" showIcon title={t('admin.status.failed')} description={error.message} />
  if (!status) return <Skeleton active />

  const firing = status.alerts.items.filter((a) => a.state === 'firing')
  const pending = status.alerts.items.filter((a) => a.state !== 'firing')

  return (
    <Flex vertical gap="large" className="admin-status">
      <Flex align="center" justify="space-between" wrap gap="small">
        <Flex align="center" gap="middle" wrap>
          <Typography.Title level={3} className="admin-title">{t('admin.status.title')}</Typography.Title>
          <Link to="/admin/quarantine">{t('admin.quality.quarantine')}</Link>
          <Link to="/admin/clarifications">{t('admin.quality.clarifications')}</Link>
          <Link to="/admin/labels">{t('admin.labels.title')}</Link>
          <Link to="/admin/agents">{t('admin.agents.title')}</Link>
        </Flex>
        <Flex align="center" gap="small">
          <Typography.Text type="secondary">{<>{t('admin.status.asOf')}{' '}<Bidi ltr>{formatMoment(status.generated_at)}</Bidi></>}</Typography.Text>
          <Button icon={<ReloadOutlined />} onClick={load} loading={loading}>{t('report.reload')}</Button>
        </Flex>
      </Flex>
      {error && <Alert type="warning" showIcon title={t('admin.status.stale')} description={error.message} />}

      <Card title={t('admin.status.alerts')} size="small">
        {!status.alerts.available ? (
          <Alert type="warning" showIcon className="alerts-unknown" title={t('admin.status.alertsUnknown')}
                 description={status.alerts.error} />
        ) : status.alerts.items.length === 0 ? (
          <Typography.Text type="success" className="alerts-none">{t('admin.status.alertsNone')}</Typography.Text>
        ) : (
          <Flex vertical gap="small">
            {[...firing, ...pending].map((a, i) => (
              <Flex key={i} gap="small" align="baseline" wrap className="alert-item">
                <Tag color={a.state !== 'firing' ? 'default' : a.severity === 'page' ? 'red' : 'gold'}>
                  {a.state === 'firing' ? t(`admin.severity.${a.severity}`, { defaultValue: a.severity ?? '' }) : t('admin.status.pending')}
                </Tag>
                <Typography.Text strong><Bidi>{a.name}</Bidi></Typography.Text>
                <Typography.Text><Bidi>{a.summary}</Bidi></Typography.Text>
                {a.active_since && <Typography.Text type="secondary">{t('admin.status.since')}{' '}<Bidi ltr>{formatMoment(a.active_since)}</Bidi></Typography.Text>}
              </Flex>
            ))}
          </Flex>
        )}
      </Card>

      <Card title={t('admin.status.sources')} size="small">
        <Table<StatusSource>
          rowKey="source_id"
          size="small"
          pagination={false}
          scroll={{ x: true }}
          dataSource={status.sources}
          columns={[
            { title: t('admin.source.id'), key: 'id', render: (_, s) => <Link to={`/admin/sources/${s.source_id}`}><Bidi>{s.source_id}</Bidi></Link> },
            { title: t('admin.source.state'), key: 'state', render: (_, s) => s.enabled
              ? <Tag color="green">{t('admin.source.enabled')}</Tag> : <Tag color="red">{t('admin.source.disabled')}</Tag> },
            { title: t('admin.source.lastRun'), key: 'last', render: (_, s) => s.last_run ? (
              <Flex vertical>
                <span><Tag color={outcomeColor(s.last_run.outcome)}>{t(`admin.outcome.${s.last_run.outcome}`, { defaultValue: s.last_run.outcome })}</Tag><Bidi ltr>{formatMoment(s.last_run.started_at)}</Bidi></span>
              </Flex>) : <Typography.Text type="secondary">{t('admin.source.never')}</Typography.Text> },
            { title: t('admin.source.lastSuccess'), key: 'ok', render: (_, s) => {
              const age = ageSeconds(s.last_success_started_at)
              const limit = s.thresholds.source_last_success_age_seconds
              return age === null ? <Typography.Text type="secondary">{t('admin.source.never')}</Typography.Text> : (
                <Flex vertical>
                  <span>{t('admin.source.ago', { age: humanSeconds(age, units) })}</span>
                  {limit !== undefined && <Typography.Text type="secondary">{t('admin.source.threshold', { limit: humanSeconds(limit, units) })}</Typography.Text>}
                </Flex>)
            } },
            { title: t('admin.source.quarantine'), key: 'q', align: 'end', render: (_, s) => s.quarantine_pending
              ? <Link to="/admin/quarantine"><Typography.Text type="warning" strong>{s.quarantine_pending}</Typography.Text></Link> : 0 },
            { title: t('admin.source.clarification'), key: 'c', align: 'end', render: (_, s) => s.clarification_open
              ? <Link to="/admin/clarifications">{s.clarification_open}</Link> : 0 },
            { title: t('admin.source.unmapped'), key: 'u', align: 'end', dataIndex: 'unmapped_columns' },
            { title: t('admin.source.alerts'), key: 'a', render: (_, s) => !status.alerts.available
              ? <Typography.Text type="secondary">{t('admin.status.unknown')}</Typography.Text>
              : alertCounts(s.alerts).map(([a, n]) => <Tag key={a} color="red"><Bidi>{n > 1 ? `${a} ×${n}` : a}</Bidi></Tag>) },
          ]}
        />
      </Card>

      <Flex gap="large" wrap>
        <Card title={t('admin.status.closing')} size="small" className="admin-half">
          <Table
            rowKey="mart_table"
            size="small"
            pagination={false}
            dataSource={status.closing}
            columns={[
              { title: t('admin.status.martTable'), dataIndex: 'mart_table', render: (v: string) => <Bidi>{v}</Bidi> },
              { title: t('admin.status.latestClosed'), dataIndex: 'latest_closed', render: (v: string | null) => v ?? '—' },
            ]}
          />
        </Card>
        <Card title={t('admin.status.checks')} size="small" className="admin-half">
          <Table
            rowKey="dag_id"
            size="small"
            pagination={false}
            dataSource={status.checks}
            locale={{ emptyText: t('admin.status.noChecks') }}
            columns={[
              { title: 'DAG', dataIndex: 'dag_id', render: (v: string) => <Bidi>{v}</Bidi> },
              { title: t('admin.status.checkedAt'), dataIndex: 'checked_at', render: (v: string) => <Bidi ltr>{formatMoment(v)}</Bidi> },
              { title: t('admin.status.result'), key: 'r', render: (_, c) => (
                <Flex gap={4} wrap>
                  {c.errors > 0 && <Tag color="red">{t('admin.status.errors', { count: c.errors })}</Tag>}
                  {c.fails > 0 && <Tag color="red">{t('admin.status.fails', { count: c.fails })}</Tag>}
                  {c.warns > 0 && <Tag color="gold">{t('admin.status.warns', { count: c.warns })}</Tag>}
                  <Tag color="green">{t('admin.status.passed', { count: c.passed })}</Tag>
                </Flex>) },
            ]}
          />
        </Card>
      </Flex>
    </Flex>
  )
}
