// The chart wrapper: ECharts on a canvas, sized by its container (CSS class, no inline style), resized with the
// page and before printing. The option is built by lib/chart.ts.
import { useEffect, useRef } from 'react'
import * as echarts from 'echarts/core'
import { BarChart, LineChart } from 'echarts/charts'
import { GridComponent, LegendComponent, MarkLineComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'

echarts.use([BarChart, LineChart, GridComponent, LegendComponent, MarkLineComponent, TooltipComponent, CanvasRenderer])

export function Chart(props: { option: Record<string, unknown>; label: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const chart = useRef<echarts.ECharts | null>(null)

  useEffect(() => {
    const el = ref.current!
    chart.current = echarts.init(el, undefined, { renderer: 'canvas' })
    const resize = () => chart.current?.resize()
    const observer = new ResizeObserver(resize)
    observer.observe(el)
    window.addEventListener('beforeprint', resize)
    return () => {
      observer.disconnect()
      window.removeEventListener('beforeprint', resize)
      chart.current?.dispose()
      chart.current = null
    }
  }, [])

  useEffect(() => {
    chart.current?.setOption(props.option, { notMerge: true })
  }, [props.option])

  return <div className="chart" ref={ref} role="img" aria-label={props.label} />
}
