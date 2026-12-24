import { useState } from 'react';
import { Button } from './ui/button';
import { Overlay } from './autonomy/Overlay';

interface NewProjectModalProps {
  onClose: () => void;
  onCreate: (payload: {
    path: string;
    name: string;
    subtitle?: string;
    paper_repo?: string;
    with_agents_md?: boolean;
  }) => Promise<void>;
}

export function NewProjectModal({onClose,onCreate}: NewProjectModalProps) {
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  return (
    <Overlay title="新建项目" onClose={onClose}>
      <form className="space-y-5" onSubmit={async e=>{
        e.preventDefault();
        const fd=new FormData(e.currentTarget);
        const field=(k:string)=>String(fd.get(k)??'').trim();
        if (!field('name') || !field('path')) return setError('请填写项目名称和路径');
        setBusy(true);
        try {
          await onCreate({name:field('name'),path:field('path'),subtitle:field('subtitle'),paper_repo:field('paper')||undefined,with_agents_md:fd.has('agents')});
          onClose();
        } catch(err){setError((err as Error).message)} finally {setBusy(false)}
      }}>
        <label className="block">项目名称<input name="name" className="lt-input mt-2" autoFocus required placeholder="例如，小样本训练"/></label>
        <label className="block">项目目录<input name="path" className="lt-input mt-2 font-mono" required placeholder="~/Projects/my-project"/></label>
        <details>
          <summary className="text-[13px] text-ink-2">更多选项</summary>
          <div className="mt-4 grid gap-4">
            <label>副标题<input name="subtitle" className="lt-input mt-2"/></label>
            <label>论文目录<input name="paper" className="lt-input mt-2 font-mono"/></label>
            <label className="flex gap-2"><input name="agents" type="checkbox"/>将协作说明写入 AGENTS.md</label>
          </div>
        </details>
        {error && <p role="alert" className="text-red">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>取消</Button>
          <Button disabled={busy}>{busy?'创建中…':'创建项目'}</Button>
        </div>
      </form>
    </Overlay>
  );
}
