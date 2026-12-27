export const styles=`
.usst{color:var(--ink);font-variant-numeric:tabular-nums;overflow-wrap:anywhere;max-width:76rem;margin:auto;padding:16px}
.usst .line,.usst .tools-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.usst .line{justify-content:space-between;gap:12px}
.usst h3{font-size:1rem;line-height:1.5}
.usst :is(small,.meta),.ut small{font-size:.8125rem;color:var(--muted)}
.usst :is(button,select,input),.ut button{max-width:100%;min-width:0;border:1px solid var(--line);border-radius:6px;padding:4px 12px;min-height:32px;transition:background-color 140ms var(--out),transform 200ms var(--out)}
.usst button{white-space:normal}
.usst :is(input,select){background:var(--surface);border-color:var(--control)}
.usst button:hover,.ut button:hover{background:var(--hover)}
.usst button:active,.ut button:active{transform:scale(.975);transition-duration:80ms}
.usst button.primary{background:#1167d8;color:white;border-color:transparent;font-weight:600}
.usst button.primary:hover{filter:brightness(.92)}
.usst :is(button,select,input):focus-visible,.ut button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.usst nav button{border-color:transparent}
.usst nav [aria-current]{color:var(--accent);background:color-mix(in srgb,var(--accent) 9%,var(--surface));font-weight:600}
.usst section{margin:20px 0}
.usst .summary{border-left:4px solid var(--accent);padding-left:16px}
.usst .summary b,.usst .today,.ut b{color:var(--accent)}
.usst h2{font-size:1.125rem;margin:4px 0}
.usst .week{padding:12px 0;border-top:1px solid var(--line)}
.usst .board{display:grid;grid-template-columns:4rem repeat(7,minmax(0,1fr));border:1px solid var(--line);border-radius:8px;overflow:hidden}
.usst .head,.usst .hour{text-align:center;background:var(--background);border-bottom:1px solid var(--line);padding:8px 0}
.usst .hour{padding:0;font-size:.75rem;color:var(--muted)}
.usst .head small{display:block}
.usst .cell{border-left:1px solid var(--line);border-bottom:1px solid var(--line)}
.usst .today{background:color-mix(in srgb,var(--accent) 7%,var(--surface))}
.usst .blocks{display:grid;padding:4px;gap:4px;min-width:0}
.usst button.block{display:grid;align-content:center;text-align:left;padding:6px 8px;gap:2px;border-radius:4px;border:0;border-left:4px solid var(--accent);background:color-mix(in srgb,var(--accent) 9%,var(--surface))}
.usst .block span{font-size:.8125rem}
.usst button.exam{border-color:var(--notice);background:color-mix(in srgb,#ca821c 14%,var(--surface))}
.usst button.next{background:#1167d8;color:white}
.usst button.block:hover{box-shadow:inset 0 0 0 2px var(--accent);filter:brightness(.94)}
.usst .group{padding:16px 0 8px;color:var(--muted);font-weight:600}
.usst .row{display:grid;grid-template-columns:8rem 1fr auto;align-items:center;gap:8px;padding:12px 8px;width:100%;text-align:left;border:0;border-top:1px solid var(--line);border-radius:0}
.usst .paper{max-width:44rem;margin:20px auto}
.usst .learning .feeds{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,19rem),1fr));gap:12px;margin:16px 0 24px}
.usst .learning .feeds>div{padding:14px;background:var(--background);border:1px solid var(--line);border-radius:8px}
.usst .learning small{display:block;color:var(--muted);margin:5px 0}
.usst .learning .line>*{min-width:0;max-width:100%}
.usst .learning .week{padding:16px 0}
.usst .learning .week.summary{padding-left:12px}
.usst .learning .meta{margin:16px 0}
.usst .academic{max-width:52rem;margin:24px auto}
.usst .academic p{margin:16px 0}
.usst .academic [aria-pressed=true]{color:var(--accent);background:color-mix(in srgb,var(--accent) 9%,var(--surface));border-color:var(--accent)}
.usst .metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,8rem),1fr));gap:12px;padding:18px;margin-top:16px;color:var(--muted);font-size:.875rem;background:var(--background);border-radius:8px}
.usst .metrics strong{color:var(--ink);display:block;font-size:1.375rem;margin-top:4px}
.usst .grade{border-top:1px solid var(--line)}
.usst .grade summary{display:flex;align-items:center;justify-content:space-between;gap:16px;color:var(--ink);padding:14px 0}
.usst .grade summary span:last-child{text-align:right}
.usst .grade summary small{display:block;margin-top:4px}
.usst .grade summary span:last-child b{color:var(--accent)}
.usst .grade dl{margin-top:0}
.usst .academic progress{width:100%;height:10px;accent-color:var(--accent)}
.usst .academic table{width:100%;text-align:left;border-spacing:0}
.usst .academic :is(td,th){padding:8px 4px;border-top:1px solid var(--line)}
.usst .paper p,.usst .paper details,.usst .paper label{display:block;margin:12px 0}
.usst .drop{border:1px dashed var(--control);padding:24px 12px;text-align:center;border-radius:8px;background:var(--background)}
.usst .drag{border-color:var(--accent);background:var(--hover)}
.usst .diff,.usst .manage{border-top:1px solid var(--line);padding:12px 0}
.usst .review{max-height:45vh;overflow:auto;padding-right:4px}
.usst .paper .tools-row label{min-width:0;max-width:100%}
.usst .danger{color:var(--danger)}
.usst .warning{color:var(--notice)}
.usst dl{display:grid;grid-template-columns:auto 1fr;gap:12px 20px;margin:20px 0}
.usst dt{color:var(--muted)}
.usst summary{color:var(--accent);cursor:pointer;padding:8px 0}
.usst .message{margin:12px 0;color:var(--success)}
.ut{padding:8px 12px;display:grid;gap:4px;color:var(--ink);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.ut button{border:none;text-align:left;padding:4px 0;display:grid;gap:2px}
.usst .dates{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,145px),1fr));gap:8px;margin:12px 0 20px}
.usst .dates div{display:grid;gap:4px;background:var(--background);padding:10px;border-radius:8px}
.usst .weeks{table-layout:fixed;font-size:clamp(.7rem,1.65vw,.95rem)}
.usst .weeks .current{background:var(--hover);font-weight:700}
.usst .homework{white-space:pre-wrap;line-height:1.6}
.ut .switch{display:flex;flex-wrap:wrap;gap:5px}
.ut .switch button{padding:3px 5px;border-radius:5px}
.ut .switch [aria-pressed=true]{color:var(--accent);background:var(--hover);font-weight:600}
.ut.campus,.ut.campus button{min-width:0}
.ut.campus small{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ut .mini{border-top:1px solid var(--line);border-radius:0}
.ut .mini span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
@media(max-width:38rem){
 .usst{padding:12px}
 .usst .row{grid-template-columns:1fr;gap:4px}
 .usst :is(button,select,input){padding-inline:8px}
 .usst .summary{padding-left:8px}
}
@media(max-width:16rem){.usst{padding:6px}.ut{padding:4px 8px}.usst dl{grid-template-columns:1fr;gap:4px}}
@media(pointer:coarse){.usst :is(button,input,select),.ut button{min-height:44px}}
@media(prefers-reduced-motion:reduce){.usst button,.ut button,.usst button:active,.ut button:active{transition:none;transform:none}}
`
