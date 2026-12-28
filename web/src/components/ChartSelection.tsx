import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { ChartPin } from '../lib/chartInspection';
import type { MetricSpec } from '../types';

type AxisMap = Record<number, { scale: (value: number) => number }>;
export type InspectChart = (metric: MetricSpec, point?: ChartPin) => void;

// Recharts supplies the actual scales to Customized, including category and log axes.
export function ChartBrush({ rows, ids, metric, onInspect, pin, onPick, offset, xAxisMap, yAxisMap }: {
  rows: Record<string, number>[];
  ids: string[];
  metric: MetricSpec;
  onInspect: InspectChart;
  pin?: ChartPin;
  onPick?: (point?: ChartPin) => void;
  offset?: { left: number; top: number; width: number; height: number };
  xAxisMap?: AxisMap;
  yAxisMap?: AxisMap;
}) {
  const [drag, setDrag] = useState<ChartPin>();
  const timer = useRef<number>();
  const tap = useRef<{x:number; y:number}>();
  const cancel = () => window.clearTimeout(timer.current);
  const traces = JSON.stringify(ids);
  useEffect(() => cancel, [traces,metric.key]);
  const x = xAxisMap?.[0]?.scale;
  const y = yAxisMap?.[0]?.scale;
  if (!offset || !x || !y || !rows.length) return null;
  const { left, top, width, height } = offset;

  const hit = (point: DOMPoint): ChartPin => {
    const row = rows.reduce((a,b) => Math.abs(x(a.step) - point.x) <= Math.abs(x(b.step) - point.x) ? a : b);
    const distances = ids.filter(id => row[id] != null).map(id => ({
      id, distance: Math.min(Math.abs(y(row[id]) - point.y), Math.abs(y(row['raw__' + id] ?? row[id]) - point.y)),
    })).sort((a,b) => a.distance - b.distance);
    const [a,b] = distances;
    const focus = !b || (a.distance <= 18 && b.distance - a.distance > 1) ? a?.id : undefined;
    return { start:row.step, end:row.step, focus };
  };
  const location = (e: PointerEvent<SVGRectElement>) =>
    new DOMPoint(e.clientX, e.clientY).matrixTransform(e.currentTarget.getScreenCTM()!.inverse());
  const selection = drag ?? pin;
  const x1 = selection && Math.max(left, x(selection.start));
  const x2 = selection && Math.min(left + width, x(selection.end));
  return <g>
    {x1 != null && x2 != null && x1 <= left + width && x2 >= left && <g pointerEvents="none" stroke="var(--accent)">
      {x1 !== x2 && <rect x={Math.min(x1,x2)} width={Math.abs(x2-x1)} y={top} height={height}
        fill="var(--accent)" fillOpacity={0.08} strokeWidth={0.8}/>}
      <line x1={x1} x2={x1} y1={top} y2={top+height} strokeWidth={1.2}/>
      {rows.filter(r => r.step === selection?.start || r.step === selection?.end).map(r => {
        const value = r[selection?.focus ?? ''];
        return value != null && <circle key={r.step} cx={x(r.step)} cy={y(value)} r={4} fill="var(--surface)" strokeWidth={2}/>;
      })}
    </g>}
    <rect x={left} y={top} width={width} height={height} fill="transparent"
      className={onPick ? 'touch-pan-y cursor-crosshair' : undefined}
      onPointerDown={e => {
        cancel();
        if (!e.isPrimary || e.button !== 0) return;
        if (!onPick) { tap.current = {x:e.clientX, y:e.clientY}; return; }
        const target = hit(location(e));
        e.currentTarget.setPointerCapture(e.pointerId);
        setDrag(e.shiftKey && pin ? { ...pin, end:target.end } : target);
      }}
      onPointerMove={e => {
        cancel();
        if (!e.isPrimary) return;
        if (drag) {
          const { end } = hit(location(e));
          if (end !== drag.end) setDrag({ ...drag, end });
          return;
        }
        if (tap.current && Math.hypot(tap.current.x - e.clientX, tap.current.y - e.clientY) >= 5) tap.current = undefined;
        if (pin || e.buttons || e.pointerType === 'touch') return;
        const point = location(e);
        const target = e.currentTarget;
        const scroll = target.closest('[data-chart-scroll]');
        const start = scroll?.scrollTop;
        // A brief pass over another card on the way to the composer is not a selection.
        timer.current = window.setTimeout(() => {
          if (target.isConnected && start === scroll?.scrollTop) onInspect(metric, hit(point));
        }, 450);
      }}
      onPointerUp={e => {
        if (!e.isPrimary) return;
        if (!onPick) {
          if (tap.current) {
            tap.current = undefined;
            const point = hit(location(e));
            if (point.focus || e.pointerType === 'touch') onInspect(metric,point);
          }
          return;
        }
        if (!drag) return;
        const { end } = hit(location(e));
        const point = { ...drag, start:Math.min(drag.start,end), end:Math.max(drag.start,end) };
        onPick(pin && pin.start === point.start && pin.end === point.end && pin.focus === point.focus ? undefined : point);
        setDrag(undefined);
      }}
      onPointerLeave={() => { cancel(); tap.current = undefined; }}
      onWheel={cancel}
      onPointerCancel={() => { cancel(); tap.current = undefined; setDrag(undefined); }}
    />
  </g>;
}
