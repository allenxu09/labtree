import { SelectField } from '../ui/controls';
import { useRef, useState, type FormEvent } from 'react';
import { Check, Copy, Download, Plus, X } from 'lucide-react';
import { Button } from '../ui/button';
import { Overlay } from './Overlay';
import type { ProjectsResponse } from '../../types';

export function quote(text:string) {
  return "'" + text.replaceAll("'", "'\\''") + "'";
}

export function projectCli(path: string, config?: ProjectsResponse['onboarding']) {
  const cli = config ? 'LABTREE_HOME='+quote(config.home)+' '+config.cli : 'labtree';
  return cli+' --repo '+quote(path)+' ';
}

export function autonomyCli(path: string, config?: ProjectsResponse['onboarding']) {
  return projectCli(path,config)+'autonomy ';
}

interface Entry { type:'commands'|'evaluators'; name:string; argv:string }
const providers = [['codex','Codex'],['claude','Claude Code'],['agy','Antigravity']];

function AccessSetup({path,config}:{path:string; config:ProjectsResponse['onboarding']}) {
  const [allowed,setAllowed]=useState<string[]>([]);
  const [steps,setSteps]=useState<Entry[]>([]);
  const [devices,setDevices]=useState('');
  const [copied,setCopied]=useState('');
  const [file,setFile]=useState('~/Downloads/labtree-policy.json');
  const target = {commands:{} as Record<string,string[]>, evaluators:{} as Record<string,string[]>,
    devices:devices.split(/[,，\s]+/).filter(Boolean)};
  let valid = target.devices.every(d=>/^\d+$/.test(d));
  for (const row of steps) {
    try {
      const args:unknown=JSON.parse(row.argv);
      if(!/^[\w][\w.-]*$/.test(row.name) || !Array.isArray(args) || !args.length || args.some(v=>typeof v!=='string'||!v.trim()) || Object.hasOwn(target[row.type],row.name)) throw Error();
      target[row.type][row.name]=args;
    } catch {valid=false}
  }
  const policy = JSON.stringify({providers:allowed,targets:{local:target}},null,2);
  const download=()=>{
    const url=URL.createObjectURL(new Blob([policy],{type:'application/json'}));
    const a=document.createElement('a');a.href=url;a.download='labtree-policy.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1500);
  };
  const fileArg=file.startsWith('~/')?'"$HOME"/'+quote(file.slice(2)):quote(file);
  const prefix=autonomyCli(path,config);
  const commands=prefix+'enable --policy '+fileArg+'\n'+prefix+'token'+(/Mac/.test(navigator.platform)?' | pbcopy':'');
  return (
    <div className="mt-4 grid gap-4 text-sm">
      <fieldset>
        <legend className="mb-2 font-medium">允许使用的模型</legend>
        <div className="flex flex-wrap gap-4">
          {providers.map(([id,name])=><label key={id} className="flex items-center gap-2">
            <input type="checkbox" className="size-4 accent-ink" checked={allowed.includes(id)}
              onChange={e=>setAllowed(e.target.checked?[...allowed,id]:allowed.filter(v=>v!==id))}/>{name}
          </label>)}
        </div>
      </fieldset>
      <details>
        <summary className="text-ink-2">本地命令与 GPU</summary>
        <div className="mt-3 grid gap-3">
          {steps.map((row,i)=>{
            const update=(patch:Partial<Entry>)=>setSteps(steps.map((s,j)=>j===i?{...s,...patch}:s));
            return <div className="grid gap-2" key={i}>
              <div className="flex items-center gap-2">
                <SelectField label="命令用途" variant="field" className="max-w-28" value={row.type}
                  onChange={type=>update({type})} options={[{value:'commands',label:'计算'},{value:'evaluators',label:'评测'}]}/>
                <input className="lt-input" placeholder="命令名" aria-label="命令名" value={row.name} onChange={e=>update({name:e.target.value})}/>
                <Button type="button" variant="ghost" size="icon" aria-label="移除命令" onClick={()=>setSteps(steps.filter((_,j)=>j!==i))}><X size={15}/></Button>
              </div>
              <input className="lt-input font-mono" aria-label="命令参数数组" value={row.argv} placeholder='["python3", "train.py"]' onChange={e=>update({argv:e.target.value})}/>
            </div>
          })}
          <Button type="button" size="sm" className="justify-self-start" variant="outline" onClick={()=>setSteps([...steps,{type:'commands',name:'',argv:''}])}><Plus size={15}/>添加命令</Button>
          <label>已获授权的 GPU 编号<input className="lt-input mt-2" value={devices} placeholder="0, 1" onChange={e=>setDevices(e.target.value)}/></label>
        </div>
      </details>
      {!valid&&<p className="text-red">检查命令名、JSON 参数和 GPU 编号。</p>}
      <div className="border-t border-line pt-4">
        <Button type="button" size="sm" variant="outline" onClick={download} disabled={!valid}><Download size={15}/>下载策略文件</Button>
        <label className="mt-4 block">下载后在本机终端运行
          <input type="text" aria-label="下载文件路径" value={file} className="lt-input mt-2 font-mono" onChange={e=>setFile(e.target.value)}/>
        </label>
        <div className="mt-2 rounded-md border border-line bg-inset p-3 text-[13px]">
          <code className="block whitespace-pre-wrap break-all">{commands}</code>
          <Button type="button" size="sm" variant="outline" className="mt-3" disabled={!valid||!file.trim()}
            onClick={async()=>{try{await navigator.clipboard.writeText(commands);setCopied('已复制')}catch{setCopied('请选中命令复制')}}}>
            {copied==='已复制'?<Check size={14}/>:<Copy size={14}/>}{copied||'复制命令'}
          </Button>
        </div>
        <p className="mt-2 text-[13px] text-ink-3">运行前检查路径。启用后将替换此项目的授权。</p>
      </div>
    </div>
  );
}

export function ConnectDialog({onClose,path,onboarding,onConnect}:{
  onClose:()=>void; path:string; onboarding?:ProjectsResponse['onboarding']; onConnect:(token:string)=>Promise<void>;
}){
  const tokenField=useRef<HTMLInputElement>(null);
  const [busy,setBusy]=useState(false);
  async function importToken(file:File){
    if(!tokenField.current || busy) return;
    setError('');
    tokenField.current.value='';
    try {
      if(file.size>128) throw Error();
      const token=(await file.text()).trim();
      if(!/^[A-Za-z0-9_-]{43}$/.test(token)) throw Error();
      if(tokenField.current) tokenField.current.value=token;
    } catch {setError('请选择本机 LabTree 项目的 token 文件。')}
  }
  const [error,setError]=useState('');
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    const token=String(new FormData(e.currentTarget).get('token')||'').trim();
    if(!token) return;
    setBusy(true);
    try {await onConnect(token)} catch{setError('无法连接。请确认项目已启用，令牌与当前项目一致。')} finally{setBusy(false)}
  }
  return <Overlay title="连接自主引擎" onClose={onClose}>
    <form onSubmit={submit}>
      <label className="block">项目令牌<input ref={tokenField} autoFocus type="password" name="token" className="lt-input mt-2" placeholder="粘贴本地令牌" required autoComplete="off"/></label>
      <div className="mt-3 flex items-center justify-between gap-3">
        <label className="cursor-pointer rounded text-[13px] text-ink-2 hover:underline focus-within:ring-2">
          选择令牌文件
          <input type="file" className="sr-only" disabled={busy} onChange={e=>{
            const file=e.currentTarget.files?.[0];
            e.currentTarget.value='';
            if(file) void importToken(file);
          }}/>
        </label>
        <span className="text-[13px] text-ink-3">本标签页刷新后可重连</span>
        <Button disabled={busy}>{busy?'连接中…':'连接'}</Button>
      </div>
      {error&&<p role="alert" className="mt-3 text-red">{error}</p>}
    </form>
    <details className="mt-5 border-t border-line pt-4">
      <summary className="font-medium">首次启用项目</summary>
      {onboarding&&path?<AccessSetup path={path} config={onboarding}/>:<p className="mt-3 text-ink-2">在运行服务的项目环境执行 <code>labtree autonomy token</code>。需要配置新项目时，请使用完整版工作台。</p>}
    </details>
  </Overlay>
}
