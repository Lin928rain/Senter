import type {Frontend,ViewProps} from '@pc/plugin-sdk'
import {local} from './calendar.ts'
import {summarize,type Academic,type Section,type Grade} from './grades.ts'

const sections={grades:'成绩',credits:'学分进度',ranks:'排名'}
const decimal=(value:number|null)=>value===null?'—':value.toFixed(2)
const part=(score:string,ratio:string)=>(score||'—')+(ratio?'（占比 '+ratio+'）':'')
const ranking=(n:number|null,total:number|null)=>n?n+(total?' / '+total:''):'—'

export function createAcademic(React:Parameters<Frontend>[0]){
  function Transcript({grades}:{grades:Grade[]}){
    const [term,setTerm]=React.useState('')
    const [phrase,setPhrase]=React.useState('')
    const terms=[...new Set(grades.map(g=>g.term))].sort().reverse()
    const rows=grades.filter(g=>!term||g.term===term)
    const metrics=summarize(rows)
    const visible=rows.filter(g=>(g.title+' '+g.course+' '+g.kind).toLowerCase().includes(phrase.trim().toLowerCase()))
    return <>
      <div className="line">
        <select aria-label="成绩学期" value={term} onChange={e=>setTerm(e.target.value)}>
          <option value="">全部学期</option>
          {terms.map(t=><option key={t}>{t}</option>)}
        </select>
        <input type="search" aria-label="筛选成绩" placeholder="课程名、课程号或重修" value={phrase} onChange={e=>setPhrase(e.target.value)}/>
      </div>
      <div className="metrics">
        <div>已获学分<strong>{metrics.credit}</strong></div>
        <div>加权均分<strong>{decimal(metrics.score)}</strong></div>
        <div>加权绩点<strong>{decimal(metrics.point)}</strong></div>
      </div>
      <details className="meta"><summary>本地估算 · {metrics.chosen.size} 门课程，{rows.length} 条成绩</summary>
        按所选学期统计，搜索只筛选明细。同一课程号（缺失时按名称）计一次，优先通过的重修，再比较绩点与百分制成绩。
        缺少分数或绩点时不计入对应加权平均。以学校公布的学分与排名为准。
      </details>
      {!visible.length&&<p role="status">没有匹配的成绩。</p>}
      {visible.map((g,i)=><details key={JSON.stringify([g.course,g.term,g.kind,g.score,i])} className="grade">
        <summary><span><b>{g.title}</b><small>{[g.term,g.kind,!metrics.chosen.has(g)&&'未计入估算'].filter(Boolean).join(' · ')}</small></span>
          <span><b>{g.score||'未公布'}</b><small>{g.credit??'—'} 学分 · 绩点 {g.point??'—'}</small></span></summary>
        <dl>{[['课程号',g.course],['考核方式',g.method],['平时成绩',part(g.regular,g.regularRatio)],['期末成绩',part(g.final,g.finalRatio)],['百分制成绩',g.percent??'—']].map(([label,value])=>
          <React.Fragment key={label}><dt>{label}</dt><dd>{value||'—'}</dd></React.Fragment>)}</dl>
      </details>)}
    </>
  }
  function Report({section,result}:{section:Section;result:Academic}){
    if(!result[section].length)return <p role="status">教务系统暂无{sections[section]}记录。</p>
    if(section==='grades')return <Transcript grades={result.grades}/>
    if(section==='credits')return <>{result.credits.map((c,i)=><div className="manage" key={i}>
      <div className="line"><b>{c.name}</b><span>{c.earned??'—'} / {c.required??'—'} 学分 {c.passed===true?'· 已达标':c.passed===false?'· 未达标':''}</span></div>
      {c.earned!==null && !!c.required && <progress aria-label={c.name} value={Math.min(c.earned,c.required)} max={c.required}/>}
    </div>)}</>
    return <>{result.ranks.map((r,i)=><section className="manage" key={i}>
      <div className="line"><b>{r.term}</b><small>{r.temporary?'临时排名':'正式排名'} · {r.time||'统计时间未提供'}</small></div>
      <p>加权绩点 {r.point||'—'}　加权均分 {r.score||'—'}</p>
      <table><thead><tr><th>范围</th><th>绩点排名</th><th>成绩排名</th></tr></thead>
        <tbody>{[r.major,r.classSize,r.college].map((total,j)=><tr key={j}>
          <th>{['专业','班级','学院'][j]}</th><td>{ranking(r.points[j],total)}</td><td>{ranking(r.scores[j],total)}</td>
        </tr>)}</tbody></table>
    </section>)}</>
  }
  return function AcademicPage(p:ViewProps){
    const [section,setSection]=React.useState<Section>('grades')
    const [data,setData]=React.useState<Academic>()
    const [busy,setBusy]=React.useState(false)
    const [error,setError]=React.useState('')
    const connected=(p.result as {connected:boolean}).connected
    React.useEffect(()=>{if(!connected)setData(undefined)},[connected])
    async function query(){
      if(busy)return
      setData(undefined);setBusy(true);setError('')
      try{
        const res=await p.call('query-academic',{section}) as Academic
        if(res.notice){setError(res.notice);p.refresh()}
        else setData(res)
      }catch(e){setError(e instanceof Error?e.message:String(e))}
      finally{setBusy(false)}
    }
    return <section className="academic">
      <div className="line">
        <div className="tools-row">{(Object.keys(sections) as Section[]).map(k=>
          <button key={k} aria-pressed={section===k} disabled={busy} onClick={()=>{
            if(k!==section){setSection(k);setData(undefined);setError('')}
          }}>{sections[k]}</button>)}</div>
        <div className="tools-row">
          {connected && data && <button onClick={()=>setData(undefined)}>清除显示</button>}
          {connected?<button className="primary" disabled={busy} onClick={()=>void query()}>
            {busy?'正在查询…':(data?'刷新':'查询')+sections[section]}</button>:
            <button className="primary" onClick={()=>p.openPage('online')}>连接教务系统</button>}
        </div>
      </div>
      {error&&<p role="alert" className="danger">{error}</p>}
      {!connected?<p>连接并核对本人身份后可查询学业信息。</p>:!data?
        <p className="meta">{busy?'正在核对本人档案…':'点击查询后读取本人'+sections[section]+'。结果仅在当前页面显示，离开后清除。'}</p>:
        <><p className="meta">教务系统 · {local(data.time).slice(0,16).replace('T',' ')} 查询 · 仅本页显示</p>
          <Report section={section} result={data}/></>}
    </section>
  }
}
