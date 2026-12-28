import { CircleStop, Pause, Play, Square, X } from 'lucide-react';
import type { ControlAction, TaskRow } from '../../autonomy/types';
import { Button } from '../ui/button';
import { ActionMenu } from '../ui/layers';

export function TaskControl({ task, onControl }: { task: TaskRow; onControl: (action: ControlAction, scope: { task: string }) => void }) {
  const act = (action: ControlAction) => onControl(action, { task: task.id });
  if (task.state === 'unknown') return <Button size="sm" variant="outline" onClick={() => act('reconcile')}>核实对账</Button>;
  if (task.state === 'killing') return <span className="text-xs text-ink-3">等待退出</span>;
  const held = task.state === 'held';
  const queued = held || task.state === 'queued';
  return <ActionMenu label={`控制任务 ${task.id}`} items={queued ? [
    { label: held ? '恢复排队' : '暂缓派发', icon: held ? <Play size={14}/> : <Pause size={14}/>, onClick: () => act(held ? 'resume' : 'pause') },
    { label: '取消任务', icon: <X size={14}/>, onClick: () => act('stop') },
  ] : [
    ...(task.state === 'stopping' ? [] : [{ label: '请求停止', icon: <Square size={14}/>, onClick: () => act('stop') }]),
    { label: '紧急终止', icon: <CircleStop size={14} className="text-red"/>, onClick: () => act('emergency') },
  ]}/>;
}
