export const css = `
.pc-todo { container:todo / inline-size; color:var(--ink); min-width:0 }
.pc-todo.full { max-width:992px; margin:auto; padding:var(--s5) var(--gutter) }
.pc-todo.mini { padding:var(--s2) var(--s3) }
.pc-todo header,.pc-todo .filters,.pc-todo nav,.pc-todo footer,.pc-edit footer { display:flex; align-items:center; gap:var(--s2); flex-wrap:wrap }
.pc-todo header,.pc-todo footer { justify-content:space-between }
.pc-todo nav { gap:var(--s1) }
.pc-todo nav button { color:var(--text); min-height:var(--control-height); padding-inline:var(--s3); border-radius:var(--r) }
.pc-todo nav button:hover { background:var(--background) }
.pc-todo nav button[aria-pressed=true] { background:var(--accent-bg); color:var(--accent); font-weight:600 }
.pc-todo .filters { margin:var(--s3) 0; display:grid; grid-template-columns:minmax(140px,2fr) repeat(4,minmax(0,1fr)) }
.pc-todo .filters > *,.pc-edit :is(input,textarea,select) { width:100%; min-width:0; padding:var(--s1) var(--s2); background:var(--surface); border:1px solid var(--control); border-radius:var(--r); min-height:var(--control-height) }
.pc-todo article { display:flex; align-items:center; gap:var(--s2); border-top:1px solid var(--line); padding:var(--s1) 0 }
.pc-todo.mini article:first-of-type,.pc-todo.mini .empty { border-top:0 }
.pc-todo .task { flex:1; min-width:0; overflow-wrap:anywhere; text-align:left; padding-block:var(--s1); min-height:var(--control-height) }
.pc-todo .task:hover strong { color:var(--accent) }
.pc-todo .task strong { white-space:pre-wrap }
.pc-todo input[type=checkbox] { appearance:none; cursor:pointer; width:var(--icon-target); height:var(--icon-target); margin:0; display:grid; place-content:center; flex:none }
.pc-todo input[type=checkbox]::before { content:''; box-sizing:border-box; width:17px; height:17px; border-radius:50%; border:1.5px solid var(--control) }
.pc-todo input[type=checkbox]:hover::before { border-color:var(--accent) }
.pc-todo input[type=checkbox]:checked::before { background:var(--primary); border-color:var(--accent-stroke) }
.pc-todo input[type=checkbox]:checked::after { content:''; position:absolute; width:8px; height:4px; border:solid var(--on-primary); border-width:0 0 2px 2px; transform:rotate(-45deg) translateY(-1px); place-self:center }
.pc-todo input:checked + .task strong { color:var(--muted); text-decoration:line-through }
.pc-todo .task { display:flex; align-items:center; justify-content:space-between; gap:var(--s2); flex-wrap:wrap }
.pc-todo small,.pc-todo footer,.pc-todo .empty { color:var(--muted); font-size:var(--sm) }
.pc-todo small { display:flex; flex-wrap:wrap; gap:2px var(--s3); font-variant-numeric:tabular-nums }
.pc-todo .late,.pc-todo .high { color:var(--danger) }
.pc-todo .empty { text-align:center; padding:var(--s5) 0; border-top:1px solid var(--line) }
.pc-todo footer { padding-block:var(--s2) }
.pc-edit { padding:var(--s4) var(--dialog-gutter) }
.pc-edit form { display:grid; gap:var(--s3); grid-template-columns:repeat(2,minmax(0,1fr)) }
.pc-edit h2 { font-size:var(--title); margin-bottom:var(--s4) }
.pc-edit label { display:grid; gap:var(--s1); color:var(--text); min-width:0 }
.pc-edit .wide,.pc-edit footer,.pc-edit .error { grid-column:1/-1 }
.pc-edit textarea { resize:vertical }
.pc-edit footer { justify-content:flex-end; margin-top:var(--s1) }
.pc-edit .delete { color:var(--danger); margin-right:auto }
@container todo (width < 40rem) {
  .pc-todo .filters { grid-template-columns:repeat(2,minmax(0,1fr)) }
  .pc-todo .filters input { grid-column:1/-1 }
  .pc-todo .task { display:grid; gap:2px; overflow-wrap:anywhere }
  .pc-todo .task strong { min-width:0 }
  .pc-todo nav button { padding-inline:var(--s2) }
}
@media(max-width:480px) { .pc-edit form { grid-template-columns:minmax(0,1fr) } }
@media(forced-colors:active) { .pc-todo input[type=checkbox] { appearance:auto } }
`
