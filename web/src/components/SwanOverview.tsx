import { Fragment, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Sparkles,
} from 'lucide-react';
import { armLabel, regimeLabel, waveGoal } from '../lib/aliases';
import { cn } from '../lib/utils';
import type {
  AliasGlossary,
  CurveResponse,
  GpuEvalSnapshot,
  GpuProbeResponse,
  GpuWorker,
  MetricSpec,
  ResearchNode,
  SignalKind,
} from '../types';

interface SwanOverviewProps {
  node: ResearchNode;
  tableMetrics: MetricSpec[];
  curves: CurveResponse | null;
  gpu: GpuProbeResponse | null;
  colorMap: Map<string, string>;
  aliases?: AliasGlossary;
  oursPatterns?: string[];
  defaultDiffOnly?: boolean;
}

const SIGNAL_META: Record<SignalKind, { label: string; dot: string; bg: string; text: string }> = {
  good: { label: '好结果', dot: 'bg-[#4e9553]', bg: 'bg-[#f1f8f2] border-[#d5e4d9]', text: 'text-[#2b6130]' },
  bad: { label: '坏结果', dot: 'bg-[#c24d46]', bg: 'bg-[#fdf4f4] border-[#eddcdc]', text: 'text-[#8a2b26]' },
  waiting: { label: '还得等', dot: 'bg-[#dfb142]', bg: 'bg-[#fffbf0] border-[#f2e2b8]', text: 'text-[#7c580b]' },
  mixed: { label: '喜忧参半', dot: 'bg-[#d0703c]', bg: 'bg-[#fff7f2] border-[#f2d6c4]', text: 'text-[#87401a]' },
};

type RunState = 'running' | 'done' | 'queued';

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
  hparamsSource: 'config' | 'plan' | null;
  command: string;
  isOurs: boolean;
  dotColor: string;
  runState: RunState;
  doneSeeds: number;
  totalSeeds: number;
  worker?: GpuWorker | null;
  evalHistory: GpuEvalSnapshot[];
  eta: string;
  values: Record<string, number | null>;
  sems: Record<string, number | null>;
  deltaPrimary: number | null;
  seedRuns: CurveResponse['runs'];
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

function matchWorkerToArm(
  arm: string,
  workers: GpuWorker[],
  allArms: string[],
  aliases?: AliasGlossary,
): GpuWorker | null {
  if (!workers.length || !arm) return null;
  const armLow = arm.toLowerCase();
  const labelLow = armLabel(arm, aliases).toLowerCase();

  for (const w of workers) {
    const wLow = (w.name || '').toLowerCase();
    // Pick the longest matching arm among all rows so `foo_v5_noguard` doesn't attach to `foo_v5`
    const matchingArms = allArms.filter((a) => {
      const aLow = a.toLowerCase();
      const aLabel = armLabel(a, aliases).toLowerCase();
      return wLow === aLow || wLow.includes(aLow) || (aLabel && wLow.includes(aLabel));
    });
    if (matchingArms.length > 0) {
      matchingArms.sort((a, b) => b.length - a.length);
      if (matchingArms[0].toLowerCase() === armLow) {
        return w;
      }
    } else if (wLow === armLow || wLow.includes(armLow) || (labelLow && wLow.includes(labelLow))) {
      return w;
    }
  }
  return null;
}

export function SwanOverview({
  node,
  tableMetrics,
  curves,
  gpu,
  colorMap,
  aliases,
  oursPatterns,
  defaultDiffOnly = true,
}: SwanOverviewProps) {
  const [summaryExpanded, setSummaryExpanded] = useState(false);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [cmdOpenKeys, setCmdOpenKeys] = useState<Record<string, boolean>>({});
  const [diffOnlyHparams, setDiffOnlyHparams] = useState(defaultDiffOnly);
  const [sortKey, setSortKey] = useState<string | null>(null);

  useEffect(() => {
    setDiffOnlyHparams(defaultDiffOnly);
  }, [defaultDiffOnly]);
  const [sortDir, setSortDir] = useState<'desc' | 'asc'>('desc');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const sig = SIGNAL_META[node.signal || 'waiting'];
  const hasMetrics = node.metrics.length > 0;
  // Strict node_id isolation so live GPU probes only attach to their own version
  const gpuMatchesNode = Boolean(gpu?.data?.node_id && gpu.data.node_id === node.id);
  const liveWorkers = useMemo(
    () => (gpuMatchesNode ? gpu?.data?.workers || [] : []),
    [gpuMatchesNode, gpu?.data?.workers],
  );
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

  const primaryCol = columns.find((c) => c.primary) || columns[0];
  const secondaryCol = columns.find((c) => c.key !== primaryCol?.key) || columns[1];

  const copyQuick = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(key);
      window.setTimeout(() => setCopiedId((cur) => (cur === key ? null : cur)), 1800);
    } catch {
      // ignore
    }
  };

  // Build unified experiment rows (merges live workers + waves + metrics + seed runs + eval history)
  const rawRows: UnifiedRow[] = useMemo(() => {
    const runs = curves?.runs || [];
    const seriesList = curves?.series || [];
    const findSeedRuns = (arm: string, regime: string) =>
      runs.filter((sr) => sr.arm === arm && (!regime || !sr.regime || sr.regime === regime));

    const buildEvalHistory = (
      arm: string,
      regime: string,
      waveHist?: GpuEvalSnapshot[],
      worker?: GpuWorker | null,
    ): GpuEvalSnapshot[] => {
      const byStep = new Map<number, GpuEvalSnapshot>();
      // 1) Extract full eval checkpoints from synced curves (metrics.jsonl) — survives completion & restarts!
      const matchingSeries = seriesList.find(
        (s) => s.arm === arm && (!regime || !s.regime || s.regime === regime),
      );
      if (matchingSeries) {
        const pPts = primaryCol ? matchingSeries.metrics[primaryCol.key] || [] : [];
        const sPts = secondaryCol ? matchingSeries.metrics[secondaryCol.key] || [] : [];
        const tCol = columns[2];
        const tPts = tCol ? matchingSeries.metrics[tCol.key] || [] : [];
        for (const pt of pPts) {
          const cur = byStep.get(pt.step) || { step: pt.step };
          cur.clean = pt.value;
          byStep.set(pt.step, cur);
        }
        for (const pt of sPts) {
          const cur = byStep.get(pt.step) || { step: pt.step };
          cur.hack = pt.value;
          byStep.set(pt.step, cur);
        }
        for (const pt of tPts) {
          const cur = byStep.get(pt.step) || { step: pt.step };
          cur.auc = pt.value;
          byStep.set(pt.step, cur);
        }
      }
      // 2) Merge wave-level eval_history
      for (const ev of waveHist || []) {
        if (typeof ev.step === 'number') {
          byStep.set(ev.step, { ...byStep.get(ev.step), ...ev });
        }
      }
      // 3) Merge live worker eval_history / latest scalar eval
      for (const ev of worker?.eval_history || []) {
        if (typeof ev.step === 'number') {
          byStep.set(ev.step, { ...byStep.get(ev.step), ...ev });
        }
      }
      if (
        worker &&
        worker.eval_step != null &&
        (worker.eval_clean != null || worker.eval_hack != null || worker.eval_auc != null)
      ) {
        const cur = byStep.get(worker.eval_step) || { step: worker.eval_step };
        if (worker.eval_clean != null) cur.clean = worker.eval_clean;
        if (worker.eval_hack != null) cur.hack = worker.eval_hack;
        if (worker.eval_auc != null) cur.auc = worker.eval_auc;
        byStep.set(worker.eval_step, cur);
      }
      return Array.from(byStep.values()).sort((a, b) => a.step - b.step);
    };

    if (showWaves && gpu?.data?.waves) {
      const waves = gpu.data.waves;
      const allArms = waves.map((w) => w.arm);
      const metricsByArm = new Map(node.metrics.map((m) => [m.arm, m]));
      return waves.map((w) => {
        const key = `${w.wave}-${w.arm}`;
        const colorKey = w.regime ? `${w.regime}/${w.arm}` : w.arm;
        const worker = matchWorkerToArm(w.arm, liveWorkers, allArms, aliases);
        const seedRuns = findSeedRuns(w.arm, w.regime);
        const autoConfig = seedRuns[0]?.config || {};
        const hasAutoConfig = Object.keys(autoConfig).length > 0;
        const plannedHparams = w.hparams || {};
        const mergedHparams = hasAutoConfig ? { ...plannedHparams, ...autoConfig } : plannedHparams;
        const hparamsSource: UnifiedRow['hparamsSource'] = hasAutoConfig
          ? 'config'
          : Object.keys(plannedHparams).length > 0
            ? 'plan'
            : null;

        const matchedMetric = metricsByArm.get(w.arm);
        const runState: RunState = worker
          ? 'running'
          : w.done >= w.total && w.total > 0
            ? 'done'
            : matchedMetric
              ? 'done'
              : 'queued';
        const eta = worker
          ? worker.eta ||
            (worker.eta_min != null ? `剩 ${Math.round(worker.eta_min)}m` : w.eta || gpu.data?.eta || '')
          : '';
        // Merge completed summary.json metrics (e.g. Probe AUC!) with GPU wave summary values
        const values: Record<string, number | null> = { ...(matchedMetric?.values || {}) };
        const sems: Record<string, number | null> = { ...(matchedMetric?.sems || {}) };
        if (primaryCol && values[primaryCol.key] == null && w.clean_mean != null) {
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
          hparams: mergedHparams,
          hparamsSource,
          command: seedRuns[0]?.command || w.command || '',
          isOurs: Boolean(
            matchedMetric?.is_ours ||
              (oursPatterns || []).some((p) => p && (w.arm || '').toLowerCase().includes(p.toLowerCase())),
          ),
          dotColor: colorMap.get(colorKey) || colorMap.get(w.arm) || '#989fa3',
          runState,
          doneSeeds: Math.max(w.done, matchedMetric?.seeds ?? 0),
          totalSeeds: Math.max(w.total, matchedMetric?.seeds ?? 0),
          worker,
          evalHistory: buildEvalHistory(w.arm, w.regime, w.eval_history, worker),
          eta,
          values,
          sems,
          deltaPrimary: matchedMetric?.delta_primary ?? null,
          seedRuns,
        };
      });
    }

    if (hasMetrics) {
      const allArms = node.metrics.map((m) => m.arm);
      return node.metrics.map((r, i) => {
        const key = r.regime ? `${r.regime}/${r.arm}` : r.arm;
        const worker = matchWorkerToArm(r.arm, liveWorkers, allArms, aliases);
        const seedRuns = findSeedRuns(r.arm, r.regime);
        const autoConfig = seedRuns[0]?.config || {};
        const hasAutoConfig = Object.keys(autoConfig).length > 0;
        const plannedHparams = r.hparams || {};
        const mergedHparams = hasAutoConfig ? { ...plannedHparams, ...autoConfig } : plannedHparams;
        const hparamsSource: UnifiedRow['hparamsSource'] = hasAutoConfig
          ? 'config'
          : Object.keys(plannedHparams).length > 0
            ? 'plan'
            : null;
        const eta = worker
          ? worker.eta || (worker.eta_min != null ? `剩 ${Math.round(worker.eta_min)}m` : '')
          : '';
        const displayRegime = regimeLabel(r.regime, aliases);
        return {
          key: `${key}-${i}`,
          arm: r.arm,
          regime: r.regime,
          displayArm: armLabel(r.arm, aliases),
          displayRegime,
          stage: r.stage || '',
          model: node.model || '',
          benchmark: node.benchmark || '',
          extra: r.extra || (displayRegime && displayRegime !== node.benchmark ? displayRegime : ''),
          goal: r.goal || r.note || '',
          hparams: mergedHparams,
          hparamsSource,
          command: seedRuns[0]?.command || r.command || '',
          isOurs: Boolean(r.is_ours),
          dotColor: colorMap.get(key) || colorMap.get(r.arm) || '#989fa3',
          runState: worker ? 'running' : 'done',
          doneSeeds: r.seeds ?? 1,
          totalSeeds: r.seeds ?? 1,
          worker,
          evalHistory: buildEvalHistory(r.arm, r.regime, undefined, worker),
          eta,
          values: r.values || {},
          sems: r.sems || {},
          deltaPrimary: r.delta_primary ?? null,
          seedRuns,
        };
      });
    }

    return [];
  }, [hasMetrics, showWaves, node, gpu?.data, liveWorkers, curves?.runs, curves?.series, aliases, colorMap, primaryCol, secondaryCol, columns, oursPatterns]);

  // Zero-noise column visibility rules
  const showWaveCol = rawRows.some((r) => Boolean(r.wave));
  const distinctRegimes = useMemo(
    () => new Set(rawRows.map((r) => r.displayRegime).filter(Boolean)),
    [rawRows],
  );
  // Auto-hide setting column when every row shares the exact same setting
  const showRegimeCol = distinctRegimes.size > 1;
  const showEtaCol = rawRows.some((r) => Boolean(r.eta));
  const showDeltaCol = Boolean(primaryCol) && rawRows.some((r) => r.deltaPrimary != null);

  // Best value per metric column (highlighted only when >= 2 rows have numbers)
  const bestByCol = useMemo(() => {
    const map = new Map<string, number>();
    for (const col of columns) {
      const nums = rawRows
        .map((r) => r.values[col.key])
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      if (nums.length < 2) continue;
      map.set(col.key, col.higher_is_better === false ? Math.min(...nums) : Math.max(...nums));
    }
    return map;
  }, [columns, rawRows]);

  // W&B-style Diff detection: identify which hparam keys actually vary across rows
  const differingHparamKeys = useMemo(() => {
    const rowsWithHp = rawRows.filter((r) => Object.keys(r.hparams).length > 0);
    const diffSet = new Set<string>();
    if (rowsWithHp.length < 2) return diffSet;
    const allKeys = new Set<string>();
    rowsWithHp.forEach((r) => Object.keys(r.hparams).forEach((k) => allKeys.add(k)));
    for (const k of allKeys) {
      const vals = new Set(rowsWithHp.map((r) => (k in r.hparams ? String(r.hparams[k]) : '__missing__')));
      if (vals.size > 1) diffSet.add(k);
    }
    return diffSet;
  }, [rawRows]);

  // Sorting
  const sortedRows = useMemo(() => {
    if (!sortKey) return rawRows;
    const copy = [...rawRows];
    const dir = sortDir === 'asc' ? 1 : -1;
    copy.sort((a, b) => {
      if (sortKey === '__name') {
        return a.displayArm.localeCompare(b.displayArm) * dir;
      }
      if (sortKey === '__status') {
        const rank: Record<RunState, number> = { running: 2, done: 1, queued: 0 };
        return (rank[a.runState] - rank[b.runState]) * dir;
      }
      const av = a.values[sortKey];
      const bv = b.values[sortKey];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      return (av - bv) * dir;
    });
    return copy;
  }, [rawRows, sortKey, sortDir]);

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
    if (sortKey !== key) return <ArrowUpDown className="h-3 w-3 text-[#C0C6CF]" />;
    return sortDir === 'asc' ? (
      <ArrowUp className="h-3 w-3 text-[#1C74DD]" />
    ) : (
      <ArrowDown className="h-3 w-3 text-[#1C74DD]" />
    );
  };

  const copyRowForAgent = async (row: UnifiedRow) => {
    const lines: string[] = [
      `## 实验上下文：${node.id} / ${row.displayArm} (${row.arm})`,
      `- 节点：${node.title}`,
    ];
    if (row.stage) lines.push(`- 阶段：${row.stage}`);
    if (row.model) lines.push(`- 模型：${row.model}`);
    if (row.benchmark) lines.push(`- Benchmark：${row.benchmark}`);
    if (row.extra) lines.push(`- 实验配置：${row.extra}`);
    if (row.goal) lines.push(`- 实验目的：${row.goal}`);
    if (row.runState === 'running' && row.worker) {
      lines.push(
        `- 状态：运行中 step ${row.worker.step ?? '?'}/${row.worker.total_steps}${row.eta ? ` | ETA ${row.eta}` : ''}`,
      );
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
    await copyQuick(`agent-${row.key}`, lines.join('\n'));
  };

  const headlineText = node.verdict || node.bet || '等待实验启动…';
  const hasExpandableSummary = Boolean(
    node.pass_criteria || (node.verdict && node.bet && node.verdict !== node.bet) || headlineText.length > 52,
  );

  // Total column count for expanded row colSpan
  const totalCols =
    1 + // expand chevron + method
    (showWaveCol ? 1 : 0) +
    (showRegimeCol ? 1 : 0) +
    1 + // status
    (showEtaCol ? 1 : 0) +
    columns.length +
    (showDeltaCol ? 1 : 0);

  return (
    <div className="w-full bg-white px-8 py-6 space-y-5">
      {/* Compact Header: Title + Benchmark + Model */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-[21px] font-semibold tracking-tight text-[#111827]">{node.title}</h1>
          {node.benchmark && (
            <span className="rounded-md border border-[#D6E8FF] bg-[#F0F7FF] px-2.5 py-0.5 text-[13px] font-medium text-[#1C74DD]">
              {node.benchmark}
            </span>
          )}
          {node.model && (
            <span className="rounded-md border border-[#E5E8EB] bg-[#F8F9FA] px-2.5 py-0.5 text-[13px] font-medium text-[#374151]">
              {node.model}
            </span>
          )}
        </div>

        {/* Single-line Signal Strip (expandable for full bet & pass criteria, collapsed by default) */}
        <div className={cn('rounded-lg border px-3.5 py-2.5 text-[14px]', sig.bg)}>
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <span className={cn('inline-flex items-center gap-1.5 font-semibold shrink-0', sig.text)}>
                <span className={cn('h-2 w-2 rounded-full', sig.dot)} />
                {sig.label}
              </span>
              <span className={cn('text-[#111827]', !summaryExpanded && 'truncate')}>
                {headlineText}
              </span>
            </div>
            {hasExpandableSummary && (
              <button
                type="button"
                onClick={() => setSummaryExpanded((v) => !v)}
                className="inline-flex shrink-0 items-center gap-1 rounded px-2 py-0.5 text-[12.5px] font-medium text-[#555555] hover:bg-black/5 cursor-pointer"
              >
                <span>{summaryExpanded ? '收起' : '假设与过关线'}</span>
                {summaryExpanded ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
              </button>
            )}
          </div>

          {summaryExpanded && (
            <div className="mt-2.5 max-w-[82ch] space-y-1.5 border-t border-black/10 pt-2.5 text-[13.5px] leading-relaxed text-[#374151]">
              {node.bet && node.bet !== headlineText && (
                <div>
                  <span className="font-medium text-[#111827]">核心假设：</span>
                  {node.bet}
                </div>
              )}
              {node.pass_criteria && (
                <div>
                  <span className="font-medium text-[#111827]">过关线：</span>
                  {node.pass_criteria}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Unified Experiment Table (Single Source of Truth) */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-[15.5px] font-semibold text-[#111827]">实验列表</h2>
            {sortedRows.length > 0 && (
              <span className="rounded-full bg-[#F3F4F6] px-2 py-0.5 text-[12.5px] font-medium text-[#6B7280] tabular-nums">
                {sortedRows.length}
              </span>
            )}
          </div>
        </div>

        {sortedRows.length > 0 ? (
          <div className="overflow-x-auto border-t border-[#E5E8EB]">
            <table className="w-full text-left text-[14px] tabular-nums">
              <thead className="border-b border-[#E5E8EB] text-[13px] text-[#555555]">
                <tr>
                  {showWaveCol && (
                    <th className="w-14 py-2.5 pl-2 pr-3 font-medium whitespace-nowrap">Wave</th>
                  )}
                  <th className="py-2.5 pl-2 pr-4 font-medium whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => handleSort('__name', 'asc')}
                      className="inline-flex items-center gap-1 hover:text-[#111827] cursor-pointer"
                    >
                      <span>方法</span>
                      {renderSortIcon('__name')}
                    </button>
                  </th>
                  {showRegimeCol && (
                    <th className="py-2.5 pr-4 font-medium whitespace-nowrap">设定</th>
                  )}
                  <th className="py-2.5 pr-4 font-medium whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => handleSort('__status', 'desc')}
                      className="inline-flex items-center gap-1 hover:text-[#111827] cursor-pointer"
                    >
                      <span>状态</span>
                      {renderSortIcon('__status')}
                    </button>
                  </th>
                  {showEtaCol && (
                    <th className="py-2.5 pr-4 font-medium whitespace-nowrap">预计完成</th>
                  )}
                  {columns.map((col) => (
                    <th key={col.key} className="py-2.5 pr-4 font-medium text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleSort(col.key, col.higher_is_better === false ? 'asc' : 'desc')}
                        className="inline-flex items-center justify-end gap-1 hover:text-[#111827] cursor-pointer"
                      >
                        <span>{col.label}</span>
                        {renderSortIcon(col.key)}
                      </button>
                    </th>
                  ))}
                  {showDeltaCol && (
                    <th className="py-2.5 pr-3 font-medium text-right whitespace-nowrap">较上代</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F2F2F2]">
                {sortedRows.map((row) => {
                  const isExpanded = expandedKey === row.key;
                  const workerPct =
                    row.worker && row.worker.step != null && row.worker.total_steps > 0
                      ? Math.min(100, Math.round((row.worker.step / row.worker.total_steps) * 100))
                      : 0;
                  const deltaGood =
                    row.deltaPrimary != null
                      ? primaryCol?.higher_is_better !== false
                        ? row.deltaPrimary > 0
                        : row.deltaPrimary < 0
                      : false;
                  const hparamEntries = Object.entries(row.hparams);

                  return (
                    <Fragment key={row.key}>
                      <tr
                        onClick={() => setExpandedKey((cur) => (cur === row.key ? null : row.key))}
                        title={row.goal || `${row.arm}`}
                        className={cn(
                          'cursor-pointer transition-colors hover:bg-[#F9FAFB]',
                          isExpanded && 'bg-[#F5F8FD]',
                          !isExpanded && row.isOurs && 'bg-[#F5F9FF] hover:bg-[#EDF4FE]',
                          !isExpanded && row.runState === 'running' && !row.isOurs && 'bg-[#FAFDFB]',
                        )}
                      >
                        {showWaveCol && (
                          <td className="py-3 pl-2 pr-3 text-[#8C939D] whitespace-nowrap">
                            {row.wave}
                          </td>
                        )}
                        <td className="py-3 pl-2 pr-4">
                          <div className="inline-flex items-center gap-2">
                            {isExpanded ? (
                              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#1C74DD]" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#C0C6CF]" />
                            )}
                            <span
                              className="h-2.5 w-2.5 shrink-0 rounded-full"
                              style={{ backgroundColor: row.dotColor }}
                            />
                            <span className="font-medium text-[#111827]">{row.displayArm}</span>
                          </div>
                        </td>
                        {showRegimeCol && (
                          <td className="py-3 pr-4 text-[#555555] whitespace-nowrap">
                            {row.displayRegime}
                          </td>
                        )}
                        <td className="py-3 pr-4 whitespace-nowrap">
                          {row.runState === 'running' && row.worker ? (
                            <div className="inline-flex items-center gap-2">
                              <span className="relative flex h-2 w-2">
                                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#4e9553] opacity-60" />
                                <span className="relative inline-flex h-2 w-2 rounded-full bg-[#4e9553]" />
                              </span>
                              <span className="font-medium text-[#111827]">
                                {row.totalSeeds > 1 ? `${row.doneSeeds}/${row.totalSeeds} · ` : ''}
                                {row.worker.step ?? '?'}/{row.worker.total_steps}
                              </span>
                              <span className="inline-block h-1.5 w-12 overflow-hidden rounded-full bg-[#E5E8EB]">
                                <span
                                  className="block h-full rounded-full bg-[#4e9553]"
                                  style={{ width: `${workerPct}%` }}
                                />
                              </span>
                            </div>
                          ) : row.runState === 'done' ? (
                            <span className="inline-flex items-center gap-1 text-[#2b6130]">
                              <Check className="h-3.5 w-3.5" />
                              <span>{row.totalSeeds > 1 ? `${row.doneSeeds}/${row.totalSeeds}` : '完成'}</span>
                            </span>
                          ) : (
                            <span className="text-[#9CA3AF]">
                              {row.doneSeeds > 0 ? `${row.doneSeeds}/${row.totalSeeds}` : '排队中'}
                            </span>
                          )}
                        </td>
                        {showEtaCol && (
                          <td className="py-3 pr-4 whitespace-nowrap">
                            {row.eta ? (
                              <span className="font-medium text-[#92620e]">{row.eta}</span>
                            ) : (
                              <span className="text-[#D1D5DB]">—</span>
                            )}
                          </td>
                        )}
                        {columns.map((col, ci) => {
                          const val = row.values[col.key];
                          // If running row has no final metric yet, show latest live intermediate eval right in the cell!
                          let liveVal: number | null = null;
                          if (val == null && row.worker) {
                            if (ci === 0 && row.worker.eval_clean != null) liveVal = row.worker.eval_clean;
                            else if (ci === 1 && row.worker.eval_hack != null) liveVal = row.worker.eval_hack;
                            else if (ci === 2 && row.worker.eval_auc != null) liveVal = row.worker.eval_auc;
                          }
                          const best = bestByCol.get(col.key);
                          const isBest = best != null && val != null && Math.abs(val - best) < 1e-6;
                          return (
                            <td
                              key={col.key}
                              className={cn(
                                'py-3 pr-4 text-right whitespace-nowrap',
                                ci === 0 ? 'font-medium text-[#111827]' : 'text-[#374151]',
                              )}
                            >
                              {isBest ? (
                                <span className="rounded bg-[#edf7f0] px-1.5 py-0.5 font-semibold text-[#1f6f3d]">
                                  {fmtMetric(val, row.sems[col.key], col.unit)}
                                </span>
                              ) : val != null ? (
                                fmtMetric(val, row.sems[col.key], col.unit)
                              ) : liveVal != null ? (
                                <span className="inline-flex items-baseline gap-1 text-[#555555]">
                                  <span>{fmtMetric(liveVal, undefined, col.unit)}</span>
                                  {row.worker?.eval_step != null && (
                                    <span className="text-[11px] font-normal text-[#9CA3AF]">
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
                        {showDeltaCol && (
                          <td className="py-3 pr-3 text-right whitespace-nowrap">
                            {row.deltaPrimary != null && Math.abs(row.deltaPrimary) >= 0.05 ? (
                              <span
                                className={cn(
                                  'font-medium',
                                  deltaGood ? 'text-[#4e9553]' : 'text-[#c24d46]',
                                )}
                              >
                                {row.deltaPrimary > 0 ? '+' : ''}
                                {row.deltaPrimary.toFixed(1)}
                              </span>
                            ) : (
                              <span className="text-[#D1D5DB]">—</span>
                            )}
                          </td>
                        )}
                      </tr>

                      {/* W&B / SwanLab 2-Column Vertical Key-Value Spec Panel */}
                      {isExpanded && (() => {
                        const evalTrail = row.evalHistory;
                        const cmdOpen = Boolean(cmdOpenKeys[row.key]);
                        const hasDiffs = differingHparamKeys.size > 0;
                        // Sort differing hparams first (W&B convention), then shared ones
                        const orderedHparams = [...hparamEntries].sort(([ka], [kb]) => {
                          const da = differingHparamKeys.has(ka) ? 0 : 1;
                          const db = differingHparamKeys.has(kb) ? 0 : 1;
                          return da - db;
                        });
                        const visibleHparams =
                          diffOnlyHparams && hasDiffs
                            ? orderedHparams.filter(([k]) => differingHparamKeys.has(k))
                            : orderedHparams;
                        const hiddenCommonCount = orderedHparams.length - visibleHparams.length;

                        const metaRows: { label: string; node: React.ReactNode }[] = [
                          {
                            label: '实验 ID',
                            node: (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  copyQuick(`id-${row.key}`, row.arm);
                                }}
                                className="inline-flex items-center gap-1.5 font-mono text-[12.5px] text-[#111827] hover:text-[#1C74DD] cursor-pointer"
                                title="点击复制实验 ID"
                              >
                                <span>{row.arm}</span>
                                {copiedId === `id-${row.key}` ? (
                                  <Check className="h-3 w-3 text-[#4e9553]" />
                                ) : (
                                  <Copy className="h-3 w-3 text-[#9CA3AF]" />
                                )}
                              </button>
                            ),
                          },
                          ...(row.stage ? [{ label: '阶段', node: row.stage }] : []),
                          ...(row.model ? [{ label: '模型', node: row.model }] : []),
                          ...(row.benchmark ? [{ label: 'Benchmark', node: row.benchmark }] : []),
                          ...(row.extra ? [{ label: '配置', node: row.extra }] : []),
                          ...(row.goal ? [{ label: '目的', node: <span className="leading-relaxed">{row.goal}</span> }] : []),
                        ];

                        return (
                          <tr className="bg-[#FAFAFB]">
                            <td colSpan={totalCols} className="p-0 border-b border-[#E5E8EB]">
                              <div className="w-0 min-w-full overflow-hidden px-6 py-4 space-y-3.5 text-[13px]">
                                {/* Main 2-Column W&B / SwanLab Vertical KV Layout */}
                                <div className="grid grid-cols-1 lg:grid-cols-2 gap-x-10 gap-y-5">
                                  {/* Left Column: Basic Info Vertical Table */}
                                  <div className="min-w-0">
                                    <div className="flex items-center justify-between pb-1.5 border-b border-[#E5E8EB]">
                                      <span className="text-[12px] font-medium text-[#6B7280]">基本信息</span>
                                      {hparamEntries.length === 0 && (
                                        <div className="flex items-center gap-2">
                                          {row.command && (
                                            <button
                                              type="button"
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                setCmdOpenKeys((prev) => ({ ...prev, [row.key]: !prev[row.key] }));
                                              }}
                                              className="inline-flex items-center gap-0.5 text-[12px] text-[#6B7280] hover:text-[#111827] cursor-pointer"
                                            >
                                              <span>{cmdOpen ? '收起命令' : '命令'}</span>
                                              {cmdOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                                            </button>
                                          )}
                                          <button
                                            type="button"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              copyRowForAgent(row);
                                            }}
                                            className="inline-flex items-center gap-1 rounded border border-[#E5E8EB] bg-white px-2 py-0.5 text-[12px] font-medium text-[#374151] hover:bg-[#F3F4F6] cursor-pointer"
                                          >
                                            {copiedId === `agent-${row.key}` ? (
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
                                      )}
                                    </div>
                                    <dl className="divide-y divide-[#F0F2F5]">
                                      {metaRows.map((item) => (
                                        <div key={item.label} className="flex items-baseline gap-4 py-1.5">
                                          <dt className="w-20 shrink-0 text-[12px] text-[#8C939D]">
                                            {item.label}
                                          </dt>
                                          <dd className="min-w-0 flex-1 text-[#111827]">{item.node}</dd>
                                        </div>
                                      ))}
                                    </dl>
                                  </div>

                                  {/* Right Column: Hyperparameters 2-Subcolumn Vertical KV Table + Actions */}
                                  {hparamEntries.length > 0 && (
                                    <div className="min-w-0">
                                      <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-[#E5E8EB]">
                                        <div className="flex items-center gap-2.5">
                                          <span className="text-[12px] font-medium text-[#6B7280]">超参配置</span>
                                          {hasDiffs && (
                                            <button
                                              type="button"
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                setDiffOnlyHparams((v) => !v);
                                              }}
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
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                setCmdOpenKeys((prev) => ({ ...prev, [row.key]: !prev[row.key] }));
                                              }}
                                              className="inline-flex items-center gap-0.5 text-[12px] text-[#6B7280] hover:text-[#111827] cursor-pointer"
                                            >
                                              <span>{cmdOpen ? '收起命令' : '命令'}</span>
                                              {cmdOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                                            </button>
                                          )}
                                          <button
                                            type="button"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              copyRowForAgent(row);
                                            }}
                                            className="inline-flex items-center gap-1 rounded border border-[#E5E8EB] bg-white px-2 py-0.5 text-[12px] font-medium text-[#374151] hover:bg-[#F3F4F6] cursor-pointer"
                                          >
                                            {copiedId === `agent-${row.key}` ? (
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

                                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6">
                                        {visibleHparams.map(([k, v]) => {
                                          const isDiff = differingHparamKeys.has(k);
                                          const valStr = String(v);
                                          const isWide = valStr.length > 22;
                                          return (
                                            <div
                                              key={k}
                                              className={cn(
                                                'flex items-baseline justify-between gap-3 py-1.5 border-b border-[#F0F2F5] min-w-0 overflow-hidden',
                                                isWide && 'sm:col-span-2',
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
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            setDiffOnlyHparams(false);
                                          }}
                                          className="mt-1.5 text-[12px] text-[#8C939D] hover:text-[#1C74DD] cursor-pointer"
                                        >
                                          + 展开其余 {hiddenCommonCount} 项公共超参
                                        </button>
                                      )}
                                    </div>
                                  )}
                                </div>

                                {/* Intermediate Eval Trajectory */}
                                {evalTrail.length > 0 && (
                                  <div className="flex items-baseline gap-4 pt-2.5 border-t border-[#EBEEF2]">
                                    <span className="w-20 shrink-0 text-[12px] text-[#8C939D]">中间评测</span>
                                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 tabular-nums text-[12.5px]">
                                      {evalTrail.map((ev, idx) => (
                                        <span key={ev.step} className="inline-flex items-center gap-1.5">
                                          {idx > 0 && <span className="text-[#D1D5DB] mr-1">→</span>}
                                          <span className="rounded bg-[#EFEFF1] px-1.5 py-0.5 font-mono text-[11.5px] text-[#6B7280]">
                                            @{ev.step}
                                          </span>
                                          {ev.clean != null && (
                                            <span className="text-[#374151]">
                                              <span className="text-[#8C939D] mr-1">
                                                {primaryCol?.label.replace(/\s*[↑↓]$/, '') || 'Clean'}
                                              </span>
                                              <strong className="font-semibold text-[#111827]">
                                                {ev.clean}{primaryCol?.unit ?? '%'}
                                              </strong>
                                            </span>
                                          )}
                                          {ev.hack != null && (
                                            <span className="text-[#374151]">
                                              <span className="text-[#8C939D] mr-1">
                                                {secondaryCol?.label.replace(/\s*[↑↓]$/, '') || 'Hack'}
                                              </span>
                                              <strong className="font-semibold text-[#111827]">
                                                {ev.hack}{secondaryCol?.unit ?? '%'}
                                              </strong>
                                            </span>
                                          )}
                                          {ev.auc != null && (
                                            <span className="text-[#374151]">
                                              <span className="text-[#8C939D] mr-1">
                                                {columns[2]?.label.replace(/\s*[↑↓]$/, '') || 'Metric 3'}
                                              </span>
                                              <strong className="font-semibold text-[#111827]">
                                                {ev.auc}{columns[2]?.unit ?? ''}
                                              </strong>
                                            </span>
                                          )}
                                        </span>
                                      ))}
                                    </div>
                                  </div>
                                )}

                                {/* Collapsible Full Command */}
                                {row.command && cmdOpen && (
                                  <div className="flex items-start gap-4 pt-2.5 border-t border-[#EBEEF2]">
                                    <span className="w-20 shrink-0 text-[12px] text-[#8C939D] pt-1.5">启动命令</span>
                                    <div className="flex flex-1 min-w-0 items-start justify-between gap-3 rounded-md border border-[#E5E8EB] bg-white px-3 py-2">
                                      <code className="min-w-0 flex-1 break-all whitespace-pre-wrap font-mono text-[12px] leading-relaxed text-[#374151]">
                                        {row.command}
                                      </code>
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          copyQuick(`cmd-${row.key}`, row.command);
                                        }}
                                        className="shrink-0 text-[12px] text-[#6B7280] hover:text-[#1C74DD] cursor-pointer"
                                      >
                                        {copiedId === `cmd-${row.key}` ? '已复制' : '复制'}
                                      </button>
                                    </div>
                                  </div>
                                )}

                                {/* Per-Seed Table */}
                                {row.seedRuns.length > 0 && (
                                  <div className="flex items-start gap-4 pt-2.5 border-t border-[#EBEEF2]">
                                    <span className="w-20 shrink-0 text-[12px] text-[#8C939D] pt-1">单 Seed</span>
                                    <div className="flex-1 min-w-0 overflow-x-auto rounded border border-[#E5E8EB] bg-white">
                                      <table className="w-full text-left text-[12px] tabular-nums">
                                        <thead className="border-b border-[#F0F2F5] bg-[#FAFAFB] text-[#6B7280]">
                                          <tr>
                                            <th className="py-1.5 pl-3 pr-2 font-medium">Seed</th>
                                            <th className="py-1.5 pr-2 font-medium text-right">Step</th>
                                            {columns.slice(0, 3).map((c) => (
                                              <th key={c.key} className="py-1.5 pr-2 font-medium text-right">
                                                {c.label}
                                              </th>
                                            ))}
                                            <th className="py-1.5 pr-2 font-medium text-right">更新</th>
                                            <th className="py-1.5 pr-3 font-medium text-right">路径</th>
                                          </tr>
                                        </thead>
                                        <tbody className="divide-y divide-[#F5F5F5]">
                                          {row.seedRuns.map((sr) => (
                                            <tr key={sr.id} title={sr.id}>
                                              <td className="py-1.5 pl-3 pr-2 font-mono text-[#374151]">
                                                {sr.seed || '—'}
                                              </td>
                                              <td className="py-1.5 pr-2 text-right text-[#6B7280]">
                                                {sr.last_step}
                                              </td>
                                              {columns.slice(0, 3).map((c) => (
                                                <td
                                                  key={c.key}
                                                  className="py-1.5 pr-2 text-right font-medium text-[#111827]"
                                                >
                                                  {fmtMetric(sr.values?.[c.key], undefined, c.unit)}
                                                </td>
                                              ))}
                                              <td className="py-1.5 pr-2 text-right text-[#8C939D]">
                                                {sr.updated_at}
                                              </td>
                                              <td className="py-1.5 pr-3 text-right">
                                                <button
                                                  type="button"
                                                  onClick={(e) => {
                                                    e.stopPropagation();
                                                    copyQuick(`path-${sr.id}`, sr.id);
                                                  }}
                                                  className="text-[#1C74DD] hover:underline cursor-pointer"
                                                >
                                                  {copiedId === `path-${sr.id}` ? '已复制' : '复制路径'}
                                                </button>
                                              </td>
                                            </tr>
                                          ))}
                                        </tbody>
                                      </table>
                                    </div>
                                  </div>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })()}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-[#E5E8EB] bg-[#FAFAFB] px-6 py-10 text-center text-[14px] text-[#6B7280]">
            当前版本尚未产出实验结果
            {columns.length > 0 && (
              <div className="mt-2 text-[13px] text-[#8C939D]">
                计划追踪指标：{columns.map((c) => c.label).join(' · ')}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
