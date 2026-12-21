// M-03, one quarantined batch (LD-06 3.3 · chapter 7 · 2.5). What failed; what releasing it would touch -- the report
// days and whether each is still open, closed but corrected by the next night, or closed beyond the correction and so
// left as published; the rows and metrics -- shown on the page and again in the confirmation. Release and discard are
// dangerous actions: a reason always, for a release also its basis (the cause resolved, or known and accepted). Both
// are final.
//
// The rows are not loaded with the page: seeing them is an access of its own, audited with the names of the fields
// shown (LD-06 2.5). The service returns only the fields the field visibility matrix shows an administrator; the
// others are named, never shown.
import { useCallback, useEffect, useState } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { Alert, Button, Card, Descriptions, Flex, Input, Modal, Radio, Skeleton, Table, Tag, Typography, message } from 'antd'
import { ApiError } from '../../app/api'
import { Link } from '../../app/router'
import { useSession } from '../../app/session'
import { Bidi } from '../../components/Bidi'
import { daysByState, dayState, type BatchDetail, type BatchRows } from '../../lib/admin'
import { formatMoment } from '../../lib/format'
import { stateColor } from './Quarantine'

const PAGE = 50
const DAY_COLOR = { open: 'blue', correctable: 'gold', frozen: 'red' } as const

export function QuarantineBatch(props: { runId: string; batchSeq: number }) {
  const { t, i18n } = useTranslation()
  const { api } = useSession()
  const base = `/admin/quarantine/${props.runId}/${props.batchSeq}`
  const [detail, setDetail] = useState<BatchDetail | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [rows, setRows] = useState<BatchRows | null>(null)
  const [rowsError, setRowsError] = useState<Error | null>(null)
  const [action, setAction] = useState<'release' | 'discard' | null>(null)
  const [basis, setBasis] = useState<'resolved' | 'accepted' | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)
  const [msg, holder] = message.useMessage()

  const load = useCallback(() => {
    api.get<BatchDetail>(base)
      .then((d) => { setDetail(d); setError(null) })
      .catch((e: Error) => setError(e))
  }, [api, base])
  useEffect(load, [load])

  const loadRows = (offset: number) => {
    api.get<BatchRows>(`${base}/rows?offset=${offset}&limit=${PAGE}`)
      .then((r) => { setRows(r); setRowsError(null) })
      .catch((e: Error) => setRowsError(e))
  }

  const open = (a: 'release' | 'discard') => { setAction(a); setBasis(null); setReason(''); setRefusal(null) }

  const submit = async () => {
    if (!action) return
    setBusy(true)
    setRefusal(null)
    try {
      await api.post(`${base}/${action}`, action === 'release' ? { basis, reason } : { reason })
      setAction(null)
      void msg.success(t('admin.change.done'))
      load()
    } catch (e) {
      if (e instanceof ApiError && e.body.error === 'changed_meanwhile') {
        setAction(null)
        void msg.warning(t('admin.change.meanwhile'))
        load()
      } else {
        setRefusal(e instanceof ApiError ? t(`admin.error.${e.body.error}`, { defaultValue: e.body.message }) : (e as Error).message)
      }
    } finally {
      setBusy(false)
    }
  }

  if (error) return <Alert type="error" showIcon title={t('admin.quality.batchFailed')}
                           description={error instanceof ApiError ? t(`admin.error.${error.body.error}`, { defaultValue: error.message }) : error.message} />
  if (!detail) return <Skeleton active />

  const imp = detail.impact
  const metricName = (m: { name_en: string; name_ar: string }) => (i18n.language === 'ar' ? m.name_ar : m.name_en)
  const canSubmit = reason.trim().length > 0 && (action !== 'release' || basis !== null) && !busy

  return (
    <Flex vertical gap="large" className="admin-batch">
      {holder}
      <Flex align="center" gap="middle" wrap>
        <Link to="/admin/quarantine">{t('admin.quality.quarantine')}</Link>
        <Typography.Title level={3} className="admin-title"><Bidi ltr>{`${detail.run_id.slice(0, 8)}…/${detail.batch_seq}`}</Bidi></Typography.Title>
        <Tag color={stateColor(detail.state)} className="batch-state">{t(`admin.quality.state.${detail.state}`)}</Tag>
      </Flex>

      <Card size="small" title={t('admin.quality.what')}>
        <Descriptions size="small" column={{ xs: 1, md: 2 }} items={[
          { key: 's', label: t('admin.source.id'), children: <Link to={`/admin/sources/${detail.source_id}`}><Bidi>{detail.source_id}</Bidi></Link> },
          { key: 'r', label: t('admin.quality.reason'), children: <Bidi>{detail.failure_reason}</Bidi> },
          { key: 'q', label: t('admin.quality.quarantinedAt'), children: <Bidi ltr>{formatMoment(detail.quarantined_at)}</Bidi> },
          { key: 'm', label: t('admin.quality.mode'), children: <Bidi>{detail.mode}</Bidi> },
          { key: 'w', label: t('admin.run.window'), children: <Bidi ltr>{`${detail.window_from ?? '—'} → ${detail.window_to ?? '—'}`}</Bidi> },
          { key: 'n', label: t('admin.run.rows'), children: t('admin.quality.rowsOf', { written: detail.rows_written, received: detail.rows_received }) },
          { key: 'id', label: t('admin.quality.batch'), children: <Bidi ltr>{`${detail.run_id} / ${detail.batch_seq}`}</Bidi> },
          { key: 'v', label: t('admin.source.contractVersion'), children: detail.contract_version },
        ]} />
        {detail.handled && (
          <Alert type={detail.state === 'released' ? 'success' : 'info'} showIcon className="batch-decision"
                 title={`${t(`admin.quality.state.${detail.state}`)}${detail.handled.basis ? ` · ${t(`admin.quality.basis.${detail.handled.basis}`)}` : ''}`}
                 description={<><Bidi>{detail.handled.by}</Bidi> · <Bidi ltr>{formatMoment(detail.handled.at)}</Bidi><br /><Bidi>{detail.handled.reason}</Bidi></>} />
        )}
        {detail.state === 'pending' && (
          <Flex gap="middle" className="batch-actions">
            <Button danger type="primary" onClick={() => open('release')}>{t('admin.quality.release')}</Button>
            <Button danger onClick={() => open('discard')}>{t('admin.quality.discard')}</Button>
          </Flex>
        )}
      </Card>

      <Card size="small" title={t('admin.quality.impactTitle')} className="batch-impact">
        <Flex vertical gap="small">
          {impactLines(detail, t).map((line, i) => <div key={i}>{line}</div>)}
          {imp.days && imp.days.length > 0 && (
            <Flex gap={4} wrap>
              {imp.days.map((d) => {
                const s = dayState(d)
                return <Tag key={d.day} color={s ? DAY_COLOR[s] : undefined}><Bidi ltr>{d.day}</Bidi>{s ? ` · ${t(`admin.quality.day.${s}`)}` : ''}</Tag>
              })}
            </Flex>
          )}
          {imp.metrics.length > 0 && (
            <Typography.Paragraph className="batch-metrics">
              {imp.metrics.map((m) => <Tag key={m.metric_code}><Bidi>{`${m.metric_code} ${metricName(m)}`}</Bidi></Tag>)}
            </Typography.Paragraph>
          )}
        </Flex>
      </Card>

      <Card size="small" title={t('admin.quality.rows')} className="batch-rows">
        <Typography.Paragraph type="secondary" className="admin-section-note">{t('admin.quality.rowsNote')}</Typography.Paragraph>
        {!rows && <Button onClick={() => loadRows(0)}>{t('admin.quality.showRows')}</Button>}
        {rowsError && <Alert type="error" showIcon title={rowsError instanceof ApiError ? t(`admin.error.${rowsError.body.error}`, { defaultValue: rowsError.message }) : rowsError.message} />}
        {rows && (
          <Flex vertical gap="small">
            {rows.hidden_fields.length > 0 && (
              <Alert type="info" showIcon className="rows-hidden" title={t('admin.quality.hidden', { count: rows.hidden_fields.length })}
                     description={<Bidi ltr>{rows.hidden_fields.join(', ')}</Bidi>} />
            )}
            <Table
              rowKey="row_no"
              size="small"
              scroll={{ x: true }}
              dataSource={rows.rows}
              pagination={{ current: Math.floor(rows.offset / PAGE) + 1, pageSize: PAGE, total: rows.total, showSizeChanger: false,
                            onChange: (page) => loadRows((page - 1) * PAGE) }}
              columns={[
                { title: '#', dataIndex: 'row_no', align: 'end' },
                ...rows.visible_fields.map((f) => ({ title: <Bidi ltr>{f}</Bidi>, key: f,
                  render: (_: unknown, r: BatchRows['rows'][number]) => <Bidi ltr>{f in r.fields ? fmt(r.fields[f]) : '—'}</Bidi> })),
              ]}
            />
          </Flex>
        )}
      </Card>

      <Modal
        open={action !== null}
        title={action ? t(`admin.quality.${action}`) : ''}
        okText={t('admin.change.confirm')}
        okButtonProps={{ disabled: !canSubmit, danger: true }}
        confirmLoading={busy}
        onOk={() => void submit()}
        onCancel={() => setAction(null)}
        destroyOnHidden
      >
        {action && (
          <Flex vertical gap="middle" className="admin-confirm">
            <Alert type="warning" showIcon className="admin-impact" title={t('admin.change.impact')}
                   description={(action === 'release' ? impactLines(detail, t) : [t('admin.quality.discard1'), t('admin.quality.discard2'), t('admin.quality.discard3')])
                     .map((line, i) => <div key={i}>{line}</div>)} />
            {action === 'release' && (
              <Flex vertical gap={4}>
                <Typography.Text strong>{t('admin.quality.basisLabel')}</Typography.Text>
                <Radio.Group className="release-basis" value={basis} onChange={(e) => setBasis(e.target.value as 'resolved' | 'accepted')}>
                  <Flex vertical>
                    <Radio value="resolved">{t('admin.quality.basis.resolved')}</Radio>
                    <Radio value="accepted">{t('admin.quality.basis.accepted')}</Radio>
                  </Flex>
                </Radio.Group>
              </Flex>
            )}
            <Flex vertical gap={4}>
              <Typography.Text strong>{t('admin.change.reasonLabel')}</Typography.Text>
              <Input.TextArea className="admin-reason" rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)}
                              placeholder={t(action === 'release' ? 'admin.quality.releaseHint' : 'admin.quality.discardHint')} />
            </Flex>
            {refusal && <Alert type="error" showIcon className="admin-refusal" title={refusal} />}
          </Flex>
        )}
      </Modal>
    </Flex>
  )
}

function fmt(v: unknown): string {
  return v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v)
}

/** What a release touches (LD-06 2.3): rows, the days by their closing state, the metrics -- or that they are unknown. */
function impactLines(d: BatchDetail, t: TFunction): string[] {
  const imp = d.impact
  const lines = [t('admin.quality.impactRows', { count: imp.rows })]
  if (imp.days === null) {
    lines.push(t('admin.quality.impactSnapshot'))
  } else {
    const by = daysByState(imp.days)
    if (by.open.length) lines.push(t('admin.quality.impactOpen', { days: by.open.join(', ') }))
    if (by.correctable.length) lines.push(t('admin.quality.impactCorrectable', { days: by.correctable.join(', '), n: imp.correction_days }))
    if (by.frozen.length) lines.push(t('admin.quality.impactFrozen', { days: by.frozen.join(', '), n: imp.correction_days }))
  }
  if (!imp.lineage_known) lines.push(t('admin.quality.impactUnknown'))
  else lines.push(t('admin.quality.impactMetrics', { count: imp.metrics.length, tables: imp.core_tables.join(', ') }))
  lines.push(t('admin.quality.impactFinal'))
  return lines
}
