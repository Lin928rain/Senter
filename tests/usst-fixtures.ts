export const calendar=(...events:string[])=>[
  'BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//USST JWGL Assistant//CN',
  'BEGIN:VTIMEZONE','TZID:Asia/Shanghai','BEGIN:STANDARD','DTSTART:19700101T000000',
  'END:STANDARD','END:VTIMEZONE',...events,'END:VCALENDAR',''
].join('\n')

export const course=(id=1,place='主楼 302',start='20991231T094500',end='20991231T115500')=>[
  'BEGIN:VEVENT','UID:course_'+id+'_w11_d3_n3@usst.jwgl','DTSTAMP:20261001T000000Z',
  'DTSTART;TZID=Asia/Shanghai:'+start,'DTEND;TZID=Asia/Shanghai:'+end,
  'SUMMARY:数据结\n 构 '+id,'LOCATION:'+place,
  'DESCRIPTION:教师: 李老师\\,王老师\\n节次: 第3-5节\\n周次: 第11周\\n学期: 2099-2100-1',
  'BEGIN:VALARM','TRIGGER:-PT15M','ACTION:DISPLAY','DESCRIPTION:上课提醒','END:VALARM','END:VEVENT'
].join('\n')

export const exam=(date='21000102')=>[
  'BEGIN:VEVENT','UID:exam_100_'+date+'_1@usst.jwgl',
  'DTSTART:'+date+'T010000Z','DTEND:'+date+'T030000Z',
  'SUMMARY:【考试】线性代数','LOCATION:综合楼 (座位号: 18)',
  'DESCRIPTION:科目: 线性代数\\n考场: 综合楼\\n座位号: 18\\n场次: 第1场',
  'BEGIN:VALARM','DESCRIPTION:考试提醒','END:VALARM','END:VEVENT'
].join('\n')
