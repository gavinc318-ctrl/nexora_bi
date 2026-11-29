// Placeholder shell of block two (build, licences, same-origin routing). Sign-in, the role home pages, Arabic and
// the report pages come with block three (DD-102).
import { Layout, Result, Typography } from 'antd'

export function App() {
  return (
    <Layout className="page">
      <Layout.Header className="page-header">
        <Typography.Title level={4} className="page-title">
          OSS911 BI
        </Typography.Title>
      </Layout.Header>
      <Layout.Content className="page-content">
        <Result status="info" title="OSS911 BI portal" subTitle="The portal framework is being built." />
      </Layout.Content>
      <Layout.Footer className="page-footer">
        {/* MIT and Apache-2.0 require the notices to travel with the code: generated at build time (scripts/licenses.mjs) */}
        <a href="/third-party-notices.txt">Third-party notices</a>
      </Layout.Footer>
    </Layout>
  )
}
