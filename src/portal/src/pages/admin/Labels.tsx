// M-10, translations of the source's names (LD-06 4.3 · DD-56): ICP sends one name per agent and skill queue, in a
// language it does not state; a person gives the Arabic and the English here. A translation is confirmed against the
// source's name of that moment. When the source renames the member, the translation waits for reconfirmation and the
// reports show the source's name meanwhile -- this page puts the two source names side by side, so that whoever
// confirms can tell a corrected spelling from a different person or queue. Renamed ones come first.
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Alert, Button, Flex, Input, Modal, Segmented, Skeleton, Table, Tag, Typography, message } from 'antd'
import { ApiError } from '../../app/api'
import { Link, navigate, useLocation } from '../../app/router'
import { useSession } from '../../app/session'
import { Bidi } from '../../components/Bidi'
import { LABEL_LANGS, labelsToPost } from '../../lib/admin'
import type { Label, LabelDetail, LabelEntry, LabelLang } from '../../lib/admin'
import { formatMoment } from '../../lib/format'

const STATUS_COLOR = { pending: 'orange', missing: 'blue', confirmed: 'default' } as const

export function Labels() {
  const { t } = useTranslation()
  const { api } = useSession()
  const { search } = useLocation()
  const view = search.get('view') === 'confirmed' ? 'confirmed' : 'todo'
  const [entries, setEntries] = useState<LabelEntry[] | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [current, setCurrent] = useState<LabelDetail | null>(null)
  const [typed, setTyped] = useState<Record<LabelLang, string>>({ ar: '', en: '' })
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)
  const [msg, holder] = message.useMessage()
  const errorText = (e: unknown) => e instanceof ApiError ? t(`admin.error.${e.body.error}`, { defaultValue: e.body.message }) : (e as Error).message

  const load = useCallback(() => {
    api.get<{ entries: LabelEntry[] }>(`/admin/labels?view=${view}`)
      .then((r) => { setEntries(r.entries); setError(null) })
      .catch((e: Error) => setError(e))
  }, [api, view])
  useEffect(load, [load])

  const open = (e: LabelEntry) => {
    setReason(''); setRefusal(null)
    api.get<LabelDetail>(`/admin/labels/${e.dimension}/${encodeURIComponent(e.key)}`)
      .then((d) => { setCurrent(d); setTyped({ ar: d.labels.ar?.text ?? '', en: d.labels.en?.text ?? '' }) })
      .catch((err: Error) => void msg.error(errorText(err)))
  }

  const toPost = current ? labelsToPost(current, typed) : []

  const submit = async () => {
    if (!current) return
    setBusy(true)
    setRefusal(null)
    try {
      // One request for both languages: saved together or not at all (DD-104 note item two)
      await api.post(`/admin/labels/${current.dimension}/${encodeURIComponent(current.key)}`, {
        source_text: current.source_text ?? '', reason,
        labels: Object.fromEntries(toPost.map((lang) => {
          const held = current.labels[lang]
          return [lang, { text: typed[lang].trim(), expected: held ? { text: held.text, state: held.state } : null }]
        })),
      })
      setCurrent(null)
      void msg.success(t('admin.change.done'))
      load()
    } catch (e) {
      if (e instanceof ApiError && e.body.error === 'changed_meanwhile') {
        setCurrent(null)
        void msg.warning(t('admin.change.meanwhile'))
        load()
      } else if (e instanceof ApiError) {
        setRefusal(errorText(e))
      } else {
        // No answer: the change may or may not have been made. Read the state again, keep what was typed, and let
        // the person decide whether to send it again -- what is held now shows in the dialog
        setRefusal(t('admin.labels.unclear'))
        api.get<LabelDetail>(`/admin/labels/${current.dimension}/${encodeURIComponent(current.key)}`)
          .then(setCurrent)
          .catch(() => undefined)
        load()
      }
    } finally {
      setBusy(false)
    }
  }

  const cell = (l: Label | null) => l
    ? <Flex vertical gap={2}>
        <Bidi>{l.text}</Bidi>
        {l.state === 'pending_reconfirm' && <Tag color="orange" className="cell-tag">{t('admin.labels.notUsed')}</Tag>}
      </Flex>
    : <Typography.Text type="secondary">—</Typography.Text>

  return (
    <Flex vertical gap="large" className="admin-labels">
      {holder}
      <Flex align="center" gap="middle" wrap>
        <Link to="/">{t('admin.status.title')}</Link>
        <Typography.Title level={3} className="admin-title">{t('admin.labels.title')}</Typography.Title>
        <Link to="/admin/agents">{t('admin.agents.title')}</Link>
      </Flex>
      <Typography.Paragraph type="secondary" className="admin-section-note">{t('admin.labels.note')}</Typography.Paragraph>
      <Segmented value={view} onChange={(v) => navigate(v === 'confirmed' ? '/admin/labels?view=confirmed' : '/admin/labels', true)}
                 options={[{ value: 'todo', label: t('admin.labels.todo') }, { value: 'confirmed', label: t('admin.labels.confirmed') }]} />
      {error && <Alert type="error" showIcon title={t('admin.quality.failed')} description={errorText(error)} />}
      {!entries && !error && <Skeleton active />}
      {entries && (
        <Table<LabelEntry>
          className="labels-table"
          rowKey={(e) => `${e.dimension}/${e.key}`}
          size="small"
          scroll={{ x: true }}
          pagination={{ pageSize: 50, showSizeChanger: false, hideOnSinglePage: true }}
          dataSource={entries}
          locale={{ emptyText: t('admin.labels.none') }}
          columns={[
            { title: t('admin.labels.dimension'), dataIndex: 'dimension', render: (v: string) => t(`admin.labels.dim.${v}`, { defaultValue: v }) },
            { title: t('admin.labels.key'), dataIndex: 'key', render: (v: string) => <Bidi ltr>{v}</Bidi> },
            { title: t('admin.labels.sourceText'), dataIndex: 'source_text', render: (v: string | null) => <Bidi>{v ?? '—'}</Bidi> },
            { title: t('admin.labels.status'), dataIndex: 'status',
              render: (v: LabelEntry['status']) => <Tag color={STATUS_COLOR[v]}>{t(`admin.labels.st.${v}`)}</Tag> },
            { title: t('admin.labels.lang.ar'), key: 'ar', render: (_, e) => cell(e.labels.ar) },
            { title: t('admin.labels.lang.en'), key: 'en', render: (_, e) => cell(e.labels.en) },
            { title: '', key: 'act', render: (_, e) => (
              <Button size="small" onClick={() => open(e)}>{e.status === 'pending' ? t('admin.labels.reconfirm') : t('admin.labels.translate')}</Button>) },
          ]}
        />
      )}

      <Modal
        open={current !== null}
        title={current ? `${t(`admin.labels.dim.${current.dimension}`, { defaultValue: current.dimension })} ${current.key}` : ''}
        okText={t('admin.change.confirm')}
        okButtonProps={{ disabled: toPost.length === 0 || !reason.trim() || busy }}
        confirmLoading={busy}
        onOk={() => void submit()}
        onCancel={() => setCurrent(null)}
        destroyOnHidden
        width={720}
      >
        {current && (
          <Flex vertical gap="middle" className="admin-confirm label-dialog">
            <Typography.Text>{t('admin.labels.sourceNow')}{' '}<Typography.Text strong><Bidi>{current.source_text ?? '—'}</Bidi></Typography.Text></Typography.Text>
            {LABEL_LANGS.map((lang) => {
              const held = current.labels[lang]
              return (
                <Flex key={lang} vertical gap={4} className={`label-lang label-${lang}`}>
                  <Typography.Text strong>{t(`admin.labels.lang.${lang}`)}</Typography.Text>
                  {held?.state === 'pending_reconfirm' && (
                    <Alert type="warning" showIcon className="label-renamed"
                           title={<>{t('admin.labels.wasThen')}{' '}<Bidi>{held.source_text_at_confirm}</Bidi>{' · '}
                                    {t('admin.labels.isNow')}{' '}<Bidi>{current.source_text ?? '—'}</Bidi></>}
                           description={t('admin.labels.renamedHint')} />
                  )}
                  <Input dir={lang === 'ar' ? 'rtl' : 'ltr'} lang={lang} maxLength={200} value={typed[lang]}
                         onChange={(e) => setTyped({ ...typed, [lang]: e.target.value })} />
                  {held && <Typography.Text type="secondary">{t('admin.labels.confirmedAt')}{' '}<Bidi ltr>{formatMoment(held.confirmed_at)}</Bidi></Typography.Text>}
                </Flex>
              )
            })}
            <Typography.Paragraph type="secondary">{t('admin.labels.effect')}</Typography.Paragraph>
            <Input.TextArea className="admin-reason" rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)}
                            placeholder={t('admin.labels.reasonHint')} />
            {refusal && <Alert type="error" showIcon className="admin-refusal" title={refusal} />}
            <History rows={current.history} />
          </Flex>
        )}
      </Modal>
    </Flex>
  )
}

export function History({ rows }: { rows: LabelDetail['history'] }) {
  const { t } = useTranslation()
  return (
    <Table
      size="small"
      className="ref-history"
      rowKey={(h) => `${h.changed_at}-${h.target_table}-${h.field_name}`}
      pagination={{ pageSize: 10, hideOnSinglePage: true, showSizeChanger: false }}
      dataSource={rows}
      locale={{ emptyText: t('admin.quality.noHistory') }}
      columns={[
        { title: t('admin.change.at'), dataIndex: 'changed_at', render: (v: string) => <Bidi ltr>{formatMoment(v)}</Bidi> },
        { title: t('admin.change.what'), key: 'w', render: (_, h) => <Bidi ltr>{h.field_name}</Bidi> },
        { title: t('admin.change.old'), dataIndex: 'old_value', render: (v: string | null) => <Bidi>{v ?? '—'}</Bidi> },
        { title: t('admin.change.new'), dataIndex: 'new_value', render: (v: string | null) => <Bidi>{v ?? '—'}</Bidi> },
        { title: t('admin.change.by'), dataIndex: 'changed_by', render: (v: string) => <Bidi>{v}</Bidi> },
        { title: t('admin.change.reason'), dataIndex: 'reason', render: (v: string | null) => <Bidi>{v ?? ''}</Bidi> },
      ]}
    />
  )
}
