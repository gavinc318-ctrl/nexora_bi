// M-10, supervisor marks (DD-94 items six, sixteen · AS-36): ICP's agent IDs belong to call takers and their
// supervisors, and ICP does not say which is which. Every agent is a call taker unless marked here. A mark is an
// interval -- from a time, until a time or open -- and is ended, never deleted. The agent's dimension gets a new
// version at each start and end, but never before its latest version: a start asked for earlier takes effect one
// second after it. The dialog shows when the mark will take effect before anyone confirms; the service refuses (409)
// if that has changed meanwhile, rather than apply it at another time.
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Alert, Button, Flex, Input, Modal, Skeleton, Table, Tag, Typography, message } from 'antd'
import { ApiError } from '../../app/api'
import { Link } from '../../app/router'
import { useSession } from '../../app/session'
import { Bidi } from '../../components/Bidi'
import { effectiveFrom, isSentinel, saudiInput } from '../../lib/admin'
import type { AgentDetail, AgentRow, Mark } from '../../lib/admin'
import { formatMoment } from '../../lib/format'
import { History } from './Labels'

type Dialog = { kind: 'add'; agent: AgentRow } | { kind: 'end'; agent: AgentRow; mark: Mark }
  | { kind: 'cancel'; agent: AgentRow; mark: Mark } | { kind: 'detail'; agent: AgentDetail }

const nowInput = () => formatMoment(new Date().toISOString()).replace(' ', 'T')

export function Agents() {
  const { t } = useTranslation()
  const { api } = useSession()
  const [agents, setAgents] = useState<AgentRow[] | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [from, setFrom] = useState('')
  const [until, setUntil] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)
  const [msg, holder] = message.useMessage()
  const errorText = (e: unknown) => e instanceof ApiError ? t(`admin.error.${e.body.error}`, { defaultValue: e.body.message }) : (e as Error).message

  const load = useCallback(() => {
    api.get<{ agents: AgentRow[] }>('/admin/agents')
      .then((r) => { setAgents(r.agents); setError(null) })
      .catch((e: Error) => setError(e))
  }, [api])
  useEffect(load, [load])

  const start = (d: Dialog) => { setFrom(nowInput()); setUntil(''); setReason(''); setRefusal(null); setDialog(d) }
  const detail = (a: AgentRow) => {
    api.get<AgentDetail>(`/admin/agents/${encodeURIComponent(a.agent_no)}`)
      .then((d) => start({ kind: 'detail', agent: d }))
      .catch((e: Error) => void msg.error(errorText(e)))
  }

  const asked = from ? saudiInput(from) : null
  const effective = dialog?.kind === 'add' && asked ? effectiveFrom(asked, dialog.agent.catch_up_from) : null
  const later = effective !== null && effective !== asked

  const submit = async () => {
    if (!dialog || dialog.kind === 'detail') return
    setBusy(true)
    setRefusal(null)
    const base = `/admin/agents/${encodeURIComponent(dialog.agent.agent_no)}/marks`
    try {
      if (dialog.kind === 'add') {
        await api.post(base, { valid_from: asked, valid_to: until ? saudiInput(until) : null,
                               expected_effective_from: effective, reason })
      } else if (dialog.kind === 'end') {
        await api.post(`${base}/${dialog.mark.override_id}/end`, { valid_to: until ? saudiInput(until) : null, reason })
      } else {
        await api.post(`${base}/${dialog.mark.override_id}/cancel`, { reason })
      }
      setDialog(null)
      void msg.success(t('admin.change.done'))
      load()
    } catch (e) {
      if (e instanceof ApiError && e.body.error === 'changed_meanwhile') {
        setDialog(null)
        void msg.warning(t('admin.change.meanwhile'))
        load()
      } else {
        setRefusal(errorText(e))
      }
    } finally {
      setBusy(false)
    }
  }

  const moment = (iso: string) => isSentinel(iso) ? t('admin.agents.fromStart') : <Bidi ltr>{formatMoment(iso)}</Bidi>
  const span = (m: Mark) => <Bidi ltr>{formatMoment(m.valid_from)} → {m.valid_to ? formatMoment(m.valid_to) : t('admin.agents.open')}</Bidi>
  // A mark not started yet is cancelled (it made no version); one that started is ended (change 0023)
  const coming = (a: AgentRow) => a.marks.find((m) => new Date(m.valid_from).getTime() > Date.now())
  const openMark = (a: AgentRow) => a.marks.find((m) => m.valid_to === null && new Date(m.valid_from).getTime() <= Date.now())

  return (
    <Flex vertical gap="large" className="admin-agents">
      {holder}
      <Flex align="center" gap="middle" wrap>
        <Link to="/">{t('admin.status.title')}</Link>
        <Typography.Title level={3} className="admin-title">{t('admin.agents.title')}</Typography.Title>
        <Link to="/admin/labels">{t('admin.labels.title')}</Link>
      </Flex>
      <Typography.Paragraph type="secondary" className="admin-section-note">{t('admin.agents.note')}</Typography.Paragraph>
      {error && <Alert type="error" showIcon title={t('admin.quality.failed')} description={errorText(error)} />}
      {!agents && !error && <Skeleton active />}
      {agents && (
        <Table<AgentRow>
          className="agents-table"
          rowKey="agent_no"
          size="small"
          scroll={{ x: true }}
          pagination={{ pageSize: 50, showSizeChanger: false, hideOnSinglePage: true }}
          dataSource={agents}
          locale={{ emptyText: t('admin.agents.none') }}
          columns={[
            { title: t('admin.agents.no'), dataIndex: 'agent_no', render: (v: string) => <Bidi ltr>{v}</Bidi> },
            { title: t('admin.agents.name'), dataIndex: 'source_name', render: (v: string | null) => <Bidi>{v ?? '—'}</Bidi> },
            { title: t('admin.agents.role'), dataIndex: 'role_code',
              render: (v: string) => <Tag color={v === 'supervisor' ? 'purple' : 'default'}>{t(`admin.agents.roles.${v}`, { defaultValue: v })}</Tag> },
            { title: t('admin.agents.versionFrom'), dataIndex: 'version_from', render: (v: string) => moment(v) },
            { title: t('admin.agents.marks'), key: 'marks', render: (_, a) => a.marks.length
                ? <Flex vertical gap={2}>{a.marks.map((m) => <span key={m.override_id}>{span(m)}</span>)}</Flex>
                : <Typography.Text type="secondary">—</Typography.Text> },
            { title: '', key: 'act', render: (_, a) => {
              const m = openMark(a)
              const c = coming(a)
              return (
                <Flex gap="small" wrap>
                  {c && <Button size="small" onClick={() => start({ kind: 'cancel', agent: a, mark: c })}>{t('admin.agents.cancel')}</Button>}
                  {m && <Button size="small" onClick={() => start({ kind: 'end', agent: a, mark: m })}>{t('admin.agents.end')}</Button>}
                  {!m && !c && <Button size="small" onClick={() => start({ kind: 'add', agent: a })}>{t('admin.agents.mark')}</Button>}
                  <Button size="small" type="link" onClick={() => detail(a)}>{t('admin.quality.history')}</Button>
                </Flex>
              )
            } },
          ]}
        />
      )}

      <Modal
        open={dialog !== null}
        title={dialog ? `${dialog.agent.agent_no} · ${dialog.agent.source_name ?? ''}` : ''}
        okText={t('admin.change.confirm')}
        okButtonProps={{ disabled: !reason.trim() || busy || (dialog?.kind === 'add' && !from),
                         style: dialog?.kind === 'detail' ? { display: 'none' } : undefined }}
        confirmLoading={busy}
        onOk={() => void submit()}
        onCancel={() => setDialog(null)}
        destroyOnHidden
        width={720}
      >
        {dialog?.kind === 'add' && (
          <Flex vertical gap="middle" className="admin-confirm mark-dialog">
            <Flex gap="middle" wrap align="end">
              <Flex vertical gap={4}>
                <Typography.Text>{t('admin.agents.from')}</Typography.Text>
                <Input type="datetime-local" className="mark-from" value={from} onChange={(e) => setFrom(e.target.value)} />
              </Flex>
              <Flex vertical gap={4}>
                <Typography.Text>{t('admin.agents.until')}</Typography.Text>
                <Input type="datetime-local" className="mark-until" value={until} onChange={(e) => setUntil(e.target.value)} />
              </Flex>
              <Typography.Text type="secondary">{t('admin.agents.saudiTime')}</Typography.Text>
            </Flex>
            {effective && (
              <Alert type={later ? 'warning' : 'info'} showIcon className="mark-effective"
                     title={<>{t('admin.agents.takesEffect')}{' '}<Bidi ltr>{formatMoment(effective)}</Bidi></>}
                     description={later
                       ? t('admin.agents.later', { version: isSentinel(dialog.agent.version_from) ? t('admin.agents.fromStart') : formatMoment(dialog.agent.version_from) })
                       : t('admin.agents.newVersion')} />
            )}
            <Input.TextArea className="admin-reason" rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)}
                            placeholder={t('admin.agents.reasonHint')} />
            {refusal && <Alert type="error" showIcon className="admin-refusal" title={refusal} />}
          </Flex>
        )}
        {dialog?.kind === 'end' && (
          <Flex vertical gap="middle" className="admin-confirm mark-dialog">
            <Typography.Text>{t('admin.agents.ending')}{' '}{span(dialog.mark)}</Typography.Text>
            <Flex vertical gap={4}>
              <Typography.Text>{t('admin.agents.endAt')}</Typography.Text>
              <Input type="datetime-local" className="mark-until" value={until} onChange={(e) => setUntil(e.target.value)} />
            </Flex>
            <Typography.Paragraph type="secondary">{t('admin.agents.endEffect')}</Typography.Paragraph>
            <Input.TextArea className="admin-reason" rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)}
                            placeholder={t('admin.agents.reasonHint')} />
            {refusal && <Alert type="error" showIcon className="admin-refusal" title={refusal} />}
          </Flex>
        )}
        {dialog?.kind === 'cancel' && (
          <Flex vertical gap="middle" className="admin-confirm mark-dialog">
            <Typography.Text>{t('admin.agents.cancelling')}{' '}{span(dialog.mark)}</Typography.Text>
            <Typography.Paragraph type="secondary">{t('admin.agents.cancelEffect')}</Typography.Paragraph>
            <Input.TextArea className="admin-reason" rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)}
                            placeholder={t('admin.agents.cancelHint')} />
            {refusal && <Alert type="error" showIcon className="admin-refusal" title={refusal} />}
          </Flex>
        )}
        {dialog?.kind === 'detail' && (
          <Flex vertical gap="middle" className="agent-detail">
            <Typography.Text strong>{t('admin.agents.marks')}</Typography.Text>
            <Table<Mark> size="small" rowKey="override_id" pagination={false} dataSource={dialog.agent.marks}
                         locale={{ emptyText: t('admin.agents.noMarks') }}
                         columns={[
                           { title: t('admin.agents.span'), key: 's', render: (_, m) => <>{span(m)}{m.cancelled_at && <Tag className="cell-tag">{t('admin.agents.cancelled')}</Tag>}</> },
                           { title: t('admin.agents.requested'), dataIndex: 'requested_from', render: (v: string | null) => v ? <Bidi ltr>{formatMoment(v)}</Bidi> : '—' },
                           { title: t('admin.change.reason'), dataIndex: 'reason', render: (v: string) => <Bidi>{v}</Bidi> },
                         ]} />
            <Typography.Text strong>{t('admin.agents.versions')}</Typography.Text>
            <Table size="small" rowKey="valid_from" pagination={false} dataSource={dialog.agent.versions}
                   columns={[
                     { title: t('admin.agents.span'), key: 's', render: (_, v) => <>{moment(v.valid_from)} → {v.valid_to ? moment(v.valid_to) : t('admin.agents.open')}</> },
                     { title: t('admin.agents.role'), dataIndex: 'role_code', render: (v: string) => t(`admin.agents.roles.${v}`, { defaultValue: v }) },
                     { title: t('admin.agents.name'), dataIndex: 'source_name', render: (v: string | null) => <Bidi>{v ?? '—'}</Bidi> },
                   ]} />
            <History rows={dialog.agent.history} />
          </Flex>
        )}
      </Modal>
    </Flex>
  )
}
