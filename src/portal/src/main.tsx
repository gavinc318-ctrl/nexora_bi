// Entry point. The stylesheet order matters: Ant Design's extracted styles first, the portal's tokens after them.
import './generated/antd.css'
import './theme/typeface'
import './theme/tokens.css'
import './app.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import enUS from 'antd/locale/en_US'
import { AntdRoot } from './antd-root'
import { App } from './App'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AntdRoot direction="ltr" locale={enUS}>
      <App />
    </AntdRoot>
  </StrictMode>,
)
