// M-03, the quarantine (LD-06 3.3): the batches waiting for a decision, oldest first, and those decided. A batch is
// opened on its own page, where what releasing it would touch is shown before anything can be decided.
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Alert, Flex, Segmented, Skeleton, Table, Tag, Typography } from 'antd'
import { ApiError } from '../../app/api'
import { Link, navigate, useLocation } from '../../app/router'
import { useSession } from '../../app/session'
import { Bidi } from '../../components/Bidi'
import type { Batch } from '../../lib/admin'
import { formatMoment } from '../../lib/format'

export function stateColor(state: string): string {
  return state === 'pending' ? 'orange' : state === 'released' ? 'green' : 'default'
}

export function Quarantine() {
  const { t } = useTranslation()
  const { api } = useSession()
  const { search } = useLocation()
  const state = search.get('state') === 'handled' ? 'handled' : 'pending'
  const [batches, setBatches] = useState<Batch[] | null>(null)
  const [error, setError] = useState<Error | null>(null)

  const load = useCallback(() => {
    setBatches(null)
    api.get<{ batches: Batch[] }>(`/admin/quarantine?state=${state}`)
      .then((r) => { setBatches(r.batches); setError(null) })
      .catch((e: Error) => setError(e))
  }, [api, state])
  useEffect(load, [load])

  return (
    <Flex vertical gap="large" className="admin-quarantine">
      <Flex align="center" gap="middle" wrap>
        <Link to="/">{t('admin.status.title')}</Link>
        <Typography.Title level={3} className="admin-title">{t('admin.quality.quarantine')}</Typography.Title>
        <Link to="/admin/clarifications">{t('admin.quality.clarifications')}</Link>
      </Flex>
      <Typography.Paragraph type="secondary" className="admin-section-note">{t('admin.quality.quarantineNote')}</Typography.Paragraph>
      <Segmented value={state} onChange={(v) => navigate(v === 'handled' ? '/admin/quarantine?state=handled' : '/admin/quarantine', true)}
                 options={[{ value: 'pending', label: t('admin.quality.pending') }, { value: 'handled', label: t('admin.quality.handled') }]} />
      {error && <Alert type="error" showIcon title={t('admin.quality.failed')}
                       description={error instanceof ApiError ? t(`admin.error.${error.body.error}`, { defaultValue: error.message }) : error.message} />}
      {!batches && !error && <Skeleton active />}
      {batches && (
        <Table<Batch>
          className="quarantine-table"
          rowKey={(b) => `${b.run_id}/${b.batch_seq}`}
          size="small"
          pagination={false}
          scroll={{ x: true }}
          dataSource={batches}
          locale={{ emptyText: state === 'pending' ? t('admin.quality.noneWaiting') : t('admin.quality.noneHandled') }}
          columns={[
            { title: t('admin.source.id'), dataIndex: 'source_id', render: (v: string) => <Link to={`/admin/sources/${v}`}><Bidi>{v}</Bidi></Link> },
            { title: t('admin.quality.batch'), key: 'b', render: (_, b) => (
              <Link to={`/admin/quarantine/${b.run_id}/${b.batch_seq}`}><Bidi ltr>{`${b.run_id.slice(0, 8)}…/${b.batch_seq}`}</Bidi></Link>) },
            { title: t('admin.quality.quarantinedAt'), dataIndex: 'quarantined_at', render: (v: string) => <Bidi ltr>{formatMoment(v)}</Bidi> },
            { title: t('admin.run.window'), key: 'w', render: (_, b) => <Bidi ltr>{`${b.window_from ?? '—'} → ${b.window_to ?? '—'}`}</Bidi> },
            { title: t('admin.run.rows'), dataIndex: 'rows_written', align: 'end' },
            { title: t('admin.quality.reason'), dataIndex: 'failure_reason', render: (v: string) => <Bidi>{v}</Bidi> },
            ...(state === 'handled' ? [
              { title: t('admin.quality.decision'), key: 'd', render: (_: unknown, b: Batch) => (
                <Flex vertical>
                  <span><Tag color={stateColor(b.state)}>{t(`admin.quality.state.${b.state}`)}</Tag>
                    {b.handled?.basis && <Tag>{t(`admin.quality.basis.${b.handled.basis}`)}</Tag>}</span>
                  {b.handled && <Typography.Text type="secondary"><Bidi>{b.handled.by}</Bidi> · <Bidi ltr>{formatMoment(b.handled.at)}</Bidi></Typography.Text>}
                  {b.handled && <Bidi>{b.handled.reason}</Bidi>}
                </Flex>) },
            ] : []),
          ]}
        />
      )}
    </Flex>
  )
}
