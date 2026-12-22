import { useState } from 'react';
import { FolderPlus, X } from 'lucide-react';
import { Button } from './ui/button';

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

export function NewProjectModal({ onClose, onCreate }: NewProjectModalProps) {
  const [name, setName] = useState('');
  const [path, setPath] = useState('');
  const [subtitle, setSubtitle] = useState('');
  const [paperRepo, setPaperRepo] = useState('');
  const [withAgentsMd, setWithAgentsMd] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !path.trim()) return;
    setSaving(true);
    setErr(null);
    try {
      await onCreate({
        name: name.trim(),
        path: path.trim(),
        subtitle: subtitle.trim(),
        paper_repo: paperRepo.trim() || undefined,
        with_agents_md: withAgentsMd,
      });
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4 backdrop-blur-[1px]">
      <div className="w-full max-w-md rounded-xl border border-[#E5E8EB] bg-white p-5 shadow-xl">
        <div className="flex items-center justify-between pb-3 border-b border-[#F0F2F5]">
          <div className="flex items-center gap-2">
            <FolderPlus className="h-4 w-4 text-[#1C74DD]" />
            <h3 className="text-[15px] font-semibold text-[#111827]">新建科研项目</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-[#9CA3AF] hover:bg-[#F3F4F6] hover:text-[#374151] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3.5 text-[13.5px]">
          <div>
            <label className="block text-[12.5px] font-medium text-[#555555]">项目名称 *</label>
            <input
              type="text"
              required
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：SparseRouter / ReasonRL"
              className="mt-1 w-full rounded-md border border-[#E5E8EB] px-3 py-1.5 text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#1C74DD] focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-[12.5px] font-medium text-[#555555]">本地代码仓库路径 *</label>
            <input
              type="text"
              required
              value={path}
              onChange={(e) => setPath(e.target.value)}
              placeholder="例如：~/Research/my-experiment-repo"
              className="mt-1 w-full rounded-md border border-[#E5E8EB] px-3 py-1.5 font-mono text-[12.5px] text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#1C74DD] focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[12.5px] font-medium text-[#555555]">目标会议 / 副标题</label>
              <input
                type="text"
                value={subtitle}
                onChange={(e) => setSubtitle(e.target.value)}
                placeholder="例如：NeurIPS 2027"
                className="mt-1 w-full rounded-md border border-[#E5E8EB] px-3 py-1.5 text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#1C74DD] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-[#555555]">论文仓库路径（可选）</label>
              <input
                type="text"
                value={paperRepo}
                onChange={(e) => setPaperRepo(e.target.value)}
                placeholder="~/Research/my-paper"
                className="mt-1 w-full rounded-md border border-[#E5E8EB] px-3 py-1.5 font-mono text-[12px] text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#1C74DD] focus:outline-none"
              />
            </div>
          </div>

          <label className="flex items-center gap-2 pt-1 text-[13px] text-[#374151] cursor-pointer">
            <input
              type="checkbox"
              checked={withAgentsMd}
              onChange={(e) => setWithAgentsMd(e.target.checked)}
              className="h-4 w-4 rounded accent-[#1C74DD]"
            />
            <span>自动写入 <code className="font-mono text-[12px]">AGENTS.md</code>（开启命名冻结与红绿灯汇报规范）</span>
          </label>

          {err && (
            <div className="rounded-md bg-[#fdf4f4] border border-[#eddcdc] px-3 py-2 text-[12.5px] text-[#8a2b26]">
              {err}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button type="submit" disabled={saving || !name.trim() || !path.trim()}>
              {saving ? '创建中…' : '创建并切换'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
