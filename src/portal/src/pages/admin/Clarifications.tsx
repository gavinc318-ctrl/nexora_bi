// M-03, the clarification queue (LD-06 3.3): values the mappings do not know, sorted by the rows they affect and then
// by the metrics their source feeds -- a long queue nobody reads is no queue, and the order decides where the little
// attention there is goes. An item moves open -> asked -> answered -> closed (or straight on); each step asks why:
// to whom it was put, what the answer was, why it is done. The answer's fix travels by release; the item stays
// answered until it is there. The steps it may take are the service's (the database guard decides).
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Alert, Button, Flex, Input, Modal, Radio, Segmented, Skeleton, Table, Tag, Typography, message } from 'antd'
import { ApiError } from '../../app/api'
import { Link, navigate, useLocation } from '../../app/router'
import { useSession } from '../../app/session'
import { Bidi } from '../../components/Bidi'
import type { Item, ItemDetail, ItemStatus } from '../../lib/admin'
import { formatMoment } from '../../lib/format'

const STATUS_COLOR: Record<ItemStatus, string> = { open: 'orange', asked: 'blue', answered: 'cyan', closed: 'default' }

export function Clarifications() {
  const { t } = useTranslation()
  const { api } = useSession()
  const { search } = useLocation()
  const closed = search.get('closed') === 'true'
  const [items, setItems] = useState<Item[] | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [current, setCurrent] = useState<ItemDetail | null>(null)
  const [to, setTo] = useState<ItemStatus | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)
  const [msg, holder] = message.useMessage()

  const load = useCallback(() => {
    api.get<{ items: Item[] }>(`/admin/clarifications?closed=${closed}`)
      .then((r) => { setItems(r.items); setError(null) })
      .catch((e: Error) => setError(e))
  }, [api, closed])
  useEffect(load, [load])

  const open = (item: Item) => {
    setTo(null); setReason(''); setRefusal(null)
    api.get<ItemDetail>(`/admin/clarifications/${item.item_id}`)
      .then(setCurrent)
      .catch((e: Error) => void msg.error(e instanceof ApiError ? t(`admin.error.${e.body.error}`, { defaultValue: e.message }) : e.message))
  }

  const submit = async () => {
    if (!current || !to) return
    setBusy(true)
    setRefusal(null)
    try {
      await api.post(`/admin/clarifications/${current.item_id}/status`, { status: to, expected: current.status, reason })
      setCurrent(null)
      void msg.success(t('admin.change.done'))
      load()
    } catch (e) {
      if (e instanceof ApiError && e.body.error === 'changed_meanwhile') {
        setCurrent(null)
        void msg.warning(t('admin.change.meanwhile'))
        load()
      } else {
        setRefusal(e instanceof ApiError ? t(`admin.error.${e.body.error}`, { defaultValue: e.body.message }) : (e as Error).message)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Flex vertical gap="large" className="admin-clarifications">
      {holder}
      <Flex align="center" gap="middle" wrap>
        <Link to="/">{t('admin.status.title')}</Link>
        <Typography.Title level={3} className="admin-title">{t('admin.quality.clarifications')}</Typography.Title>
        <Link to="/admin/quarantine">{t('admin.quality.quarantine')}</Link>
      </Flex>
      <Typography.Paragraph type="secondary" className="admin-section-note">{t('admin.quality.queueNote')}</Typography.Paragraph>
      <Segmented value={closed ? 'closed' : 'open'} onChange={(v) => navigate(v === 'closed' ? '/admin/clarifications?closed=true' : '/admin/clarifications', true)}
                 options={[{ value: 'open', label: t('admin.quality.notClosed') }, { value: 'closed', label: t('admin.quality.item.closed') }]} />
      {error && <Alert type="error" showIcon title={t('admin.quality.failed')}
                       description={error instanceof ApiError ? t(`admin.error.${error.body.error}`, { defaultValue: error.message }) : error.message} />}
      {!items && !error && <Skeleton active />}
      {items && (
        <Table<Item>
          className="clarification-table"
          rowKey="item_id"
          size="small"
          scroll={{ x: true }}
          pagination={{ pageSize: 50, showSizeChanger: false, hideOnSinglePage: true }}
          dataSource={items}
          locale={{ emptyText: t('admin.quality.noItems') }}
          columns={[
            { title: t('admin.quality.impacted'), dataIndex: 'impacted_rows', align: 'end' },
            { title: t('admin.quality.metrics'), key: 'm', align: 'end', render: (_, i) => i.lineage_known ? i.metrics.length : t('admin.status.unknown') },
            { title: t('admin.source.id'), dataIndex: 'source_id', render: (v: string) => <Bidi>{v}</Bidi> },
            { title: t('admin.quality.column'), dataIndex: 'src_column', render: (v: string) => <Bidi>{v}</Bidi> },
            { title: t('admin.quality.value'), dataIndex: 'src_value', render: (v: string | null) => <Bidi ltr>{v ?? '—'}</Bidi> },
            { title: t('admin.quality.status'), dataIndex: 'status', render: (v: ItemStatus) => <Tag color={STATUS_COLOR[v]}>{t(`admin.quality.item.${v}`)}</Tag> },
            { title: t('admin.quality.raisedAt'), dataIndex: 'raised_at', render: (v: string) => <Bidi ltr>{formatMoment(v)}</Bidi> },
            { title: '', key: 'act', render: (_, i) => (
              <Button size="small" onClick={() => open(i)}>{i.next.length ? t('admin.quality.handle') : t('admin.quality.history')}</Button>) },
          ]}
        />
      )}

      <Modal
        open={current !== null}
        title={current ? `${current.src_column}: ${current.src_value ?? '—'}` : ''}
        okText={t('admin.change.confirm')}
        okButtonProps={{ disabled: !to || !reason.trim() || busy, style: current?.next.length ? undefined : { display: 'none' } }}
        confirmLoading={busy}
        onOk={() => void submit()}
        onCancel={() => setCurrent(null)}
        destroyOnHidden
        width={640}
      >
        {current && (
          <Flex vertical gap="middle" className="admin-confirm">
            <Typography.Text>
              <Tag color={STATUS_COLOR[current.status]}>{t(`admin.quality.item.${current.status}`)}</Tag>
              {t('admin.quality.itemRows', { count: current.impacted_rows })}
              {current.lineage_known && current.metrics.length > 0 && <> · <Bidi ltr>{current.metrics.join(', ')}</Bidi></>}
            </Typography.Text>
            {current.next.length > 0 && (
              <>
                <Radio.Group className="item-next" value={to} onChange={(e) => setTo(e.target.value as ItemStatus)}>
                  <Flex vertical>
                    {current.next.map((s) => <Radio key={s} value={s}>{t(`admin.quality.to.${s}`)}</Radio>)}
                  </Flex>
                </Radio.Group>
                <Input.TextArea className="admin-reason" rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)}
                                placeholder={to ? t(`admin.quality.hint.${to}`) : t('admin.change.reasonHint')} />
              </>
            )}
            {refusal && <Alert type="error" showIcon className="admin-refusal" title={refusal} />}
            <Table
              size="small"
              rowKey={(h) => `${h.changed_at}-${h.new_status}`}
              pagination={false}
              dataSource={current.history}
              locale={{ emptyText: t('admin.quality.noHistory') }}
              columns={[
                { title: t('admin.change.at'), dataIndex: 'changed_at', render: (v: string) => <Bidi ltr>{formatMoment(v)}</Bidi> },
                { title: t('admin.change.what'), key: 'w', render: (_, h) => `${t(`admin.quality.item.${h.old_status}`)} → ${t(`admin.quality.item.${h.new_status}`)}` },
                { title: t('admin.change.by'), dataIndex: 'changed_by', render: (v: string) => <Bidi>{v}</Bidi> },
                { title: t('admin.change.reason'), dataIndex: 'reason', render: (v: string) => <Bidi>{v}</Bidi> },
              ]}
            />
          </Flex>
        )}
      </Modal>
    </Flex>
  )
}
