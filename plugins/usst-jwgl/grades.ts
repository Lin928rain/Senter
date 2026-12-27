export type Grade={
  title:string;course:string;term:string;kind:string;method:string
  score:string;credit:number|null;point:number|null;percent:number|null
  regular:string;final:string;regularRatio:string;finalRatio:string
}
export type Rank={
  term:string;time:string;temporary:boolean;point:string;score:string
  major:number|null;classSize:number|null;college:number|null
  points:(number|null)[];scores:(number|null)[]
}
export type Credit={name:string;earned:number|null;required:number|null;passed:boolean|null}
export type Academic={grades:Grade[];ranks:Rank[];credits:Credit[];time:number;notice?:string}
export type Section='grades'|'credits'|'ranks'

export function passed(g:Grade){
  return (g.point??0)>0 || (g.percent??0)>=60 ||
    (g.percent===null && /^(通过|合格|及格|优|良|中|优秀|良好|中等)$/.test(g.score))
}

function better(a:Grade,b:Grade){
  if(passed(a)!==passed(b))return passed(a)
  if(passed(a) && a.kind.includes('重修')!==b.kind.includes('重修'))return a.kind.includes('重修')
  if((a.point??-1)!==(b.point??-1))return (a.point??-1)>(b.point??-1)
  return (a.percent??-1)>(b.percent??-1)
}

// A local estimate only. Keep every attempt in the detail list. Missing
// scores and missing grade points have separate weight denominators.
export function summarize(rows:Grade[]){
  const effective=new Map<string,Grade>()
  for(const row of rows){
    const key=row.course?'id:'+row.course:'name:'+row.title
    const old=effective.get(key)
    if(!old || better(row,old))effective.set(key,row)
  }
  const chosen=new Set(effective.values())
  let credit=0,points=0,pointWeight=0,scores=0,scoreWeight=0
  for(const row of chosen){
    const weight=row.credit??0
    if(passed(row))credit+=weight
    if(row.point!==null){points+=row.point*weight;pointWeight+=weight}
    if(row.percent!==null){scores+=row.percent*weight;scoreWeight+=weight}
  }
  return {chosen,credit:+credit.toFixed(3),point:pointWeight?points/pointWeight:null,
    score:scoreWeight?scores/scoreWeight:null}
}
