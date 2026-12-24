import type { NavView } from '../components/Sidebar';

export interface ParsedRoute {
  projectSlug: string | null;
  tab: NavView | null;
  nodeId: string | null;
  chartKey: string | null;
  nosse: boolean;
}

const TAB_TO_SEGMENT: Record<NavView, string> = {
  settings: 'settings',
  'new-mission': 'new-mission',
  dispatch: 'dispatch',
  conversation: 'conversation',
  pulse: 'pulse',
  tasks: 'tasks',
  logs: 'logs',
  explore: 'explore',
  compare: 'compare',
  overview: 'overview',
  charts: 'charts',
  storyline: 'storyline',
  notes: 'sessions',
};

const SEGMENT_TO_TAB: Record<string, NavView> = {
  settings: 'settings',
  'new-mission': 'new-mission',
  dispatch: 'dispatch',
  conversation: 'conversation',
  pulse: 'pulse',
  tasks: 'tasks',
  logs: 'logs',
  briefing: 'pulse',
  explore: 'explore',
  tree: 'explore',
  compare: 'compare',
  overview: 'overview',
  charts: 'charts',
  chart: 'charts',
  graph: 'charts',
  graphs: 'charts',
  storyline: 'storyline',
  roadmap: 'storyline',
  pathway: 'storyline',
  paper: 'storyline',
  sessions: 'notes',
  session: 'notes',
  notes: 'notes',
};

export function toProjectSlug(nameOrPath: string): string {
  const base = nameOrPath
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || 'project';
}

export function parseLocation(
  pathname = window.location.pathname,
  search = window.location.search,
): ParsedRoute {
  const parts = pathname
    .split('/')
    .map((s) => decodeURIComponent(s).trim())
    .filter(Boolean);

  let projectSlug: string | null = null;
  let tab: NavView | null = null;

  if (parts.length === 1) {
    const asTab = SEGMENT_TO_TAB[parts[0].toLowerCase()];
    if (asTab) {
      tab = asTab;
    } else {
      projectSlug = toProjectSlug(parts[0]);
    }
  } else if (parts.length >= 2) {
    projectSlug = toProjectSlug(parts[0]);
    tab = SEGMENT_TO_TAB[parts[1].toLowerCase()] ?? null;
  }

  const params = new URLSearchParams(search);
  const nodeId = params.get('node') || null;
  const chartKey = params.get('chart') || null;
  const nosse = params.get('nosse') === '1';

  return { projectSlug, tab, nodeId, chartKey, nosse };
}

export function buildRouteUrl(opts: {
  projectName: string;
  tab: NavView;
  nodeId?: string | null;
  chartKey?: string | null;
  nosse?: boolean;
}): string {
  const slug = toProjectSlug(opts.projectName);
  const seg = TAB_TO_SEGMENT[opts.tab] || 'overview';
  const params = new URLSearchParams();
  if (opts.nodeId) params.set('node', opts.nodeId);
  if (opts.tab === 'charts' && opts.chartKey) params.set('chart', opts.chartKey);
  if (opts.nosse) params.set('nosse', '1');
  const qs = params.toString();
  return `/${encodeURIComponent(slug)}/${seg}${qs ? `?${qs}` : ''}`;
}
