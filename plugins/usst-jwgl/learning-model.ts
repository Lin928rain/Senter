export type Source='tron'|'cx'
export const platforms={tron:'一网畅学',cx:'超星'}
export type Course={id:string;name:string;classId:string;courseId:string;cpi:string}
export type Work={id:string;course:string;title:string;due:number|null;done:boolean}
export type Notice={id:string;course:string;title:string;body:string;time:number|null}
export type Material={id:string;title:string;kind:string;files:string[]}
export type Feed={courses:Course[];work:Work[];notices:Notice[];time:number;notice?:string}
export type Link={tron:string;cx:string}
export type Task=Work & {minutes:number;sent:boolean}
export type Board={auto?:Partial<Record<Source,boolean>>;connected:boolean;revision:number;links:Link[];courses:Omit<Course,'cpi'>[];tasks:Task[];notices:Notice[];updated:Record<Source,number>}
export const sourceOf=(id:string):Source=>id.startsWith('cx:')?'cx':'tron'
export const label=(id:string)=>platforms[sourceOf(id)]
