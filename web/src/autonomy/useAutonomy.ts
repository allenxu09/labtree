import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LabTreeState } from '../types';
import { AutonomyApiError, AutonomyClient, createIdempotencyKey } from './client';
import { applyDemoAction, createDemoBundle, createDemoMission, demoIndex, type DemoBundle } from './demoData';
import type {
  AutonomyCommand,
  AutonomyIndexResponse,
  MissionInsightsResponse,
  MissionSnapshot,
  Provider,
  StartMissionPayload,
  TaskContextResponse,
} from './types';

export type AutonomySseStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'unauthorized'
  | 'error';

const TAB_KEY = 'labtree:autonomy:tab';
const MISSION_KEY = 'labtree:autonomy:mission';

function forgetTab() {
  try {
    sessionStorage.removeItem(TAB_KEY);
    sessionStorage.removeItem(MISSION_KEY);
  } catch { /* Storage disabled */ }
}

const LAST_VISIT_KEY = 'labtree:autonomy:last-visit:v1';

function loadLastVisited(missionKey: string, fallbackSec: number): number {
  try {
    const raw = window.localStorage.getItem(`${LAST_VISIT_KEY}:${missionKey}`);
    if (raw) {
      const n = Number(raw);
      if (Number.isFinite(n) && n > 0) return n;
    }
  } catch {
    // ignore
  }
  return fallbackSec;
}

function saveLastVisited(missionKey: string, sec: number): void {
  try {
    window.localStorage.setItem(`${LAST_VISIT_KEY}:${missionKey}`, String(sec));
  } catch {
    // ignore
  }
}

export function useAutonomy(initialDemo: string | null = null, ready = true) {
  const [fileEvent, setFileEvent] = useState<{kind:'state'|'curves'} | null>(null);
  // Token is ONLY kept in React memory — never in URL, localStorage, sessionStorage, or build env.
  const [token, setToken] = useState<string>('');
  const [mode, setMode] = useState<'live' | 'demo'>(initialDemo?'demo':'live');
  const [demoBundle, setDemoBundle] = useState<DemoBundle>(() => createDemoBundle());

  const [previewClient,setPreviewClient] = useState<AutonomyClient|null>(null);
  const [liveIndex, setLiveIndex] = useState<AutonomyIndexResponse | null>(null);
  const [liveSnapshot, setLiveSnapshot] = useState<MissionSnapshot | null>(null);
  const [liveInsights, setLiveInsights] = useState<MissionInsightsResponse | null>(null);
  const [activeMissionId, setActiveMissionId] = useState<string | null>(()=>initialDemo && !demoBundle.snapshots[initialDemo]
    ? initialDemo.startsWith('mission-demo-sci')?'mission-demo-sci':'mission-demo-bird'
    : initialDemo);
  const generation = useRef(0);
  const request = useRef(0);
  const currentMid = useRef<string | null>(null);

  const [sseStatus, setSseStatus] = useState<AutonomySseStatus>('idle');
  const [sseSeq, setSseSeq] = useState<number>(0);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [lastVisitedSec, setLastVisitedSec] = useState<number>(() =>
    loadLastVisited(initialDemo || 'mission-demo-bird', demoBundle.lastVisitedDefaultSec),
  );

  const sseCursorRef = useRef<number>(0);
  const refreshTimerRef = useRef<number | null>(null);

  const client = useMemo(() => {
    if (mode !== 'live') return null;
    if (!token.trim()) return previewClient;
    return new AutonomyClient({ baseUrl: '/api/autonomy', token });
  }, [mode, token, previewClient]);

  const index: AutonomyIndexResponse = useMemo(() => {
    if (mode === 'demo') return demoIndex(demoBundle, activeMissionId);
    return (
      liveIndex || {
        missions: [],
        providers: [],
        leases: {},
        nodes: [],
      }
    );
  }, [mode, demoBundle, liveIndex, activeMissionId]);

  const snapshot: MissionSnapshot | null = useMemo(() => {
    if (mode === 'demo') {
      if (!activeMissionId) return demoBundle.index.missions[0] ? demoBundle.snapshots[demoBundle.index.missions[0].id] : null;
      return demoBundle.snapshots[activeMissionId] ?? null;
    }
    return liveSnapshot;
  }, [mode, demoBundle, activeMissionId, liveSnapshot]);

  // Update lastVisited when switching missions
  useEffect(() => {
    if (!activeMissionId) return;
    const fallback =
      mode === 'demo'
        ? demoBundle.lastVisitedDefaultSec
        : Math.floor(Date.now() / 1000) - 3600;
    setLastVisitedSec(loadLastVisited(activeMissionId, fallback));
  }, [activeMissionId, mode, demoBundle.lastVisitedDefaultSec]);

  const markVisitedNow = useCallback(() => {
    const nowSec = Math.floor(Date.now() / 1000);
    setLastVisitedSec(nowSec);
    if (activeMissionId) saveLastVisited(activeMissionId, nowSec);
  }, [activeMissionId]);

  const refreshLive = useCallback(
    async (overrideClient?: AutonomyClient, overrideMid?: string | null) => {
      const c = overrideClient ?? client;
      const ticket = ++request.current;
      if (!c) return;
      try {
        const idx = await c.getIndex();
        if (ticket !== request.current) return;
        setLiveIndex(idx);
        setConnectionError(null);
        const targetMid =
          overrideMid !== undefined
            ? overrideMid
            : currentMid.current && (idx.project_chat?.id===currentMid.current || idx.missions.some(m=>m.id===currentMid.current))
              ? currentMid.current
              : idx.project_chat?.id ?? idx.missions[0]?.id ?? null;
        currentMid.current = targetMid;
        try {
          if (targetMid) sessionStorage.setItem(MISSION_KEY, targetMid);
        } catch { /* Storage disabled */ }
        if (targetMid) {
          const [snap, ins] = await Promise.all([
            c.getMission(targetMid),
            c.getInsights(targetMid).catch(() => null),
          ]);
          if (ticket !== request.current) return;
          setActiveMissionId(targetMid);
          setLiveSnapshot(snap);
          setLiveInsights(ins);
          const maxSeq = snap.events.reduce((acc, e) => Math.max(acc, e.seq), 0);
          if (maxSeq > sseCursorRef.current) {
            sseCursorRef.current = maxSeq;
            setSseSeq(maxSeq);
          }
        } else {
          setActiveMissionId(null);
          setLiveSnapshot(null);
          setLiveInsights(null);
        }
      } catch (err) {
        if (ticket !== request.current) return;
        const msg = err instanceof Error ? err.message : '拉取自主探索状态失败';
        setConnectionError(msg);
        throw err;
      }
    },
    [client],
  );

  const connectWithToken = useCallback(
    async (rawToken: string, restoring = false) => {
      const trimmed = rawToken.trim();
      if (!trimmed) return;
      const testClient = new AutonomyClient({baseUrl: '/api/autonomy', token: trimmed});
      const version = ++generation.current;
      const idx = await testClient.getIndex();
      if (version !== generation.current) return;
      sseCursorRef.current = 0;
      setSseSeq(0);
      setLiveSnapshot(null);
      setLiveInsights(null);
      let credential = trimmed;
      if (!restoring) {
        try {
          const tab = await testClient.rememberTab();
          if (version !== generation.current) return;
          sessionStorage.setItem(TAB_KEY, tab);
          credential = tab;
        } catch { /* API-only and non-browser clients can still connect in memory. */ }
      }
      setPreviewClient(null);
      setToken(credential);
      setMode('live');
      setLiveIndex(idx);
      setConnectionError(null);
      const entry = location.pathname==='/' || location.pathname.endsWith('/pulse') || location.pathname.endsWith('/versions');
      let last = entry ? null : new URLSearchParams(location.search).get('goal');
      try { if (!entry && restoring && !last) last = sessionStorage.getItem(MISSION_KEY); } catch { /* Storage disabled */ }
      const projectId = idx.project_chat?.id ?? (idx.providers.length && !idx.preview_plan ? (await testClient.projectChat()).id : null);
      if (version !== generation.current) return;
      currentMid.current = idx.missions.find(m => m.id === last)?.id ?? projectId ?? idx.missions[0]?.id ?? null;
      await refreshLive(testClient, currentMid.current);
    }, [refreshLive],
  );

  const restoreTab = useCallback(async (state?: LabTreeState | null) => {
    if (state?.local_connect && state.project_id) {
      await connectWithToken('Local ' + state.project_id, true);
      return;
    }
    const benchmark = state?.benchmark_preview ? state.project_id : undefined;
    const version=generation.current;
    let tab:string|null=null;
    try { tab=sessionStorage.getItem(TAB_KEY); } catch { /* Optional storage */ }
    if (tab?.startsWith('Session ')) {
      try {
        await connectWithToken(tab, true);
        return;
      } catch (err) {
        if (version+1!==generation.current) return;
        if (err instanceof AutonomyApiError && err.status === 403) forgetTab();
        if (!benchmark) setConnectionError('上次连接已失效。重新连接即可查看已保存的探索。');
      }
    }
    if (!benchmark) return;
    const preview=new AutonomyClient({baseUrl:'/api/benchmark/'+encodeURIComponent(benchmark),token:''});
    currentMid.current=new URLSearchParams(location.search).get('goal');
    setPreviewClient(preview);
    await refreshLive(preview);
  }, [connectWithToken,refreshLive]);

  /** Must be called on project switch or explicit logout: wipes in-memory token, cursor, and snapshot. */
  const resetOnProjectSwitch = useCallback(() => {
    try {
      const tab = sessionStorage.getItem(TAB_KEY);
      if (tab?.startsWith('Session ')) void new AutonomyClient({token: tab}).disconnect().catch(() => {});
    } catch { /* Storage disabled */ }
    forgetTab();
    generation.current++;
    request.current++;
    currentMid.current = null;
    setActiveMissionId(null);
    setMode('live');
    setToken('');
    setPreviewClient(null);
    setLiveIndex(null);
    setLiveSnapshot(null);
    setLiveInsights(null);
    sseCursorRef.current = 0;
    setSseSeq(0);
    setSseStatus('idle');
    setConnectionError(null);
  }, []);

  const enterDemo = useCallback((mid = 'mission-demo-bird') => {
    resetOnProjectSwitch();
    setMode('demo');
    setActiveMissionId(demoBundle.snapshots[mid] ? mid : mid.startsWith('mission-demo-sci') ? 'mission-demo-sci':'mission-demo-bird');
  }, [demoBundle.snapshots, resetOnProjectSwitch]);

  // Subscribe to authenticated SSE stream in live mode
  useEffect(() => {
    if (!ready || mode !== 'live' || !client || client.preview) {
      setSseStatus('idle');
      return;
    }
    const controller = new AbortController();
    const version = generation.current;
    client.subscribeEvents({
      initialAfter: sseCursorRef.current,
      onFiles: kind => { if (!controller.signal.aborted) setFileEvent({kind}); },
      signal: controller.signal,
      onStatus: (st, detail) => {
        if (version !== generation.current || controller.signal.aborted) return;
        setSseStatus(st);
        if (detail) setConnectionError(detail);
        else if (st === 'connected') setConnectionError(null);
      },
      onEvent: (ev) => {
        if (version !== generation.current || controller.signal.aborted) return;
        if (ev.seq > sseCursorRef.current) {
          sseCursorRef.current = ev.seq;
          setSseSeq(ev.seq);
        }
        // Coalesce burst events for the same mission into one snapshot refresh
        if (refreshTimerRef.current) window.clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = window.setTimeout(() => {
          if (generation.current !== version) return;
          void refreshLive(client).catch(() => {});
        }, 250);
      },
    });
    return () => {
      controller.abort();
      if (refreshTimerRef.current) window.clearTimeout(refreshTimerRef.current);
    };
  }, [mode, client, refreshLive, ready]);

  const selectMission = useCallback(
    async (mid: string) => {
      currentMid.current = mid;
      setActiveMissionId(mid);
      setLiveSnapshot(null);
      if (mode === 'live' && client) {
        await refreshLive(client, mid);
      }
    },
    [mode, client, refreshLive],
  );

  const createMission = useCallback(
    async (payload: StartMissionPayload, background: boolean, discussion = false) => {
      if (mode === 'demo') {
        const { next, id } = createDemoMission(demoBundle, payload, !!activeMissionId?.startsWith('mission-demo-sci'));
        setDemoBundle(next);
        setActiveMissionId(id);
        return { id };
      }
      if (!client || client.preview) throw new Error('连接项目后才能创建目标。');
      const version = generation.current;
      const res = await client.createMission({...payload, draft: payload.draft ?? !(background || discussion)}, background, discussion);
      if (version === generation.current) await refreshLive(client, res.id);
      return res;
    },
    [mode, demoBundle, client, refreshLive, activeMissionId],
  );

  const executeAction = useCallback(
    async (cmd: AutonomyCommand, idempotencyKey?: string) => {
      if (!activeMissionId) throw new Error('请先选择一个探索任务');
      if (mode === 'demo') {
        const { next, id } = applyDemoAction(demoBundle, activeMissionId, cmd);
        setDemoBundle(next);
        return { id };
      }
      if (!client || client.preview) throw new Error('连接项目后才能修改记录。');
      const key = idempotencyKey || createIdempotencyKey(cmd.op);
      const version = generation.current;
      const res = await client.postAction(activeMissionId, cmd, key);
      if (version === generation.current) await refreshLive(client);
      return res;
    },
    [activeMissionId, mode, demoBundle, client, refreshLive],
  );

  const configureChat = useCallback(async (provider:Provider,enabled:boolean,launch=true,native=false) => {
    if (!client || client.preview || !activeMissionId) throw new Error('请先连接目标。');
    const version=generation.current;
    const chat=await client.configureChat(activeMissionId,provider,enabled,launch,native);
    if (version!==generation.current || currentMid.current!==activeMissionId) throw new Error('目标已切换。');
    setLiveSnapshot(s=>s?.mission.id===activeMissionId ? {...s,agent_chat:chat} : s);
    return chat;
  },[client,activeMissionId]);

  const startMission = useCallback(async (mid: string) => {
    if (mode === 'demo') {
      const result = applyDemoAction(demoBundle, mid, {op:'control', action:'resume'});
      setDemoBundle(result.next);
      return;
    }
    if (!client || client.preview) throw new Error('连接项目后才能启动任务。');
    const version = generation.current;
    await client.startMission(mid);
    if (version === generation.current) await refreshLive(client,mid);
  }, [client,mode,demoBundle,refreshLive]);

  const fetchReport = useCallback(
    async (opts?: { node?: string | null; since?: number }) => {
      if (!activeMissionId) return '当前没有活动探索。';
      if (mode === 'demo') {
        const snap = demoBundle.snapshots[activeMissionId];
        if (!snap) return '未找到演示数据。';
        const lines = [
          `# ${snap.mission.spec.goal}  [演示数据]`,
          '',
          `探索 ${snap.mission.id} · 状态 ${snap.mission.state} · 模式 ${snap.mission.spec.mode}`,
          `共 ${snap.ideas.length} 个活跃想法（${Object.keys(snap.mechanisms).length} 类机制），${snap.tasks.length} 次任务执行，${snap.pending.length} 项待决定。`,
          '',
          '## 路线与执行摘要',
          ...snap.tasks
            .filter((t) => !opts?.node || t.node === opts.node)
            .map((t) => `- [${t.id}] ${t.node || '项目'} · ${t.state} · ${t.summary}`),
          '',
          '## 关键证据与反馈',
          ...snap.events
            .filter(
              (e) =>
                ['score', 'verdict', 'feedback', 'reply', 'decision', 'memory'].includes(e.kind) &&
                (!opts?.since || e.created >= opts.since),
            )
            .map((e) => `- [${e.id}] (${e.kind}) ${String((e.body as Record<string, unknown>).text || (e.body as Record<string, unknown>).reason || JSON.stringify(e.body))}`),
        ];
        return lines.join('\n');
      }
      if (!client || client.preview) throw new Error('连接项目后才能修改记录。');
      const res = await client.getReport(activeMissionId, opts);
      return res.markdown;
    },
    [activeMissionId, mode, demoBundle, client],
  );

  const inspectTaskContext = useCallback(
    async (taskId: string): Promise<TaskContextResponse> => {
      if (mode === 'demo') {
        return (
          demoBundle.taskContexts[taskId] || {
            prompt: null,
            sent: false,
            revision: null,
          }
        );
      }
      if (!client || client.preview) throw new Error('连接项目后才能修改记录。');
      return client.getTaskContext(taskId);
    },
    [mode, demoBundle.taskContexts, client],
  );

  return {
    mode,
    client,
    preview: !!client?.preview,
    hasToken: Boolean(token),
    localConnect: token.startsWith('Local '),
    sseStatus,
    sseSeq,
    fileEvent,
    connectionError,
    index,
    snapshot,
    insights: mode === 'live' ? liveInsights : null,
    activeMissionId,
    lastVisitedSec,
    markVisitedNow,
    connectWithToken,
    restoreTab,
    resetOnProjectSwitch,
    enterDemo,
    refreshLive: () => refreshLive().catch(() => {}),
    startMission,
    selectMission,
    createMission,
    executeAction,
    configureChat,
    fetchReport,
    inspectTaskContext,
  };
}
