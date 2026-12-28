import { useState, type PointerEvent } from 'react';
import { ChevronLeft, ChevronRight, Pin, X } from 'lucide-react';
import type { ChartPin, inspectChart } from '../lib/chartInspection';
import type { Observation } from '../lib/observation';
import { cn } from '../lib/utils';
import { Button } from './ui/button';
import { Input } from './ui/controls';
import { ObservationActions } from './ObservationActions';

type Row = Record<string, number>;
type Readout = ReturnType<typeof inspectChart>;
type SelectionProps = {
  rows: Row[];
  pin?: ChartPin;
  select: (pin?: ChartPin) => void;
};
type Axes = Record<number, { scale: (value: number) => number }>;

// Recharts supplies the actual axis scales to Customized, including on log plots.
export function ChartBrush({ rows, pin, select, ids, offset, xAxisMap, yAxisMap }: SelectionProps & {
  ids: string[];
  offset?: { left: number; top: number; width: number; height: number };
  xAxisMap?: Axes;
  yAxisMap?: Axes;
}) {
  const [drag, setDrag] = useState<ChartPin>();
  const x = xAxisMap?.[0].scale;
  const y = yAxisMap?.[0].scale;
  if (!offset || !x || !y || !rows.length) return null;

  const hit = (e: PointerEvent<SVGRectElement>) => {
    const pointer = new DOMPoint(e.clientX, e.clientY).matrixTransform(e.currentTarget.getScreenCTM()!.inverse());
    const row = rows.reduce((a,b) => Math.abs(x(a.step) - pointer.x) <= Math.abs(x(b.step) - pointer.x) ? a : b);
    let distance = Infinity;
    let focus;
    for (const id of ids) {
      for (const v of [row[id], row['raw__' + id]]) {
        if (v == null) continue;
        const d = Math.abs(y(v) - pointer.y);
        if (d < distance) { focus = id; distance = d; }
      }
    }
    return { step: row.step, focus };
  };

  const selection = drag ?? pin;
  const { left, top, width, height } = offset;
  const x1 = selection && Math.max(left, x(selection.start));
  const x2 = selection && Math.min(left + width, x(selection.end));
  return <g>
    {x1 != null && x2 != null && x1 <= left + width && x2 >= left && <g pointerEvents="none" stroke="var(--accent)">
      {x1 !== x2 && <rect x={Math.min(x1,x2)} width={Math.abs(x2-x1)} y={top} height={height}
        fill="var(--accent)" fillOpacity={0.09} strokeWidth={0.8}/>}
      <line x1={x1} x2={x1} y1={top} y2={top+height} strokeWidth={1.4}/>
      {rows.filter(r => r.step === selection?.start || r.step === selection?.end).map(r => {
        const value = r[selection?.focus ?? ''];
        return value != null && <circle key={r.step} cx={x(r.step)} cy={y(value)} r={4} fill="var(--surface)" strokeWidth={2}/>;
      })}
    </g>}
    <rect x={left} y={top} width={width} height={height} fill="transparent"
      className="touch-pan-y cursor-crosshair select-none"
      onPointerDown={e => {
        if (!e.isPrimary || e.button !== 0) return;
        const { step, focus } = hit(e);
        e.currentTarget.setPointerCapture(e.pointerId);
        setDrag({ start: e.shiftKey && pin ? pin.start : step, end: step, focus });
      }}
      onPointerMove={e => {
        if (!drag || !e.isPrimary) return;
        const { step } = hit(e);
        if (step !== drag.end) setDrag({ ...drag, end: step });
      }}
      onPointerUp={e => {
        if (!drag || !e.isPrimary) return;
        const { step } = hit(e);
        select({ ...drag, start: Math.min(drag.start, step), end: Math.max(drag.start, step) });
        setDrag(undefined);
      }}
      onPointerCancel={() => setDrag(undefined)}
    />
  </g>;
}

export function StepControls({ rows, pin, select, readout, focused, onReference }: SelectionProps & {
  readout: Readout;
  focused?: Observation;
  onReference?: (item: Observation) => void;
}) {
  const previous = pin && rows.filter(r => r.step < pin.start).at(-1)?.step;
  const next = pin && rows.find(r => r.step > pin.end)?.step;
  function move(step: number) {
    select({ start: step, end: step, focus: pin?.focus });
  }
  return <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-ink-2">
    <form key={readout?.observation.observedAt ?? 'current'} className="flex items-center gap-1.5"
      onSubmit={e => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const a = Number(data.get('start'));
        const b = Number(data.get('end') || a);
        select({ start: Math.min(a,b), end: Math.max(a,b), focus: pin?.focus });
      }}>
      <span className="font-medium">Step</span>
      <Input type="number" name="start" inputMode="numeric" aria-label="起始步" required
        defaultValue={pin?.start} min={rows[0].step} max={rows.at(-1)?.step} placeholder="起点"
        className="h-7 w-[4.75rem] px-2 tabular-nums"/>
      <span>至</span>
      <Input type="number" name="end" inputMode="numeric" aria-label="结束步（可选）"
        defaultValue={pin?.start !== pin?.end ? pin?.end : ''} min={rows[0].step} max={rows.at(-1)?.step}
        placeholder="可选" className="h-7 w-[4.75rem] px-2 tabular-nums"/>
      <Button type="submit" size="sm" variant="outline"><Pin size={13}/>固定</Button>
    </form>
    {pin && readout ? <>
      <div className="flex items-center">
        <Button type="button" size="icon" variant="ghost" aria-label="上一记录" disabled={previous == null}
          onClick={() => move(previous!)}><ChevronLeft size={14}/></Button>
        <Button type="button" size="icon" variant="ghost" aria-label="下一记录" disabled={next == null}
          onClick={() => move(next!)}><ChevronRight size={14}/></Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => select()}><X size={13}/>取消固定</Button>
      </div>
      <span className="sr-only" role="status">{readout.observation.summary}</span>
      <div className="ml-auto">
        <ObservationActions key={readout.observation.observedAt} item={readout.observation} focused={focused} onReference={onReference}/>
      </div>
    </> : <span className="text-ink-3">点击固定一步，横向拖动选择区间</span>}
  </div>;
}

export function PinnedReadings({ pin, readout, colorMap, select }: Omit<SelectionProps, 'rows' | 'pin'> & {
  pin: ChartPin;
  readout: NonNullable<Readout>;
  colorMap: Map<string,string>;
}) {
  const range = pin.start !== pin.end;
  const smooth = !!readout.observation.smoothing;
  const labels = ['实验 · 点击选中', range ? '原始均值' : '原始值',
    ...(smooth ? [range ? '平滑均值' : '平滑值'] : []), range ? '选中 − 对照 · 共同步' : '选中 − 对照',
    ...(range ? ['首尾变化', '最低值', '最高值'] : ['前一记录 · 至此步', '后一记录 · 较此步'])];
  return <div className="my-3 max-h-[34dvh] overflow-auto">
    <table aria-label="固定读数" className="w-full whitespace-nowrap text-right text-xs tabular-nums text-ink-2 max-sm:block [&_tbody]:max-sm:block">
      <thead className="sticky top-0 z-10 bg-surface text-ink-3 max-sm:sr-only"><tr>
        {labels.map(label => <th key={label} scope="col" className="border-b border-line px-2 py-1.5 font-medium first:text-left">{label}</th>)}
      </tr></thead>
      <tbody>{readout.rows.map(r =>
        <tr key={r.series.id} className={cn(r.focused ? 'bg-accent-tint' : 'hover:bg-hover', '[&>td]:px-2',
          'max-sm:grid max-sm:grid-cols-2 max-sm:pb-1.5 max-sm:text-left max-sm:whitespace-normal max-sm:[&>td]:py-0.5')}>
          <th scope="row" className="px-2 py-1 text-left font-normal max-sm:col-span-2">
            <button type="button" aria-pressed={r.focused} onClick={() => select({ ...pin, focus: r.series.id })}
              title={r.label + ' · ' + r.series.id} className="flex max-w-[340px] items-start gap-2 text-left max-sm:max-w-full">
              <span className="mt-1.5 size-2 shrink-0 rounded-full" style={{ backgroundColor: colorMap.get(r.series.id) }}/>
              <span className="min-w-0">
                <span className="block font-medium text-ink sm:truncate">{r.label}</span>
                <span className="block whitespace-normal text-ink-2">{r.seed}</span>
              </span>
            </button>
          </th>
          <td className="font-medium text-ink">
            <span className="mr-1 text-ink-2 sm:hidden">{labels[1]}</span>{r.value}
            {r.anomaly && <span className="ml-1 text-orange sm:ml-0 sm:block">{r.anomaly}</span>}
            {r.baseline && <span className="block text-ink-3">Step 0 基线 {r.baseline}</span>}
            {range && <span className="block text-ink-3">{r.slice.length} 个点</span>}
          </td>
          {smooth && <td><span className="sm:hidden">{labels[2]} </span>{r.displayed}</td>}
          <td>{r.focused ? <span className="font-medium text-accent-ink">选中</span> :
            <><span className="sm:hidden">选中 − 对照 </span>{r.delta}</>}</td>
          {range && <td><span className="sm:hidden">首尾变化 </span>{r.trend}</td>}
          <td className="max-sm:col-span-2"><span className="sm:hidden">{range ? '最低' : '上一记录'} </span>{range ? r.min : r.before}</td>
          <td className="max-sm:col-span-2"><span className="sm:hidden">{range ? '最高' : '下一记录'} </span>{range ? r.max : r.after}</td>
        </tr>
      )}</tbody>
    </table>
  </div>;
}
