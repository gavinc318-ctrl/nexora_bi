// The home page by role (LD-05 2.2, DD-102 item five): a different first page per role, not one page with parts
// hidden. A call taker sees their own day so far, a supervisor the centre's trends, others the catalogue. The report
// named here must also be in the role's catalogue (the service decides); otherwise the catalogue is shown.
import { useTranslation } from 'react-i18next'
import { Flex, Skeleton, Typography } from 'antd'
import { useSession } from '../app/session'
import type { RangePreset } from '../lib/types'
import { Catalogue, useCatalogue } from './Catalogue'
import { ReportView } from './ReportView'

const HOME: Record<string, { reports: string[]; range?: RangePreset }> = {
  call_taker: { reports: ['R-04', 'R-26'], range: 'today' },
  supervisor: { reports: ['D-06'] },
}

export function Home() {
  const { t } = useTranslation()
  const { me } = useSession()
  const { reports } = useCatalogue()
  const plan = HOME[me.role]
  if (plan && !reports) return <Skeleton active />
  const shown = plan ? plan.reports.filter((id) => reports?.some((r) => r.id === id)) : []
  if (!shown.length) return <Catalogue />
  return (
    <Flex vertical gap="large">
      <Typography.Title level={3}>{t(`home.${me.role}`)}</Typography.Title>
      {shown.map((id) => <ReportView key={id} reportId={id} rangeOverride={plan.range} embedded />)}
    </Flex>
  )
}
