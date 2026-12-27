import { VersionForm } from './VersionForm';
import { SectionTabs } from '../ui/controls';
import { NextRound } from './NextRound';
import { scoreCoverage, runLabel, metricValue, firstMetric, taskResult } from '../../autonomy/activity';
import { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  GitBranch,
  GitCompare,
  Play,
  Plus,
  RotateCcw,
  Settings2,
  Undo2,
} from 'lucide-react';
import { PulseHighlights, BriefDialog, metricName } from './PulseHighlights';
import { control, providerName } from './ActionForm';
import { logRows } from './LogView';
import { MarkdownView } from './MarkdownView';
import type { AutonomyClient } from '../../autonomy/client';
import {
  buildNodeSummaries,
  buildProtocolCohorts,
  extractRepliesByTarget,
  formatDuration,
  formatUnixTime,
  LIVE_TASK_STATES,
  MISSION_STATE_META,
  TASK_STATE_META,
  type NodeSummary,
  type ReplySummary,
} from '../../autonomy/lineage';
import type {
  ArtifactBody,
  AutonomyCommand,
  AutonomyIndexResponse,
  MemoryRecord,
  AutonomyNode,
  DecisionBody,
  FeedbackBody,
  JournalEvent,
  MemoryBody,
  MemoryKind,
  MissionInsightsResponse,
  MissionRow,
  MissionSnapshot,
} from '../../autonomy/types';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import { StatusPill } from '../ui/primitives';
import { ArtifactViewer } from './ArtifactViewer';

const logClock = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const memoryName: Record<MemoryKind, string> = {
  fact: '事实',
  experience: '经验',
  hypothesis: '假设',
  conclusion: '结论',
  question: '待解问题',
  preference: '偏好',
  constraint: '约束',
  guide: '操作指南',
};
const modeName = { manual: '手动记录', assisted: '辅助探索', autonomous: '自主探索' };
const replyState = { accepted: '已接受', done: '已完成', deferred: '已搁置', working: '处理中', resolved: '已解决' };
interface PulseViewProps {
  project?: AutonomyIndexResponse['project'];
  workerRunning?: boolean;
  onSelectNode?: (id: string) => void;
  onStart?: (id: string) => void;
  onResume?: () => void;
  onOpenLogs?: () => void;

  missions: MissionRow[];
  activeMissionId: string | null;
  onSelectMission: (mid: string) => void;
  onOpenNewMission: () => void;
  snapshot: MissionSnapshot | null;
  insights: MissionInsightsResponse | null;
  nodes: AutonomyNode[];
  onSettings: (tab: 'mission' | 'protocols') => void;
  client: AutonomyClient | null;
  isDemo: boolean;
  lastVisitedSec: number;
  onMarkVisitedNow: () => void;
  onExecuteAction: (cmd: AutonomyCommand, idempotencyKey?: string) => Promise<{ id: string }>;
  onFetchReport: (opts?: { node?: string | null; since?: number }) => Promise<string>;
  onJumpToNode: (nodeId: string) => void;
  onEvaluations: ()=>void;
  onRun: (id:string)=>void;
  onJumpToCompare: (leftId: string, rightId: string, blind?: boolean) => void;
  onHighlightFeedbackInTree: (feedbackId: string) => void;
}

const IMAGE_RE = /\.(png|jpe?g|webp|svg|gif|bmp)$/i;

const MEMORY_TRACKS: { key: 'observation' | 'inference' | 'preference'; label: string; kinds: MemoryKind[] }[] = [
  { key: 'observation', label: '观测', kinds: ['fact', 'experience'] },
  { key: 'inference', label: '推断', kinds: ['hypothesis', 'conclusion', 'question'] },
  { key: 'preference', label: '偏好', kinds: ['preference', 'constraint', 'guide'] },
];

export function PulseView({
  project,
  workerRunning,
  onSelectNode,
  onResume,
  onOpenLogs,
  onStart,
  missions,
  activeMissionId,
  onSelectMission,
  onOpenNewMission,
  snapshot,
  insights,
  nodes: missionNodes,
  onSettings,
  client,
  isDemo,
  lastVisitedSec,
  onMarkVisitedNow,
  onExecuteAction,
  onFetchReport,
  onJumpToNode, onEvaluations, onRun,
  onJumpToCompare,
  onHighlightFeedbackInTree,
}: PulseViewProps) {
  const [newVersion,setNewVersion] = useState(false);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  const [activeArtifactId, setActiveArtifactId] = useState<string | null>(null);
  const [roundOpen,setRoundOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [overviewSubTab, setOverviewSubTab] = useState<'results' | 'receipts' | 'scores' | 'insights' | 'memory'>(
    'results',
  );

  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Report modal
  const [reportOpen, setReportOpen] = useState(false);
  const [reportNodeFilter, setReportNodeFilter] = useState<string>('');
  const [reportSinceMode, setReportSinceMode] = useState<'last_visit' | 'all'>('last_visit');
  const [reportMarkdown, setReportMarkdown] = useState<string>('');
  const [reportLoading, setReportLoading] = useState(false);

  // Memory filters
  const [memTrack, setMemTrack] = useState<'all' | 'observation' | 'inference' | 'preference'>('all');
  const [memSearch, setMemSearch] = useState('');
  const [memNode, setMemNode] = useState('');
  const [correctingMem, setCorrectingMem] = useState<JournalEvent<MemoryBody> | null>(null);
  const [correctText, setCorrectText] = useState('');

  // Reset selected route when switching missions
  useEffect(() => {
    setSelectedRouteId(null);
    setActiveArtifactId(null);
    setReportNodeFilter('');
    setReportSinceMode('last_visit');
    setMemTrack('all');
    setMemNode('');
    setOverviewSubTab('results');
    setHistoryOpen(false);
    setReportOpen(false);
    setActionError(null);
    setCorrectingMem(null);
    setMemSearch('');
  }, [activeMissionId]);

  const nodeSummaries = useMemo(
    () => buildNodeSummaries(missionNodes, snapshot, lastVisitedSec),
    [missionNodes, snapshot, lastVisitedSec],
  );
  const cohorts = useMemo(() => (snapshot ? buildProtocolCohorts(snapshot) : []), [snapshot]);
  const repliesByTarget = useMemo(
    () => (snapshot ? extractRepliesByTarget(snapshot.events) : new Map<string, ReplySummary[]>()),
    [snapshot],
  );
  const liveTasks = useMemo(
    () => (snapshot ? snapshot.tasks.filter((t) => LIVE_TASK_STATES.has(t.state)) : []),
    [snapshot],
  );
  const pendingEvents = useMemo(() => {
    if (!snapshot) return [];
    const set = new Set(snapshot.pending);
    return snapshot.events.filter((e) => set.has(e.id));
  }, [snapshot]);
  const recentFeedbacks = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.events
      .filter((e) => e.kind === 'feedback')
      .map((e) => e as JournalEvent<FeedbackBody>)
      .slice()
      .reverse();
  }, [snapshot]);

  const jobs = useMemo(()=>new Map(snapshot?.tasks.map(t=>[t.id,t])),[snapshot]);
  const quickComparePair = useMemo<[string, string] | null>(() => {
    if (!snapshot) return null;
    const byNode = new Map<string, string>();
    for (const ev of snapshot.events) {
      if (ev.kind === 'artifact') {
        const a = ev as JournalEvent<ArtifactBody>;
        if (a.body.node && IMAGE_RE.test(a.body.name)) {
          byNode.set(a.body.node, a.id);
        }
      }
    }
    const visualIds = Array.from(byNode.values());
    if (visualIds.length >= 2) return [visualIds[0], visualIds[1]];
    if (missionNodes.length >= 2) return [missionNodes[0].id, missionNodes[1].id];
    return null;
  }, [snapshot, missionNodes]);

  const selectedSummary: NodeSummary | null = selectedRouteId ? (nodeSummaries.get(selectedRouteId) ?? null) : null;

  const activeArtifact =
    selectedSummary?.artifacts.find((a) => a.id === activeArtifactId) ??
    selectedSummary?.artifacts.filter((a) => IMAGE_RE.test(a.body.name)).at(-1) ??
    selectedSummary?.artifacts.at(-1);

  const handleReplyDecision = async (targetId: string, text: string, state: 'resolved' | 'deferred' = 'resolved') => {
    if (!text.trim()) return false;
    setBusyId(targetId);
    setActionError(null);
    try {
      await onExecuteAction({ op: 'reply', target: targetId, text: text.trim(), state, results: [] });
      return true;
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '提交失败');
      return false;
    } finally {
      setBusyId(null);
    }
  };

  const [remoteMemory, setRemoteMemory] = useState<JournalEvent<MemoryBody>[] | null>(null);
  useEffect(() => {
    setRemoteMemory(null);
    if (!client || isDemo || overviewSubTab !== 'memory') return;
    let stale = false;
    const timeout = window.setTimeout(() => {
      client
        .getMemory({ q: memSearch.trim() || undefined, node: memNode || undefined })
        .then((items) => {
          if (stale) return;
          const kinds = MEMORY_TRACKS.find((t) => t.key === memTrack)?.kinds;
          setRemoteMemory(
            items
              .filter((item) => !kinds || kinds.includes(item.kind))
              .map((item: MemoryRecord) => ({
                id: item.id,
                kind: 'memory',
                seq: 0,
                created: 0,
                source: item.source || '',
                mission: activeMissionId || '',
                body: { op: 'memory', ...item },
              })),
          );
        })
        .catch(() => {
          if (!stale) setActionError('无法加载项目记忆，暂时只显示本次探索的记录。');
        });
    }, 180);
    return () => {
      stale = true;
      window.clearTimeout(timeout);
    };
  }, [activeMissionId, client, isDemo, overviewSubTab, memTrack, memSearch, memNode, snapshot?.mission.changed]);

  const handleOpenReport = () => {
    setReportLoading(true);
    setReportOpen(true);
  };
  useEffect(() => {
    if (!reportOpen) return;
    let stale = false;
    setReportLoading(true);
    onFetchReport({ node: reportNodeFilter || null, since: reportSinceMode === 'last_visit' ? lastVisitedSec : 0 })
      .then((value) => {
        if (!stale) setReportMarkdown(value);
      })
      .catch((err: unknown) => {
        if (!stale) setReportMarkdown('加载报告失败 ' + String(err));
      })
      .finally(() => {
        if (!stale) setReportLoading(false);
      });
    return () => {
      stale = true;
    };
  }, [reportOpen, reportNodeFilter, reportSinceMode, onFetchReport, lastVisitedSec]);

  const handleRevokePreference = async (candidate: string, ids: string[]) => {
    setBusyId(candidate);
    setActionError(null);
    try {
      await onExecuteAction({
        op: 'feedback',
        kind: 'correction',
        targets: ids,
        text: '撤销对 ' + candidate + ' 的暂定偏好',
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '无法撤销偏好');
    } finally {
      setBusyId(null);
    }
  };

  const handleWithdrawMemory = async (mem: JournalEvent<MemoryBody>) => {
    setBusyId(mem.id);
    setActionError(null);
    try {
      await onExecuteAction({
        op: 'memory',
        kind: mem.body.kind,
        text: `已撤回：${mem.body.text}`,
        applies: mem.body.applies,
        node: mem.body.node,
        replaces: mem.id,
        withdrawn: true,
        scope: mem.body.scope,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '撤回失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveCorrection = async () => {
    if (!correctingMem || !correctText.trim()) return;
    setBusyId(correctingMem.id);
    setActionError(null);
    try {
      await onExecuteAction({
        op: 'memory',
        kind: correctingMem.body.kind,
        text: correctText.trim(),
        applies: correctingMem.body.applies,
        node: correctingMem.body.node,
        replaces: correctingMem.id,
        withdrawn: false,
        scope: correctingMem.body.scope,
      });
      setCorrectingMem(null);
      setCorrectText('');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setBusyId(null);
    }
  };

  const recentLogs = useMemo(
    () =>
      snapshot && snapshot.mission.state !== 'draft' && overviewSubTab === 'results'
        ? logRows(snapshot).slice(0, 4)
        : [],
    [snapshot, overviewSubTab],
  );

  if (!snapshot) {
    if (activeMissionId && client)
      return (
        <p role="status" className="p-8 text-center text-copy-14 text-ink-3">
          正在加载探索…
        </p>
      );
    return (
      <div className="flex h-full items-center justify-center bg-surface p-8">
        <div className="flex max-w-md flex-col items-start gap-3">
          <h1 className="text-base font-medium text-ink">建立第一个长期目标</h1>
          <p className="text-copy-13 text-ink-2">同一个项目可以有多个目标，每个目标单独保留对话和运行记录。</p>
          <Button onClick={onOpenNewMission}>
            <Plus className="size-3.5" />
            新建目标
          </Button>
        </div>
      </div>
    );
  }

  const missionMeta = MISSION_STATE_META[snapshot.mission.state] || {
    label: snapshot.mission.state,
    tone: 'neutral' as const,
    desc: '',
  };

  const filteredMemory =
    remoteMemory ??
    snapshot.memory.filter((m) => {
      if (memNode && m.body.node && m.body.node !== memNode) return false;
      if (memTrack !== 'all') {
        const def = MEMORY_TRACKS.find((t) => t.key === memTrack);
        if (def && !def.kinds.includes(m.body.kind)) return false;
      }
      if (memSearch.trim()) {
        const q = memSearch.toLowerCase();
        return (
          m.body.text.toLowerCase().includes(q) ||
          (m.body.applies || '').toLowerCase().includes(q) ||
          (m.body.node || '').toLowerCase().includes(q)
        );
      }
      return true;
    });

  const { mission } = snapshot;
  const routes = Array.from(nodeSummaries.values());
  const decisions = pendingEvents.filter((event) => event.kind === 'decision') as JournalEvent<DecisionBody>[];
  const otherDecisions = project?.decisions.filter((event) => event.mission !== activeMissionId) ?? [];
  const canSchedule = !client?.preview && mission.state === 'active' && mission.spec.mode !== 'manual';
  const queued = snapshot.tasks.filter(t=>t.state==='queued').length;
  const finishedRuns=snapshot.tasks.filter(t=>t.kind==='run' && t.state==='done' && t.created>=(mission.round_started??mission.created)).length;
  const canStart = mission.state === 'draft' || (canSchedule && !isDemo && workerRunning === false &&
    (queued>0 || mission.spec.mode==='autonomous'));
  const unknown = snapshot.tasks.filter((t) => t.state === 'unknown').length;
  const currentStatus = unknown
    ? unknown + ' 个任务待核实'
    : mission.state === 'draft'
      ? '草稿'
      : mission.state !== 'active'
        ? missionMeta.label
        : liveTasks.length
          ? liveTasks.length + ' 个任务进行中'
          : mission.spec.mode === 'manual'
            ? '手动记录'
            : queued ? queued+' 个任务排队中'
              : canStart ? '等待启动'
              : finishedRuns ? '已完成 '+finishedRuns+' 次运行' : '就绪';
  const visuals = routes.flatMap((route) => {
    const image = route.artifacts.filter((a) => IMAGE_RE.test(a.body.name)).at(-1);
    return image ? [{ route, image }] : [];
  });
  const nonVisual = routes.filter((route) => !route.artifacts.some((artifact) => IMAGE_RE.test(artifact.body.name)));
  const inspect = (id: string) => {
    if (!nodeSummaries.has(id)) {
      handleOpenReport();
      return;
    }
    setActiveArtifactId(null);
    setSelectedRouteId(id);
    onSelectNode?.(id);
  };
  const compare = () => {
    if (quickComparePair) onJumpToCompare(...quickComparePair);
  };
  const tone = unknown ? 'orange' : canStart ? 'neutral' : missionMeta.tone;
  const mayResume = mission.state === 'paused' && !!onResume;
  const activate = canStart && !!onStart;
  const canRun = !client?.preview && !isDemo && mission.spec.mode !== 'manual' && ['completed','discussion','stopped'].includes(mission.state);
  const compactTabs = [
    ['results', '方案版本 · ' + routes.length],
    ['scores', '评测'],
    ['receipts', '回执'],
    ['insights', '策略与偏好'],
    ['memory', '记忆'],
  ] as const;
  const hasMatrix = snapshot.events.some(e=>e.kind==='batch' && e.body.protocols?.length);
  const visibleGoals = missions.slice(0, 3);
  if (!visibleGoals.some(goal=>goal.id===mission.id)) visibleGoals.splice(2, 1, mission);
  const scopeSize = (mission.spec.scope?.nodes.length ?? 0) + (mission.spec.scope?.ideas.length ?? 0);
  return (
    <div className="h-full min-h-0 overflow-y-auto bg-page text-ink">
      <div className="mx-auto flex w-full max-w-[1500px] flex-col gap-4 p-4 md:p-6">
        <header className="grid min-w-0 gap-3">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <h1 className="min-w-0 break-words text-heading-18">
              {project?.name || '项目简报'}
            </h1>
            <div className="flex items-center gap-2">
              {!client?.preview&&<Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onSettings('mission')}
              >
                <Settings2 className="size-4" />
                目标设置
              </Button>}
              {canRun && <Button size="sm" aria-expanded={roundOpen} onClick={()=>setRoundOpen(!roundOpen)}>
                <Play size={14}/>{mission.state==='discussion'?'启动运行':'继续运行'}
              </Button>}
              {(activate || mayResume) && (
                <Button size="sm" onClick={() => (mayResume ? onResume?.() : onStart?.(mission.id))}>
                  <Play className="size-3.5" />
                  {mayResume ? '继续探索' : mission.state==='draft'?'启动探索':'启动项目队列'}
                </Button>
              )}
            </div>
          </div>
          <div className="flex min-w-0 items-center gap-2 text-copy-13">
            <button type="button" aria-label="全部目标" aria-haspopup="dialog" onClick={()=>setHistoryOpen(true)}
              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md text-ink-2 hover:text-ink">
              {missions.length} 个目标<ChevronDown size={14}/>
            </button>
            <span aria-hidden className="h-4 w-px shrink-0 bg-line-strong"/>
            <nav aria-label="项目目标" className="flex min-w-0 items-center gap-1">
              {visibleGoals.map(goal=><button key={goal.id} type="button"
                onClick={()=>goal.id===mission.id ? setHistoryOpen(true) : onSelectMission(goal.id)}
                title={goal.spec.goal} aria-current={goal.id===mission.id?'true':undefined}
                className={cn('min-h-8 min-w-0 rounded-md px-2.5 py-1 text-left text-ink-2 transition-colors hover:bg-hover',
                  goal.id===mission.id?'line-clamp-2 break-words bg-hover-2 font-medium text-ink':'max-w-60 truncate max-sm:hidden')}>
                {goal.spec.goal}
              </button>)}
            </nav>
            {!client?.preview&&<Button variant="ghost" size="icon" title="新建目标" aria-label="新建目标" onClick={onOpenNewMission}>
              <Plus size={15}/>
            </Button>}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-copy-13 text-ink-3">
            <StatusPill tone={tone} className="text-copy-13">
              {currentStatus}
            </StatusPill>
            {mission.state !== 'draft' && mission.spec.mode !== 'manual' && (
              <span>{modeName[mission.spec.mode]}</span>
            )}
            {!!mission.round && <span>第 {mission.round} 轮</span>}
            {!!mission.round && mission.spec.mode !== 'manual' && snapshot.usage.round_tasks && <>
              {(mission.spec.providers.length>0||!!snapshot.usage.round_tasks.turns)&&<span title="本轮已分配的 Lead 和子 Agent 任务">Agent 任务 {snapshot.usage.round_tasks.turns} / {mission.spec.limits.turns ?? '不限'}</span>}
              {!mission.spec.ideas_only && <span title="本轮已分配的实验命令">实验额度 {snapshot.usage.round_tasks.runs} / {mission.spec.limits.runs ?? '不限'}</span>}
            </>}
            {scopeSize > 0 && <span>指定 {scopeSize} 个起点</span>}
            {mission.changed > 0 && <span className="hidden md:inline">{formatUnixTime(mission.changed)} 更新</span>}
            {otherDecisions.length>0 && <button type="button" onClick={()=>setHistoryOpen(true)}
              className="text-orange hover:underline">其他目标有 {otherDecisions.length} 项待决定</button>}
          </div>
        </header>

        {canRun && roundOpen && <NextRound key={mission.id} client={client} snapshot={snapshot} submit={onExecuteAction} cancel={()=>setRoundOpen(false)} />}
        {actionError && (
          <p role="alert" className="text-copy-14 text-red">
            {actionError}
          </p>
        )}
        {mission.state === 'draft' ? (
          <section className="rounded-md border border-line bg-surface p-4">
            <h2 className="text-sm font-medium leading-5">启动前确认</h2>
            <div className="mt-2 flex flex-wrap gap-x-6 gap-y-2 text-copy-13 text-ink-2">
              <span>{mission.spec.ideas_only ? '仅收集想法' : modeName[mission.spec.mode]}</span>
              {mission.spec.providers.length > 0 && (
                <span>{mission.spec.providers.map((p) => providerName[p]).join(' / ')}</span>
              )}
              {mission.spec.mode !== 'manual' && (
                <>
                  <span>时间上限 {mission.spec.limits.seconds == null ? '不限' : formatDuration(mission.spec.limits.seconds)}</span>
                  <span>最大并行任务 {mission.spec.limits.parallel ?? '不限'}</span>
                  <span>Agent 任务上限 {mission.spec.limits.turns ?? '不限'}</span>
                  <span>实验运行上限 {mission.spec.limits.runs ?? '不限'}</span>
                </>
              )}
            </div>
          </section>
        ) : (
          <>
            <PulseHighlights
              key={mission.id}
              snapshot={snapshot}
              routes={routes}
              report={handleOpenReport}
              inspect={inspect}
              decisions={decisions}
              since={lastVisitedSec}
              submit={handleReplyDecision}
              busy={busyId !== null}
              error={actionError}
              clearError={() => setActionError(null)}
            />

            <section className="flex min-w-0 flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line">
                <label className="relative flex h-9 items-center gap-1.5 rounded-chip text-sm font-medium focus-within:ring-2 sm:hidden">
                  {compactTabs.find(([key]) => key === overviewSubTab)?.[1]}
                  <ChevronDown className="size-4" />
                  <select
                    aria-label="探索详情"
                    value={overviewSubTab}
                    className="absolute inset-0 w-full cursor-pointer opacity-0"
                    onChange={(e) => setOverviewSubTab(e.target.value as typeof overviewSubTab)}
                  >
                    {compactTabs.map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <SectionTabs className="hidden max-w-full sm:block" label="探索详情" panel="pulse-panel"
                  value={overviewSubTab} onChange={setOverviewSubTab}
                  options={compactTabs.map(([value,label])=>({value,label}))}/>
                <div className="mb-1 flex items-center gap-2">
                {!client?.preview&&overviewSubTab==='results'&&!mission.spec.ideas_only&&<Button size="sm" variant="outline" onClick={()=>setNewVersion(true)}>
                  <Plus size={14}/>新建方案版本
                </Button>}
                {hasMatrix ? <Button size="sm" variant="outline" onClick={onEvaluations}>评测矩阵 <ArrowUpRight size={14}/></Button> : quickComparePair && (
                  <Button size="sm" variant="outline" onClick={compare}>
                    <GitCompare className="size-4" />
                    对照版本
                  </Button>
                )}
                </div>
              </div>

              <div
                className="flex min-w-0 flex-col gap-3"
                id="pulse-panel"
                role="tabpanel"
                aria-labelledby={'pulse-panel-' + overviewSubTab}
              >
                {overviewSubTab === 'results' && (
                  <>
                    {visuals.length > 0 && (
                      <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3 xl:gap-4">
                        {visuals.map(({ route, image }) => {
                          const node = route.node;
                          const score = route.scores.slice().reverse().find(e=>e.body.run===image.body.run)?.body;
                          return (
                            <article
                              key={node.id}
                              className="group relative flex h-[106px] min-w-0 items-center gap-3 overflow-hidden rounded-md border border-line bg-surface p-3 transition-colors hover:border-line-strong"
                            >
                              <div
                                aria-hidden
                                className="flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-md bg-inset lg:max-xl:size-16 [&>div]:w-full [&_.border-y]:border-0 [&_img]:max-h-20! lg:max-xl:[&_img]:max-h-16!"
                              >
                                <ArtifactViewer
                                  artifact={image}
                                  client={client}
                                  isDemo={isDemo}
                                  blind
                                  frameless
                                  compact
                                />
                              </div>
                              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                                <div className="flex items-center justify-between gap-1">
                                  <h2 className="min-w-0 text-sm font-medium leading-5">
                                    <button
                                      type="button"
                                      title={node.title}
                                      className="block max-w-full cursor-pointer truncate text-left after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset"
                                      onClick={() => inspect(node.id)}
                                    >
                                      {node.title}
                                    </button>
                                  </h2>
                                  <ArrowUpRight
                                    aria-hidden
                                    className="size-3.5 shrink-0 text-ink-3 group-hover:text-ink"
                                  />
                                </div>
                                {score && Object.keys(score.values).length > 0 ? (
                                  <div className="flex gap-3 text-copy-13 tabular-nums text-ink-3">
                                    {Object.entries(score.values)
                                      .slice(0, 2)
                                      .map(([key, val]) => (
                                        <span key={key} className="truncate" title={key + ' ' + val}>
                                          {metricName(key)} <span className="text-ink">{metricValue(key,val)}</span>
                                        </span>
                                      ))}
                                  </div>
                                ) : (
                                  <p className="truncate text-copy-13 text-ink-2">
                                    {node.verdict || node.bet || image.body.label}
                                  </p>
                                )}
                                <StatusPill
                                  tone={
                                    score?.passes === false ? 'orange' : route.status.tone
                                  }
                                  className="text-copy-13"
                                >
                                  {score?.passes === false
                                    ? '未通过'
                                    : node.status === 'kept'
                                      ? '已保留'
                                      : route.status.label}
                                </StatusPill>
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    )}
                    {nonVisual.length > 0 && (
                      <div className="divide-y divide-line overflow-hidden rounded-md border border-line bg-surface">
                        {nonVisual.map((route) => (
                          <button
                            key={route.node.id}
                            type="button"
                            onClick={() => inspect(route.node.id)}
                            className="flex w-full cursor-pointer items-center gap-3 px-3 py-2.5 text-left hover:bg-inset"
                          >
                            <GitBranch className="size-4 shrink-0 text-ink-3" />
                            <div className="min-w-0 flex-1">
                              <h2 className="truncate text-sm font-medium leading-5">{route.node.title}</h2>
                              {route.node.verdict && (
                                <p className="mt-0.5 truncate text-copy-13 text-ink-2">{route.node.verdict}</p>
                              )}
                            </div>
                            <span className="max-w-[9rem] shrink-0 truncate text-right text-copy-13 tabular-nums text-ink-2 sm:w-36">
                              {scoreCoverage(route.scores)}
                            </span>
                            <StatusPill className="w-[5.25rem] shrink-0" tone={route.unknownCount ? 'orange' : route.runningCount || route.queuedCount ? 'accent' : route.status.tone}>
                              {route.unknownCount
                                ? '状态待核实'
                                : route.runningCount && route.queuedCount
                                  ? '任务进行中'
                                  : route.runningCount
                                    ? '验证中'
                                    : route.queuedCount
                                      ? '排队中'
                                      : route.status.label}
                            </StatusPill>
                            <ChevronRight className="size-4 shrink-0 text-ink-3" />
                          </button>
                        ))}
                      </div>
                    )}
                    {!routes.length && (
                      <p className="py-2.5 text-sm text-ink-2">
                        {snapshot.ideas.length
                          ? '已收集 ' + snapshot.ideas.length + ' 个想法。进入演化树可选择验证方向。'
                          : '这个目标还没有方案版本。'}
                      </p>
                    )}
                    <section className="mt-1 min-w-0 rounded-md border border-line bg-surface px-4 py-3">
                      <header className="mb-1.5 flex items-center justify-between">
                        <h2 className="text-sm font-medium leading-5">最近日志</h2>
                        {onOpenLogs && (
                          <button
                            type="button"
                            className="inline-flex cursor-pointer items-center gap-1 text-copy-13 text-ink-3 hover:text-ink"
                            onClick={onOpenLogs}
                          >
                            全部日志 <ArrowUpRight className="size-3.5" />
                          </button>
                        )}
                      </header>
                      {recentLogs.length === 0 && <p className="text-copy-13 text-ink-3">暂无日志</p>}
                      {recentLogs.map((row) => (
                        <div
                          key={row.id}
                          className="grid h-[26px] grid-cols-[auto_56px_minmax(0,1fr)] items-center gap-2 text-copy-13 sm:grid-cols-[auto_100px_minmax(0,1fr)] sm:gap-4"
                        >
                          <time className="font-mono tabular-nums text-ink-3" title={formatUnixTime(row.time)}>
                            {logClock.format(row.time * 1000)}
                          </time>
                          <span className="flex min-w-0 items-center gap-1.5 text-ink-2" title={row.source}>
                            <span
                              className={cn(
                                'size-1.5 shrink-0 rounded-full',
                                row.level === 'error' ? 'bg-red' : row.level === 'warning' ? 'bg-orange' : 'bg-ink-3',
                              )}
                            />
                            <span className="sr-only">
                              {row.level === 'error' ? '错误' : row.level === 'warning' ? '警告' : '信息'}
                            </span>
                            <span className="truncate">{row.source}</span>
                          </span>
                          <span className="truncate" title={row.message}>
                            {row.message}
                          </span>
                        </div>
                      ))}
                    </section>
                  </>
                )}

                {overviewSubTab === 'receipts' && (
                  <div className="divide-y divide-line rounded-md border border-line bg-surface px-4">
                    {recentFeedbacks.length === 0 && <p className="py-2.5 text-sm text-ink-2">还没有指令与反馈。</p>}
                    {recentFeedbacks.map((fb) => {
                      const replies = repliesByTarget.get(fb.id) ?? [];
                      const reply = replies.at(-1);
                      return (
                        <article key={fb.id} className="flex flex-wrap justify-between gap-3 py-3 text-sm">
                          <div className="min-w-0 flex-1 basis-60 [overflow-wrap:anywhere]">
                            <h3 className="font-medium">
                              {fb.body.text || (fb.body.winner ? '盲评 · ' + fb.body.winner : fb.body.kind)}
                            </h3>
                            {reply && (
                              <div className="mt-1 text-ink-2">
                                <MarkdownView text={reply.text} />
                              </div>
                            )}
                            <p className="mt-2 text-copy-13 text-ink-3">
                              {formatUnixTime(fb.created)} · {reply ? replyState[reply.state] : '待处理'}
                            </p>
                          </div>
                          <Button variant="outline" size="sm" onClick={() => onHighlightFeedbackInTree(fb.id)}>
                            查看关联
                          </Button>
                        </article>
                      );
                    })}
                  </div>
                )}
                {overviewSubTab === 'memory' && (
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="记忆类别"
                      className={cn(control, 'w-auto')}
                      value={memTrack}
                      onChange={(e) => setMemTrack(e.target.value as typeof memTrack)}
                    >
                      <option value="all">全部记忆</option>
                      {MEMORY_TRACKS.map((item) => (
                        <option key={item.key} value={item.key}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                    {missionNodes.length > 0 && (
                      <select
                        className={cn(control, 'w-auto max-w-48')}
                        value={memNode}
                        aria-label="记忆范围"
                        onChange={(e) => setMemNode(e.target.value)}
                      >
                        <option value="">全部路线</option>
                        {missionNodes.map((n) => (
                          <option key={n.id} value={n.id}>
                            {n.title}
                          </option>
                        ))}
                      </select>
                    )}
                    <input
                      type="search"
                      value={memSearch}
                      onChange={(e) => setMemSearch(e.target.value)}
                      placeholder="搜索记忆…"
                      aria-label="搜索记忆"
                      className={cn(control, 'max-w-xs flex-1 basis-40')}
                    />
                  </div>
                )}
                {overviewSubTab === 'scores' && (
                  <div className="flex flex-col gap-5">
                    <button type="button" onClick={() => onSettings('protocols')}
                      className="self-start text-sm font-medium text-ink-2 hover:text-ink hover:underline">
                      {cohorts.length ? '管理评测协议' : '新建评测协议'} <ArrowUpRight className="inline size-3.5" />
                    </button>
                    {cohorts.length === 0 ? (
                      <div className="py-4 text-copy-13 text-ink-3">当前探索暂无量化评测协议。</div>
                    ) : (
                      [...cohorts].reverse().map((c) => (
                        <div key={c.protocolId} className="flex flex-col gap-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-copy-13">
                            <div className="flex items-center gap-2">
                              <span className="font-medium text-ink">{c.protocol.name}</span>
                              {c.supersededBy && (
                                <span className="rounded-chip bg-red-tint px-1.5 py-0.5 text-label-12 font-medium text-red">
                                  历史协议
                                </span>
                              )}
                            </div>
                            {c.hasMultipleFrontierNoOverallBest && (
                              <span className="text-ink-3">多目标前沿并存 · 无单一最佳</span>
                            )}
                          </div>
                          <div className="overflow-x-auto rounded-md border border-line">
                            <table className="w-full border-collapse text-left text-copy-13 tabular-nums">
                              <thead>
                                <tr className="border-b border-line bg-inset text-ink-3">
                                  <th className="px-3 py-1.5 font-medium">方案节点</th>
                                  <th className="px-3 py-1.5 font-medium">来源</th>
                                  {Object.entries(c.protocol.directions).map(([k, dir]) => (
                                    <th key={k} className="px-3 py-1.5 font-mono font-medium">
                                      {k} {dir === 'max' ? '↑' : '↓'}
                                    </th>
                                  ))}
                                  <th className="px-3 py-1.5 font-medium">状态</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-line-soft bg-surface">
                                {c.entries.map((entry) => {
                                  const nd = missionNodes.find((n) => n.id === entry.nodeId);
                                  return (
                                    <tr
                                      key={entry.scoreEvent.id}
                                      onClick={() => entry.nodeId && inspect(entry.nodeId)}
                                      className="hover:bg-inset cursor-pointer"
                                    >
                                      <td className="px-3 py-2">
                                        <button
                                          type="button"
                                          disabled={!entry.nodeId}
                                          className="text-left font-medium text-ink enabled:hover:underline"
                                        >
                                          {nd?.title || entry.nodeId || '—'}
                                        </button>
                                        <div className="font-mono text-ink-3">{entry.nodeId}</div>
                                      </td>
                                      <td className="px-3 py-2 text-ink-2">
                                        {(
                                          {
                                            evaluator: '程序',
                                            program: '程序',
                                            agent: '模型',
                                            human: '人工',
                                          } as Record<string, string>
                                        )[entry.scoreEvent.body.origin || 'human'] || entry.scoreEvent.body.origin}
                                      </td>
                                      {Object.keys(c.protocol.directions).map((k) => (
                                        <td key={k} className="px-3 py-2 font-mono font-medium text-ink">
                                          {entry.scoreEvent.body.values[k] ?? '—'}
                                        </td>
                                      ))}
                                      <td className="px-3 py-2">
                                        {entry.isFrontier ? (
                                          <StatusPill tone="green">前沿</StatusPill>
                                        ) : entry.scoreEvent.body.passes === false ? (
                                          <StatusPill tone="red">未过门槛</StatusPill>
                                        ) : (
                                          <span className="text-ink-3">对照</span>
                                        )}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
                {overviewSubTab === 'insights' && (
                  <div className="flex flex-col gap-4 text-copy-13">
                    {!insights ? (
                      <p className="py-3 text-ink-3">暂无策略分析。</p>
                    ) : (
                      <>
                        <div className="overflow-x-auto rounded-md border border-line">
                          <table className="w-full min-w-max border-collapse text-left tabular-nums">
                            <thead>
                              <tr className="border-b border-line bg-inset text-ink-3">
                                <th className="px-3 py-1.5 font-medium">来源 / 策略</th>
                                <th className="px-3 py-1.5 font-medium">想法</th>
                                <th className="px-3 py-1.5 font-medium">机制</th>
                                <th className="px-3 py-1.5 font-medium">节点</th>
                                <th className="px-3 py-1.5 font-medium">运行/已评</th>
                                <th className="px-3 py-1.5 font-medium">保留/淘汰</th>
                                <th className="px-3 py-1.5 font-medium">前沿</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-line-soft bg-surface">
                              {insights.strategies.map((st, idx) => (
                                <tr key={idx} className="hover:bg-inset">
                                  <td className="px-3 py-2 text-ink">
                                    <span className="font-mono">{st.provider}</span> · {st.strategy}
                                    {st.perspective ? ` (${st.perspective})` : ''}
                                  </td>
                                  <td className="px-3 py-2 font-mono">{st.counts.ideas}</td>
                                  <td className="px-3 py-2 font-mono">{st.counts.mechanisms}</td>
                                  <td className="px-3 py-2 font-mono">{st.counts.nodes}</td>
                                  <td className="px-3 py-2 font-mono">
                                    {st.counts.runs}/{st.counts.scored}
                                  </td>
                                  <td className="px-3 py-2 font-mono">
                                    <span className="text-green">{st.counts.kept}</span>/
                                    <span className="text-red">{st.counts.rejected}</span>
                                  </td>
                                  <td className="px-3 py-2 font-mono font-medium text-ink">
                                    {st.counts.frontier_scores}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                        {insights.unexplored.length > 0 && (
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-ink">待探索想法：</span>
                            {insights.unexplored.map((uid) => (
                              <span
                                key={uid}
                                className="rounded-chip border border-line bg-inset px-2 py-0.5 text-ink-2"
                              >
                                {snapshot.ideas.find((idea) => idea.id === uid)?.body.text || uid}
                              </span>
                            ))}
                          </div>
                        )}
                        {insights.preferences.length > 0 && (
                          <div className="flex flex-col gap-1.5 border-t border-line pt-3">
                            <span className="font-medium text-ink">提取的暂定偏好</span>
                            {insights.preferences.map((pref) => (
                              <div key={pref.candidate} className="flex items-center justify-between gap-2">
                                <span className="text-ink-2">
                                  <code className="font-mono text-ink">{pref.candidate}</code> · 胜出 {pref.wins}/
                                  {pref.comparisons}
                                </span>
                                {pref.evidence[0] && (
                                  <button
                                    type="button"
                                    onClick={() => void handleRevokePreference(pref.candidate, pref.evidence)}
                                    disabled={busyId === pref.candidate}
                                    className="text-red hover:underline cursor-pointer"
                                  >
                                    作废
                                  </button>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
                {overviewSubTab === 'memory' && (
                  <div className="divide-y divide-line rounded-md border border-line bg-surface px-4">
                    {filteredMemory.length === 0 ? (
                      <p className="py-3 text-copy-13 text-ink-3">暂无记忆条目</p>
                    ) : (
                      filteredMemory.map((m) => (
                        <div key={m.id} className="flex items-start justify-between gap-3 py-3 text-copy-13">
                          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <p className="text-copy-14 text-ink">{m.body.text}</p>
                            <span className="text-ink-3">
                              {memoryName[m.body.kind]}
                              {m.body.applies ? ` · ${m.body.applies}` : ''}
                              {m.body.node ? ` · @${m.body.node}` : ''}
                            </span>
                          </div>
                          {snapshot.memory.some((entry) => entry.id === m.id) && (
                            <div className="flex shrink-0 items-center gap-2 text-ink-3">
                              <button
                                type="button"
                                onClick={() => {
                                  setCorrectingMem(m);
                                  setCorrectText(m.body.text);
                                }}
                                className="flex size-8 cursor-pointer items-center justify-center rounded-chip hover:bg-hover hover:text-ink"
                                aria-label="纠正"
                              >
                                <RotateCcw className="size-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={busyId === m.id}
                                onClick={() => handleWithdrawMemory(m)}
                                className="hover:text-red cursor-pointer"
                                aria-label="撤回"
                              >
                                <Undo2 className="size-3.5" />
                              </button>
                            </div>
                          )}
                        </div>
                      ))
                    )}
                    {correctingMem && (
                      <div className="flex flex-wrap items-center gap-2 pt-3 text-copy-13">
                        <input
                          type="text"
                          aria-label="纠正内容"
                          value={correctText}
                          onChange={(e) => setCorrectText(e.target.value)}
                          className="h-7 min-w-[240px] flex-1 rounded-chip border border-line px-2"
                        />
                        <Button size="sm" onClick={handleSaveCorrection} disabled={busyId === correctingMem.id}>
                          保存
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setCorrectingMem(null)}>
                          取消
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </section>
          </>
        )}
      </div>

      {historyOpen && (
        <BriefDialog title={project?.name || '全部目标'} close={() => setHistoryOpen(false)}>
          {project && (
            <p className="mb-4 text-copy-13 text-ink-3">
              {missions.length} 个目标 · {project.ideas.length} 个想法 · {project.artifacts.length} 件产物 ·{' '}
              {project.scores.length} 次评分
            </p>
          )}
          {otherDecisions.length > 0 && (
            <div className="mb-5">
              <h3 className="mb-2 text-heading-14">其他目标待你决定</h3>
              {otherDecisions.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  className="flex w-full cursor-pointer items-center justify-between gap-3 border-b border-line py-3 text-left hover:bg-inset"
                  onClick={() => {
                    setHistoryOpen(false);
                    onSelectMission(d.mission);
                  }}
                >
                  {d.body.text} <ChevronRight className="size-4 shrink-0" />
                </button>
              ))}
            </div>
          )}
          <div className="divide-y divide-line">
            {missions.map((m) => (
              <button
                key={m.id}
                type="button"
                className="flex w-full cursor-pointer items-center justify-between gap-4 py-3 text-left hover:bg-inset"
                onClick={() => {
                  setHistoryOpen(false);
                  onSelectMission(m.id);
                }}
              >
                <span className="flex min-w-0 flex-col gap-1">
                  <span className="line-clamp-2">{m.spec.goal}</span>
                  <span className="text-copy-13 text-ink-3">
                    {formatUnixTime(m.changed)} · {modeName[m.spec.mode]}
                  </span>
                </span>
                {activeMissionId === m.id ? (
                  <Check className="size-4 shrink-0" aria-label="当前目标" />
                ) : (
                  <span className="shrink-0 text-copy-13 text-ink-3">
                    {m.state === 'active' ? '已启用' : MISSION_STATE_META[m.state]?.label || m.state}
                  </span>
                )}
              </button>
            ))}
          </div>
          <Button
            variant="outline"
            className="mt-4 w-full"
            onClick={() => {
              setHistoryOpen(false);
              onOpenNewMission();
            }}
          >
            <Plus className="size-4" />
            新建目标
          </Button>
        </BriefDialog>
      )}

      {newVersion&&<VersionForm nodes={missionNodes} goal={mission.spec.goal} onExecute={onExecuteAction}
        onClose={()=>setNewVersion(false)} onCreated={id=>{setNewVersion(false);onSelectNode?.(id);setOverviewSubTab('results')}}/>}
      {selectedSummary && (
        <BriefDialog wide title={mission.spec.goal} close={() => setSelectedRouteId(null)}>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <select aria-label="切换方案版本" value={selectedSummary.node.id} onChange={e=>inspect(e.target.value)}
              className="h-8 min-w-0 max-w-full truncate rounded-md border border-line bg-surface px-2 text-sm font-medium">
              {missionNodes.map(node=><option key={node.id} value={node.id}>{node.title}</option>)}
            </select>
            <StatusPill tone={selectedSummary.status.tone} className="mr-auto">
              {selectedSummary.status.label}
            </StatusPill>
            <Button size="sm" variant="outline" onClick={() => onJumpToNode(selectedSummary.node.id)}>
              <GitBranch className="size-4" />
              演化树
            </Button>
            {missionNodes.length > 1 && (
              <Button
                size="sm"
                onClick={() => {
                  const other = missionNodes.find((n) => n.id !== selectedSummary.node.id);
                  if (other) onJumpToCompare(selectedSummary.node.id, other.id, false);
                }}
              >
                <GitCompare className="size-4" />
                对照版本
              </Button>
            )}
          </div>
          <div className="flex flex-col gap-5">
            {/* Metadata & Contributions & Latest Metrics */}
            <div className="flex flex-col gap-2 border-b border-line pb-4 text-copy-14">
              <div className="flex flex-wrap items-center gap-3 text-copy-13 text-ink-2">
                <span className="font-mono text-ink-3">{selectedSummary.node.id}</span>
                {selectedSummary.node.parent && <span className="font-mono">来自 {selectedSummary.node.parent}</span>}
                {Object.entries(selectedSummary.node.contributions || {}).map(([src, note]) => (
                  <span key={src} className="text-accent-ink">
                    + <code className="font-mono">{src}</code>（{note}）
                  </span>
                ))}
              </div>
              {selectedSummary.node.bet && <p className="text-ink">假设：{selectedSummary.node.bet}</p>}
              {selectedSummary.node.verdict && <MarkdownView text={selectedSummary.node.verdict} />}

              {selectedSummary.scores.length>1 ? <div className="grid gap-1">
                <div className="flex items-center justify-between gap-2 text-copy-13">
                  <span className="text-ink-2">{scoreCoverage(selectedSummary.scores)}</span>
                  <Button size="sm" variant="ghost" onClick={onEvaluations}>评测矩阵 <ArrowUpRight size={14}/></Button>
                </div>
                <div className="max-h-48 divide-y divide-line overflow-auto">
                  {[...selectedSummary.scores].reverse().map(({id,body})=>{
                    const job=jobs.get(body.run);
                    const proto=cohorts.find(c=>c.protocolId===body.protocol);
                    return <button key={id} type="button" onClick={()=>onRun(body.run)}
                      className="flex w-full items-center gap-2 rounded-sm px-2 py-2 text-left text-copy-13 hover:bg-hover">
                      <span className="min-w-0 flex-1 truncate">{runLabel(job)||proto?.protocol.name||body.run}</span>
                      <span className="tabular-nums">{firstMetric(body)||body.text}</span><ChevronRight size={14}/>
                    </button>;
                  })}
                </div>
              </div> : selectedSummary.scores.length > 0 && (
                <div className="flex flex-wrap items-center gap-4 pt-1 text-copy-14 tabular-nums">
                  {Object.entries(selectedSummary.scores[selectedSummary.scores.length - 1].body.values || {}).map(
                    ([k, v]) => (
                      <span key={k} className="text-ink-2">
                        {metricName(k)} <strong className="font-semibold text-ink">{metricValue(k,v)}</strong>
                      </span>
                    ),
                  )}
                </div>
              )}
            </div>

            {/* Inline Artifact Workbench (tabbed switcher across SVG charts, Markdown, CSV, local submission) */}
            {selectedSummary.artifacts.length > 0 && (
              <div className="flex flex-col gap-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  {selectedSummary.artifacts.map((art) => (
                    <button
                      key={art.id}
                      type="button"
                      onClick={() => setActiveArtifactId(art.id)}
                      className={cn(
                        'rounded-chip border px-2.5 py-1 text-copy-13 cursor-pointer transition-colors',
                        activeArtifact?.id === art.id
                          ? 'border-ink bg-ink text-white'
                          : 'border-line bg-surface text-ink-2 hover:bg-hover hover:text-ink',
                      )}
                    >
                      {art.body.label || art.body.name}
                    </button>
                  ))}
                </div>
                {activeArtifact && <ArtifactViewer artifact={activeArtifact} client={client} isDemo={isDemo} />}
              </div>
            )}

            {/* Runs table */}
            <div className="flex flex-col gap-2">
              <h2 className="text-heading-14 text-ink">运行与试跑记录 ({selectedSummary.tasks.length})</h2>
              {selectedSummary.tasks.length === 0 ? (
                <p className="text-copy-13 text-ink-3">暂无运行记录</p>
              ) : (
                <div className="overflow-x-auto border-t border-line">
                  <table className="w-full border-collapse text-left text-copy-13 tabular-nums">
                    <thead>
                      <tr className="border-b border-line text-ink-3">
                        <th className="py-1.5 pr-3 whitespace-nowrap font-medium">任务 ID</th>
                        <th className="py-1.5 pr-3 font-medium">状态</th>
                        <th className="py-1.5 pr-3 font-medium">摘要</th>
                        <th className="py-1.5 text-right font-medium">时间</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line-soft">
                      {selectedSummary.tasks.map((t) => (
                        <tr key={t.id} className="hover:bg-inset">
                          <td className="py-2 pr-3 font-mono text-ink">{t.id}</td>
                          <td className="py-2 pr-3">
                            <StatusPill tone={TASK_STATE_META[t.state].tone}>
                              {TASK_STATE_META[t.state].label}
                            </StatusPill>
                          </td>
                          <td className="py-2 pr-3 text-ink-2">
                            {taskResult(t) || String(t.request?.instruction || '—')}
                          </td>
                          <td className="py-2 text-right font-mono text-ink-3 whitespace-nowrap">
                            {formatUnixTime(t.ended || t.started || t.created)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </BriefDialog>
      )}
      {reportOpen && (
        <BriefDialog title="变化报告" wide close={() => setReportOpen(false)}>
          <div className="mb-4 flex flex-wrap gap-2 border-b border-line pb-4">
            <select
              className={cn(control, 'flex-1 basis-44')}
              aria-label="报告范围"
              value={reportNodeFilter}
              onChange={(e) => setReportNodeFilter(e.target.value)}
            >
              <option value="">全部路线</option>
              {missionNodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.title}
                </option>
              ))}
            </select>
            <select
              className={cn(control, 'w-auto')}
              aria-label="报告时间"
              value={reportSinceMode}
              onChange={(e) => setReportSinceMode(e.target.value as typeof reportSinceMode)}
            >
              <option value="last_visit">自上次查看</option>
              <option value="all">全部时间</option>
            </select>
            <Button
              variant="outline"
              disabled={reportLoading}
              onClick={() => {
                onMarkVisitedNow();
                setReportOpen(false);
              }}
            >
              标为已读
            </Button>
          </div>
          {reportLoading ? <p role="status">正在生成报告…</p> : <MarkdownView text={reportMarkdown} />}
        </BriefDialog>
      )}

    </div>
  );
}
