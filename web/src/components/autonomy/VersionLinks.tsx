import { useState } from 'react';
import { referencedVersions } from '../../autonomy/lineage';
import type { AutonomyCommand, AutonomyNode, MissionSnapshot } from '../../autonomy/types';
import { Button } from '../ui/button';

export function VersionLinks({snapshot, versions, onChange, onClose}: {
  snapshot: MissionSnapshot;
  versions: AutonomyNode[];
  onChange: (cmd: AutonomyCommand) => Promise<unknown>;
  onClose: () => void;
}) {
  const {mission} = snapshot;
  const scope = mission.spec.scope ?? {nodes:[],ideas:[]};
  const [selected,setSelected] = useState(scope.nodes);
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const history = referencedVersions(snapshot);
  const changed = selected.length!==scope.nodes.length || selected.some(id=>!scope.nodes.includes(id));

  async function save(){
    setBusy(true);
    try {
      await onChange({op:'change',scope:{...scope,nodes:selected},reason:'调整关联版本'});
      onClose();
    } catch(err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : '未能保存关联');
    }
  }
  return <fieldset className="min-w-0 rounded-lg border border-line bg-surface p-4 text-copy-13" disabled={busy}>
    <h2 className="text-heading-14">关联项目版本</h2>
    <div className="my-3 max-h-64 divide-y divide-line overflow-y-auto overscroll-contain">
      {[...versions].reverse().map(n=>{
        const used=history.has(n.id);
        return <label key={n.id} className="flex min-h-9 items-center gap-3 pr-2">
          <input type="checkbox" className="size-3.5 shrink-0 accent-ink" checked={used||selected.includes(n.id)} disabled={used}
            onChange={e=>setSelected(e.target.checked?[...selected,n.id]:selected.filter(id=>id!==n.id))}/>
          <span className="min-w-0 flex-1 break-words">{n.title}</span>
          {used && <span className="shrink-0 text-xs text-ink-3" title="已有本目标的创建、引用或运行记录">已用于此目标</span>}
        </label>
      })}
    </div>
    {error && <p role="alert" className="mb-2 break-words text-red">{error}</p>}
    <div className="flex flex-wrap items-center justify-end gap-2">
      <span className="mr-auto text-ink-2">取消关联会保留项目版本和已有记录。</span>
      <Button size="sm" variant="outline" onClick={onClose}>取消</Button>
      <Button size="sm" disabled={!changed} onClick={save}>{busy?'保存中…':'保存关联'}</Button>
    </div>
  </fieldset>;
}
