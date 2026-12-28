import type { MissionSnapshot } from './types';

// Keep the hit-rate denominator restricted to requests with reported cache reads.
export function runtimeTotals(snapshot: MissionSnapshot) {
  const calls = snapshot.tasks.filter(t => t.kind !== 'run' && t.started != null);
  const latest = new Map(snapshot.events.filter(e => e.kind === 'provider').map(e => [e.body.task, e.body]));
  let input=0, measured=0, cached=0, first=0, firstCached=0, output=0, reused=0, compacted=0, resets=0;
  let withUsage=0, withOutput=0, withCache=0, withCompaction=0;
  const sessions = new Set<string>();
  for (const task of calls) {
    const record = latest.get(task.id);
    const usage = task.usage;
    const session=record?.root || task.session;
    if (session) sessions.add(task.provider + '/' + session);
    if (record?.continued_from && session) reused++;
    if (record?.reset) resets++;
    if (typeof usage.compactions === 'number') { compacted+=usage.compactions; withCompaction++; }
    if (typeof usage.output_tokens === 'number') { output+=usage.output_tokens; withOutput++; }
    if (typeof usage.input_tokens !== 'number') continue;
    withUsage++;
    input+=usage.input_tokens;
    if (typeof usage.cached_input_tokens === 'number') {
      measured+=usage.input_tokens;
      cached+=usage.cached_input_tokens;
      withCache++;
    }
    if (typeof usage.first_input_tokens === 'number' && typeof usage.first_cached_tokens === 'number') {
      first+=usage.first_input_tokens;
      firstCached+=usage.first_cached_tokens;
    }
  }
  const percent = (n:number,d:number) => d > 0 ? (100*n/d).toFixed(1)+'%' : '—';
  const context = [...calls].reverse().find(t => t.kind==='lead')?.usage;
  return {
    sessions:sessions.size, reused, resets, compacted:withCompaction ? compacted : null,
    input:withUsage ? input : null, output:withOutput ? output : null,
    cache:percent(cached,measured), firstCache:percent(firstCached,first),
    partial:withCache!==calls.length || withUsage!==calls.length || withOutput!==calls.length,
    uncached:withCache ? measured-cached : null, context:context?.context_tokens, window:context?.model_context_window,
  };
}

// Only the most recent compatible Lead session describes the current context.
export function contextMeter(snapshot: MissionSnapshot) {
  const spec=snapshot.mission.spec;
  const provider=spec.providers[0];
  const lane=snapshot.agent_chat?.enabled?provider+'_chat':'discussion';
  const calls=new Map(snapshot.events.filter(e=>e.kind==='provider').map(e=>[e.body.task,e.body]));
  const last=[...snapshot.tasks].reverse().find(t=>{
    const source=calls.get(t.id)?.lane;
    return t.kind==='lead' && t.state==='done' && (!source || source===lane);
  });
  if (!provider || last?.provider!==provider) return null;
  const auth=calls.get(last.id);
  if (auth && (auth.model || '')!==(spec.models[provider] || '')) return null;
  const {context_tokens:used, model_context_window:limit}=last.usage;
  if (typeof used!=='number' || !Number.isFinite(used) || used<0) return null;
  const total=typeof limit==='number' && Number.isFinite(limit) && limit>0 ? limit : null;
  return {used,total,percent:total?100*used/total:null};
}
