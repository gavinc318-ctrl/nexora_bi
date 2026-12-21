// M-01, one data source (LD-06 3.1 · 2.4): start / stop and the hot-tunable parameters, each behind a confirmation
// that says what the change will do and asks why (LD-06 2.3); the release items (the contract and its version, the
// schedule) shown read only, apart from what can be changed here; the run history and the change history.
//
// Each change names the value the page showed. If someone else changed it meanwhile the service refuses
// (changed_meanwhile) and the page reloads: the person decides again on what is really there.
import { useCallback, useEffect, useState } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { Alert, Button, Card, Collapse, Descriptions, Flex, Input, Modal, Skeleton, Table, Tag, Typography, message } from 'antd'
import { ApiError } from '../../app/api'
import { Link } from '../../app/router'
import { useSession } from '../../app/session'
import { Bidi } from '../../components/Bidi'
import { checkParamInput, humanSeconds, type Change, type HotParam, type Run, type SourceDetail as Detail } from '../../lib/admin'
import { formatMoment } from '../../lib/format'
import { outcomeColor } from './RunStatus'

type Pending =
  | { kind: 'enabled'; to: boolean }
  | { kind: 'param'; param: HotParam; remove: boolean }
  | { kind: 'stray'; name: string; value: string }

export function SourceDetail(props: { sourceId: string }) {
  const { t } = useTranslation()
  const { api } = useSession()
  const [detail, setDetail] = useState<Detail | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const [value, setValue] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState<string[] | null>(null)
  const [msg, holder] = message.useMessage()
  const units = { d: t('admin.unit.d'), h: t('admin.unit.h'), min: t('admin.unit.min'), s: t('admin.unit.s') }

  const load = useCallback(() => {
    api.get<Detail>(`/admin/sources/${props.sourceId}`)
      .then((d) => { setDetail(d); setError(null) })
      .catch((e: Error) => setError(e))
  }, [api, props.sourceId])

  useEffect(load, [load])

  const open = (p: Pending) => {
    setPending(p)
    setReason('')
    setRefusal(null)
    setValue(p.kind === 'param' && !p.remove ? (p.param.override ?? String(p.param.default)) : '')
  }

  const submit = async () => {
    if (!detail || !pending) return
    setBusy(true)
    setRefusal(null)
    try {
      if (pending.kind === 'enabled') {
        await api.post(`/admin/sources/${detail.source_id}/enabled`, { enabled: pending.to, expected: detail.enabled, reason })
      } else if (pending.kind === 'param') {
        await api.post(`/admin/sources/${detail.source_id}/params/${pending.param.name}`,
          { value: pending.remove ? null : value.trim(), expected: pending.param.override, reason })
      } else {
        await api.post(`/admin/sources/${detail.source_id}/params/${pending.name}`, { value: null, expected: pending.value, reason })
      }
      setPending(null)
      void msg.success(t('admin.change.done'))
      load()
    } catch (e) {
      if (e instanceof ApiError && e.body.error === 'changed_meanwhile') {
        setPending(null)
        void msg.warning(t('admin.change.meanwhile'))
        load()
      } else if (e instanceof ApiError) {
        const problems = (e.body.detail?.problems as unknown[] | undefined)?.map((p) =>
          typeof p === 'string' ? p : `${(p as { field?: string }).field ?? ''}: ${(p as { problem?: string }).problem ?? ''}`)
        setRefusal([t(`admin.error.${e.body.error}`, { defaultValue: e.body.message }), ...(problems ?? [])])
      } else {
        setRefusal([(e as Error).message])
      }
    } finally {
      setBusy(false)
    }
  }

  if (error) return <Alert type="error" showIcon title={t('admin.source.failed')}
                           description={error instanceof ApiError ? t(`admin.error.${error.body.error}`, { defaultValue: error.message }) : error.message} />
  if (!detail) return <Skeleton active />

  const inputCheck = pending?.kind === 'param' && !pending.remove ? checkParamInput(value, pending.param) : 'ok'
  const canSubmit = reason.trim().length > 0 && inputCheck === 'ok' && !busy

  return (
    <Flex vertical gap="large" className="admin-source">
      {holder}
      <Flex align="center" gap="middle" wrap>
        <Link to="/">{t('admin.status.title')}</Link>
        <Typography.Title level={3} className="admin-title"><Bidi>{detail.source_id}</Bidi></Typography.Title>
        {detail.enabled ? <Tag color="green">{t('admin.source.enabled')}</Tag> : <Tag color="red">{t('admin.source.disabled')}</Tag>}
      </Flex>

      <Card size="small" title={t('admin.source.hot')}>
        <Typography.Paragraph type="secondary" className="admin-section-note">{t('admin.source.hotNote')}</Typography.Paragraph>
        <Flex align="center" gap="middle" wrap className="admin-switch">
          <Typography.Text strong>{t('admin.source.state')}</Typography.Text>
          {detail.enabled ? <Tag color="green">{t('admin.source.enabled')}</Tag> : <Tag color="red">{t('admin.source.disabled')}</Tag>}
          <Button danger={detail.enabled} onClick={() => open({ kind: 'enabled', to: !detail.enabled })}>
            {detail.enabled ? t('admin.source.stop') : t('admin.source.start')}
          </Button>
        </Flex>
        <Table<HotParam>
          className="admin-params"
          rowKey="name"
          size="small"
          pagination={false}
          dataSource={detail.params}
          locale={{ emptyText: t('admin.source.noParams') }}
          columns={[
            { title: t('admin.param.name'), key: 'n', render: (_, p) => (
              <Flex vertical><Bidi>{p.name}</Bidi><Typography.Text type="secondary">{t(`admin.param.${p.name}`, { defaultValue: '' })}</Typography.Text></Flex>) },
            { title: t('admin.param.default'), dataIndex: 'default', align: 'end' },
            { title: t('admin.param.range'), key: 'r', render: (_, p) => `${p.min} – ${p.max}${p.raise_only ? ` (${t('admin.param.raiseOnly')})` : ''}` },
            { title: t('admin.param.override'), key: 'o', render: (_, p) => p.override === null ? '—' : (
              <Flex vertical><strong>{p.override}</strong>
                {p.override_at && <Typography.Text type="secondary"><Bidi ltr>{formatMoment(p.override_at)}</Bidi></Typography.Text>}</Flex>) },
            { title: t('admin.param.effective'), dataIndex: 'effective', align: 'end' },
            { title: '', key: 'act', render: (_, p) => (
              <Flex gap="small">
                <Button size="small" onClick={() => open({ kind: 'param', param: p, remove: false })}>{t('admin.param.change')}</Button>
                {p.override !== null && <Button size="small" onClick={() => open({ kind: 'param', param: p, remove: true })}>{t('admin.param.remove')}</Button>}
              </Flex>) },
          ]}
        />
        {detail.stray_params.length > 0 && (
          <Alert type="warning" showIcon className="admin-stray" title={t('admin.param.stray')}
                 description={detail.stray_params.map((s) => (
                   <Flex key={s.name} gap="small" align="center"><Bidi>{`${s.name} = ${s.value}`}</Bidi>
                     <Button size="small" onClick={() => open({ kind: 'stray', name: s.name, value: s.value })}>{t('admin.param.remove')}</Button></Flex>))} />
        )}
      </Card>

      <Card size="small" title={t('admin.source.release')}>
        <Typography.Paragraph type="secondary" className="admin-section-note">{t('admin.source.releaseNote')}</Typography.Paragraph>
        <Descriptions size="small" column={{ xs: 1, md: 2 }} items={[
          { key: 'v', label: t('admin.source.contractVersion'), children: <>{detail.contract_version} · {t('admin.source.synced')}{' '}<Bidi ltr>{formatMoment(detail.contract_synced_at)}</Bidi></> },
          { key: 'c', label: t('admin.source.connector'), children: <Bidi>{detail.connector}</Bidi> },
          { key: 's', label: t('admin.source.schedule'), children: <Bidi ltr>{detail.schedule ?? '—'}</Bidi> },
          { key: 'r', label: t('admin.source.targetRaw'), children: <Bidi>{detail.target_raw ?? '—'}</Bidi> },
          { key: 'w', label: t('admin.source.watermark'), children: <Bidi ltr>{detail.watermark ?? '—'}</Bidi> },
          { key: 'u', label: t('admin.source.unmapped'), children: detail.unmapped_columns },
        ]} />
        <Collapse size="small" items={[{ key: 'def', label: t('admin.source.definition'),
          children: <pre className="admin-definition">{JSON.stringify(detail.definition, null, 2)}</pre> }]} />
      </Card>

      <Card size="small" title={t('admin.source.runs')}>
        <Table<Run>
          rowKey="run_id"
          size="small"
          pagination={false}
          scroll={{ x: true }}
          dataSource={detail.runs}
          columns={[
            { title: t('admin.run.started'), dataIndex: 'started_at', render: (v: string) => <Bidi ltr>{formatMoment(v)}</Bidi> },
            { title: t('admin.run.outcome'), dataIndex: 'outcome', render: (v: string) => <Tag color={outcomeColor(v)}>{t(`admin.outcome.${v}`, { defaultValue: v })}</Tag> },
            { title: t('admin.run.window'), key: 'w', render: (_, r) => <Bidi ltr>{r.watermark_from ?? '—'} → {r.watermark_to ?? '—'}</Bidi> },
            { title: t('admin.run.rows'), dataIndex: 'row_count', align: 'end' },
            { title: t('admin.run.duration'), dataIndex: 'duration_seconds', align: 'end', render: (v: number | null) => v === null ? '—' : humanSeconds(v, units) },
            { title: t('admin.run.message'), dataIndex: 'message', render: (v: string | null) => v ? <Bidi>{v}</Bidi> : '' },
          ]}
        />
      </Card>

      <Card size="small" title={t('admin.source.changes')}>
        <Table<Change>
          rowKey={(c) => `${c.changed_at}-${c.param_name}`}
          size="small"
          pagination={false}
          dataSource={detail.changes}
          locale={{ emptyText: t('admin.source.noChanges') }}
          columns={[
            { title: t('admin.change.at'), dataIndex: 'changed_at', render: (v: string) => <Bidi ltr>{formatMoment(v)}</Bidi> },
            { title: t('admin.change.what'), key: 'w', render: (_, c) => <Bidi ltr>{`${c.param_name}: ${c.old_value ?? '—'} → ${c.new_value ?? '—'}`}</Bidi> },
            { title: t('admin.change.by'), dataIndex: 'changed_by', render: (v: string) => <Bidi>{v}</Bidi> },
            { title: t('admin.change.reason'), dataIndex: 'reason', render: (v: string) => <Bidi>{v}</Bidi> },
          ]}
        />
      </Card>

      <Modal
        open={pending !== null}
        title={pending ? confirmTitle(pending, t) : ''}
        okText={t('admin.change.confirm')}
        okButtonProps={{ disabled: !canSubmit, danger: pending?.kind === 'enabled' && !pending.to }}
        confirmLoading={busy}
        onOk={() => void submit()}
        onCancel={() => setPending(null)}
        destroyOnHidden
      >
        {pending && (
          <Flex vertical gap="middle" className="admin-confirm">
            <Alert type="info" showIcon className="admin-impact" title={t('admin.change.impact')}
                   description={impact(pending, detail, t).map((line, i) => <div key={i}>{line}</div>)} />
            {pending.kind === 'param' && !pending.remove && (
              <Flex vertical gap={4}>
                <Typography.Text strong>{t('admin.param.newValue', { min: pending.param.min, max: pending.param.max })}</Typography.Text>
                <Input className="admin-value" inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value)}
                       status={inputCheck === 'ok' ? '' : 'error'} />
                {inputCheck !== 'ok' && <Typography.Text type="danger">{t(`admin.param.${inputCheck}`, { min: pending.param.min, max: pending.param.max })}</Typography.Text>}
              </Flex>
            )}
            <Flex vertical gap={4}>
              <Typography.Text strong>{t('admin.change.reasonLabel')}</Typography.Text>
              <Input.TextArea className="admin-reason" rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)}
                              placeholder={t('admin.change.reasonHint')} />
            </Flex>
            {refusal && <Alert type="error" showIcon className="admin-refusal" title={refusal[0]}
                               description={refusal.slice(1).map((p, i) => <div key={i}><Bidi>{p}</Bidi></div>)} />}
          </Flex>
        )}
      </Modal>
    </Flex>
  )
}

type T = TFunction

function confirmTitle(p: Pending, t: T): string {
  if (p.kind === 'enabled') return p.to ? t('admin.source.start') : t('admin.source.stop')
  if (p.kind === 'stray') return `${t('admin.param.remove')}: ${p.name}`
  return `${p.remove ? t('admin.param.remove') : t('admin.param.change')}: ${p.param.name}`
}

/** What the change will do, said before it is made (LD-06 2.3). */
function impact(p: Pending, d: Detail, t: T): string[] {
  if (p.kind === 'enabled') {
    return p.to
      ? [t('admin.impact.start', { watermark: d.watermark ?? '—' })]
      : [t('admin.impact.stop1'), t('admin.impact.stop2'), t('admin.impact.stop3'), t('admin.impact.stop4')]
  }
  if (p.kind === 'stray') return [t('admin.impact.stray')]
  const lines = [p.remove
    ? t('admin.impact.remove', { value: p.param.default })
    : t('admin.impact.set', { setting: p.param.setting, value: p.param.default })]
  lines.push(t(`admin.impact.${p.param.name}`, { defaultValue: '' }))
  lines.push(t('admin.impact.nextRun'))
  return lines.filter(Boolean)
}
