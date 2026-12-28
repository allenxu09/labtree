import type { ChartView } from '../types';
import type { NavView, SeriesMode } from '../components/Sidebar';
import { toProjectSlug } from './router';

export interface ProjectUiState {
  lastTab?: NavView;
  lastNodeId?: string;
  seriesMode?: SeriesMode;
  seriesPanelOpen?: boolean;
  scaleMode?: 'linear' | 'log';
  smoothing?: number;
  collapsedGroups?: string[];
  expandedChartKey?: string | null;
  smoothOverrides?: Record<string, boolean>;
  storylineSubView?: 'dag' | 'matrix' | 'preview';
  storylineDagMode?: 'storyline' | 'evolution';
}

const GLOBAL_SIDEBAR_KEY = 'labtree:ui:v1:sidebar-open';

function projectKey(projectId: string): string {
  return `labtree:ui:v1:proj:${toProjectSlug(projectId)}`;
}

function hiddenKey(projectId: string, nodeId: string, mode: SeriesMode): string {
  return `labtree:ui:v1:hidden:${toProjectSlug(projectId)}:${nodeId}:${mode}`;
}

function colorsKey(projectId: string): string {
  return `labtree:ui:v2:colors:${toProjectSlug(projectId)}`;
}

function customColorsKey(projectId: string): string {
  return `labtree:ui:v1:custom-colors:${toProjectSlug(projectId)}`;
}

export function loadSeriesColors(projectId: string): Record<string, string> {
  if (!projectId) return {};
  try {
    const raw = window.localStorage.getItem(colorsKey(projectId));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function saveSeriesColors(projectId: string, colors: Record<string, string>): void {
  if (!projectId) return;
  try {
    window.localStorage.setItem(colorsKey(projectId), JSON.stringify(colors));
  } catch {
    // ignore
  }
}

export function loadCustomSeriesColors(projectId: string): Record<string, string> {
  if (!projectId) return {};
  try {
    const raw = window.localStorage.getItem(customColorsKey(projectId));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function loadSidebarOpen(): boolean {
  try {
    const raw = window.localStorage.getItem(GLOBAL_SIDEBAR_KEY);
    if (raw === null) return true;
    return raw !== '0';
  } catch {
    return true;
  }
}

export function saveSidebarOpen(open: boolean): void {
  try {
    window.localStorage.setItem(GLOBAL_SIDEBAR_KEY, open ? '1' : '0');
  } catch {
    // ignore
  }
}

export function loadProjectUiState(projectId: string): ProjectUiState {
  if (!projectId) return {};
  try {
    const raw = window.localStorage.getItem(projectKey(projectId));
    if (!raw) return {};
    return JSON.parse(raw) as ProjectUiState;
  } catch {
    return {};
  }
}

export function patchProjectUiState(projectId: string, patch: Partial<ProjectUiState>): void {
  if (!projectId) return;
  try {
    const prev = loadProjectUiState(projectId);
    window.localStorage.setItem(projectKey(projectId), JSON.stringify({ ...prev, ...patch }));
  } catch {
    // ignore
  }
}

/** Returns null if the user has never customized curve visibility for this (project, node, mode). */
export function loadHiddenSeries(
  projectId: string,
  nodeId: string,
  mode: SeriesMode,
): Set<string> | null {
  if (!projectId || !nodeId) return null;
  try {
    const raw = window.localStorage.getItem(hiddenKey(projectId, nodeId, mode));
    if (raw === null) return null;
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return null;
    return new Set(arr.filter((x): x is string => typeof x === 'string'));
  } catch {
    return null;
  }
}

function chartOrderKey(projectName: string) {
  return `labtree:chart-order:v1:${projectName || 'default'}`;
}

function loadChartOrders(projectName: string): Record<string, string[]> {
  try {
    const raw = window.localStorage.getItem(chartOrderKey(projectName));
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, string[]>;
  } catch {
    return {};
  }
}

// Read pre-disk preferences once as a fallback for projects opened in an older client.
export function legacyChartView(key: string): ChartView {
  const { seriesMode, seriesPanelOpen, smoothing, scaleMode, collapsedGroups } = loadProjectUiState(key);
  return { seriesMode, seriesPanelOpen, smoothing, scaleMode, collapsedGroups,
    customColors: loadCustomSeriesColors(key), orders: loadChartOrders(key) };
}
