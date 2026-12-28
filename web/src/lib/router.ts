import type { LabTreeState, ProjectEntry } from '../types';
import type { NavView } from '../components/Sidebar';

export interface ComparisonLink {
  left: string | null;
  right: string | null;
  blind?: boolean;
}

export interface ParsedRoute {
  comparison: ComparisonLink;
  projectSlug: string | null;
  tab: NavView | null;
  nodeId: string | null;
  chartKey: string | null;
  runId: string | null;
  metric: string;
  goalId: string | null;
  threadId: string | null;
  ideas: boolean;
  nosse: boolean;
}

const TAB_TO_SEGMENT: Record<NavView, string> = {
  settings: 'settings',
  runs: 'runs',
  evaluations: 'evaluations',
  compute: 'compute',
  artifacts: 'artifacts',
  'new-mission': 'new-mission',
  dispatch: 'dispatch',
  conversation: 'conversation',
  pulse: 'pulse',
  goal: 'goal',
  versions: 'versions',
  briefing: 'briefing',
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
  runs: 'runs',
  evaluations: 'evaluations',
  compute: 'compute',
  artifacts: 'artifacts',
  'new-mission': 'new-mission',
  dispatch: 'dispatch',
  conversation: 'conversation',
  pulse: 'pulse',
  goal: 'goal',
  versions: 'versions',
  briefing: 'briefing',
  tasks: 'tasks',
  logs: 'logs',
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

// Snapshots and imports intentionally keep the source name. Their stable local
// identifiers keep bookmarks, display preferences and history independent.
export function projectKey(project: LabTreeState | ProjectEntry): string {
  const name = 'config' in project ? project.config.name : project.name;
  if (!project.legacy) return name;
  const path = 'path' in project ? project.path : project.repo_root;
  return [name, project.legacy.mode, project.project_id?.slice(0,16) || path.split('/').pop()].join('-');
}

export function matchesProject(project: ProjectEntry, slug: string) {
  return toProjectSlug(projectKey(project)) === slug ||
    (!project.legacy && toProjectSlug(project.path.split('/').pop() || '') === slug);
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

  const runId = tab === 'runs' || tab === 'artifacts' ? params.get('run') || null : null;
  const metric = tab==='evaluations' ? params.get('metric') || '' : '';
  const goalId = params.get('goal') || null;
  const blind=tab==='compare' && params.get('blind')==='1';
  const comparison=tab==='compare' && !blind
    ? {left:params.get('left'),right:params.get('right')}
    : {left:null,right:null,blind};
  return { projectSlug, tab, nodeId, chartKey, runId, metric, goalId, threadId:params.get('chat'), ideas:tab==='explore'&&params.get('panel')==='ideas', comparison, nosse };
}

export function buildRouteUrl(opts: {
  projectName: string;
  comparison?: ComparisonLink;
  tab: NavView;
  nodeId?: string | null;
  chartKey?: string | null;
  runId?: string | null;
  metric?: string;
  goalId?: string | null;
  threadId?: string | null;
  ideas?: boolean;
  nosse?: boolean;
}): string {
  const slug = toProjectSlug(opts.projectName);
  const seg = TAB_TO_SEGMENT[opts.tab] || 'overview';
  const params = new URLSearchParams();
  if (opts.tab==='compare' && opts.comparison?.blind) {
    params.set('blind','1');
  } else {
    if (opts.nodeId && ['overview','charts','explore','compare','storyline','notes','runs','artifacts','evaluations'].includes(opts.tab)) params.set('node', opts.nodeId);
    if (opts.tab==='compare' && opts.comparison?.left) params.set('left',opts.comparison.left);
    if (opts.tab==='compare' && opts.comparison?.right) params.set('right',opts.comparison.right);
  }
  if (opts.tab === 'charts' && opts.chartKey) params.set('chart', opts.chartKey);
  if (opts.tab==='evaluations' && opts.metric) params.set('metric', opts.metric);
  if (opts.goalId && opts.tab!=='pulse' && opts.tab!=='versions' && opts.tab!=='new-mission') params.set('goal', opts.goalId);
  if (opts.ideas && opts.tab==='explore') params.set('panel','ideas');
  if (opts.threadId && (opts.tab==='goal'||opts.tab==='pulse')) params.set('chat',opts.threadId);
  if ((opts.tab === 'runs' || opts.tab === 'artifacts') && opts.runId) params.set('run', opts.runId);
  if (opts.nosse) params.set('nosse', '1');
  const qs = params.toString();
  return `/${encodeURIComponent(slug)}/${seg}${qs ? `?${qs}` : ''}`;
}
