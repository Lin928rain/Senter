import {DomUtils,parseDocument} from 'htmlparser2'
import type {Network} from '@pc/plugin-sdk'
import {portal,request,checked,field,object,fail,stop,type Row} from './portal.ts'
import type {Grade,Rank,Credit,Section,Academic} from './grades.ts'

const base=portal+'/jwglxt/'
const paths={
  grades:'cjcx/cjcx_cxXsfxcjIndex.html?doType=query',
  ranks:'cjpmtj/cjpmtj_cxLnCjpmtjIndex.html?doType=query&gnmkdm=N309110',
  credits:'xsxy/xsxyqk_cxXsxyqkIndex.html?gnmkdm=N105515&layout=default'
}
function text(row:Row,...keys:string[]){
  const value=field(row,...keys)
  if(value.length>200)fail('学业字段过长，请在教务系统核对。')
  return value
}
function number(raw:string,max=10000){
  if(!/^\d+(?:\.\d+)?$/.test(raw)||+raw>max)return null
  return +raw
}
function term(row:Row){
  const year=text(row,'xnmmc','XNMC','xnm','XNM').replace(/学年/g,'')
  const name=text(row,'xqmmc','XQMC').replace(/第|学期/g,'').trim()
  const code=text(row,'xqm','XQM')
  const label=name || ({'3':'1','12':'2','16':'3'} as Record<string,string>)[code] || code
  const yearTitle=/^\d{4}$/.test(year)?year+'-'+(+year+1):year
  return [yearTitle,label?'第'+label+'学期':''].filter(Boolean).join(' ')||'未标明学期'
}
export function grade(row:Row):Grade{
  const title=text(row,'kcmc','KCMC')
  if(!title)fail('成绩记录缺少课程名，请在教务系统核对。')
  const score=text(row,'cj','CJ','bfzcj','BFZCJ')
  return {title,course:text(row,'kch','KCH','kch_id'),term:term(row),
    kind:text(row,'ksxzmc','ksxz','KSXZMC'),method:text(row,'khfsmc','KHFSMC'),
    score,credit:number(text(row,'xf','XF')),point:number(text(row,'jd','JD'),10),
    percent:number(text(row,'bfzcj','BFZCJ'),100)??number(score,100),
    regular:text(row,'pscj'),final:text(row,'qmcj'),regularRatio:text(row,'psbl'),finalRatio:text(row,'qmbl')}
}
function rank(row:Row,temporary:boolean):Rank{
  const count=(k:string)=>number(text(row,k),1000000)||null
  return {term:term(row),time:text(row,'CZSJ'),temporary:temporary||text(row,'TJLX')==='2',
    point:text(row,'JQJD1','JQJD'),score:text(row,'JQCJ1','JQCJ'),
    major:count('NJZYRS'),classSize:count('BJRS'),college:count('XYRS'),
    points:['JQJDPM','BJJQJDPM','XYJQJDPM'].map(count),scores:['PM','BJJQCJPM','XYJQCJPM'].map(count)}
}
export function credits(html:string):Credit[]{
  // Some versions embed the category tags inside JavaScript string literals.
  // Read the markup without evaluating scripts or returning any raw HTML.
  const seen=new Set<string>(),list:Credit[]=[]
  for(const [tag] of html.matchAll(/<p\b[^>]{0,1500}>[^<]{0,500}/gi)){
    const node=DomUtils.getElementsByTagName('p',parseDocument(tag).children)[0]
    if(!node)continue
    const a=node.attribs
    if(!a.class?.split(/\s+/).includes('title1')||!a.id||seen.has(a.id)||a.yqzdxf===undefined)continue
    const name=DomUtils.textContent(node).split('\u00a0')[0].replace(/^[\s'"+]+|[\s'"+]+$/g,'')
    if(!name||name.length>120||list.length>=300)fail('培养方案格式异常，无法核对学分。')
    seen.add(a.id)
    list.push({name,earned:number(a.yxxf??''),required:number(a.yqzdxf),passed:a.sftg==='1'?true:a.sftg==='0'?false:null})
  }
  if(!list.length)fail('未识别到培养方案，请在教务系统核对学分。')
  return list
}
function owner(row:Row,student:string){
  const id=field(row,'xh','XH')
  if(id&&id!==student)stop('学业数据与当前登录账号不符，已停止查询。')
}
async function records(network:Network,section:'grades'|'ranks',student:string,temporary=false){
  const ranking=section==='ranks',size=ranking?100:500
  const headers:Record<string,string>={Referer:base+(ranking?'cjpmtj/cjpmtj_cxLnCjpmtjIndex.html?gnmkdm=N309110&layout=default':'xtgl/index_initMenu.html')}
  if(ranking)headers['X-Requested-With']='XMLHttpRequest'
  const rows:Row[]=[],seen=new Set<string>()
  let total:number|undefined,pages:number|undefined
  for(let page=1;page<=8;page++){
    const form:Record<string,string>={xnm:'',xqm:'',_search:'false',nd:String(Date.now()),
      'queryModel.currentPage':String(page),'queryModel.showCount':String(size),
      'queryModel.sortName':ranking?'czsj':'','queryModel.sortOrder':ranking?'desc':'asc'}
    if(ranking)Object.assign(form,{tjlx:temporary?'2':'1',tjkssj:'',sfzx:'',xjzt:'',zyfx_id:'',time:'0'})
    const res=await request(network,base+paths[section],{method:'POST',headers,form})
    if(res.status===901)stop('教务会话已过期，请重新连接。')
    const body=checked(res)
    let json:unknown
    try{json=JSON.parse(body)}catch{fail('没有收到有效的学业数据，请稍后重试。')}
    const data=object(json)
    owner(data,student)
    if(data.xsxx)owner(object(data.xsxx),student)
    if(!Array.isArray(data.items))fail('教务未返回学业列表，请在教务系统核对。')
    const current=field(data,'currentPage','pageNumber'),count=field(data,'totalCount','totalResult'),last=field(data,'totalPage','totalPages')
    if(current && +current!==page || count && total!==undefined && total!==+count ||
       last && pages!==undefined && pages!==+last)fail('学业分页发生变化，请重新查询。')
    if(count)total=+count
    if(last)pages=+last
    if([total,pages].some(n=>n!==undefined&&(!Number.isSafeInteger(n)||n<0)))fail('学业分页格式异常。')
    const signature=JSON.stringify(data.items)
    if(seen.has(signature))fail('教务返回了重复的学业分页。')
    seen.add(signature)
    for(const item of data.items){
      const row=object(item)
      owner(row,student)
      rows.push(row)
    }
    if(rows.length>1000)fail('学业记录过多，请在教务系统查看。')
    if(pages!==undefined?page>=pages:total!==undefined?rows.length>=total:data.items.length<size){
      if(total!==undefined && rows.length!==total || pages===0 && rows.length)fail('学业记录不完整，请重新查询。')
      return rows
    }
    if(!data.items.length)fail('学业分页缺失，请重新查询。')
  }
  return fail('学业数据超过可查询的分页数。')
}

export async function academic(network:Network,student:string,section:Section):Promise<Academic>{
  const report:Academic={time:Date.now(),grades:[],credits:[],ranks:[]}
  if(section==='credits'){
    report.credits=credits(checked(await request(network,base+paths.credits)))
  }else if(section==='grades'){
    report.grades=(await records(network,section,student)).map(grade)
  }else{
    for(const temporary of [false,true]){
      report.ranks=(await records(network,section,student,temporary)).map(row=>rank(row,temporary))
        .filter(r=>[...r.points,...r.scores].some(Boolean))
      if(report.ranks.length)break
    }
  }
  return report
}
