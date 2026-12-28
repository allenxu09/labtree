import { Fragment, useEffect, useMemo, useState, type CSSProperties } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, ChartNoAxesCombined, RefreshCw, CircleCheck, Check, ChevronDown, ChevronRight, Copy, Sparkles } from 'lucide-react';
import { armLabel, regimeLabel, waveGoal } from '../lib/aliases';
import { SelectField } from './ui/controls';
import { Button } from './ui/button';
import { StatusPill } from './ui/primitives';
import { SIGNAL_META } from '../lib/status';
import { recordedVersionStatus, recordTime } from '../autonomy/lineage';
import { metricLabel, measuredTraces, experimentRows, differingParams, evaluations, methodMatcher, probeColumns, type Evaluation } from '../lib/experimentData';
import { cn } from '../lib/utils';
import type {
  AliasGlossary,
  CurveResponse,
  CurveSeries,
  GpuProbeResponse,
  GpuWorker,
  MetricSpec,
  ResearchNode,
} from '../types';
import './SwanOverview.css';

interface SwanOverviewProps {
  node: ResearchNode;
  imported: boolean;
  tableMetrics: MetricSpec[];
  curves: CurveResponse | null;
  loading: boolean;
  activeSeries: CurveSeries[];
  onFocusCurves: (ids: string[]) => void;
  onOpenCharts: () => void;
  onRefresh: () => Promise<void>;
  gpu: GpuProbeResponse | null;
  colorMap: Map<string, string>;
  aliases?: AliasGlossary;
  defaultDiffOnly?: boolean;
}

type RunState = 'running' | 'done' | 'queued' | 'curve' | 'pending' | 'failed';

interface UnifiedRow {
  key: string;
  wave?: string;
  arm: string;
  regime: string;
  displayArm: string;
  displayRegime: string;
  stage: string;
  model: string;
  benchmark: string;
  extra: string;
  goal: string;
  hparams: Record<string, string | number | boolean>;
  command: string;
  dotColor: string;
  runState: RunState;
  doneSeeds: number;
  totalSeeds: number;
  worker?: GpuWorker | null;
  evalHistory: Evaluation[];
  eta: string;
  values: Record<string, number | null>;
  sems: Record<string, number | null>;
  seedRuns: CurveResponse['runs'];
  series?: CurveSeries;
  curveOnly?: boolean;
  source: ReturnType<typeof experimentRows>[number]['source'] | 'wave';
  waveMetrics?: string[];
}

function fmtMetric(val: number | null | undefined, sem: number | null | undefined, unit: string): string {
  if (val == null) return '—';
  // Keep 2 decimals for unitless ratios like Probe AUC (0.96, never 1.0!), 3 if tiny (<0.1)
  const digits = unit === '' ? (Math.abs(val) < 0.1 && val !== 0 ? 3 : 2) : 1;
  return sem != null ? `${val.toFixed(digits)} ± ${sem.toFixed(digits)}${unit}` : `${val.toFixed(digits)}${unit}`;
}

function deriveStageAndGoal(
  explicitStage: string | null | undefined,
  explicitGoal: string | null | undefined,
  fallbackWaveGoal: string,
  wave?: string,
): { stage: string; goal: string } {
  const s = (explicitStage || '').trim();
  const g = (explicitGoal || '').trim();
  if (s || g) {
    return {
      stage: s || (wave ? `Wave ${wave}` : ''),
      goal: g || fallbackWaveGoal,
    };
  }
  const raw = fallbackWaveGoal.trim();
  if (!raw) return { stage: wave ? `Wave ${wave}` : '', goal: '' };
  const sep = raw.indexOf('·');
  if (sep > 0) {
    return {
      stage: `${raw.slice(0, sep).trim()}${wave ? ` · ${wave}` : ''}`,
      goal: raw.slice(sep + 1).trim(),
    };
  }
  return { stage: wave ? `Wave ${wave}` : '', goal: raw };
}

function matchWorker(
  method: { arm: string; regime: string },
  workers: GpuWorker[],
  methods: { arm: string; regime: string }[],
  aliases?: AliasGlossary,
): GpuWorker | null {
  for (const worker of workers) {
    const name = (worker.name || '').toLowerCase();
    // A worker name without a unique layer must not populate two different rows.
    const candidates = methods.filter(({ arm }) => {
      if (worker.arm) return worker.arm === arm;
      const label = armLabel(arm, aliases).toLowerCase();
      return arm && (name.includes(arm.toLowerCase()) || (label && name.includes(label)));
    });
    const longest = Math.max(...candidates.map((m) => m.arm.length));
    const arms = candidates.filter((m) => m.arm.length === longest);
    const matches = worker.regime
      ? arms.filter((m) => m.regime === worker.regime)
      : arms.length > 1
        ? arms.filter((m) => m.regime && name.includes(m.regime.toLowerCase()))
        : arms;
    if (matches.length === 1 && matches[0] === method) return worker;
  }
  return null;
}

function experimentParams(planned: UnifiedRow['hparams'], runs: UnifiedRow['seedRuns']) {
  const params = { ...planned, ...runs[0]?.config };
  // Individual seeds are listed separately. The first seed doesn't describe the whole group.
  if (runs.length > 1) delete params.seed;
  return params;
}

export function SwanOverview({
  node, imported,
  tableMetrics,
  curves, loading,
  activeSeries,
  onFocusCurves, onOpenCharts, onRefresh,
  gpu,
  colorMap,
  aliases,
  defaultDiffOnly = true,
}: SwanOverviewProps) {
  const [diffOnlyHparams, setDiffOnlyHparams] = useState(defaultDiffOnly);
  useEffect(() => setDiffOnlyHparams(defaultDiffOnly), [defaultDiffOnly]);
  const [selectedStep, setSelectedStep] = useState<number | null>(null);
  const [refreshing,setRefreshing]=useState(false);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  // Strict node_id isolation so live GPU probes only attach to their own version
  const gpuMatchesNode = Boolean(gpu?.data?.node_id && gpu.data.node_id === node.id);
  const liveWorkers = useMemo(
    () => (gpuMatchesNode ? gpu?.data?.workers || [] : []),
    [gpuMatchesNode, gpu?.data?.workers],
  );
  const sig = imported && !liveWorkers.length ? recordedVersionStatus(node) : SIGNAL_META[node.signal || 'waiting'];
  const showWaves = node.status === 'bet' && gpuMatchesNode && Boolean(gpu?.data?.waves?.length);

  const columns: MetricSpec[] = useMemo(() => {
    if (tableMetrics.length > 0) return tableMetrics;
    return Array.from(new Set(node.metrics.flatMap((r) => Object.keys(r.values || {})))).map((k, idx) => ({
      key: k,
      label: k,
      group: 'eval',
      scale: 1,
      unit: '',
      higher_is_better: true,
      in_table: true,
      primary: idx === 0,
    }));
  }, [tableMetrics, node.metrics]);

  const { primary: primaryCol, secondary: secondaryCol, auc: aucCol } = probeColumns(columns);

  const matches = useMemo(() => methodMatcher([
    ...node.metrics,
    ...(showWaves ? gpu?.data?.waves || [] : []),
    ...(curves?.series || []),
    ...(curves?.runs || []),
  ]), [node.metrics, showWaves, gpu?.data?.waves, curves]);

  // Match summary, curves and individual seeds against the same experiment identity.
  const experiments: UnifiedRow[] = useMemo(() => {
    const runs = curves?.runs || [];
    const seriesList = curves?.series || [];
    const waves = showWaves ? gpu?.data?.waves ?? [] : [];
    // A live plan can lag behind newly synced runs. Keep unmatched methods visible.
    const methods = experimentRows(node.metrics, seriesList, columns, matches, true, runs)
      .filter(({ row }) => !waves.some(w => matches(row, w)));
    const workerMethods = [...waves, ...methods.map(m => m.row)];
    const waveRows = waves.map<UnifiedRow>(w => {
      const key = JSON.stringify([w.regime, w.arm, w.wave]);
      const colorKey = w.regime ? `${w.regime}/${w.arm}` : w.arm;
      const worker = matchWorker(w, liveWorkers, workerMethods, aliases);
      const seedRuns = runs.filter((run) => matches(w, run));
      const candidates = node.metrics.filter((metric) => matches(w, metric));
      const matchedMetric = candidates.length === 1 ? candidates[0] : undefined;
      const doneSeeds = Math.max(w.done, matchedMetric?.seeds ?? 0, seedRuns.filter(r => r.completed).length);
      const totalSeeds = Math.max(w.total, matchedMetric?.seeds ?? 0, seedRuns.length);
      const runState: RunState = worker ? 'running'
        : (doneSeeds >= totalSeeds && totalSeeds > 0) || (matchedMetric && !totalSeeds) ? 'done'
        : seedRuns.some(r => r.status === 'failed') ? 'failed' : 'queued';
      const series = seriesList.find(s => matches(w, s));
      const eta = worker
        ? worker.eta ||
          (worker.eta_min != null ? `剩 ${Math.round(worker.eta_min)}m` : w.eta || gpu?.data?.eta || '')
        : '';
      // Merge completed summary.json metrics (e.g. Probe AUC!) with GPU wave summary values
      const values: Record<string, number | null> = { ...(matchedMetric?.values || {}) };
      const sems: Record<string, number | null> = { ...(matchedMetric?.sems || {}) };
      if (primaryCol && primaryCol !== aucCol && values[primaryCol.key] == null && w.clean_mean != null) {
        values[primaryCol.key] = w.clean_mean;
        if (w.clean_sem != null) sems[primaryCol.key] = w.clean_sem;
      }
      if (secondaryCol && values[secondaryCol.key] == null && w.hack_mean != null) {
        values[secondaryCol.key] = w.hack_mean;
        if (w.hack_sem != null) sems[secondaryCol.key] = w.hack_sem;
      }

      const fallbackGoal = waveGoal(w.wave, aliases);
      const { stage, goal } = deriveStageAndGoal(w.stage, w.goal, fallbackGoal, w.wave);
      return {
        key,
        wave: w.wave,
        arm: w.arm,
        regime: w.regime,
        displayArm: armLabel(w.arm, aliases),
        displayRegime: regimeLabel(w.regime, aliases),
        stage,
        model: w.model || node.model || '',
        benchmark: w.benchmark || node.benchmark || '',
        extra: w.extra || '',
        goal,
        hparams: experimentParams({ ...matchedMetric?.hparams, ...w.hparams }, seedRuns),
        command: seedRuns[0]?.command || w.command || '',
        dotColor: colorMap.get(colorKey) || colorMap.get(w.arm) || '#989fa3',
        runState,
        doneSeeds, totalSeeds, worker, series,
        source: 'wave',
        waveMetrics: Object.keys(values).filter(key => matchedMetric?.values[key] == null),
        evalHistory: evaluations(columns, series, w.eval_history, worker),
        eta,
        values,
        sems,
        seedRuns,
      };
    });

    const otherRows = methods.map<UnifiedRow>(({ row: r, curveOnly, series, source }) => {
      const key = r.regime ? `${r.regime}/${r.arm}` : r.arm;
      const worker = matchWorker(r, liveWorkers, workerMethods, aliases);
      const seedRuns = runs.filter((run) => matches(r, run));
      const doneSeeds = Math.max(r.seeds ?? 0, seedRuns.filter(run => run.completed).length);
      const totalSeeds = Math.max(doneSeeds, seedRuns.length);
      const failed = seedRuns.some(run => run.status === 'failed');
      const eta = worker
        ? worker.eta || (worker.eta_min != null ? `剩 ${Math.round(worker.eta_min)}m` : '')
        : '';
      const displayRegime = regimeLabel(r.regime, aliases);
      return {
        key: JSON.stringify([r.regime, r.arm]),
        arm: r.arm,
        regime: r.regime,
        displayArm: armLabel(r.arm, aliases),
        displayRegime,
        stage: r.stage || '',
        model: node.model || '',
        benchmark: node.benchmark || '',
        extra: r.extra || (r.regime && displayRegime !== node.benchmark ? displayRegime : ''),
        goal: r.goal || r.note || '',
        hparams: experimentParams(r.hparams || {}, seedRuns),
        command: seedRuns[0]?.command || r.command || '',
        dotColor: colorMap.get(key) || colorMap.get(r.arm) || '#989fa3',
        series,
        curveOnly, source,
        runState: worker ? 'running' : failed ? 'failed' : source === 'pending' ? 'pending'
          : curveOnly || doneSeeds < totalSeeds ? 'curve' : 'done',
        doneSeeds,
        totalSeeds,
        worker,
        evalHistory: evaluations(columns, series, [], worker),
        eta,
        values: r.values || {},
        sems: r.sems || {},
        seedRuns,
      };
    });
    return [...waveRows, ...otherRows];
  }, [showWaves, node, gpu?.data, liveWorkers, curves?.runs, curves?.series, aliases, colorMap, primaryCol, secondaryCol, aucCol, columns, matches]);

  const steps = useMemo(() => {
    const points = experiments.flatMap((r) => r.evalHistory.map((ev) => ev.step));
    return [...new Set(points)].sort((a, b) => a - b);
  }, [experiments]);
  const rawRows = useMemo<UnifiedRow[]>(() => {
    if (selectedStep == null) return experiments;
    return experiments.map((row) => ({
      ...row,
      values: row.evalHistory.find((ev) => ev.step === selectedStep)?.values ?? {},
      sems: {},
    }));
  }, [experiments, selectedStep]);
  const curveIds = (row: UnifiedRow) => activeSeries.filter((s) => matches(row, s)).map((s) => s.id);

  const differingHparamKeys = useMemo(() => differingParams(experiments), [experiments]);

  // Preserve the plan's group order when a metric is sorted.
  const groups = useMemo(() => {
    const byRegime = new Map<string, UnifiedRow[]>();
    for (const row of rawRows) {
      const regime = row.regime || '';
      if (!byRegime.has(regime)) byRegime.set(regime, []);
      byRegime.get(regime)!.push(row);
    }
    const dir = sortDir === 'asc' ? 1 : -1;
    const compare = (a: UnifiedRow, b: UnifiedRow) => {
      if (!sortKey) return 0;
      if (sortKey === '__name') {
        return a.displayArm.localeCompare(b.displayArm) * dir;
      }
      if (sortKey === '__status') {
        const rank: Record<RunState, number> = { running: 4, done: 3, curve: 2, pending: 1, queued: 0, failed: -1 };
        return (rank[a.runState] - rank[b.runState]) * dir;
      }
      const av = a.values[sortKey];
      const bv = b.values[sortKey];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      return (av - bv) * dir;
    };
    return Array.from(byRegime, ([regime, rows]) => {
      if (sortKey) rows.sort(compare);
      const bestByCol = new Map<string, number>();
      for (const col of columns) {
        const nums = rows
          .filter(row => !row.curveOnly)
          .map((r) => r.values[col.key])
          .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
        if (nums.length < 2 || nums.every((n) => n === nums[0])) continue;
        bestByCol.set(col.key, col.higher_is_better === false ? Math.min(...nums) : Math.max(...nums));
      }
      return { regime, rows, bestByCol };
    });
  }, [rawRows, columns, sortKey, sortDir]);

  const toggleGroup = (regime: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (!next.delete(regime)) next.add(regime);
      return next;
    });
  };

  const handleSort = (key: string, defaultDir: 'desc' | 'asc' = 'desc') => {
    if (sortKey !== key) {
      setSortKey(key);
      setSortDir(defaultDir);
    } else if (sortDir === defaultDir) {
      setSortDir(defaultDir === 'desc' ? 'asc' : 'desc');
    } else {
      setSortKey(null);
    }
  };

  const renderSortIcon = (key: string) => {
    if (sortKey !== key) return <ArrowUpDown className="h-3 w-3 text-ink-3 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" />;
    return sortDir === 'asc' ? (
      <ArrowUp className="h-3 w-3 text-[#1C74DD]" />
    ) : (
      <ArrowDown className="h-3 w-3 text-[#1C74DD]" />
    );
  };

  const agentText = (row: UnifiedRow) => {
    const lines: string[] = [
      `## 实验上下文：${node.id} / ${row.displayArm} (${row.arm})`,
      `- 节点：${node.title}`,
    ];
    if (row.regime) lines.push(`- 实验条件：${row.regime}`);
    if (row.wave) lines.push(`- Wave：${row.wave}`);
    if (selectedStep != null) lines.push(`- 评测点：Step ${selectedStep}（缺测值不回填）`);
    if (row.stage) lines.push(`- 阶段：${row.stage}`);
    if (row.model) lines.push(`- 模型：${row.model}`);
    if (row.benchmark) lines.push(`- Benchmark：${row.benchmark}`);
    if (row.extra) lines.push(`- 实验配置：${row.extra}`);
    if (row.goal) lines.push(`- 实验目的：${row.goal}`);
    if (row.runState === 'running' && row.worker) {
      lines.push(
        `- 状态：运行中 step ${row.worker.step ?? '?'}/${row.worker.total_steps}${row.eta ? ` | ETA ${row.eta}` : ''}`,
      );
    } else if (row.runState === 'curve') {
      lines.push('- 状态：已记录过程数据，尚无评测汇总');
    } else {
      lines.push(`- 状态：${row.runState === 'done' ? `已完成 (${row.doneSeeds} seeds)` : '排队中'}`);
    }
    const metricParts = columns
      .filter((c) => row.values[c.key] != null)
      .map((c) => `${c.label}: ${fmtMetric(row.values[c.key], row.sems[c.key], c.unit)}`);
    if (metricParts.length > 0) {
      lines.push(`- 指标：${metricParts.join(' | ')}`);
    }
    const hpEntries = Object.entries(row.hparams);
    if (hpEntries.length > 0) {
      lines.push(`- 超参：${hpEntries.map(([k, v]) => `${k}=${v}`).join(', ')}`);
    }
    if (row.command) {
      lines.push(`- 命令：\`${row.command}\``);
    }
    if (row.seedRuns.length > 0) {
      lines.push(`- Run 路径：${row.seedRuns.map((sr) => sr.id).join(', ')}`);
    }
    return lines.join('\n');
  };

  const onlyTraces = !steps.length && !node.metrics.length && !showWaves && !!curves?.series.length;
  const showRecord = !rawRows.length && !!node.metrics_source;
  const progressHeaders = ['最新步数', 'Seed 数', '最近更新'];
  const totalCols = 2 + (onlyTraces ? progressHeaders.length : columns.length);

  return (
    <div className="swan-overview">
      <section>
        <div className="topline">
          <div className="sheet-title">
            <h2>实验记录</h2>
            {rawRows.length>0 && <span>{rawRows.length} 项</span>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {rawRows.length>1 && <div className="hidden @max-[740px]/overview:block">
              <SelectField label="实验排序" value={sortKey ? sortDir+':'+sortKey : ''}
                options={[{value:'',label:'默认排序'}, ...[{key:'__name',label:'方法'}, {key:'__status',label:'状态'}, ...(onlyTraces?[]:columns)].flatMap(c=>[
                  {value:'asc:'+c.key,label:metricLabel(c.label)+' · 升序'},
                  {value:'desc:'+c.key,label:metricLabel(c.label)+' · 降序'},
                ])]} onChange={v=>{
                  setSortKey(v?v.slice(v.indexOf(':')+1):null);
                  setSortDir(v.startsWith('desc:')?'desc':'asc');
                }}/>
            </div>}
            {(steps.length > 0 || selectedStep != null) && <SelectField
              label="评测点" value={String(selectedStep ?? '')} onChange={value=>setSelectedStep(value ? Number(value) : null)}
              options={[{value:'',label:'最新评测点'},
                ...(selectedStep != null && !steps.includes(selectedStep) ? [{value:String(selectedStep),label:'Step '+selectedStep+' · 暂无数据'}] : []),
                ...steps.map(st=>({value:String(st),label:'Step '+st}))]}/>}
            {!!curves?.series.length &&
              <Button variant="outline" size="sm" onClick={onOpenCharts}><ChartNoAxesCombined size={14}/>查看曲线</Button>}
          </div>
        </div>
        <details className="group/summary mb-4 text-copy-13" open={!rawRows.length && !node.metrics_source}>
          <summary className="flex min-w-0 list-none items-center gap-3 text-ink-2 [&::-webkit-details-marker]:hidden">
            <StatusPill className="shrink-0" tone={sig.tone}>{['已通过','未通过'].includes(sig.label)?'版本':''}{sig.label}</StatusPill>
            <span className="min-w-0 truncate" title={node.title}>{[node.benchmark,node.model].filter(Boolean).join(' · ') || node.title}</span>
            <span className="ml-auto inline-flex shrink-0 items-center gap-1">版本详情<ChevronDown size={14} className="transition-transform group-open/summary:rotate-180"/></span>
          </summary>
          <div className="mt-3 grid gap-3 rounded-lg border border-line bg-surface p-4 leading-relaxed text-ink-2">
            <h3 className="font-medium text-ink">{node.title}</h3>
            {node.verdict && !showRecord && <p className="max-w-[82ch] whitespace-pre-wrap break-words">{node.verdict}</p>}
            {node.bet && node.bet!==node.verdict && <div><div className="mb-1 font-medium text-ink">实验假设</div><p className="max-w-[82ch]">{node.bet}</p></div>}
            {node.pass_criteria && <div><div className="mb-1 font-medium text-ink">通过条件</div><p className="max-w-[82ch]">{node.pass_criteria}</p></div>}
          </div>
        </details>
        {rawRows.length > 0 ? (
          <div className="table-border">
            <table
              aria-label="实验列表"
              className="runs"
              style={{ '--metric-count': Math.max(2, totalCols-2) } as CSSProperties}
            >
              <thead className="border-b border-[#E5E8EB] text-[13px] text-[#555555]">
                <tr>
                  <th className="py-3 pl-4 pr-4 font-medium whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => handleSort('__name', 'asc')}
                      className="group inline-flex items-center gap-1 hover:text-[#111827] cursor-pointer"
                    >
                      <span>方法</span>
                      {renderSortIcon('__name')}
                    </button>
                  </th>
                  <th className="w-44 py-3 pr-4 font-medium whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => handleSort('__status', 'desc')}
                      className="group inline-flex items-center gap-1 hover:text-[#111827] cursor-pointer"
                    >
                      <span>状态</span>
                      {renderSortIcon('__status')}
                    </button>
                  </th>
                  {onlyTraces ? progressHeaders.map(label=><th key={label} scope="col">{label}</th>) : columns.map((col) => (
                    <th key={col.key} className="py-3 pr-4 font-medium text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleSort(col.key, col.higher_is_better === false ? 'asc' : 'desc')}
                        className="group inline-flex items-center justify-end gap-1 hover:text-[#111827] cursor-pointer"
                      >
                        {renderSortIcon(col.key)}
                        <span title={col.label}>{metricLabel(col.label)}</span>
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              {groups.map(({ regime, rows, bestByCol }) => {
                const grouped = groups.length > 1;
                const collapsed = grouped && collapsedGroups.has(regime);
                const running = rows.filter((row) => row.runState === 'running').length;
                const body = collapsed ? null : rows.map((row) => {
                  const isExpanded = expandedKey === row.key;
                  const readings = onlyTraces && row.series ? measuredTraces(row.series, curves.available_metrics) : [];
                  const lastStep = onlyTraces
                    ? Math.max(-1, ...readings.map(t => t.last.step), ...row.seedRuns.map(r => r.last_step))
                    : -1;

                  return (
                    <Fragment key={row.key}>
                      <tr
                        onClick={() => setExpandedKey((cur) => (cur === row.key ? null : row.key))}
                        title={[row.wave, row.goal || row.arm].filter(Boolean).join(' · ')}
                        className={cn('run', isExpanded && 'picked')}
                      >
                        <td className={cn('py-3 pr-4', grouped ? 'pl-8' : 'pl-4')}>
                          <button
                            type="button"
                            aria-expanded={isExpanded}
                            className="method"
                          >
                            {isExpanded ? (
                              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#1C74DD]" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#C0C6CF]" />
                            )}
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: row.dotColor }}
                            />
                            <span className="font-medium text-[#111827]">{row.displayArm}</span>
                          </button>
                        </td>
                        <td className="py-3 pr-4 text-[14px] whitespace-nowrap">
                          {row.runState === 'running' && row.worker ? (
                            <div className="flex items-center gap-1.5" title={`运行中 · 已完成 ${row.doneSeeds}/${row.totalSeeds} 个 Seed`}>
                              <span className="h-1.5 w-1.5 rounded-full bg-green" />
                              <span className="sr-only">运行中</span>
                              <span className="font-medium text-ink">{row.worker.step ?? '?'}/{row.worker.total_steps} 步</span>
                              {row.eta && <span className="text-ink-2">· {row.eta}</span>}
                            </div>
                          ) : row.runState === 'failed' ? (
                            <span className="text-red">有运行失败</span>
                          ) : row.runState === 'pending' ? (
                            <span className="text-ink-2">待评测</span>
                          ) : row.runState === 'curve' ? (
                            <span className="text-ink-2" title="尚未收齐评测汇总">
                              {row.doneSeeds && row.doneSeeds < row.totalSeeds ? `${row.doneSeeds}/${row.totalSeeds}` : '已记录'}
                            </span>
                          ) : row.runState === 'done' ? (
                            <span className="flex items-center gap-1 text-ink-2" title={`已完成 ${row.doneSeeds}/${row.totalSeeds} 个 Seed`}>
                              <CircleCheck className="size-4 text-green" />
                              <span>{row.totalSeeds > 1 ? <><span className="done-word">已完成 · </span>{row.doneSeeds}/{row.totalSeeds}</> : '已完成'}</span>
                            </span>
                          ) : (
                            <span className="text-[#9CA3AF]">
                              {row.doneSeeds > 0 ? `${row.doneSeeds}/${row.totalSeeds}` : '排队中'}
                            </span>
                          )}
                        </td>
                        {onlyTraces ? <>
                          <td data-metric={progressHeaders[0]}>{lastStep>=0?lastStep:'—'}</td>
                          <td data-metric={progressHeaders[1]}>{row.totalSeeds||'—'}</td>
                          <td data-metric={progressHeaders[2]} className="text-ink-2">{row.seedRuns.map(r=>r.updated_at).sort().at(-1)||'—'}</td>
                        </> : columns.map((col, ci) => {
                          const val = row.values[col.key];
                          let liveVal: number | null = null;
                          if (selectedStep == null && val == null && row.worker) {
                            if (col === aucCol) liveVal = row.worker.eval_auc ?? null;
                            else if (col === primaryCol) liveVal = row.worker.eval_clean ?? null;
                            else if (col === secondaryCol) liveVal = row.worker.eval_hack ?? null;
                          }
                          const best = bestByCol.get(col.key);
                          const isBest = !row.curveOnly && best != null && val != null && Math.abs(val - best) < 1e-6;
                          return (
                            <td
                              key={col.key} data-metric={metricLabel(col.label)}
                              className={cn(
                                'py-3 pr-4 text-right whitespace-nowrap',
                                ci === 0 ? 'font-medium text-[#111827]' : 'text-[#374151]',
                              )}
                            >
                              {isBest ? (
                                <span title={grouped ? '组内最优' : '最优'} className="best">
                                  {fmtMetric(val, row.sems[col.key], col.unit)}
                                </span>
                              ) : val != null ? (
                                fmtMetric(val, row.sems[col.key], col.unit)
                              ) : liveVal != null ? (
                                <span className="inline-flex items-baseline gap-1 text-[#555555]">
                                  <span>{fmtMetric(liveVal, undefined, col.unit)}</span>
                                  {row.worker?.eval_step != null && (
                                    <span className="text-[12px] font-normal text-[#9CA3AF]">
                                      @{row.worker.eval_step}
                                    </span>
                                  )}
                                </span>
                              ) : (
                                '—'
                              )}
                            </td>
                          );
                        })}
                      </tr>

                      {isExpanded && (
                        <tr className="opened"><td colSpan={totalCols}>
                        <ExperimentDetails
                          row={row}
                          differingHparamKeys={differingHparamKeys}
                          diffOnlyHparams={diffOnlyHparams}
                          setDiffOnlyHparams={setDiffOnlyHparams}
                          columns={onlyTraces?[]:columns}
                          readings={readings}
                          selectedStep={selectedStep}
                          onStepChange={setSelectedStep}
                          curveIds={curveIds}
                          onFocusCurves={onFocusCurves}
                          agentText={() => agentText(row)}
                          runSeries={curves?.run_series}
                        />
                        </td></tr>
                      )}
                    </Fragment>
                  );
                });
                return (
                  <tbody key={regime} className="cohort">
                    {grouped && (
                      <tr>
                        <th scope="rowgroup" colSpan={totalCols} className="group-head">
                          <button
                            type="button"
                            aria-expanded={!collapsed}
                            onClick={() => toggleGroup(regime)}
                            title={regime}
                            className="flex w-full items-center gap-2 bg-inset px-4 py-2.5 text-left text-[14px] font-semibold text-ink hover:bg-hover cursor-pointer"
                          >
                            {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                            {regime ? rows[0].displayRegime : '未指定条件'}
                            <span className="text-[13px] font-normal text-ink-2">{rows.length} 项</span>
                            {running > 0 && (
                              <span className="running-info"><span />{running} 项训练中</span>
                            )}
                          </button>
                        </th>
                      </tr>
                    )}
                    {body}
                  </tbody>
                );
              })}
            </table>
          </div>
        ) : showRecord ? (
          <section className="overflow-hidden rounded-[10px] border border-line bg-surface">
            {node.verdict && <div className="grid gap-2 px-5 py-4">
              <header className="flex flex-wrap items-baseline gap-x-3">
                <h3 className="font-medium">最新版本记录</h3>
                {recordTime(node)&&<time className="text-xs text-ink-3" title={node.updated_at}>{recordTime(node)}</time>}
              </header>
              <p className="max-w-[80ch] whitespace-pre-wrap break-words text-copy-13 leading-relaxed text-ink-2">{node.verdict}</p>
            </div>}
            <div className={cn("flex flex-wrap items-center gap-2 px-5 py-3 text-copy-13 text-ink-2",node.verdict&&"border-t border-line bg-inset")}>
              <ChartNoAxesCombined size={15}/>
              <span role="status" className="me-auto">{loading||refreshing?'正在读取实验记录…':
                !curves ? '未能读取实验记录。' : curves.series.length?'此版本有曲线，尚无评测汇总。':'指标目录中暂无曲线数据。'}</span>
              <Button variant="outline" size="sm" disabled={loading||refreshing} onClick={async()=>{
                setRefreshing(true);
                try{await onRefresh()}finally{setRefreshing(false)}
              }}><RefreshCw size={13} className={cn(refreshing&&'animate-spin')}/>重新读取</Button>
            </div>
          </section>
        ) : (
          <div role="status" className="rounded-lg border border-dashed border-line px-6 py-10 text-center text-copy-13 text-ink-2">
            暂无实验记录
          </div>
        )}
      </section>
    </div>
  );
}

interface ExperimentDetailsProps {
  differingHparamKeys: Set<string>;
  diffOnlyHparams: boolean;
  setDiffOnlyHparams: (value: boolean) => void;
  row: UnifiedRow;
  columns: MetricSpec[];
  selectedStep: number | null;
  onStepChange: (step: number | null) => void;
  curveIds: (row: UnifiedRow) => string[];
  onFocusCurves: SwanOverviewProps['onFocusCurves'];
  agentText: () => string;
  runSeries?: CurveSeries[];
  readings:ReturnType<typeof measuredTraces>;
}

function ExperimentDetails({
  differingHparamKeys, diffOnlyHparams, setDiffOnlyHparams,
  row, columns, selectedStep, onStepChange, curveIds, onFocusCurves, agentText, runSeries, readings,
}: ExperimentDetailsProps) {
  const [showCommand, setShowCommand] = useState(false);
  const [copied, setCopied] = useState('');
  const ids = curveIds(row);
  const hparamEntries = Object.entries(row.hparams);
  const hasDiffs = differingHparamKeys.size > 0;
  // Sort differing hparams first (W&B convention), then shared ones
  const orderedHparams = hparamEntries.sort(([ka], [kb]) => {
    const da = differingHparamKeys.has(ka) ? 0 : 1;
    const db = differingHparamKeys.has(kb) ? 0 : 1;
    return da - db;
  });
  const visibleHparams =
    diffOnlyHparams && hasDiffs
      ? orderedHparams.filter(([k]) => differingHparamKeys.has(k))
      : orderedHparams;
  const hiddenCommonCount = orderedHparams.length - visibleHparams.length;
  const history = row.evalHistory;
  const seeds = row.seedRuns;
  const latestSteps = new Set(seeds.flatMap(run => {
    const series = runSeries?.find(s => s.id === run.id);
    return columns.filter(c => run.values[c.key] != null).map(c => series?.metrics[c.key]?.at(-1)?.step);
  }));
  const sharedStep = latestSteps.size === 1 ? [...latestSteps][0] : undefined;
  const seedStep = selectedStep ?? sharedStep;
  const commonTime = seeds[0]?.updated_at && seeds.every(s => s.updated_at === seeds[0].updated_at);
  const missing = selectedStep != null && !history.some(e => e.step === selectedStep);
  const info = [
    ['阶段', row.stage === `Wave ${row.wave}` ? '' : row.stage],
    ['模型', row.model],
    ['评测集', row.benchmark],
    ['配置', row.extra],
    ['目的', row.goal],
  ].filter(([,v]) => v);
  async function copy(id: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(id);
      window.setTimeout(() => setCopied(prev => prev === id ? '' : prev), 1600);
    } catch {
      setCopied('error');
    }
  }
  const metricHeaders = columns.map(c => <th scope="col" key={c.key}>{c.label}</th>);
  return (
        <div className="interior">
          <div className="specs">
            <section>
              <div className="subtitle">
                <h3>实验信息</h3>
                {row.wave && <span className="wave">{row.wave}</span>}
                {ids.length > 0 && <button onClick={() => onFocusCurves(ids)}>只看此曲线</button>}
              </div>
              <dl className="facts">
                <div>
                  <dt>实验 ID</dt>
                  <dd><button className="id" title="复制实验 ID" onClick={() => copy('id', row.arm)}>
                    <code>{row.arm}</code>{copied === 'id' ? <Check/> : <Copy/>}
                  </button></dd>
                </div>
                {info.map(([label, value]) => (
                  <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
                ))}
              </dl>
            </section>
            <section className="@container" aria-label="超参配置">
              <div className="flex min-h-[35px] flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-[#E5E8EB]">
                <div className="flex items-center gap-2.5">
                  <span className="text-[12px] font-medium text-[#6B7280]">超参配置</span>
                  {hasDiffs && hparamEntries.length > 0 && (
                    <button
                      type="button"
                      aria-label="仅看差异"
                      aria-pressed={diffOnlyHparams}
                      onClick={() => setDiffOnlyHparams(!diffOnlyHparams)}
                      className={cn(
                        'rounded px-1.5 py-0.5 text-[11.5px] transition-colors cursor-pointer',
                        diffOnlyHparams
                          ? 'bg-[#EAF3FF] font-medium text-[#1C74DD]'
                          : 'text-[#8C939D] hover:bg-[#EFEFF1] hover:text-[#374151]',
                      )}
                    >
                      {diffOnlyHparams ? '仅看差异 ✓' : '仅看差异'}
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2.5">
                  {row.command && (
                    <button
                      type="button"
                      aria-expanded={showCommand}
                      onClick={() => setShowCommand(!showCommand)}
                      className="inline-flex items-center gap-0.5 text-[12px] text-[#6B7280] hover:text-[#111827] cursor-pointer"
                    >
                      <span>{showCommand ? '收起命令' : '命令'}</span>
                      {showCommand ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => copy('agent', agentText())}
                    className="inline-flex items-center gap-1 rounded border border-[#E5E8EB] bg-white px-2 py-0.5 text-[12px] font-medium text-[#374151] hover:bg-[#F3F4F6] cursor-pointer"
                  >
                    {copied === 'agent' ? (
                      <>
                        <Check className="h-3 w-3 text-[#4e9553]" />
                        <span>已复制</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-3 w-3 text-[#1C74DD]" />
                        <span>复制给 Agent</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 @min-[420px]:grid-cols-2 gap-x-6">
                {visibleHparams.map(([k, v]) => {
                  const isDiff = differingHparamKeys.has(k);
                  const valStr = String(v);
                  const isWide = valStr.length > 22;
                  return (
                    <div
                      key={k}
                      className={cn(
                        'flex items-baseline justify-between gap-3 py-1.5 border-b border-[#F0F2F5] min-w-0 overflow-hidden',
                        isWide && 'col-span-full',
                      )}
                    >
                      <span
                        className="inline-flex shrink-0 max-w-[48%] items-center gap-1.5 text-[12px] text-[#8C939D] truncate"
                        title={k}
                      >
                        {isDiff && (
                          <span
                            className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#1C74DD]"
                            title="与其他实验存在差异"
                          />
                        )}
                        <span className="truncate">{k}</span>
                      </span>
                      <span
                        title={valStr}
                        className={cn(
                          'min-w-0 truncate text-right font-mono text-[12.5px]',
                          isDiff ? 'font-semibold text-[#111827]' : 'text-[#374151]',
                        )}
                      >
                        {valStr}
                      </span>
                    </div>
                  );
                })}
              </div>

              {hiddenCommonCount > 0 && (
                <button
                  type="button"
                  onClick={() => setDiffOnlyHparams(false)}
                  className="mt-1.5 text-[12px] text-[#8C939D] hover:text-[#1C74DD] cursor-pointer"
                >
                  + 展开其余 {hiddenCommonCount} 项公共超参
                </button>
              )}
              {!hparamEntries.length && <p className="muted">本次实验未记录超参。</p>}
            </section>
          </div>
          {showCommand && row.command && <div className="command">
            <code>{row.command}</code>
            <button onClick={() => copy('cmd',row.command)}>{copied === 'cmd' ? '已复制' : '复制命令'}</button>
          </div>}
          {readings.length>0&&<div className="results border-t border-line py-3">
            <table aria-label="过程指标最新值">
              <thead><tr><th>过程指标</th><th>记录步数</th><th>最新值</th></tr></thead>
              <tbody>{readings.map(({spec,last})=><tr key={spec.key}>
                <th scope="row">{metricLabel(spec.label)}</th><td>{last.step}</td>
                <td>{last.value.toLocaleString('en-US',{maximumSignificantDigits:6})}{spec.unit}</td>
              </tr>)}</tbody>
            </table>
          </div>}
          {columns.length>0 && (history.length > 0 || seeds.length > 0) && (
            <div className="readings">
              {history.length > 0 && (
                <section className="checkpoints">
                  <div className="subtitle">
                    <h3>中间评测</h3>
                    <span>{history.length} 次</span>
                    {missing && <span>Step {selectedStep} 缺测</span>}
                  </div>
                  <div className="results">
                    <table aria-label="中间评测">
                      <thead><tr><th scope="col">Step</th>{metricHeaders}</tr></thead>
                      <tbody>{history.map(ev => (
                        <tr key={ev.step} aria-current={selectedStep === ev.step ? 'step' : undefined}
                          onClick={() => onStepChange(ev.step === selectedStep ? null : ev.step)}>
                          <th scope="row">
                            <button type="button" aria-label={`Step ${ev.step}`} aria-pressed={ev.step === selectedStep}
                              title={ev.step === selectedStep ? '恢复最新评测' : `固定到 Step ${ev.step}`}>{ev.step}</button>
                          </th>
                          {columns.map(c => <td key={c.key} title={ev.values[c.key]?.toString()}>{fmtMetric(ev.values[c.key], null, c.unit)}</td>)}
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                </section>
              )}
              {seeds.length > 0 && (
                <section className="seed-values">
                  <div className="subtitle">
                    <h3>单 Seed</h3><span>{seedStep == null ? '最新评测' : `Step ${seedStep}`}</span>
                    {commonTime && <span className="updated">{seeds[0].updated_at} 更新</span>}
                  </div>
                  <div className="results">
                    <table aria-label="单 Seed">
                      <thead><tr><th scope="col">Seed</th>{metricHeaders}</tr></thead>
                      <tbody>{seeds.map(run => {
                        const series = runSeries?.find(s => s.id === run.id);
                        return <tr key={run.id}>
                          <th scope="row">
                            <button type="button" title={`复制路径 · ${run.updated_at}`} aria-label={`复制 Seed ${run.seed} 路径`}
                              onClick={() => copy(run.id,run.id)}>{run.seed || '—'}{copied === run.id ? <Check/> : <Copy/>}</button>
                          </th>
                          {columns.map(c => {
                            const points = series?.metrics[c.key];
                            const point = selectedStep === null ? points?.at(-1) : points?.find(p => p.step === selectedStep);
                            const value = selectedStep === null ? run.values[c.key] : point?.value;
                            return <td key={c.key}>{fmtMetric(value,null,c.unit)}{point && seedStep == null && <small> @{point.step}</small>}</td>
                          })}
                        </tr>;
                      })}</tbody>
                    </table>
                  </div>
                </section>
              )}
            </div>
          )}
          <span role="status" className={copied === 'error' ? 'muted' : 'sr-only'}>
            {copied === 'error' ? '复制失败，请允许浏览器访问剪贴板。' : copied ? '已复制' : ''}
          </span>
        </div>
  );
}
