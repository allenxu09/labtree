import { isPendingTask } from '../autonomy/lineage.ts';
import type { AutonomyIndexResponse, MissionSnapshot } from '../autonomy/types';
import type { NavView } from '../components/Sidebar';
import type { LabTreeState, PaperOverviewResponse } from '../types';

export const snapshotPages: NavView[] = ['overview', 'charts'];
export const goalPages: NavView[] = ['runs', 'evaluations', 'compute', 'artifacts'];

export function workspaceNavigation(index: AutonomyIndexResponse, snapshot: MissionSnapshot | null,
  state: LabTreeState | null, paper: PaperOverviewResponse | null) {
  if (state?.legacy?.mode === 'readonly') return { primary: snapshotPages, more: [] };
  const primary: NavView[] = ['versions', 'charts', snapshot ? 'runs' : 'overview', 'explore', 'compare'];
  const more: NavView[] = [];
  if (snapshot) {
    const { tasks, events } = snapshot;
    if (tasks.length || events.some(e => e.kind === 'decision' && e.body.assignment && snapshot.pending.includes(e.id))) more.push('tasks');
    if (tasks.length || events.length) more.push('logs');
    if (state?.config.gpu_probe || Object.keys(index.leases).length ||
        Object.values(index.targets ?? {}).some(t => t.devices.length || t.remote || t.commands.length || t.evaluators.length) ||
        tasks.some(t => t.kind === 'run' || t.devices.length || isPendingTask(t))) more.push('compute');
    if (index.preview_plan?.mission === snapshot.mission.id ||
        events.some(e => ['protocol', 'checkpoint', 'score', 'batch'].includes(e.kind))) more.push('evaluations');
    if (events.some(e => e.kind === 'artifact') || tasks.some(t => t.kind === 'run')) more.push('artifacts');
  }
  if (state && (state.config.paper_claims?.length || (paper && [
    paper.claims, paper.links, paper.sections, paper.pdfs, paper.artifacts, paper.figures, paper.deliverables,
  ].some(items => items?.length)))) more.push('storyline');
  return { primary, more };
}

export type WorkspaceNavigation = ReturnType<typeof workspaceNavigation>;
