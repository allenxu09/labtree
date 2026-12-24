import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart2,
  Check,
  Copy,
  Eye,
  GitBranch,
  LayoutGrid,
  PanelLeft,
  Settings,
  SlidersHorizontal,
  Users,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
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
import { BriefModal } from './components/BriefModal';
import { GpuPopover } from './components/GpuPopover';
import { NewNodeModal } from './components/NewNodeModal';
import { NewProjectModal } from './components/NewProjectModal';
import { SessionsPanel } from './components/SessionsPanel';
import { SettingsModal } from './components/SettingsModal';
import { Sidebar, type NavView, type SeriesMode } from './components/Sidebar';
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
  SignalKind,
} from './types';

export default function App() {
  const initialRouteRef = useRef(parseLocation());
  const routeHydratedRef = useRef(false);
  const projectSlugSwitchedRef = useRef(false);

  const [state, setState] = useState<LabTreeState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(initialRouteRef.current.nodeId);
  const [prefs, setPrefs] = useState<UserPrefs>(() => loadUserPrefs());
  const [nav, setNav] = useState<NavView>(() => {
    if (initialRouteRef.current.tab) return initialRouteRef.current.tab;
    const dt = loadUserPrefs().defaultTab;
    return dt === 'charts' || dt === 'storyline' ? dt : 'overview';
  });
  const [expandedChartKey, setExpandedChartKey] = useState<string | null>(
    initialRouteRef.current.chartKey,
  );
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth >= 640 && loadSidebarOpen());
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
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [newNodeOpen, setNewNodeOpen] = useState(false);
  const [projects, setProjects] = useState<ProjectEntry[]>([]);
  const [previewBrief, setPreviewBrief] = useState<BriefResponse | null>(null);
  const [liveSyncPulse, setLiveSyncPulse] = useState<number>(0);

  // Fingerprints to skip identical re-renders during silent background hot-reload
  const stateSigRef = useRef<string>('');
  const curvesSigRef = useRef<string>('');
  const paperSigRef = useRef<string>('');
  const gpuSigRef = useRef<string>('');
  const curveRequest = useRef(0);
  const lastCurvesNodeRef = useRef<string | null>(null);
  const pulseTimerRef = useRef<number | null>(null);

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

  const flashLiveSync = useCallback(() => {
    setLiveSyncPulse((n) => n + 1);
    if (pulseTimerRef.current) window.clearTimeout(pulseTimerRef.current);
    pulseTimerRef.current = window.setTimeout(() => setLiveSyncPulse(0), 1900);
  }, []);

  const loadProjects = useCallback(async () => {
    try {
      const res = await fetchProjects();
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
          const hadPrev = stateSigRef.current !== '';
          stateSigRef.current = sig;
          setState(data);
          if (silent && hadPrev) flashLiveSync();
        }
        loadPaper(silent);
        const savedUi = loadProjectUiState(data.config.name);
        if (!routeHydratedRef.current) {
          routeHydratedRef.current = true;
          if (!initialRouteRef.current.tab && savedUi.lastTab) {
            setNav(savedUi.lastTab);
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
        return data;
      } catch (err) {
        if (!silent) setError(err instanceof Error ? err.message : String(err));
        return null;
      }
    },
    [loadPaper, flashLiveSync],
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
          const hadSameNode = !isNodeSwitch && curvesSigRef.current !== '';
          curvesSigRef.current = sig;
          lastCurvesNodeRef.current = nodeId;
          setCurves(next);
          if (silent && hadSameNode) flashLiveSync();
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
    [flashLiveSync],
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
      if (wantedSlug && !projectSlugSwitchedRef.current && st && projList.length > 0) {
        projectSlugSwitchedRef.current = true;
        const curSlug = toProjectSlug(st.config.name);
        if (curSlug !== wantedSlug) {
          const match = projList.find(
            (p) =>
              toProjectSlug(p.name) === wantedSlug ||
              toProjectSlug(p.path.split('/').pop() || '') === wantedSlug,
          );
          if (match && match.path !== st.repo_root) {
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
      loadGpu(false, false);
    })();
    return () => {
      active = false;
    };
  }, [loadState, loadProjects, loadGpu]);

  // Keep browser URL normalized to /<projectSlug>/<tab>?node=...&chart=...
  useEffect(() => {
    if (!state?.config?.name) return;
    pushOrReplaceUrl(
      {
        projectName: state.config.name,
        tab: nav,
        nodeId: selectedId,
        chartKey: nav === 'charts' ? expandedChartKey : null,
      },
      'replace',
    );
  }, [state?.config?.name, nav, selectedId, expandedChartKey, pushOrReplaceUrl]);

  // Persist tab & node selection per project
  useEffect(() => {
    if (!state?.config?.name) return;
    patchProjectUiState(state.config.name, {
      lastTab: nav,
      ...(selectedId ? { lastNodeId: selectedId } : {}),
    });
  }, [state?.config?.name, nav, selectedId]);

  // Support browser Back / Forward across tabs, nodes, lightboxes, and projects
  useEffect(() => {
    const onPopState = async () => {
      const parsed = parseLocation();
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
  }, [state?.config?.name, state?.repo_root, projects, loadState, loadGpu]);

  useEffect(() => {
    const t = window.setInterval(() => loadGpu(false, true), gpuIntervalMs);
    return () => window.clearInterval(t);
  }, [loadGpu, gpuIntervalMs]);

  useEffect(() => {
    if (state?.config?.name) {
      document.title = `${state.config.name} · labtree`;
    } else {
      document.title = 'labtree';
    }
  }, [state?.config?.name]);

  // Real-time SSE live reload: silent in-place diffing (zero loading flash, smooth curve morph)
  useEffect(() => {
    if (!prefs.sseEnabled || window.location.search.includes('nosse=1')) return;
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
  }, [loadState, loadCurves, loadGpu, selectedId, prefs.sseEnabled]);

  useEffect(() => {
    setHoveredId(null);
    publishHoverReadout(null);
    loadCurves(selectedId, false);
  }, [selectedId, loadCurves, state?.repo_root]);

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
      if (window.innerWidth >= 640) saveSidebarOpen(!v);
      return !v;
    });
  }, []);

  const handleSelectTab = useCallback(
    (nextTab: NavView) => {
      setNav(nextTab);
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
    [state?.config?.name, selectedId, expandedChartKey, pushOrReplaceUrl],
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
      const res = await switchProject(path);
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
        const nextTab = savedUi.lastTab || nav;
        const nextNode =
          (savedUi.lastNodeId && nextState.nodes.some((n) => n.id === savedUi.lastNodeId)
            ? savedUi.lastNodeId
            : nextState.active_node_id || nextState.nodes[nextState.nodes.length - 1]?.id) || null;
        setNav(nextTab);
        setSelectedId(nextNode);
        if (savedUi.seriesMode) setSeriesMode(savedUi.seriesMode);
        pushOrReplaceUrl(
          { projectName: nextState.config.name, tab: nextTab, nodeId: nextNode, chartKey: null },
          'push',
        );
      }
      await loadGpu(true);
    },
    [loadState, loadGpu, nav, pushOrReplaceUrl],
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
    setProjects(res.projects || []);
    setSelectedId(null);
    setCurves(null);
    await loadState();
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

  if (error) {
    return <div className="flex h-screen items-center justify-center text-rose-600">{error}</div>;
  }
  if (!state) {
    return <div className="flex h-screen items-center justify-center text-[#9CA3AF]">Loading...</div>;
  }

  const stalePaperCount = paper?.stale_count || 0;
  const topTabs: { key: NavView; label: string; icon: typeof LayoutGrid; dot?: boolean }[] = [
    { key: 'overview', label: '概览', icon: LayoutGrid },
    { key: 'charts', label: '图表', icon: BarChart2 },
    { key: 'storyline', label: '主线与论文', icon: GitBranch, dot: stalePaperCount > 0 },
    {
      key: 'notes',
      label: '协作',
      icon: Users,
    },
  ];

  return (
    <div className={cn('flex h-screen overflow-hidden bg-white', !prefs.animationsEnabled && 'no-motion')}>
      {sidebarOpen && (
        <Sidebar
          projectName={state.config.name}
          projectSubtitle={state.config.subtitle}
          currentRepoPath={state.repo_root}
          projects={projects}
          onSwitchProject={handleSwitchProject}
          onOpenNewProject={handleOpenNewProject}
          onOpenNewNode={handleOpenNewNode}
          nodes={state.nodes}
          selectedNodeId={selectedId}
          onSelectNode={handleSelectNode}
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
        />
      )}

      <div className={cn('flex min-w-0 flex-1 flex-col bg-white', (nav === 'overview' || nav === 'notes') && '@container/overview')}>
        {/* Single Clean Top Bar: Tabs on Left, Controls on Right (pure white SwanLab style) */}
        <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-[#E5E8EB] bg-white px-5 @max-[980px]/overview:h-auto @max-[980px]/overview:flex-wrap @max-[980px]/overview:gap-y-0 @max-[980px]/overview:px-3">
          <div className="flex h-full items-center gap-1 min-w-0 @max-[980px]/overview:h-11">
            <button
              type="button"
              onClick={handleToggleSidebar}
              className="mr-2 rounded-md p-1.5 text-[#555555] hover:bg-[#F3F4F6] cursor-pointer"
              title="切换侧边栏"
            >
              <PanelLeft className="h-[18px] w-[18px]" />
            </button>

            <nav className="flex h-full items-center gap-5 @max-[480px]/overview:gap-3 @max-[480px]/overview:overflow-x-auto @max-[480px]/overview:[&_svg]:hidden">
              {topTabs.map(({ key, label, icon: Icon, dot }) => {
                const active = nav === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => handleSelectTab(key)}
                    className={cn(
                      'relative inline-flex h-full items-center gap-2 text-[14px] transition-colors cursor-pointer whitespace-nowrap',
                      active
                        ? 'font-semibold text-ink'
                        : 'font-normal text-ink-2 hover:text-ink',
                    )}
                  >
                    <Icon className={cn('h-4 w-4 transition-colors', active ? 'text-accent' : 'text-ink-3')} />
                    <span>{label}</span>
                    {dot && <span className="size-1.5 rounded-full bg-orange animate-pulse" />}
                    {active && (
                      <motion.span
                        layoutId="top-nav-indicator"
                        transition={{ type: 'spring', stiffness: 480, damping: 36 }}
                        className="absolute bottom-0 left-0 right-0 h-[2px] rounded-full bg-accent"
                      />
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-2 shrink-0 @max-[980px]/overview:w-full @max-[980px]/overview:flex-wrap @max-[980px]/overview:py-2">
            <AnimatePresence>
              {liveSyncPulse > 0 && (
                <motion.span
                  key="live-sync-pill"
                  initial={{ opacity: 0, x: 8, scale: 0.94 }}
                  animate={{ opacity: 1, x: 0, scale: 1 }}
                  exit={{ opacity: 0, x: -4, scale: 0.96 }}
                  transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
                  className="inline-flex h-6 items-center gap-1.5 rounded-full bg-green-tint px-2.5 text-[12px] font-medium text-green"
                >
                  <span className="size-1.5 rounded-full bg-green" />
                  已实时同步
                </motion.span>
              )}
            </AnimatePresence>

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

            {node && (
              <>
                <Button variant="outline" size="sm" onClick={() => handleBrief('work', true)}>
                  {copiedKey === 'brief' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  <span aria-live="polite">{copiedKey === 'brief' ? '已复制' : '复制交接'}</span>
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => handleBrief('work')}
                  title="预览交接" aria-label="预览交接"
                >
                  <Eye className="h-4 w-4 text-[#555555]" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => setStatusModalOpen(true)}
                  title="更新信号与状态"
                >
                  <SlidersHorizontal className="h-4 w-4 text-[#555555]" />
                </Button>
              </>
            )}
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setSettingsOpen(true)}
              title="项目设置"
            >
              <Settings className="h-4 w-4 text-[#555555]" />
            </Button>
          </div>
        </header>

        {/* Main Content Canvas */}
        <main className="flex-1 overflow-y-auto bg-white">
          {node && (
            <div key={JSON.stringify([state.repo_root, node.id])} hidden={nav !== 'overview'} className="h-full overflow-y-auto">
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
          {nav === 'storyline' ? (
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
              onOpenSettings={() => setSettingsOpen(true)}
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
            <div className="mx-auto w-full max-w-6xl space-y-7 px-4 py-6 sm:px-8">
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
          )}
        </main>
      </div>

      {statusModalOpen && node && (
        <StatusModal
          node={node}
          onClose={() => setStatusModalOpen(false)}
          onSave={handleSaveStatus}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          prefs={prefs}
          onChangePrefs={handleChangePrefs}
          onClose={() => setSettingsOpen(false)}
          onSaved={async () => {
            await loadState();
            await loadProjects();
            await loadGpu(true);
          }}
        />
      )}

      {newProjectOpen && (
        <NewProjectModal
          onClose={() => setNewProjectOpen(false)}
          onCreate={handleCreateProject}
        />
      )}

      {newNodeOpen && (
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
  );
}
