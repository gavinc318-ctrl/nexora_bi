/*
 * Ant Design under a strict Content Security Policy (style-src 'self', no inline styles; DD-102 note).
 *
 * Ant Design writes its styles into <style> elements at run time, which that policy refuses. Instead:
 *   1. scripts/antd-css.mjs extracts every component's styles at build time, with the same theme (tokens.json), into
 *      src/generated/antd.css, which is bundled as an ordinary stylesheet file.
 *   2. At run time the theme runs in zero-runtime mode (components register no styles), and what is still
 *      registered -- the theme's CSS variables, the same text as in the extracted file -- goes into styleSink, an
 *      element that is never attached to the document. A detached <style> is never parsed, so it is neither applied
 *      nor refused: nothing reaches the policy.
 * Known refusal that remains, harmless: rc-component measures the scroll bar width when a table mounts by inserting a
 * one-rule <style> into <head>; refused, it falls back to the native measurement, which gives the same width as long
 * as the portal does not style scroll bars. The end-to-end tests allow exactly that rule and no other refusal.
 * Avoided on purpose: Modal and Drawer (their scroll lock is such a <style>), and HTML tooltips in charts (ECharts
 * writes style attributes into innerHTML; use renderMode 'richText').
 */
import { StyleProvider } from '@ant-design/cssinjs'
import { ConfigProvider, type ThemeConfig } from 'antd'
import type { Locale } from 'antd/es/locale'
import type { ReactNode } from 'react'
import tokens from './theme/tokens.json'

const styleSink = document.createElement('div')
const theme: ThemeConfig = { ...(tokens as ThemeConfig), zeroRuntime: true }

export function AntdRoot(props: { direction: 'ltr' | 'rtl'; locale: Locale; children: ReactNode }) {
  return (
    <StyleProvider container={styleSink}>
      <ConfigProvider theme={theme} direction={props.direction} locale={props.locale}>
        {props.children}
      </ConfigProvider>
    </StyleProvider>
  )
}
