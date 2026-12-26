import { nodesForGoal } from './autonomy/lineage';
import { demoGoal, demoUrl } from './autonomy/demoData';
import { MotionConfig } from 'motion/react';
import { useAppearance } from './lib/theme';
import { SectionTabs } from './components/ui/controls';
import { ConversationView } from './components/autonomy/ConversationView';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Eye, SlidersHorizontal, Plus } from 'lucide-react';
import { AgentLink } from './components/autonomy/AgentLink';
import { LogView } from './components/autonomy/LogView';
import { TaskView } from './components/autonomy/TaskView';
import { WorkspaceHeader } from './components/autonomy/WorkspaceHeader';
import { OpenProject, Welcome } from './components/autonomy/Welcome';
import { OrchestratePanel, type OrchestratePreset } from './components/autonomy/OrchestratePanel';
import {
  createNode,
  createProject,
  fetchBrief,
  fetchGpu,
  fetchNodeCurves,
  fetchPaper,
  fetchProjects,
  fetchState,
  setMetricSmooth,
  switchProject,
  triggerRsync,
  updateNodeStatus,
} from './api';
import { previewControlBlastRadius, type ControlBlastRadius } from './autonomy/lineage';
import type { ControlAction, ExplorationScope, TaskRow } from './autonomy/types';
import { useAutonomy } from './autonomy/useAutonomy';
import { CausalTreeView } from './components/autonomy/CausalTreeView';
import { CommandPalette, type PaletteItem } from './components/autonomy/CommandPalette';
import { CompareStudio } from './components/autonomy/CompareStudio';
import { ConnectDialog } from './components/autonomy/ConnectionBar';
import { ControlConfirmModal } from './components/autonomy/ControlConfirmModal';
import { ExecutionBar } from './components/autonomy/ExecutionBar';
import { MissionForm } from './components/autonomy/MissionForm';
import { ProtocolSettings } from './components/autonomy/ProtocolSettings';
import { PulseView } from './components/autonomy/PulseView';
import { BriefModal } from './components/BriefModal';
import { GpuPopover } from './components/GpuPopover';
import { NewNodeModal } from './components/NewNodeModal';
import { NewProjectModal } from './components/NewProjectModal';
import { SessionsPanel } from './components/SessionsPanel';
import { ProjectSettings, type ProjectTab } from './components/SettingsModal';
import { NodePicker, SidebarSeriesSection, type NavView, type SeriesMode } from './components/Sidebar';
import { StatusModal } from './components/StatusModal';
import { StorylinePaperView } from './components/StorylinePaperView';
import { SwanCharts } from './components/SwanCharts';
import { SwanOverview } from './components/SwanOverview';
import { CollaborationPanel } from './components/CollaborationPanel';
import { Button } from './components/ui/button';
import { pickDistinctColor } from './lib/colors';
import { publishHoverReadout } from './lib/hoverStore';
import { loadUserPrefs, saveUserPrefs, type UserPrefs } from './lib/prefs';
import { buildRouteUrl, parseLocation, toProjectSlug } from './lib/router';
import {
  loadCustomSeriesColors,
  loadHiddenSeries,
  loadProjectUiState,
  loadSeriesColors,
  loadSidebarOpen,
  patchProjectUiState,
  saveCustomSeriesColors,
  saveHiddenSeries,
  saveSeriesColors,
  saveSidebarOpen,
} from './lib/uiState';
import { cn } from './lib/utils';
import type {
  BriefAudience,
  BriefResponse,
  CurveResponse,
  GpuProbeResponse,
  LabTreeState,
  NodeStatus,
  PaperOverviewResponse,
  ProjectEntry,
  ProjectsResponse,
  SignalKind,
} from './types';

type SettingsTab = 'mission' | 'protocols' | ProjectTab;
const sections = {mission:'目标设置', protocols:'评测协议', project:'项目资料', display:'视图偏好', gpu:'监控与同步', doctor:'诊断'};
const formPages: NavView[] = ['settings', 'new-mission', 'dispatch'];

export default function App() {
  const initialRouteRef = useRef(parseLocation());
  const initialExample = initialRouteRef.current.projectSlug === 'example'
    ? demoGoal(location.search)
    : null;
  const routeHydratedRef = useRef(false);
  const projectSlugSwitchedRef = useRef(false);

  const [state, setState] = useState<LabTreeState | null>(null);
  const [legacyChecked, setLegacyChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(initialRouteRef.current.nodeId);
  const [prefs, setPrefs] = useState<UserPrefs>(() => loadUserPrefs());
  const { reducedMotion } = useAppearance(prefs);
  const [nav, setNav] = useState<NavView>(() => {
    if (initialRouteRef.current.tab) return initialRouteRef.current.tab;
    const dt = loadUserPrefs().defaultTab;
    return dt === 'explore' || dt === 'overview' || dt === 'charts' || dt === 'storyline'
      ? dt
      : 'pulse';
  });

  // Autonomy workspace state (Scheme A default + Scheme B causal graph + Compare Studio)
  const autonomy = useAutonomy(initialExample);
  const [demoNode, setDemoNode] = useState<string | null>(initialExample ? initialRouteRef.current.nodeId : null);
  const [showLauncher, setShowLauncher] = useState(false);
  const [onboarding, setOnboarding] = useState<ProjectsResponse['onboarding']>();
  const [connectOpen,setConnectOpen] = useState(false);
  const [openProject,setOpenProject] = useState(false);
  const [orchestrate,setOrchestrate] = useState<OrchestratePreset|null>(null);
  const [scope,setScope] = useState<ExplorationScope>();
  const demo = autonomy.mode === 'demo';
  const projectTitle = autonomy.index.project?.name ?? state?.config.name ?? '';
  const [startError, setStartError] = useState('');
  const pickNode = demo ? setDemoNode : setSelectedId;
  const activeNodeId = demo ? demoNode : selectedId;
  const [highlightedFeedbackId, setHighlightedFeedbackId] = useState<string | null>(null);
  const [compareInit, setCompareInit] = useState<{ left: string | null; right: string | null; blind?: boolean }>({
    left: null,
    right: null,
    blind: false,
  });
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('mission');
  const returnTab = useRef<NavView>('pulse');
  const [filterHost, setFilterHost] = useState<HTMLDivElement|null>(null);
  const previousPage = useRef<NavView>('pulse');
  const compact = prefs.compactNavigation;
  const [attachOpen,setAttachOpen] = useState(false);
  const [leadOpen, setLeadOpen] = useState(false);
  const [leadPinned, setLeadPinned] = useState(false);
  const [messageTask, setMessageTask] = useState<TaskRow|null>(null);
  const [initialTask, setInitialTask] = useState<string|null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [pendingControl, setPendingControl] = useState<{
    action: ControlAction;
    scope?: { node?: string | null; task?: string | null };
    preview: ControlBlastRadius;
  } | null>(null);
  const [controlBusy, setControlBusy] = useState(false);
  const [controlError, setControlError] = useState<string | null>(null);
  const [controlReceipt, setControlReceipt] = useState<{ id: string; summary: string } | null>(null);

  // Global Cmd/Ctrl+K command palette shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const find = key === 'f' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey &&
        !(e.target as HTMLElement)?.closest('input,textarea,select,[contenteditable]');
      if (e.repeat || e.isComposing || document.querySelector('dialog[open]:not(.lt-search),[role="dialog"]')) return;
      if (find || ((e.metaKey || e.ctrlKey) && key === 'k')) {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  const [expandedChartKey, setExpandedChartKey] = useState<string | null>(
    initialRouteRef.current.chartKey,
  );
  const [sidebarOpen, setSidebarOpen] = useState(loadSidebarOpen);
  const [paper, setPaper] = useState<PaperOverviewResponse | null>(null);
  const [paperLoading, setPaperLoading] = useState(false);
  const [newNodeParentId, setNewNodeParentId] = useState<string | null>(null);
  const [curves, setCurves] = useState<CurveResponse | null>(null);
  const [curvesLoading, setCurvesLoading] = useState(false);
  const [seriesMode, setSeriesMode] = useState<SeriesMode>(() => loadUserPrefs().defaultSeriesMode);

  const handleChangePrefs = (next: UserPrefs) => {
    setPrefs(next);
    saveUserPrefs(next);
    if (next.defaultSeriesMode !== prefs.defaultSeriesMode) {
      setSeriesMode(next.defaultSeriesMode);
    }
  };
  const [focusedIds, setFocusedIds] = useState<Set<string> | null>(null);
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(new Set());
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const [gpu, setGpu] = useState<GpuProbeResponse | null>(null);
  const [gpuLoading, setGpuLoading] = useState(false);
  const [rsyncBusy, setRsyncBusy] = useState(false);
  const [rsyncMsg, setRsyncMsg] = useState<string | null>(null);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [statusModalOpen, setStatusModalOpen] = useState(false);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [newNodeOpen, setNewNodeOpen] = useState(false);
  const [projects, setProjects] = useState<ProjectEntry[]>([]);
  const [previewBrief, setPreviewBrief] = useState<BriefResponse | null>(null);

  // Fingerprints to skip identical re-renders during silent background hot-reload
  const stateSigRef = useRef<string>('');
  const curvesSigRef = useRef<string>('');
  const paperSigRef = useRef<string>('');
  const gpuSigRef = useRef<string>('');
  const curveRequest = useRef(0);
  const lastCurvesNodeRef = useRef<string | null>(null);

  const pushOrReplaceUrl = useCallback(
    (
      opts: {
        projectName: string;
        tab: NavView;
        nodeId?: string | null;
        chartKey?: string | null;
      },
      mode: 'push' | 'replace' = 'replace',
    ) => {
      const target = buildRouteUrl({
        projectName: opts.projectName,
        tab: opts.tab,
        nodeId: opts.nodeId,
        chartKey: opts.chartKey,
        nosse: initialRouteRef.current.nosse,
      });
      const current = `${window.location.pathname}${window.location.search}`;
      if (current === target) return;
      if (mode === 'push') {
        window.history.pushState(null, '', target);
      } else {
        window.history.replaceState(null, '', target);
      }
    },
    [],
  );

  const loadProjects = useCallback(async () => {
    try {
      const res = await fetchProjects();
      setOnboarding(res.onboarding);
      const list = res.projects || [];
      setProjects(list);
      return list;
    } catch {
      return [] as ProjectEntry[];
    }
  }, []);

  const loadPaper = useCallback(async (silent = false) => {
    if (!silent) setPaperLoading(true);
    try {
      const data = await fetchPaper();
      const sig = JSON.stringify(data);
      if (sig !== paperSigRef.current) {
        paperSigRef.current = sig;
        setPaper(data);
      }
    } catch {
      // ignore
    } finally {
      if (!silent) setPaperLoading(false);
    }
  }, []);

  const loadState = useCallback(
    async (silent = false) => {
      try {
        const data = await fetchState();
        const sig = JSON.stringify(data);
        if (sig !== stateSigRef.current) {
          stateSigRef.current = sig;
          setState(data);
        }
        loadPaper(silent);
        const savedUi = loadProjectUiState(data.config.name);
        if (!routeHydratedRef.current) {
          routeHydratedRef.current = true;
          if (!initialRouteRef.current.tab) {
            if (savedUi.lastTab) setNav(savedUi.lastTab);
            else if (data.nodes.length && loadUserPrefs().defaultTab === 'pulse') setNav('overview');
          }
          if (savedUi.seriesMode) {
            setSeriesMode(savedUi.seriesMode);
          }
        }
        setSelectedId((prev) => {
          if (prev && data.nodes.some((n) => n.id === prev)) return prev;
          if (savedUi.lastNodeId && data.nodes.some((n) => n.id === savedUi.lastNodeId)) {
            return savedUi.lastNodeId;
          }
          return data.active_node_id || data.nodes[data.nodes.length - 1]?.id || null;
        });
        setError(null);
        setLegacyChecked(true);
        return data;
      } catch (err) {
        if (!silent) {
          setError(err instanceof Error ? err.message : String(err));
          setLegacyChecked(true);
        }
        return null;
      }
    },
    [loadPaper],
  );

  const loadGpu = useCallback(async (force = false, silent = false) => {
    if (!silent) setGpuLoading(true);
    try {
      const next = await fetchGpu(force);
      const sig = JSON.stringify(next);
      if (sig !== gpuSigRef.current) {
        gpuSigRef.current = sig;
        setGpu(next);
      }
    } catch {
      // ignore
    } finally {
      if (!silent) setGpuLoading(false);
    }
  }, []);

  const loadCurves = useCallback(
    async (nodeId: string | null, silent = false) => {
      const request = ++curveRequest.current;
      if (!nodeId) {
        curvesSigRef.current = '';
        lastCurvesNodeRef.current = null;
        setCurves(null);
        setCurvesLoading(false);
        return;
      }
      const isNodeSwitch = lastCurvesNodeRef.current !== nodeId;
      if (isNodeSwitch) {
        lastCurvesNodeRef.current = null;
        curvesSigRef.current = '';
        setCurves(null);
        setCurvesLoading(true);
      }
      try {
        const next = await fetchNodeCurves(nodeId);
        if (request !== curveRequest.current) return;
        const sig = JSON.stringify(next);
        if (sig !== curvesSigRef.current || isNodeSwitch) {
          curvesSigRef.current = sig;
          lastCurvesNodeRef.current = nodeId;
          setCurves(next);
        }
      } catch {
        if (request === curveRequest.current && !silent) {
          curvesSigRef.current = '';
          setCurves(null);
        }
      } finally {
        if (request === curveRequest.current) setCurvesLoading(false);
      }
    },
    [],
  );

  const [smoothOverrides, setSmoothOverrides] = useState<Record<string, boolean>>({});

  const handleToggleMetricSmooth = useCallback(
    async (metricKey: string, smooth: boolean) => {
      // Persist locally per project so user override survives even if agent rewrites specs
      setSmoothOverrides((prev) => {
        const next = { ...prev, [metricKey]: smooth };
        if (state?.config?.name) {
          patchProjectUiState(state.config.name, { smoothOverrides: next });
        }
        return next;
      });
      // Optimistically update local curves & state so toggle is 0ms instant
      setCurves((prev) =>
        prev
          ? {
              ...prev,
              available_metrics: prev.available_metrics.map((m) =>
                m.key === metricKey ? { ...m, smooth } : m,
              ),
            }
          : prev,
      );
      setState((prev) =>
        prev
          ? {
              ...prev,
              config: {
                ...prev.config,
                metrics: (prev.config.metrics || []).map((m) =>
                  m.key === metricKey ? { ...m, smooth } : m,
                ),
              },
              nodes: prev.nodes.map((n) => ({
                ...n,
                effective_metrics: (n.effective_metrics || []).map((m) =>
                  m.key === metricKey ? { ...m, smooth } : m,
                ),
              })),
            }
          : prev,
      );
      try {
        await setMetricSmooth(metricKey, smooth, selectedId);
      } catch {
        // local override still preserved even if backend call fails
      }
    },
    [selectedId, state?.config?.name],
  );

  const gpuIntervalMs = Math.max(5, state?.config?.gpu_probe?.interval_seconds || 10) * 1000;

  useEffect(() => {
    let active = true;
    (async () => {
      const [projList, st] = await Promise.all([loadProjects(), loadState(false)]);
      if (!active) return;
      const wantedSlug = initialRouteRef.current.projectSlug;
      if (wantedSlug && wantedSlug !== 'example' && !projectSlugSwitchedRef.current && st && projList.length > 0) {
        projectSlugSwitchedRef.current = true;
        const curSlug = toProjectSlug(st.config.name);
        if (curSlug !== wantedSlug) {
          const match = projList.find(
            (p) =>
              toProjectSlug(p.name) === wantedSlug ||
              toProjectSlug(p.path.split('/').pop() || '') === wantedSlug,
          );
          if (match && match.path !== st.repo_root) {
            autonomy.resetOnProjectSwitch();
            const res = await switchProject(match.path);
            if (!active) return;
            setProjects(res.projects || []);
            stateSigRef.current = '';
            curvesSigRef.current = '';
            paperSigRef.current = '';
            gpuSigRef.current = '';
            routeHydratedRef.current = false;
            await loadState(false);
          }
        }
      }
      if (!initialExample) {
        void autonomy.restoreTab();
        loadGpu(false, false);
      }
    })();
    return () => {
      active = false;
    };
  }, [loadState, loadProjects, loadGpu]);

  // Keep browser URL normalized to /<projectSlug>/<tab>?node=...&chart=...
  useEffect(() => {
    if (!state?.config?.name || demo || showLauncher || (!state.nodes.length && !autonomy.hasToken && nav==='pulse')) return;
    pushOrReplaceUrl(
      {
        projectName: state.config.name,
        tab: nav,
        nodeId: selectedId,
        chartKey: nav === 'charts' ? expandedChartKey : null,
      },
      'replace',
    );
  }, [state?.config?.name, nav, selectedId, expandedChartKey, pushOrReplaceUrl, demo, showLauncher, autonomy.hasToken, state?.nodes.length]);

  // Persist tab & node selection per project
  useEffect(() => {
    if (!state?.config?.name || demo || showLauncher || (!state.nodes.length && !autonomy.hasToken && nav==='pulse')) return;
    patchProjectUiState(state.config.name, {
      ...(!formPages.includes(nav) && { lastTab: nav }),
      ...(selectedId ? { lastNodeId: selectedId } : {}),
    });
  }, [state?.config?.name, nav, selectedId, demo, showLauncher, autonomy.hasToken, state?.nodes.length]);

  // Support browser Back / Forward across tabs, nodes, lightboxes, and projects
  useEffect(() => {
    const onPopState = async () => {
      const parsed = parseLocation();
      if (parsed.projectSlug === 'example') {
        const id = demoGoal(location.search);
        if(!demo || id!==autonomy.activeMissionId) autonomy.enterDemo(id);
        setShowLauncher(false);
        setNav(parsed.tab || 'pulse');
        setDemoNode(parsed.nodeId);
        return;
      }
      if(demo) autonomy.resetOnProjectSwitch();
      setShowLauncher(location.pathname==='/');
      if (parsed.tab) setNav(parsed.tab);
      if (parsed.nodeId) setSelectedId(parsed.nodeId);
      setExpandedChartKey(parsed.chartKey);
      if (parsed.projectSlug && state?.config?.name) {
        const curSlug = toProjectSlug(state.config.name);
        if (curSlug !== parsed.projectSlug && projects.length > 0) {
          const match = projects.find(
            (p) =>
              toProjectSlug(p.name) === parsed.projectSlug ||
              toProjectSlug(p.path.split('/').pop() || '') === parsed.projectSlug,
          );
          if (match && match.path !== state.repo_root) {
            autonomy.resetOnProjectSwitch();
            const res = await switchProject(match.path);
            setProjects(res.projects || []);
            stateSigRef.current = '';
            curvesSigRef.current = '';
            paperSigRef.current = '';
            gpuSigRef.current = '';
            await loadState(false);
            await loadGpu(true, true);
          }
        }
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [state?.config?.name, state?.repo_root, projects, loadState, loadGpu, demo, autonomy.enterDemo, autonomy.resetOnProjectSwitch, autonomy.activeMissionId]);

  useEffect(() => {
    if (demo || !state?.config.gpu_probe) return;
    const t = window.setInterval(() => loadGpu(false, true), gpuIntervalMs);
    return () => window.clearInterval(t);
  }, [loadGpu, gpuIntervalMs, demo, state?.config.gpu_probe]);

  // Real-time SSE live reload: silent in-place diffing (zero loading flash, smooth curve morph)
  useEffect(() => {
    if (demo || !prefs.sseEnabled || window.location.search.includes('nosse=1')) return;
    const es = new EventSource('/api/events');
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as { kind?: string };
        if (msg.kind === 'state') {
          loadState(true);
          loadCurves(selectedId, true);
        } else if (msg.kind === 'curves') {
          loadState(true);
          loadCurves(selectedId, true);
          loadGpu(false, true);
        }
      } catch {
        // ignore
      }
    };
    return () => es.close();
  }, [loadState, loadCurves, loadGpu, selectedId, prefs.sseEnabled, demo]);

  useEffect(() => {
    setHoveredId(null);
    publishHoverReadout(null);
    if (!demo) loadCurves(selectedId, false);
  }, [selectedId, loadCurves, state?.repo_root, demo]);

  useEffect(() => {
    setFocusedIds(null);
  }, [state?.repo_root, selectedId, seriesMode]);

  useEffect(() => {
    if (nav !== 'charts') setFocusedIds(null);
  }, [nav]);

  const activeSeries = useMemo(() => {
    if (!curves) return [];
    if (seriesMode === 'seeds' && curves.run_series && curves.run_series.length > 0) {
      return curves.run_series;
    }
    return curves.series || [];
  }, [curves, seriesMode]);

  // A temporary solo view never writes to the user's saved visibility settings.
  const displayedHidden = useMemo(() => {
    if (!focusedIds) return hiddenIds;
    return new Set(activeSeries.filter((s) => !focusedIds.has(s.id)).map((s) => s.id));
  }, [activeSeries, focusedIds, hiddenIds]);

  const activeSeriesKey = useMemo(
    () => activeSeries.map((s) => s.id).join('|'),
    [activeSeries],
  );

  // Restore user's persisted per-(project, node, seriesMode) curve visibility
  useEffect(() => {
    const projName = state?.config?.name;
    if (!projName || !selectedId || activeSeries.length === 0) return;
    const saved = loadHiddenSeries(projName, selectedId, seriesMode);
    if (saved !== null) {
      const validIds = new Set(activeSeries.map((s) => s.id));
      const pruned = new Set<string>();
      saved.forEach((id) => {
        if (validIds.has(id)) pruned.add(id);
      });
      setHiddenIds(pruned);
    } else if (activeSeries.length > 8) {
      const keep = new Set(activeSeries.slice(0, 6).map((s) => s.id));
      setHiddenIds(new Set(activeSeries.filter((s) => !keep.has(s.id)).map((s) => s.id)));
    } else {
      setHiddenIds(new Set());
    }
  }, [state?.config?.name, selectedId, seriesMode, curves?.source, activeSeriesKey]);

  const [customColors, setCustomColors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!state?.config?.name) return;
    setCustomColors(loadCustomSeriesColors(state.config.name));
  }, [state?.config?.name]);

  const handleChangeSeriesColor = useCallback(
    (seriesId: string, color: string | null) => {
      const projName = state?.config?.name;
      setCustomColors((prev) => {
        const next = { ...prev };
        if (color) next[seriesId] = color;
        else delete next[seriesId];
        if (projName) saveCustomSeriesColors(projName, next);
        return next;
      });
    },
    [state?.config?.name],
  );

  // Sticky + perceptually separated color assignment:
  // 1) User-picked colors win; 2) Existing auto-assigned runs keep their color;
  // 3) Newly seen runs pick the color with max perceptual distance from adjacent & visible runs.
  const colorMap = useMemo(() => {
    const projName = state?.config?.name || '';
    const saved = projName ? loadSeriesColors(projName) : {};
    const m = new Map<string, string>();
    const used = new Set<string>();
    const missingIdx: number[] = [];

    activeSeries.forEach((s, idx) => {
      const chosen = customColors[s.id] || saved[s.id];
      if (chosen) {
        m.set(s.id, chosen);
        used.add(chosen);
      } else {
        missingIdx.push(idx);
      }
    });

    if (missingIdx.length > 0) {
      const nextSaved = { ...saved };
      for (const idx of missingIdx) {
        const s = activeSeries[idx];
        const neighbors: string[] = [];
        for (const offset of [-1, 1, -2, 2]) {
          const nb = activeSeries[idx + offset];
          if (nb) {
            const c = m.get(nb.id);
            if (c) neighbors.push(c);
          }
        }
        const visibleColors: string[] = [];
        for (const other of activeSeries) {
          if (!hiddenIds.has(other.id)) {
            const c = m.get(other.id);
            if (c) visibleColors.push(c);
          }
        }
        const pick = pickDistinctColor(used, neighbors, visibleColors);
        m.set(s.id, pick);
        used.add(pick);
        nextSaved[s.id] = pick;
      }
      if (projName) saveSeriesColors(projName, nextSaved);
    }
    return m;
  }, [state?.config?.name, activeSeries, customColors, hiddenIds]);

  const copyText = useCallback(async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((c) => (c === key ? null : c)), 1800);
    } catch {
      window.prompt('无法访问剪贴板，请手动复制下方内容', text);
    }
  }, []);

  const handleBrief = async (aud: BriefAudience, copy = false) => {
    if (!selectedId) return;
    try {
      const br = await fetchBrief(selectedId, aud);
      if (copy) await copyText('brief', br.markdown);
      else setPreviewBrief(br);
    } catch {
      window.alert('交接内容加载失败，请检查本地服务后重试。');
    }
  };

  const handleSaveStatus = async (
    status: NodeStatus,
    verdict: string,
    signal: SignalKind,
    passCriteria: string,
    eta: string,
  ) => {
    if (!selectedId) return;
    await updateNodeStatus(selectedId, status, verdict, signal, passCriteria, eta);
    await loadState();
  };

  const handleToggleSidebar = useCallback(() => {
    setSidebarOpen((v) => {
      saveSidebarOpen(!v);
      return !v;
    });
  }, []);

  const handleSelectTab = useCallback(
    (nextTab: NavView) => {
      setShowLauncher(false);
      if (formPages.includes(nextTab) && !formPages.includes(nav)) returnTab.current = nav;
      setNav(nextTab);
      if(demo) {
        const target=buildRouteUrl({projectName:'example',tab:nextTab,nodeId:demoNode});
        window.history.pushState(null,'',demoUrl(target,autonomy.activeMissionId));
        return;
      }
      if (nextTab !== 'charts') setExpandedChartKey(null);
      if (state?.config?.name) {
        pushOrReplaceUrl(
          {
            projectName: state.config.name,
            tab: nextTab,
            nodeId: selectedId,
            chartKey: nextTab === 'charts' ? expandedChartKey : null,
          },
          'push',
        );
      }
    },
    [state?.config?.name, selectedId, expandedChartKey, pushOrReplaceUrl,demo,demoNode,autonomy.activeMissionId,nav],
  );

  const handleSelectNode = useCallback(
    (nextNodeId: string) => {
      setSelectedId(nextNodeId);
      if (state?.config?.name) {
        pushOrReplaceUrl(
          {
            projectName: state.config.name,
            tab: nav,
            nodeId: nextNodeId,
            chartKey: nav === 'charts' ? expandedChartKey : null,
          },
          'push',
        );
      }
    },
    [state?.config?.name, nav, expandedChartKey, pushOrReplaceUrl],
  );

  const handleExpandedChartChange = useCallback(
    (nextKey: string | null) => {
      setExpandedChartKey(nextKey);
      if (state?.config?.name) {
        pushOrReplaceUrl(
          {
            projectName: state.config.name,
            tab: nav,
            nodeId: selectedId,
            chartKey: nextKey,
          },
          'push',
        );
      }
    },
    [state?.config?.name, nav, selectedId, pushOrReplaceUrl],
  );

  const handleSeriesModeChange = useCallback(
    (nextMode: SeriesMode) => {
      setSeriesMode(nextMode);
      if (state?.config?.name) {
        patchProjectUiState(state.config.name, { seriesMode: nextMode });
      }
    },
    [state?.config?.name],
  );

  const handleToggleSeries = useCallback(
    (id: string) => {
      if (focusedIds) {
        const next = new Set(focusedIds);
        if (!next.delete(id)) next.add(id);
        setFocusedIds(next.size ? next : null);
        return;
      }
      setHiddenIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        if (state?.config?.name && selectedId) {
          saveHiddenSeries(state.config.name, selectedId, seriesMode, next);
        }
        return next;
      });
    },
    [state?.config?.name, selectedId, seriesMode, focusedIds],
  );

  const focusCurves = (ids: string[]) => {
    if (!ids.length) return;
    setFocusedIds(new Set(ids));
    setHoveredId(null);
    if (nav !== 'charts') handleSelectTab('charts');
  };

  const handleSwitchProject = useCallback(
    async (path: string) => {
      if (!demo && path === state?.repo_root && autonomy.hasToken) {
        setShowLauncher(false);
        setNav('pulse');
        return;
      }
      const res = await switchProject(path);
      autonomy.resetOnProjectSwitch();
      setShowLauncher(false);
      setProjects(res.projects || []);
      stateSigRef.current = '';
      curvesSigRef.current = '';
      paperSigRef.current = '';
      gpuSigRef.current = '';
      lastCurvesNodeRef.current = null;
      setSelectedId(null);
      setCurves(null);
      setExpandedChartKey(null);
      const nextState = await loadState();
      if (nextState) {
        const savedUi = loadProjectUiState(nextState.config.name);
        const nextTab = savedUi.lastTab || (nextState.nodes.length?'overview':'pulse');
        const nextNode =
          (savedUi.lastNodeId && nextState.nodes.some((n) => n.id === savedUi.lastNodeId)
            ? savedUi.lastNodeId
            : nextState.active_node_id || nextState.nodes[nextState.nodes.length - 1]?.id) || null;
        setNav(nextTab);
        if (!nextState.nodes.length && nextTab === 'pulse') setConnectOpen(true);
        setSelectedId(nextNode);
        if (savedUi.seriesMode) setSeriesMode(savedUi.seriesMode);
        pushOrReplaceUrl(
          { projectName: nextState.config.name, tab: nextTab, nodeId: nextNode, chartKey: null },
          'push',
        );
      }
      await loadGpu(true);
    },
    [loadState, loadGpu, autonomy.resetOnProjectSwitch, pushOrReplaceUrl, state?.repo_root, demo, autonomy.hasToken],
  );

  const handleOpenNewProject = useCallback(() => setNewProjectOpen(true), []);
  const handleOpenNewNode = useCallback(() => {
    setNewNodeParentId(selectedId);
    setNewNodeOpen(true);
  }, [selectedId]);

  const handleCreateProject = async (payload: {
    path: string;
    name: string;
    subtitle?: string;
    paper_repo?: string;
    with_agents_md?: boolean;
  }) => {
    const res = await createProject(payload);
    autonomy.resetOnProjectSwitch();
    setShowLauncher(false);
    setNav('pulse');
    setProjects(res.projects || []);
    setSelectedId(null);
    setCurves(null);
    await loadState();
    setConnectOpen(true);
    await loadGpu(true);
  };

  const handleCreateNode = async (payload: {
    id: string;
    title: string;
    parent?: string | null;
    benchmark?: string;
    model?: string;
    bet?: string;
    pass_criteria?: string;
    metrics_source?: string;
  }) => {
    const created = await createNode(payload);
    await loadState();
    await loadProjects();
    setSelectedId(created.id);
    setNav('overview');
  };

  const handleRsync = async () => {
    setRsyncBusy(true);
    setRsyncMsg(null);
    try {
      const res = await triggerRsync();
      setRsyncMsg(res.ok ? '已同步最新曲线与指标' : res.error || '同步失败');
      if (res.ok) {
        await loadState();
        await loadCurves(selectedId);
      }
    } finally {
      setRsyncBusy(false);
    }
  };

  const node = useMemo(
    () => state?.nodes.find((n) => n.id === selectedId) ?? null,
    [state?.nodes, selectedId],
  );
  const parentNode = useMemo(
    () => (node?.parent ? state?.nodes.find((n) => n.id === node.parent) ?? null : null),
    [state?.nodes, node?.parent],
  );
  useEffect(() => {
    if (!state?.config?.name) return;
    const saved = loadProjectUiState(state.config.name).smoothOverrides;
    setSmoothOverrides(saved ? { ...saved } : {});
  }, [state?.config?.name]);

  const tableMetrics = useMemo(
    () => (node?.effective_metrics || state?.config.metrics || curves?.available_metrics || []).filter((m) => m.in_table),
    [node?.effective_metrics, state?.config.metrics, curves?.available_metrics],
  );
  const chartMetrics = useMemo(() => {
    const base = curves?.available_metrics || node?.effective_metrics || state?.config.metrics || [];
    if (Object.keys(smoothOverrides).length === 0) return base;
    return base.map((m) =>
      Object.prototype.hasOwnProperty.call(smoothOverrides, m.key)
        ? { ...m, smooth: smoothOverrides[m.key] }
        : m,
    );
  }, [curves?.available_metrics, node?.effective_metrics, state?.config.metrics, smoothOverrides]);

  const formPage = formPages.includes(nav);
  const isAutonomyView = formPage || nav === 'conversation' || nav === 'pulse' || nav === 'explore' || nav === 'compare' || nav === 'logs' || nav === 'tasks';

  const handleRequestControl = (
    action: ControlAction,
    scope?: { node?: string | null; task?: string | null },
  ) => {
    if (!autonomy.snapshot) return;
    const preview = previewControlBlastRadius(action, autonomy.snapshot, scope);
    setControlError(null);
    setControlReceipt(null);
    setPendingControl({ action, scope, preview });
  };

  const handleConfirmControl = async (note: string) => {
    if (!pendingControl) return;
    setControlBusy(true);
    setControlError(null);
    try {
      const res = await autonomy.executeAction({
        op: 'control',
        action: pendingControl.action,
        node: pendingControl.scope?.node ?? null,
        task: pendingControl.scope?.task ?? null,
        note,
      });
      setControlReceipt({
        id: res.id,
        summary: `已向 ${pendingControl.preview.scopeLabel} 发送 ${pendingControl.action} 指令并记录回执。`,
      });
    } catch (err) {
      setControlError(err instanceof Error ? err.message : '执行控制指令失败');
    } finally {
      setControlBusy(false);
    }
  };

  const handleJumpToAutonomyNode = (nodeId: string) => {
    pickNode(nodeId);
    handleSelectTab('explore');
  };

  const handleJumpToCompare = (leftId: string, rightId: string, blind = false) => {
    if(autonomy.index.nodes.some(n=>n.id===leftId)) pickNode(leftId);
    setCompareInit({ left: leftId, right: rightId, blind });
    handleSelectTab('compare');
  };

  const handleHighlightFeedbackInTree = (feedbackId: string) => {
    setHighlightedFeedbackId(feedbackId);
    handleSelectTab('explore');
  };

  const handlePaletteSelect = (item: PaletteItem) => {
    if (item.page) {
      handleSelectTab(item.page);
    } else if (item.kind === 'decision') {
      handleSelectTab('pulse');
    } else if (item.kind === 'node') {
      if(autonomy.hasToken || demo) handleJumpToAutonomyNode(item.id); else {setSelectedId(item.id);handleSelectTab('overview');}
    } else if (item.kind === 'feedback') {
      handleHighlightFeedbackInTree(item.id);
    } else if (item.kind === 'artifact') {
      setCompareInit((prev) => ({ left: item.id, right: prev.right, blind: false }));
      handleSelectTab('compare');
    } else if (item.kind === 'task') {
      setInitialTask(item.id);
      handleSelectTab('tasks');
    }
  };

  function switchGoal(id: string) {
    if (id === autonomy.activeMissionId) return;
    if (demo) {
      setDemoNode(null);
      window.history.pushState(null,'',demoUrl('/example/pulse',id));
    }
    void autonomy.selectMission(id);
    setNav('pulse');
  }
  function enterExample(id:string) {
    autonomy.enterDemo(id);
    setNav('pulse');
    setDemoNode(null);
    setShowLauncher(false);
    window.history.pushState(null,'',demoUrl('/example/pulse',id));
  }
  function home() {
    if(demo) autonomy.resetOnProjectSwitch();
    setShowLauncher(true);
    setNav('pulse');
    window.history.pushState(null,'','/');
  }
  function createExploration(selected: ExplorationScope = {nodes:[],ideas:[]}) {
    setScope(selected);
    if(!autonomy.hasToken && !demo) setConnectOpen(true);
    else handleSelectTab('new-mission');
  }
  const openSettings = (tab: SettingsTab = 'mission') => {
    setSettingsTab(tab);
    handleSelectTab('settings');
  };
  const openConversation = (task?: string) => {
    setInitialTask(task ?? null);
    handleSelectTab('conversation');
  };
  const openDispatch = (preset: OrchestratePreset = {}) => {
    setOrchestrate(preset);
    handleSelectTab('dispatch');
  };
  const start=async(id:string)=>{
    setStartError('');
    try { await autonomy.startMission(id); } catch(err){setStartError((err as Error).message)}
  };
  const canBrowse = (nav === 'explore' || nav === 'compare') && !!state?.nodes.length;
  const needsConnection = nav !== 'settings' && isAutonomyView && !canBrowse && !demo && !autonomy.hasToken;
  const welcome = showLauncher || needsConnection;
  const currentSection = !autonomy.snapshot && (settingsTab==='mission'||settingsTab==='protocols') ? 'project' : settingsTab;
  const projectNodes = demo || autonomy.hasToken ? autonomy.index.nodes : state?.nodes ?? [];
  const goalNodes = useMemo(() => nodesForGoal(projectNodes, autonomy.snapshot), [projectNodes, autonomy.snapshot]);
  const workspaceNodes = demo ? goalNodes : projectNodes;
  const workerRunning = !!autonomy.index.worker?.running;
  const inResearch = !!state && !isAutonomyView && !welcome;
  const landing = welcome && (showLauncher || !state?.nodes.length);
  const hasDock = !welcome && !!autonomy.snapshot && autonomy.snapshot.mission.state !== 'draft';
  useEffect(() => {
    if (!hasDock || formPage) return;
    const toggle = (e: KeyboardEvent) => {
      if (e.repeat || e.isComposing || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'j') return;
      if (document.querySelector('dialog[open],[role="dialog"]:not(.lt-sheet)')) return;
      e.preventDefault();
      setMessageTask(null);
      setLeadOpen(value => !value);
    };
    window.addEventListener('keydown', toggle);
    return () => window.removeEventListener('keydown', toggle);
  }, [hasDock,formPage]);
  useEffect(() => {
    if (!leadPinned || formPage) setLeadOpen(false);
    setMessageTask(null);
    if (nav !== 'tasks' && nav !== 'conversation') setInitialTask(null);
    if (nav !== 'logs') previousPage.current = nav;
    if (nav !== 'dispatch') setOrchestrate(null);
    if (nav !== 'new-mission') setScope(undefined);
  }, [nav]);
  useEffect(()=>{
    if(!demo) return;
    const target=buildRouteUrl({projectName:'example',tab:nav,nodeId:demoNode});
    window.history.replaceState(null,'',demoUrl(target,autonomy.activeMissionId));
  },[demo,nav,demoNode,autonomy.activeMissionId]);
  useEffect(()=>{
    setCompareInit({left:null,right:null});
    setHighlightedFeedbackId(null);
    setPendingControl(null);
    setOrchestrate(null);
    setMessageTask(null);
    setAttachOpen(false);
    setInitialTask(null);
    setLeadOpen(false);
    setLeadPinned(false);
    setStartError('');
  },[autonomy.activeMissionId,state?.repo_root]);
  useEffect(()=>{document.title=(!landing&&projectTitle?projectTitle+' · ':'')+'LabTree'},[projectTitle,landing]);
  if (!demo && !legacyChecked && !state) return <div className="grid h-dvh place-items-center text-ink-3">正在打开项目…</div>;
  return (
    <MotionConfig reducedMotion={reducedMotion ? 'always' : 'never'}>
    <div data-compact={inResearch ? !sidebarOpen : compact} data-research={inResearch} className={cn('relative flex h-dvh min-w-0 flex-col overflow-hidden bg-page', !landing&&'lt-shell', !prefs.animationsEnabled && 'no-motion')}>
      <WorkspaceHeader
        current={landing?'':projectTitle} path={state?.repo_root} projects={projects} view={nav}
        welcome={landing} autonomy={autonomy}
        onGoal={switchGoal} filterRef={setFilterHost} onBack={()=>handleSelectTab(previousPage.current)}
        compact={inResearch ? !sidebarOpen : compact} onCollapse={inResearch ? handleToggleSidebar : ()=>handleChangePrefs({...prefs,compactNavigation:!compact})}
        researchPanel={inResearch&&<SidebarSeriesSection
          seriesMode={seriesMode}
          onSeriesModeChange={handleSeriesModeChange}
          series={activeSeries}
          hiddenIds={displayedHidden}
          onToggleSeries={handleToggleSeries}
          onSolo={(id) => focusCurves([id])}
          hoveredId={hoveredId}
          onHoverSeries={setHoveredId}
          colorMap={colorMap}
          customColors={customColors}
          onChangeSeriesColor={handleChangeSeriesColor}
          aliases={state.config.aliases}
        />}
        version={inResearch&&<NodePicker nodes={state.nodes} selectedNodeId={selectedId}
          onSelectNode={handleSelectNode} onOpenNewNode={handleOpenNewNode}/>}
        nodeActions={inResearch&&node&&<>
          <button className="lt-menu-item" onClick={()=>createExploration({nodes:[node.id],ideas:[]})}><Plus size={15}/>从这里探索</button>
          <button className="lt-menu-item" onClick={()=>handleBrief('work',true)}>
            {copiedKey==='brief'?<Check size={15}/>:<Copy size={15}/>}{copiedKey==='brief'?'已复制':'复制交接'}
          </button>
          <button className="lt-menu-item" onClick={()=>handleBrief('work')}><Eye size={15}/>预览交接</button>
          <button className="lt-menu-item" onClick={()=>setStatusModalOpen(true)}><SlidersHorizontal size={15}/>更新信号与状态</button>
        </>}
        onExplore={()=>createExploration()} onOrchestrate={openDispatch}
        onAttach={!welcome&&autonomy.snapshot?()=>setAttachOpen(true):undefined}
        leadOpen={leadOpen} onLead={hasDock && !formPage ? ()=>{setMessageTask(null);setLeadOpen(v=>!v)} : undefined}
        onNew={handleOpenNewProject} onOpen={()=>setOpenProject(true)} onConnect={()=>setConnectOpen(true)}
        onProject={handleSwitchProject} onHome={home} onTab={handleSelectTab}
        onSearch={()=>setPaletteOpen(true)} onSettings={()=>openSettings()}
        hasResearch={!!state}
        tools={state&&!demo&&state.config.gpu_probe?
              <GpuPopover
                gpu={gpu}
                aliases={state.config.aliases}
                loading={gpuLoading}
                windowMin={prefs.sparklineWindowMin}
                timezone={prefs.timezone}
                onRefresh={() => loadGpu(true)}
                onRsync={handleRsync}
                rsyncBusy={rsyncBusy}
                rsyncMsg={rsyncMsg}
              />
          :undefined}
      />
      {startError&&<button className="bg-red-tint px-4 py-2 text-red" onClick={()=>setStartError('')}>{startError} ×</button>}
      <div className="relative flex min-h-0 flex-1">
        <div className={cn('flex min-w-0 flex-1 flex-col', (nav==='overview'||nav==='notes')&&'@container/overview')}>
        <main id="workspace" tabIndex={-1} key={nav} className={cn('flex-1 min-h-0 outline-none', (nav === 'explore' || nav === 'pulse' || nav === 'logs')&&!welcome ? 'overflow-hidden' : 'overflow-y-auto')}>
          {welcome&&<Welcome projects={projects} onSelect={handleSwitchProject} onNew={handleOpenNewProject} onOpen={()=>setOpenProject(true)} onExample={enterExample}
            canManage={!!state} project={showLauncher?undefined:state?.nodes.length?projectTitle:undefined}
            onConnect={()=>setConnectOpen(true)} onResearch={state?.nodes.length?()=>handleSelectTab('overview'):undefined}/>}
          {formPage && !welcome && (
            <div className="mx-auto w-full max-w-[860px] px-4 pb-8 sm:px-7">
              {nav === 'settings' && (
                <SectionTabs label="设置分类" className="mb-5 pt-2"
                  options={(Object.keys(sections) as SettingsTab[])
                    .filter(tab=>tab==='mission'||tab==='protocols' ? autonomy.snapshot : !demo && state)
                    .map(value=>({value,label:sections[value]}))}
                  value={currentSection} onChange={setSettingsTab}/>
              )}
              {nav !== 'settings' && <div className="h-6" />}
              {(nav === 'new-mission' || (nav === 'settings' && currentSection === 'mission' && autonomy.snapshot)) && (
                <MissionForm client={autonomy.client} onNew={()=>createExploration()} key={autonomy.activeMissionId ?? 'new'} mission={nav === 'settings' ? autonomy.snapshot?.mission : undefined}
                  scope={scope} index={autonomy.index} ideas={autonomy.snapshot?.ideas}
                  availableProviders={autonomy.index.providers} isDemo={demo} onUpdate={autonomy.executeAction}
                  onCreate={async (payload,background,discussion) => { await autonomy.createMission(payload,background,discussion); }}
                  onClose={() => handleSelectTab('pulse')}/>
              )}
              {nav === 'settings' && currentSection === 'protocols' && autonomy.snapshot &&
                <ProtocolSettings key={autonomy.activeMissionId} snapshot={autonomy.snapshot} index={autonomy.index}
                  isDemo={demo} onExecuteAction={autonomy.executeAction} onBack={() => setSettingsTab('mission')}/>}
              {nav === 'settings' && currentSection !== 'mission' && currentSection !== 'protocols' && !demo && state &&
                <ProjectSettings key={state.repo_root} tab={currentSection} prefs={prefs} onChangePrefs={handleChangePrefs}
                  onClose={() => handleSelectTab(returnTab.current)}
                  onSaved={async () => {await loadState(); await loadProjects(); await loadGpu(true);}}/>}
              {nav === 'dispatch' && (autonomy.snapshot ?
                <OrchestratePanel client={autonomy.client} key={autonomy.activeMissionId} index={autonomy.index} snapshot={autonomy.snapshot}
                  preset={orchestrate} onClose={()=>handleSelectTab(returnTab.current)} isDemo={demo}
                  onSettings={openSettings} onExecuteAction={autonomy.executeAction}/>
                : <Button onClick={()=>createExploration()}>新建目标</Button>)}
            </div>
          )}
          {nav === 'logs' && !welcome && (
            <LogView snapshot={autonomy.snapshot} isDemo={demo} filterHost={filterHost} timezone={prefs.timezone}
              connected={autonomy.sseStatus==='connected'&&!autonomy.connectionError}
              onJumpToNode={handleJumpToAutonomyNode} onBack={()=>handleSelectTab('pulse')}/>
          )}
          {nav === 'conversation' && !welcome && (autonomy.snapshot ?
            <ConversationView key={autonomy.snapshot.mission.id} snapshot={autonomy.snapshot} initialTask={initialTask}
              timezone={prefs.timezone} onNode={handleJumpToAutonomyNode}
              onTask={id=>{setInitialTask(id);handleSelectTab('tasks')}}/>
            : <div className="grid h-full place-content-center"><Button variant="outline" onClick={()=>handleSelectTab('pulse')}>返回简报选择探索</Button></div>)}
          {nav === 'tasks' && !welcome && (autonomy.snapshot ? (
            <TaskView key={autonomy.snapshot.mission.id} snapshot={autonomy.snapshot}
              isDemo={demo} leases={autonomy.index.leases} workerRunning={workerRunning}
              initialTask={initialTask} onConversation={openConversation} onOpenLogs={()=>handleSelectTab('logs')}
              onJumpToNode={handleJumpToAutonomyNode} onInspectContext={autonomy.inspectTaskContext}
              onRequestControl={handleRequestControl} onOrchestrate={openDispatch}
              onMessage={task=>{setLeadOpen(false);setMessageTask(task)}}/>
          ) : <div className="grid h-full place-content-center"><Button variant="outline" onClick={()=>handleSelectTab('pulse')}>返回简报选择探索</Button></div>)}
          {nav === 'pulse' && !welcome && (
            <PulseView
              key={autonomy.activeMissionId}
              missions={autonomy.index.missions}
              activeMissionId={autonomy.activeMissionId}
              onSelectMission={switchGoal}
              project={autonomy.index.project}
              workerRunning={workerRunning}
              onStart={start}
              onResume={()=>handleRequestControl('resume')}
              onSelectNode={pickNode}
              onOpenNewMission={() => createExploration()}
              onOpenLogs={()=>handleSelectTab('logs')}
              snapshot={autonomy.snapshot}
              insights={autonomy.insights}
              nodes={goalNodes}
              onSettings={openSettings}
              client={autonomy.client}
              isDemo={autonomy.mode === 'demo'}
              lastVisitedSec={autonomy.lastVisitedSec}
              onMarkVisitedNow={autonomy.markVisitedNow}
              onExecuteAction={autonomy.executeAction}
              onFetchReport={autonomy.fetchReport}
              onJumpToNode={handleJumpToAutonomyNode}
              onJumpToCompare={handleJumpToCompare}
              onHighlightFeedbackInTree={handleHighlightFeedbackInTree}
            />
          )}

          {nav === 'explore' && !welcome && (
            <CausalTreeView
              nodes={workspaceNodes}
              snapshot={autonomy.snapshot}
              client={autonomy.client}
              isDemo={autonomy.mode === 'demo'}
              lastVisitedSec={autonomy.lastVisitedSec}
              selectedNodeId={workspaceNodes.find(n=>n.id===activeNodeId)?.id || workspaceNodes[0]?.id || null}
              onSelectNode={pickNode}
              onConversation={openConversation}
              onExplore={createExploration}
              onOrchestrate={openDispatch}
              highlightedFeedbackId={highlightedFeedbackId}
              onHighlightFeedback={setHighlightedFeedbackId}
              onJumpToCompare={handleJumpToCompare}
              onExecuteAction={autonomy.executeAction}
            />
          )}

          {nav === 'compare' && !welcome && (
            <CompareStudio
              key={autonomy.activeMissionId}
              onChooseNode={pickNode}
              onOpenTree={()=>handleSelectTab('explore')}
              nodes={goalNodes}
              snapshot={autonomy.snapshot}
              client={autonomy.client}
              isDemo={autonomy.mode === 'demo'}
              initialLeftId={compareInit.left ?? activeNodeId}
              initialRightId={compareInit.right}
              initialBlind={compareInit.blind}
              onExecuteAction={autonomy.executeAction}
              onHighlightFeedbackInTree={handleHighlightFeedbackInTree}
              onJumpToNode={handleJumpToAutonomyNode}
            />
          )}

          {!isAutonomyView && !state && (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-6 py-20 text-center">
              <div className="text-[15px] font-medium text-ink">
                当前未连接到科研版后端（/api/state）
              </div>
              <p className="max-w-md text-[12.5px] text-ink-2">
                {error || '若你启动的是独立自主探索服务（./examples/preview autonomy serve），请使用顶栏「简报 / 图谱与想法 / 对照台」；如需科研视图共存，请运行 ./examples/preview ui --port 8876 --no-open。'}
              </p>
              <Button size="sm" onClick={() => handleSelectTab('pulse')}>
                返回自主探索简报
              </Button>
            </div>
          )}

          {!isAutonomyView && state && node && (
            <div key={JSON.stringify([state.repo_root, node.id])} hidden={nav !== 'overview'} className="h-full overflow-y-auto bg-white">
              <SwanOverview
                node={node}
                tableMetrics={tableMetrics}
                curves={lastCurvesNodeRef.current === node.id ? curves : null}
                activeSeries={activeSeries}
                onFocusCurves={focusCurves}
                gpu={gpu}
                colorMap={colorMap}
                aliases={state.config.aliases}
                defaultDiffOnly={prefs.defaultDiffOnly}
              />
            </div>
          )}
          {!isAutonomyView && state && (nav === 'storyline' ? (
            <StorylinePaperView
              projectName={state.config.name}
              nodes={state.nodes}
              activeNodeId={selectedId}
              gpu={gpu}
              paper={paper}
              paperLoading={paperLoading}
              aliases={state.config.aliases}
              onRefresh={() => {
                loadPaper();
                loadState();
              }}
              onOpenSettings={() => openSettings('project')}
              onOpenPaperBrief={() => handleBrief('paper')}
              onSelectNode={handleSelectNode}
              onOpenOverview={(nid) => {
                setSelectedId(nid);
                setNav('overview');
                pushOrReplaceUrl(
                  { projectName: state.config.name, tab: 'overview', nodeId: nid, chartKey: null },
                  'push',
                );
              }}
              onOpenCharts={(nid) => {
                setSelectedId(nid);
                setNav('charts');
                pushOrReplaceUrl(
                  { projectName: state.config.name, tab: 'charts', nodeId: nid, chartKey: null },
                  'push',
                );
              }}
              onNewBranch={(pid) => {
                setNewNodeParentId(pid);
                setNewNodeOpen(true);
              }}
            />
          ) : !node ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-6 py-20 text-center">
              <div className="text-[15px] font-medium text-[#374151]">当前项目还没有版本节点</div>
              <Button
                onClick={() => {
                  setNewNodeParentId(null);
                  setNewNodeOpen(true);
                }}
              >
                创建第一个版本节点
              </Button>
            </div>
          ) : nav === 'charts' ? (
            <SwanCharts
              projectName={state.config.name}
              metrics={chartMetrics}
              series={activeSeries}
              hiddenIds={displayedHidden}
              hoveredId={hoveredId}
              colorMap={colorMap}
              aliases={state.config.aliases}
              loading={curvesLoading}
              onRestore={focusedIds ? () => setFocusedIds(null) : undefined}
              defaultSmoothing={prefs.defaultSmoothing}
              chartColumns={prefs.chartColumns}
              expandedChartKey={expandedChartKey}
              onExpandedChartChange={handleExpandedChartChange}
              onToggleMetricSmooth={handleToggleMetricSmooth}
            />
          ) : nav === 'overview' ? null : (
            <div className="mx-auto w-full max-w-6xl space-y-7 bg-white px-4 py-6 sm:px-8">
              <CollaborationPanel key={node.id} node={node} repo={state.repo_root} onCopy={copyText} copiedKey={copiedKey} />
              <SessionsPanel node={node} onLinked={async () => { await loadState(); }} />

              {node.key_files.length > 0 && (
                <section className="space-y-3">
                  <h2 className="text-[15.5px] font-semibold text-[#111827]">核心文件</h2>
                  <div className="flex flex-wrap gap-2">
                    {node.key_files.map((fp) => (
                      <button
                        key={fp}
                        type="button"
                        onClick={() => copyText(`f-${fp}`, fp)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5E8EB] bg-[#F8F9FA] px-3 py-1.5 font-mono text-[13px] text-[#111827] hover:bg-[#F3F4F6] cursor-pointer"
                      >
                        <span>{fp}</span>
                        {copiedKey === `f-${fp}` ? (
                          <Check className="h-3.5 w-3.5 text-[#4e9553]" />
                        ) : (
                          <Copy className="h-3.5 w-3.5 text-[#9CA3AF]" />
                        )}
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {node.diff_stat && (
                <section className="space-y-2.5">
                  <h2 className="text-[15.5px] font-semibold text-[#111827]">
                    相对 {parentNode?.id} 代码改动
                  </h2>
                  <pre className="overflow-x-auto rounded-lg border border-[#E5E8EB] bg-[#F8F9FA] p-4 font-mono text-[13px] leading-relaxed text-[#374151]">
                    {node.diff_stat}
                  </pre>
                </section>
              )}
            </div>
          ))}
        </main>

        </div>
        {hasDock && autonomy.snapshot && (
          <ExecutionBar
            key={autonomy.snapshot.mission.id}
            nodes={workspaceNodes}
            onStart={start}
            workerRunning={workerRunning}
            onExecuteAction={autonomy.executeAction}
            onOrchestrate={openDispatch} onConversation={()=>openConversation()} onSettings={()=>openSettings()}
            snapshot={autonomy.snapshot}
            leadOpen={leadOpen} setLeadOpen={setLeadOpen}
            message={messageTask} setMessage={setMessageTask}
            pinned={leadPinned} setPinned={setLeadPinned}
            isDemo={autonomy.mode === 'demo'}
            onRequestControl={handleRequestControl}
            onSendMessage={async (targets, text) => {
              await autonomy.executeAction({ op: 'message', targets, text });
            }}
          />
        )}
      </div>

      {attachOpen&&autonomy.snapshot&&<AgentLink snapshot={autonomy.snapshot} demo={demo}
        path={autonomy.index.project?.path || state?.repo_root || '.'} onboarding={onboarding} onClose={()=>setAttachOpen(false)}/>}
      {connectOpen&&<ConnectDialog onClose={()=>{setConnectOpen(false);setScope(undefined)}} path={state?.repo_root||''} onboarding={onboarding}
        onConnect={async token=>{
          await autonomy.connectWithToken(token);
          setConnectOpen(false);
          setShowLauncher(false);
          handleSelectTab(scope ? 'new-mission' : 'pulse');
        }}/>}
      {openProject&&<OpenProject projects={projects} onClose={()=>setOpenProject(false)} onOpen={handleSwitchProject}/>}
      {pendingControl && (
        <ControlConfirmModal
          preview={pendingControl.preview}
          busy={controlBusy}
          error={controlError}
          confirmedReceipt={controlReceipt}
          onConfirm={handleConfirmControl}
          onClose={() => setPendingControl(null)}
        />
      )}

      <CommandPalette
        open={paletteOpen}
        research={!!state&&!demo}
        nodes={workspaceNodes}
        snapshot={autonomy.snapshot}
        onSelect={handlePaletteSelect}
        onClose={() => setPaletteOpen(false)}
      />

      {statusModalOpen && node && (
        <StatusModal
          node={node}
          onClose={() => setStatusModalOpen(false)}
          onSave={handleSaveStatus}
        />
      )}

      {newProjectOpen && (
        <NewProjectModal
          onClose={() => setNewProjectOpen(false)}
          onCreate={handleCreateProject}
        />
      )}

      {newNodeOpen && state && (
        <NewNodeModal
          nodes={state.nodes}
          defaultParentId={newNodeParentId ?? selectedId}
          onClose={() => setNewNodeOpen(false)}
          onCreate={handleCreateNode}
        />
      )}

      {previewBrief && (
        <BriefModal
          brief={previewBrief}
          onSwitchAudience={(aud) => handleBrief(aud)}
          onCopy={() => copyText(`modal-${previewBrief.audience}`, previewBrief.markdown)}
          copied={copiedKey === `modal-${previewBrief.audience}`}
          onClose={() => setPreviewBrief(null)}
        />
      )}
    </div>
    </MotionConfig>
  );
}
