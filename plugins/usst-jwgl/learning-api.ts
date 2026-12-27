import {parseTronHomework,parseCxHomework,type Homework} from './homework.ts'
import type {Network,NetworkRequest,NetworkResponse} from '@pc/plugin-sdk'
import {cas,request,fail,object,field} from './portal.ts'
import {tronCourses,tronWork,tronNotices,tronMaterials,cxCourses,cxWork,cxNotices,cxMaterials} from './learning-parse.ts'
import type {Source,Course,Feed,Material} from './learning-model.ts'

const tron='https://1906.usst.edu.cn'
const auth=tron+':8600/auth/realms/usst/protocol/openid-connect/'
const callback='https://mobile-download.tronclass.com.cn/callback.html'
const client='TronClassApp'
const mooc='https://mooc1-api.chaoxing.com'
const cxLogin=cas+'/authserver/login?service='+encodeURIComponent('https://tyrzfw.chaoxing.com/auth3/usst/cas/index')
const cxOrigin=/^https:\/\/[a-z0-9.-]+\.chaoxing\.com(?:\/|$)/i

function data(res:NetworkResponse){
  if(res.status!==200)fail('课程平台请求失败，请稍后重试。')
  try{return object(JSON.parse(res.body))}
  catch{fail('课程平台未返回有效数据，请重新连接教务。')}
}
function next(url:string,raw:string){
  if(!raw||/[\s\\]/.test(raw)||raw.length>8192)fail('课程平台的登录跳转无效。')
  const location=raw.replace(/&amp;/g,'&').split('#')[0]
  const origin=url.split('/').slice(0,3).join('/')
  if(location.startsWith('//'))return 'https:'+location
  if(location.startsWith('/'))return origin+location
  if(location.startsWith('?'))return url.split('?')[0]+location
  return location.startsWith('https://')?location:url.split('?')[0].replace(/[^/]*$/,'')+location
}
const shared={cookies:'session'} as const
async function sso(net:Network,source:Source){
  let url=source==='tron'?auth+'auth?client_id='+client+'&response_type=code&scope=openid&redirect_uri='+encodeURIComponent(callback):cxLogin
  for(let n=0;n<14;n++){
    if(source==='tron'&&url.startsWith(callback+'?')){
      const code=/[?&]code=([^&]+)/.exec(url)?.[1]
      if(!code)fail('一网畅学未授权登录。')
      return decodeURIComponent(code)
    }
    const school=url.startsWith(cas+'/')
    if(!school && !(source==='tron'?url.startsWith(tron+':8600/')||url.startsWith(tron+'/'):cxOrigin.test(url)))
      fail('课程平台要求其他登录方式，请先在官网核对。')
    // Reuse the existing CAS session. No password is posted to either platform.
    const res=await request(net,url,school||source==='tron'?{}:shared)
    if([301,302,303,307,308].includes(res.status)){
      url=next(url,res.headers.location)
      continue
    }
    if(school)fail('学校统一认证需要重新登录，请在教务连接中断开并重新登录。')
    if(source==='cx'&&res.status===200){
      const target=/(?:window\.)?location(?:\.href)?\s*=\s*["']([^"']+)["']/.exec(res.body)?.[1]
      if(!target)return ''
      url=next(url,target.replace(/\\u0026/gi,'&').replace(/\\\//g,'/'))
      continue
    }
    fail('课程平台登录未完成，请核对学校统一认证状态。')
  }
  return fail('课程平台登录跳转过多。')
}

async function tronClient(net:Network,student:string){
  const headers:Record<string,string>={Accept:'application/json'}
  const get=(path:string)=>request(net,tron+'/api/'+path,{headers})
  let profile=await get('users/me')
  if(profile.status!==200||!profile.body.trim().startsWith('{')||!field(data(profile),'user_no')){
    const code=await sso(net,'tron')
    const token=field(data(await request(net,auth+'token',{method:'POST',form:{
      grant_type:'authorization_code',client_id:client,code,redirect_uri:callback
    }})),'access_token')
    if(!token)fail('一网畅学未返回登录授权。')
    const login=await request(net,tron+'/api/login?login=access_token',{method:'POST',json:{access_token:token,org_id:1}})
    if(login.status!==200)fail('一网畅学登录失败。')
    const session=login.headers['x-session-id']||(login.body.trim().startsWith('{')?field(data(login),'session_id'):'')
    if(session)headers['x-session-id']=session
    profile=await get('users/me')
  }
  if(field(data(profile),'user_no')!==student)fail('一网畅学账号与教务账号不一致。')
  return Object.assign(async(path:string)=>data(await get(path)),{
    studentId:field(data(profile),'id'),get,
    file:(path:string)=>request(net,tron+'/api/'+path,{headers,encoding:'download',redirect:'follow'})
  })
}
const cxGet=(net:Network,url:string,opts:Partial<NetworkRequest>={})=>request(net,url,{...shared,...opts})

export async function fetchFeed(net:Network,student:string,source:Source):Promise<Feed>{
  if(source==='tron'){
    const get=await tronClient(net,student)
    const courses=tronCourses(await get('my-courses'))
    const work=tronWork(await get('todos'))
    return {courses,work,notices:[],time:Date.now()}
  }
  await sso(net,'cx')
  const courses=cxCourses(data(await cxGet(net,mooc+'/mycourse/backclazzdata?view=json&rss=1')))
  const res=await cxGet(net,mooc+'/work/stu-work')
  if(res.status!==200)fail('暂时无法获取超星作业。')
  const work=cxWork(res.body,courses)
  try{
    const notices=cxNotices(data(await cxGet(net,'https://notice.chaoxing.com/pc/notice/getNoticeList',{
      method:'POST',form:{type:'0',sort:'0'}
    })),courses)
    return {courses,work,notices,time:Date.now()}
  }catch{
    return {courses,work,notices:[],time:Date.now(),notice:'超星课程和作业已更新。公告暂时无法读取，保留上次公告。'}
  }
}

export async function fetchCourse(net:Network,student:string,course:Course){
  if(course.id.startsWith('tron:')){
    const get=await tronClient(net,student)
    const base='courses/'+course.courseId+'/'
    const notices=tronNotices(await get(base+'bulletins'),course.id)
    const materials=tronMaterials(await get(base+'activities'))
    return {notices,materials:limit(materials)}
  }
  if(!course.cpi)fail('超星没有提供本课程的章节入口。')
  const query='courseid='+course.courseId+'&clazzid='+course.classId+'&cpi='+course.cpi+'&ut=s'
  const page=await cxGet(net,'https://mooc2-ans.chaoxing.com/mycourse/studentcourse?'+query)
  if(page.status!==200)fail('超星登录已失效，请刷新课程。')
  return {materials:limit(cxMaterials(page.body))}
}
function limit(materials:Material[]){
  if(materials.length>500)fail('课程资料过多，请在课程平台查看。')
  return materials
}


export async function homework(net:Network,student:string,id:string,course:Course|undefined,index?:number,fromCourse=false):Promise<{name:string;token:string}|Omit<Homework,"files">&{files:{name:string;available:boolean}[]}>{
  let detail:Homework
  let download:(path:string)=>Promise<NetworkResponse>
  const key=id.split(':')[1]
  if(!/^\d+$/.test(key))fail('无效的作业编号。')
  if(id.startsWith('tron:')){
    const api=await tronClient(net,student)
    if(fromCourse){
      const items=tronMaterials(await api('courses/'+course!.courseId+'/activities'))
      if(!items.some(m=>m.kind==='作业'&&m.id===key))fail('此作业已不在课程活动中。')
    }
    const activity=await api('activities/'+key)
    if(field(activity,'id')!==key)fail('作业编号不匹配。')
    let sub=null
    if(/^\d+$/.test(api.studentId)){
      const res=await api.get('course/activities/'+key+'/students/'+api.studentId+'/submission')
      if(res.status===200&&res.body.trim().startsWith('{'))sub=data(res)
      if(sub&&field(sub,'activity_id')&&field(sub,'activity_id')!==key)fail('提交记录与作业不匹配。')
    }
    detail=parseTronHomework(activity,sub)
    download=api.file
  }else{
    if(!course)fail('未识别该作业的超星课程，请在平台查看。')
    const host='https://mooc1.chaoxing.com'
    let url=host+'/work/phone/work?courseId='+course.courseId+'&classId='+course.classId+'&workId='+key
    let html=''
    for(let i=0;i<5;i++){
      const res=await cxGet(net,url)
      const path=res.headers.location||/["'](\/work\/phone\/(?:selectWorkQuestion|doHomeWork)[^"']*)["']/.exec(res.body)?.[1]
      if(path){
        const target=next(url,path)
        if(target!==url&&cxOrigin.test(target)&&/\/work\//.test(target)){url=target;continue}
      }
      if(res.status!==200)fail('无法读取超星作业，请刷新超星登录状态。')
      html=res.body
      break
    }
    detail=parseCxHomework(html)
    download=async path=>{
      if(path.startsWith('cloud:')){
        const info=data(await cxGet(net,'https://contestyd.chaoxing.com/app/files/'+path.slice(6)+'/getYunFiles?key=allData'))
        const href=field(object(info.data),'download')
        path=href.startsWith('//')?'https:'+href:href
        if(!cxOrigin.test(path))fail('平台未提供下载地址。')
      }
      return cxGet(net,path,{encoding:'download',redirect:'follow'})
    }
  }
  // Resolve each attachment against the current assignment. Do not expose signed URLs.
  if(index!==undefined){
    const file=detail.files[index]
    if(!file?.path)fail('平台未提供可下载的文件。')
    const res=await download(file.path).catch(()=>fail('附件下载失败，请稍后重试或在原平台下载。'))
    if(res.status!==200||!res.body||/text\/html/i.test(res.headers['content-type']??''))fail('附件不可用，请在原平台下载。')
    return {name:file.name,token:res.body}
  }
  return {...detail,files:detail.files.map(f=>({name:f.name,available:!!f.path}))}
}
