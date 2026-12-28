import type { TaskRow } from '../../autonomy/types';

export function TurnTiming({task}:{task:TaskRow}) {
  const u=task.usage;
  return <>
    {task.started!=null&&task.started-task.created>=0.1&&
      <span>排队 {(task.started-task.created).toFixed(1)} 秒</span>}
    {u.submitted_seconds!=null&&<span>提交前 {u.submitted_seconds.toFixed(1)} 秒</span>}
    {u.first_text_seconds!=null&&<span title="从任务开始到收到第一段公开文字，包含连接和提交时间">
      首段文字 {u.first_text_seconds.toFixed(1)} 秒</span>}
    {u.requests!=null&&<span>工具报告 {u.requests} 次请求</span>}
    {u.cost_usd!=null&&<span>费用 ${u.cost_usd.toFixed(4)}</span>}
  </>;
}
