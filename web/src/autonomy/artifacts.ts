import type { ArtifactBody, CheckpointBody, JournalEvent, MissionSnapshot, RunParams, ScoreBody, TaskRow } from './types';

type Artifact = JournalEvent<ArtifactBody>;
type Checkpoint = JournalEvent<CheckpointBody>;

export interface ArtifactRevision {
  event: Artifact;
  path: string;
  context: string;
  node: string | null;
  task?: TaskRow;
  series: string;
  revision: number;
  inputs: string[];
  outputs: string[];
  checkpoints: Checkpoint[];
  inputCheckpoints: Checkpoint[];
  scores: JournalEvent<ScoreBody>[];
  preview?: Artifact;
}

function logicalPath(body: ArtifactBody) {
  if (body.logical_path) return body.logical_path;
  // Older snapshots retained only the filename after the random storage directory.
  const prefix = 'runs/' + body.run + '/output/';
  if (body.path?.startsWith(prefix)) return body.path.slice(prefix.length);
  return body.path?.replace(/^artifacts\/file-[^/]+\//, '') || body.label || body.name;
}

export function artifactIndex(snapshot: MissionSnapshot) {
  const mission = snapshot.mission.id;
  const events = snapshot.events.filter(e => e.mission === mission);
  const tasks = new Map(snapshot.tasks.filter(t => t.mission === mission).map(t => [t.id, t]));
  const artifacts: Artifact[] = events.filter(e => e.kind === 'artifact');
  const checkpoints = new Map<string, Checkpoint>();
  const protocols = new Map<string, string>();
  const scores = new Map<string, JournalEvent<ScoreBody>[]>();
  for (const event of events) {
    if (event.kind === 'protocol') protocols.set(event.id, event.body.name);
    if (event.kind === 'checkpoint') checkpoints.set(event.id, event);
    if (event.kind === 'score') {
      if (!scores.has(event.body.run)) scores.set(event.body.run, []);
      scores.get(event.body.run)!.push(event);
    }
  }

  const revisions = new Map<string, ArtifactRevision>();
  const series = new Map<string, ArtifactRevision[]>();
  for (const event of artifacts.sort((a, b) => b.created - a.created || b.seq - a.seq)) {
    const task = tasks.get(event.body.run);
    const node = event.body.node || task?.node || null;
    const path = logicalPath(event.body);
    const request = task?.request;
    const inputs = new Set<string>(Array.isArray(request?.inputs) ? request.inputs : []);
    const inputCheckpoints: Checkpoint[] = [];
    for (const id of inputs) {
      const cp = checkpoints.get(id);
      if (cp) {
        inputCheckpoints.push(cp);
        if (cp.body.artifact) inputs.add(cp.body.artifact);
      }
    }
    const params = (request?.params ?? {}) as RunParams;
    const runScores = scores.get(event.body.run) ?? [];
    const protocol = String(request?.protocol || runScores.at(-1)?.body.protocol || '');
    const context = [
      params.seed != null && 'seed ' + params.seed,
      protocols.get(protocol) || params.benchmark || request?.command,
      inputCheckpoints.map(c => c.body.version).join('、') || params.input_version,
      request?.target,
    ].filter(Boolean).join(' · ');
    // Independent evaluation cells can produce identical filenames. Only reruns share a history.
    const config = task?.kind === 'run' && request ? [
      inputCheckpoints.map(c => c.id).sort(), request.protocol, request.command, request.target,
      request.gpus ?? 0, Object.keys(params).sort().map(k => [k, params[k]]),
    ] : null;
    const key = JSON.stringify([node, path, config]);
    if (event.body.preview_of) inputs.add(event.body.preview_of);
    const item: ArtifactRevision = {
      event, task, node, path, context, series: key, revision: 0,
      inputs: [...inputs], outputs: [], checkpoints: [], inputCheckpoints, scores: runScores,
    };
    if (!series.has(key)) series.set(key, []);
    series.get(key)!.push(item);
    revisions.set(event.id, item);
  }

  for (const checkpoint of checkpoints.values()) {
    const id = checkpoint.body.artifact;
    if (id) revisions.get(id)?.checkpoints.push(checkpoint);
  }
  for (const versions of series.values()) {
    versions.forEach((item, index) => { item.revision = versions.length - index; });
  }
  for (const item of revisions.values()) {
    const { id, body } = item.event;
    if (body.preview_of) {
      const original = revisions.get(body.preview_of);
      // A companion preview must be a local, explicitly linked image. Never embed arbitrary files.
      if (original && original !== item && !original.preview && /\.(png|jpe?g|webp|bmp|gif)$/i.test(body.name)) {
        original.preview = item.event;
      }
    }
    item.inputs = item.inputs.filter(input => input !== id && revisions.has(input));
    for (const input of item.inputs) revisions.get(input)!.outputs.push(id);
  }
  return { series, revisions, protocols };
}

export function matchingArtifacts(series: Map<string, ArtifactRevision[]>, query: string, node: string, run?: string | null) {
  const needle = query.trim().toLowerCase();
  const matches: ArtifactRevision[] = [];
  for (const versions of series.values()) {
    if (node !== '*' && (versions[0].node ?? '') !== node) continue;
    const match = versions.find(({ event: { id, body }, path, context }) =>
      (!run || body.run === run) && (!needle || [id, path, context, body.label, body.name, body.sha256, body.run]
        .some(value => value?.toLowerCase().includes(needle))));
    if (match) matches.push(match);
  }
  return matches;
}

export function fileLabel(body: ArtifactBody, task?: TaskRow, nodeTitle?: string) {
  const params = task?.request.params as RunParams | undefined;
  return [
    nodeTitle || body.node, params?.benchmark, params?.seed != null && 'seed ' + params.seed,
    body.label || body.name, body.run?.slice(-6),
  ].filter(Boolean).join(' · ');
}

// Preview a bounded set of fields. Nested values stay text, even if the input is HTML.
export function jsonLinesTable(text: string) {
  const rows: Record<string,unknown>[] = [];
  const keys = new Set<string>();
  try {
    for (const line of text.split(/\r?\n/, 101)) {
      if (!line.trim()) continue;
      const row = JSON.parse(line);
      if (!row || typeof row!=='object' || Array.isArray(row)) return [];
      for (const k of Object.keys(row)) if (keys.size<12) keys.add(k);
      rows.push(row);
      if(rows.length>=100) break;
    }
  } catch { return []; }
  if (!keys.size) return [];
  const fields = [...keys];
  const labels = new Map([['id','样本 ID'],['input','输入'],['expected','参考答案'],['output','输出'],
    ['correct','判定'],['elapsed_ms','耗时 (ms)'],['score','得分']]);
  return [fields.map(k=>labels.get(k)??k), ...rows.map(row=>fields.map(k=>{
    if (!Object.hasOwn(row,k)) return '—';
    const value = row[k];
    if (k==='correct' && typeof value==='boolean') return value?'正确':'错误';
    const field = typeof value==='string' ? value : JSON.stringify(value);
    return field.length>256 ? field.slice(0,256)+'…' : field;
  }))];
}
