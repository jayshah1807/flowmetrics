// ECharts wrapper: tree-shaken imports (small bundle), automatic light/dark theme,
// click events for drill-down, and resize handling.
import { useEffect, useMemo, useState } from 'react';
import ReactECharts from 'echarts-for-react/lib/core';
import * as echarts from 'echarts/core';
import { BarChart, HeatmapChart, LineChart, PieChart, ScatterChart, GaugeChart } from 'echarts/charts';
import { DataZoomComponent, GridComponent, LegendComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent, VisualMapComponent, ToolboxComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import type { EChartsOption } from 'echarts';

echarts.use([BarChart, HeatmapChart, LineChart, PieChart, ScatterChart, GaugeChart, DataZoomComponent, GridComponent, LegendComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent, VisualMapComponent, ToolboxComponent, CanvasRenderer]);

export const PALETTE = ['#6366f1', '#06b6d4', '#10b981', '#f59e0b', '#f43f5e', '#8b5cf6', '#64748b', '#ec4899'];

function useDark() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  useEffect(() => {
    const obs = new MutationObserver(() => setDark(document.documentElement.classList.contains('dark')));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => obs.disconnect();
  }, []);
  return dark;
}

export function Chart({ option, height = 280, onClick, ariaLabel }: { option: EChartsOption; height?: number; onClick?: (params: any) => void; ariaLabel: string }) {
  const dark = useDark();
  const themed = useMemo<EChartsOption>(() => {
    const text = dark ? '#94a3b8' : '#64748b';
    const line = dark ? '#1e293b' : '#e2e8f0';
    const axis = (a: any) => (a ? (Array.isArray(a) ? a : [a]).map((x) => ({ axisLine: { lineStyle: { color: line } }, axisLabel: { color: text }, splitLine: { lineStyle: { color: line } }, ...x })) : undefined);
    return {
      color: PALETTE,
      backgroundColor: 'transparent',
      textStyle: { fontFamily: 'Inter, system-ui, sans-serif', color: text },
      tooltip: { backgroundColor: dark ? '#0f172a' : '#fff', borderColor: line, textStyle: { color: dark ? '#e2e8f0' : '#0f172a' }, ...(option.tooltip as object) },
      legend: option.legend ? { textStyle: { color: text }, ...(option.legend as object) } : undefined,
      grid: { left: 44, right: 20, top: 30, bottom: 36, containLabel: false, ...(option.grid as object) },
      ...option,
      xAxis: axis(option.xAxis) as any,
      yAxis: axis(option.yAxis) as any,
      aria: { enabled: true, label: { description: ariaLabel } },
    } as EChartsOption;
  }, [option, dark, ariaLabel]);

  return (
    <div role="img" aria-label={ariaLabel}>
      <ReactECharts echarts={echarts} option={themed} style={{ height }} notMerge lazyUpdate onEvents={onClick ? { click: onClick } : undefined} opts={{ renderer: 'canvas' }} />
    </div>
  );
}
