import {DomUtils,parseDocument} from 'htmlparser2'
import {fail,object,field,type Row} from './portal.ts'

export type Attachment={name:string;path:string}
export type Homework={description:string;questions:string[];status:string;score:string;feedback:string;files:Attachment[]}
function plain(text:string){
  const doc=parseDocument(text.replace(/<br\b[^>]*>|<\/(?:p|div|li|tr)>/gi,'$&\n'))
  for(const el of DomUtils.findAll(n=>['script','style','noscript'].includes(n.name),doc.children))DomUtils.removeElement(el)
  return DomUtils.getText(doc.children).replace(/[ \t]+/g,' ').replace(/\n+/g,'\n').trim().slice(0,12000)
}
const record=(v:unknown):Row=>v&&typeof v==='object'&&!Array.isArray(v)?object(v):{}
const list=(v:unknown)=>Array.isArray(v)?v.map(record):[]
export function parseTronHomework(activity:Row,submission:Row|null):Homework{
  const info=record(activity.data),sub=submission??{},review=record(sub.submission_correct)
  const score=field(sub,'final_score','score')||field(review,'instructor_score','score')
  const status=sub.is_retracted?'已撤回':sub.is_draft?'草稿':score?'已批阅':sub.submitted_at||sub.marked_submitted?'已提交':
    field(sub,'status')||'未获取到提交状态'
  const questions=list(activity.questions??info.questions).slice(0,200).map(q=>
    [plain(field(q,'title','content','description','stem')),...list(q.options).map(o=>plain(field(o,'content','text')))].filter(Boolean).join('\n').slice(0,4000)).filter(Boolean)
  const files:Attachment[]=[]
  for(const f of [...list(activity.uploads),...list(info.uploads),...list(sub.uploads),...list(review.uploads)]){
    const id=field(f,'id'),name=field(f,'name','file_name').slice(0,200)||'附件'
    const path=/^\d+$/.test(id)&&info.allow_download!==false&&f.allow_download!==false?'uploads/'+id+'/blob':''
    if(!files.some(v=>v.name===name&&v.path===path))files.push({name,path})
  }
  return {description:plain(field(info,'description','content')||field(activity,'description','content')),
    questions,status,score,feedback:plain(field(sub,'instructor_comment')||field(review,'comment')),files:files.slice(0,50)}
}
export function parseCxHomework(html:string):Homework{
  const root=parseDocument(html).children
  for(const el of DomUtils.findAll(n=>['script','style','noscript'].includes(n.name),root))DomUtils.removeElement(el)
  const text=(cls:RegExp)=>{
    const node=DomUtils.findOne(n=>cls.test(n.attribs.class??''),root)
    return node?plain(DomUtils.getOuterHTML(node)):''
  }
  const q=/\b(singleQues\w*|questionLi|questionBlock|TiMu|mark_item)\b/
  const primary=DomUtils.findAll(n=>q.test(n.attribs.class??''),root)
  const nodes=primary.length?primary:DomUtils.findAll(n=>/\b(Zy_TItle|newZy_TItle|qtContent|questionContent|stem_title)\b/.test(n.attribs.class??''),root)
  const questions=[...new Set(nodes.filter(n=>!DomUtils.findOne(m=>q.test(m.attribs.class??''),n.children))
    .map(n=>plain(DomUtils.getOuterHTML(n)).slice(0,4000)).filter(Boolean))].slice(0,200)
  const description=text(/\b(workDescription|work-desc|work_require|workTextWrap|workTitle|work-title|workContent)\b/)
  const score=text(/\b(result_number|last_number|numspan|mark_score|score)\b/).slice(0,60)||DomUtils.textContent(root).match(/得分[:：]\s*(\d+(?:\.\d+)?)/)?.[1]||''
  const feedback=text(/\b(teacherComment|teacher-comment|mark_comment|marking_comment|teacherRemark|pj_text|pingyu|comment|remark|grayDiv)\b/)
  const status=text(/\b(workStatus|status|state)\b/).slice(0,60)||DomUtils.textContent(root).match(/已批阅|已提交|未提交|已完成|待批阅|已退回|草稿/)?.[0]||(score?'已批阅':'')
  const files:Attachment[]=[]
  for(const a of DomUtils.getElementsByTagName('a',root)){
    const href=a.attribs.href??''
    if(!/attachment|download|\/file\/|\.(pdf|docx?|xlsx?|pptx?|zip|txt)([?#]|$)/i.test(href)&&!a.attribs.download)continue
    const url=href.startsWith('//')?'https:'+href:href.startsWith('/')?'https://mooc1.chaoxing.com'+href:href
    const path=/^https:\/\/[a-z0-9.-]+\.chaoxing\.com\/[^\s\\]+$/i.test(url)?url:''
    files.push({name:(a.attribs.download||a.attribs.title||DomUtils.textContent(a).trim()||'附件').slice(0,200),path})
  }
  for(const el of DomUtils.getElementsByTagName('iframe',root)){
    const {objectid,filename,name}=el.attribs
    if(!objectid||!/^[A-Za-z0-9_-]{1,128}$/.test(objectid))continue
    const path='cloud:'+objectid
    if(!files.some(f=>f.path===path))files.push({name:(filename||name||'超星附件').slice(0,200),path})
  }
  if(!questions.length&&!description&&!files.length&&!score&&!feedback&&!status)fail('未识别到超星作业详情，请刷新超星或到原平台查看。')
  return {description,questions,status:status||'未获取到提交状态',score,feedback,files:files.slice(0,50)}
}
