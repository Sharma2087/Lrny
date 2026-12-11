// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Scripted HTML screens for the fixture: a macOS desktop with Teamspace (chat) and BuildBoard (CI dashboard).
// The page exposes __render(state) (idempotent, resolves after the next paint), __rect(target) and __texts().
import type { ScreenState } from './scenario.ts';

const I = (body: string, cls = 'ic') =>
  `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

export const ICON = {
  search: I('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
  home: I('<path d="M3 10.5 12 3l9 7.5V21h-6v-6H9v6H3z"/>'),
  chat: I('<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1.1-4.6A8 8 0 1 1 21 12z"/>'),
  bell: I('<path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>'),
  file: I('<path d="M14 3H6v18h12V7z"/><path d="M14 3v4h4"/>'),
  calendar: I('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>'),
  ok: I('<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>'),
  fail: I('<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6M15 9l-6 6"/>'),
  skip: I('<circle cx="12" cy="12" r="9"/><path d="m6 18 12-12"/>'),
  queued: I('<circle cx="12" cy="12" r="9" stroke-dasharray="3 3"/>'),
  spin: I('<circle cx="12" cy="12" r="9" stroke-opacity=".25"/><path d="M21 12a9 9 0 0 0-9-9"/>'),
  clock: I('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  branch: I('<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="7" r="2"/><path d="M6 7v10M18 9c0 5-6 4-12 8"/>'),
  commit: I('<circle cx="12" cy="12" r="3"/><path d="M3 12h6M15 12h6"/>'),
  user: I('<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>'),
  refresh: I('<path d="M20 11a8 8 0 0 0-14.5-4.5L3 9"/><path d="M3 4v5h5"/><path d="M4 13a8 8 0 0 0 14.5 4.5L21 15"/><path d="M21 20v-5h-5"/>'),
  reply: I('<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 6 6v4"/>'),
  send: I('<path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4z"/>'),
  more: I('<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>'),
  clip: I('<path d="m21 11-8.5 8.5a5 5 0 0 1-7-7L14 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L15 7"/>'),
  smile: I('<circle cx="12" cy="12" r="9"/><path d="M8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01"/>'),
  down: I('<path d="m6 9 6 6 6-6"/>'),
  box: I('<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="m3 8 9 5 9-5M12 13v8"/>'),
  download: I('<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>'),
  info: I('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>'),
  wifi: I('<path d="M2 9a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0"/><circle cx="12" cy="19" r=".5"/>'),
};

const CSS = String.raw`
*{box-sizing:border-box;margin:0;padding:0}
[hidden]{display:none!important}
html,body{width:1280px;height:800px;overflow:hidden}
body{font:14px/1.4 -apple-system,BlinkMacSystemFont,"SF Pro Text","Helvetica Neue",sans-serif;color:#1f2330;background:#1b2436;-webkit-font-smoothing:antialiased}
.ic{width:16px;height:16px;flex:none}
.mono{font-family:"SF Mono",Menlo,Monaco,monospace}
#menubar{height:25px;display:flex;align-items:center;gap:18px;padding:0 14px;background:rgba(236,236,240,.96);border-bottom:1px solid #c9c9cf;font-size:13px;color:#1d1d1f}
#menubar .apple{font-size:15px;width:14px}
#menubar b{font-weight:700}
#menubar .r{margin-left:auto;display:flex;align-items:center;gap:14px}
#menubar .share{display:flex;align-items:center;gap:6px;background:#d93636;color:#fff;border-radius:5px;padding:1px 8px;font-size:12px;font-weight:600}
#menubar .share i{width:7px;height:7px;border-radius:50%;background:#fff}
#menubar .batt{width:24px;height:11px;border:1.5px solid #1d1d1f;border-radius:3px;position:relative}
#menubar .batt:after{content:"";position:absolute;left:1.5px;top:1.5px;bottom:1.5px;width:15px;background:#1d1d1f;border-radius:1px}
.app{position:absolute;top:25px;left:0;width:1280px;height:775px;overflow:hidden}
body[data-app=teamspace] #buildboard,body[data-app=buildboard] #teamspace{display:none}
.lights{display:flex;gap:8px;align-items:center}
.lights i{width:12px;height:12px;border-radius:50%;background:#ff5f57;box-shadow:inset 0 0 0 .5px rgba(0,0,0,.2)}
.lights i:nth-child(2){background:#febc2e}.lights i:nth-child(3){background:#28c840}
.avatar{width:32px;height:32px;border-radius:50%;display:grid;place-items:center;font-size:12px;font-weight:700;color:#fff;flex:none}
.avatar.s{width:28px;height:28px;font-size:11px}
.av-mc{background:#c2410c}.av-ar{background:#0e7490}.av-pn{background:#7c3aed}.av-so{background:#15803d}.av-jl{background:#be185d}.av-ci{background:#334155;border-radius:8px}

/* Teamspace */
.ts{background:#f5f5f9}
.ts-top{height:44px;background:#2b2560;display:flex;align-items:center;padding:0 16px;gap:18px;color:#fff}
.ts-arrows{display:flex;gap:14px;color:rgba(255,255,255,.6);font-size:18px;margin-left:12px}
.ts-search{margin:0 auto;width:470px;height:28px;border-radius:6px;background:rgba(255,255,255,.14);display:flex;align-items:center;gap:8px;padding:0 10px;color:rgba(255,255,255,.72);font-size:13px}
.ts-top .avatar{width:28px;height:28px;position:relative}
.ts-top .avatar:after{content:"";position:absolute;right:-1px;bottom:-1px;width:9px;height:9px;border-radius:50%;background:#22c55e;border:2px solid #2b2560}
.ts-body{display:flex;height:731px}
.ts-rail{width:68px;background:#221d4d;display:flex;flex-direction:column;align-items:center;padding-top:12px;gap:6px}
.ts-rail .ws{width:36px;height:36px;border-radius:9px;background:#f59e0b;color:#2b2560;font-weight:800;display:grid;place-items:center;margin-bottom:10px;font-size:13px}
.rail-item{width:56px;padding:7px 0;border-radius:8px;display:flex;flex-direction:column;align-items:center;gap:3px;color:rgba(255,255,255,.65);font-size:10.5px}
.rail-item .ic{width:20px;height:20px}
.rail-item.on{background:rgba(255,255,255,.14);color:#fff}
.ts-side{width:256px;background:#efeef6;border-right:1px solid #dddbe9;padding:12px 10px}
.ws-name{display:flex;align-items:center;gap:6px;font-weight:700;font-size:16px;padding:4px 8px 12px}
.side-sec{font-size:12px;font-weight:600;color:#6b6880;padding:12px 8px 4px;display:flex;align-items:center;gap:4px}
.side-sec .ic{width:12px;height:12px}
.ch{display:flex;align-items:center;height:30px;padding:0 10px;border-radius:6px;color:#3d3a52;font-size:14px;text-decoration:none;gap:2px}
.ch .h{color:#8b88a3;font-weight:400;margin-right:4px}
.ch.unread{font-weight:700;color:#14121f}
.ch.active{background:#ffffff;color:#2b2560;font-weight:700;box-shadow:0 1px 2px rgba(30,20,80,.08)}
.ch.is-hover:not(.active){background:#e4e2f1}
.ch .badge{margin-left:auto;background:#5b5fc7;color:#fff;font-size:11px;font-weight:700;border-radius:9px;padding:0 7px;line-height:18px}
.ch:not(.unread) .badge{display:none}
.dm{display:flex;align-items:center;gap:9px;height:32px;padding:0 10px;color:#3d3a52;font-size:14px}
.dm .avatar{width:22px;height:22px;font-size:9px}
.dm .dot{width:8px;height:8px;border-radius:50%;background:#22c55e;margin-left:auto}
.dm .dot.away{background:#cbd5e1}
.ts-main{flex:1;display:flex;flex-direction:column;min-width:0}
.ts-head{height:58px;background:#fff;border-bottom:1px solid #e3e2ee;display:flex;align-items:center;padding:0 28px;gap:16px}
.ts-head h1{font-size:18px;font-weight:700;display:flex;align-items:center;gap:4px}
.ts-head h1 .h{color:#8b88a3;font-weight:500}
.ts-tabs{display:flex;gap:18px;font-size:14px;color:#6b6880;margin-left:10px;height:58px;align-items:stretch}
.ts-tabs span{display:flex;align-items:center;border-bottom:3px solid transparent}
.ts-tabs .on{color:#2b2560;font-weight:600;border-bottom-color:#5b5fc7}
.ts-head .topic{margin-left:auto;color:#6b6880;font-size:13px}
.feed{flex:1;overflow:hidden;padding:18px 40px 22px;display:flex;flex-direction:column;justify-content:flex-end;gap:14px}
.day{align-self:center;font-size:12px;color:#6b6880;background:#e9e8f2;border-radius:10px;padding:2px 12px;font-weight:600}
.post{background:#fff;border:1px solid #e3e2ee;border-radius:10px;box-shadow:0 1px 2px rgba(30,20,80,.05)}
.post-main{display:flex;gap:12px;padding:14px 18px}
.post-head{display:flex;align-items:baseline;gap:8px;margin-bottom:4px}
.post-head b{font-size:14px}
.post-head .tag{font-size:10px;font-weight:700;color:#6b6880;background:#eceaf6;border-radius:4px;padding:0 5px;line-height:16px}
.post-head .time{font-size:12px;color:#8b88a3}
.post p{font-size:14px;color:#2a2838}
.ci{border:1px solid #e3e2ee;border-left:4px solid #16a34a;border-radius:8px;padding:10px 14px;margin-top:4px;background:#fcfcfe;min-width:560px}
.ci.bad{border-left-color:#dc2626;background:#fffafa}
.ci-title{display:flex;align-items:center;gap:8px;font-weight:700;font-size:14.5px;color:#14121f}
.ci-title .ic{width:18px;height:18px;color:#16a34a}
.ci.bad .ci-title .ic{color:#dc2626}
.ci-link{color:#4f52b2;text-decoration:none}
.ci-link.is-hover{text-decoration:underline}
.ci-meta{font-size:12.5px;color:#6b6880;margin-top:3px}
.thread{border-top:1px solid #eeedf5;padding:6px 18px 4px 62px}
.treply{display:flex;gap:10px;padding:8px 0}
.treply .post-head{margin-bottom:1px}
.treply p{font-size:13.5px}
.reply-bar{border-top:1px solid #eeedf5;padding:9px 18px 10px 62px}
.reply-link{display:inline-flex;align-items:center;gap:6px;color:#4f52b2;font-size:13.5px;font-weight:600;padding:3px 8px;margin-left:-8px;border-radius:6px}
.reply-link.is-hover{background:#eceaf6}
.editor{margin:6px 18px 14px 62px;border:1px solid #d5d3e6;border-bottom:2px solid #5b5fc7;border-radius:8px;background:#fff}
.editor-text{min-height:58px;padding:10px 12px;font-size:14px;color:#14121f}
.editor-text .ph{color:#9a97b0}
.caret{display:inline-block;width:1.5px;height:17px;background:#14121f;vertical-align:-3px;margin:0 1px}
.caret.off{visibility:hidden}
.editor-tools{display:flex;align-items:center;gap:14px;padding:6px 10px 8px;color:#6b6880;font-size:13px}
.editor-tools .fmt{font-weight:700;font-family:Georgia,serif}
.send{margin-left:auto;display:flex;align-items:center;gap:6px;background:#5b5fc7;color:#fff;border:0;border-radius:6px;padding:6px 14px;font:600 13px -apple-system,sans-serif}
.send.is-hover{background:#4a4eb3}

/* BuildBoard */
.bb{background:#f6f8fb}
.bb-top{height:52px;background:#0f172a;display:flex;align-items:center;padding:0 18px;gap:22px;color:#e2e8f0}
.logo{display:flex;align-items:center;gap:9px;font-weight:700;font-size:15.5px;color:#fff;margin-left:8px}
.logo .mark{width:24px;height:24px;border-radius:6px;background:linear-gradient(135deg,#38bdf8,#6366f1);display:grid;place-items:center;color:#fff}
.logo .mark .ic{width:15px;height:15px}
.bb-nav{display:flex;gap:4px;font-size:13.5px;color:#94a3b8}
.bb-nav span{padding:6px 11px;border-radius:6px}
.bb-nav .on{background:rgba(148,163,184,.16);color:#fff}
.bb-search{margin-left:auto;width:230px;height:30px;border-radius:7px;background:#1e293b;border:1px solid #334155;display:flex;align-items:center;gap:8px;padding:0 10px;color:#94a3b8;font-size:13px}
.bb-search kbd{margin-left:auto;font:11px -apple-system,sans-serif;border:1px solid #475569;border-radius:4px;padding:0 5px;color:#94a3b8}
.bb-top .avatar{width:28px;height:28px}
.bb-page{padding:16px 36px 0;height:723px;position:relative}
.crumbs{font-size:12.5px;color:#64748b;display:flex;gap:6px}
.crumbs b{color:#0f172a;font-weight:600}
.bb-head{display:flex;align-items:flex-start;gap:16px;margin-top:12px}
.status{display:flex;align-items:center;gap:6px;border-radius:999px;padding:4px 12px 4px 9px;font-weight:700;font-size:13px;margin-top:3px;border:1px solid}
.status .ic{width:16px;height:16px}
.status.failed{background:#fef2f2;color:#b91c1c;border-color:#fecaca}
.status.running{background:#fffbeb;color:#b45309;border-color:#fde68a}
.status.passed{background:#ecfdf5;color:#047857;border-color:#a7f3d0}
.bb-titles h1{font-size:22px;font-weight:700;color:#0f172a;letter-spacing:-.2px}
.bb-titles h1 span{font-weight:400;color:#475569;margin-left:8px}
.meta{display:flex;align-items:center;gap:14px;font-size:13px;color:#64748b;margin-top:6px}
.meta span{display:flex;align-items:center;gap:5px}
.meta .ic{width:14px;height:14px}
.bb-actions{margin-left:auto;display:flex;gap:8px}
.btn{display:inline-flex;align-items:center;gap:7px;height:34px;padding:0 14px;border-radius:7px;font:600 13.5px -apple-system,sans-serif;border:1px solid #cbd5e1;background:#fff;color:#1e293b}
.btn .ic{width:15px;height:15px}
.btn.primary{background:#2563eb;border-color:#2563eb;color:#fff;box-shadow:0 1px 2px rgba(37,99,235,.3)}
.btn.primary.is-hover{background:#1d4ed8}
.btn.primary.busy{opacity:.55}
.btn.is-hover{background:#f1f5f9}
.btn.sq{width:34px;padding:0;justify-content:center}
.btn.sm{height:28px;padding:0 10px;font-size:12.5px;border-radius:6px}
.tabs{display:flex;gap:28px;margin-top:18px;border-bottom:1px solid #e2e8f0}
.tab{padding:9px 2px 10px;font-size:14px;font-weight:500;color:#64748b;border-bottom:2px solid transparent;margin-bottom:-1px}
.tab.on{color:#0f172a;font-weight:600;border-bottom-color:#2563eb}
.tab.is-hover:not(.on){color:#334155}
.panel{margin-top:18px}
.card{background:#fff;border:1px solid #e2e8f0;border-radius:10px;box-shadow:0 1px 2px rgba(15,23,42,.04)}
.card-h{display:flex;align-items:center;gap:10px;padding:12px 18px;border-bottom:1px solid #eef2f6;font-weight:600;font-size:14px;color:#0f172a}
.card-h .sub{font-weight:400;color:#64748b;font-size:13px}
table{width:100%;border-collapse:collapse;table-layout:fixed}
th{text-align:left;font-size:12px;font-weight:600;color:#64748b;text-transform:uppercase;letter-spacing:.4px;padding:9px 18px;border-bottom:1px solid #eef2f6;background:#fafbfc}
td{padding:0 18px;height:46px;border-bottom:1px solid #f1f5f9;font-size:13.5px;color:#1e293b}
tr:last-child td{border-bottom:0}
.st{display:flex;align-items:center;gap:8px;font-weight:500}
.st .ic{width:17px;height:17px}
.st.passed{color:#047857}.st.failed{color:#b91c1c}.st.running{color:#b45309}.st.queued,.st.skipped{color:#94a3b8}
.jobname{font-family:"SF Mono",Menlo,monospace;font-size:13px}
.muted{color:#64748b}
.bar{width:200px;height:6px;border-radius:3px;background:#fde68a;overflow:hidden;display:inline-block;vertical-align:middle;margin-right:10px}
.bar i{display:block;height:100%;background:#f59e0b}
.annot{display:flex;gap:10px;align-items:flex-start;margin-top:14px;padding:12px 16px;border-radius:10px;border:1px solid #fecaca;background:#fef2f2;color:#991b1b;font-size:13.5px}
.annot.good{border-color:#a7f3d0;background:#ecfdf5;color:#065f46}
.annot .ic{width:18px;height:18px;margin-top:1px}
.annot b{display:block;margin-bottom:2px}
.logs{display:flex;gap:16px}
.joblist{width:230px;flex:none;padding:6px}
.jl{display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:7px;font-size:13px;font-family:"SF Mono",Menlo,monospace;color:#334155}
.jl .ic{width:16px;height:16px}
.jl.on{background:#eff6ff;color:#1e3a8a;font-weight:600}
.jl .ok{color:#047857}.jl .bad{color:#b91c1c}.jl .skp{color:#94a3b8}
.viewer{flex:1;background:#0b1220;border-radius:10px;overflow:hidden;border:1px solid #1e293b}
.viewer-h{display:flex;align-items:center;gap:10px;padding:10px 16px;color:#cbd5e1;font-size:13px;border-bottom:1px solid #1e293b;background:#0f172a}
.viewer-h .r{margin-left:auto;color:#94a3b8;display:flex;align-items:center;gap:6px}
.loglines{padding:10px 0;font-family:"SF Mono",Menlo,monospace;font-size:12.5px;line-height:21px;color:#cbd5e1}
.ll{display:flex;padding:0 16px;white-space:pre}
.ll .n{width:34px;color:#475569;text-align:right;margin-right:16px;flex:none}
.ll .lt{color:#64748b;margin-right:12px}
.ll.pass .k{color:#4ade80}.ll.warn .k{color:#fbbf24}
.ll.err{background:rgba(239,68,68,.16);color:#fecaca}
.ll.err .k{color:#f87171;font-weight:700}
.ll.err:has(.is-hover){background:rgba(239,68,68,.26)}
.chips{display:flex;gap:8px;margin-bottom:12px}
.chip{font-size:12.5px;padding:4px 11px;border-radius:999px;border:1px solid #e2e8f0;background:#fff;color:#334155}
.chip.on{background:#0f172a;color:#fff;border-color:#0f172a}
.note{display:flex;align-items:center;gap:8px;font-size:13px;color:#475569;margin-bottom:12px}
.note .ic{color:#64748b}
.tname{font-family:"SF Mono",Menlo,monospace;font-size:12.5px}
.flaky{display:inline-block;margin-left:8px;font:700 11px -apple-system,sans-serif;color:#92400e;background:#fef3c7;border:1px solid #fde68a;border-radius:999px;padding:0 8px;line-height:18px;vertical-align:1px}
.tsub{font-size:12px;color:#94a3b8;margin-top:1px}
.acts{display:flex;gap:6px}
.form{padding:18px 22px 6px;display:grid;grid-template-columns:1fr 1fr;gap:18px 28px}
.field label{display:block;font-size:13px;font-weight:600;color:#1e293b;margin-bottom:6px}
.input{height:36px;border:1px solid #cbd5e1;border-radius:7px;padding:0 11px;display:flex;align-items:center;font-size:14px;color:#0f172a;background:#fff}
.input.focus{border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.18)}
.input .sel{background:#b4d5fe}
.input .caret{height:16px}
.help{font-size:12px;color:#64748b;margin-top:5px}
.select{justify-content:space-between}
.form-foot{display:flex;justify-content:flex-end;gap:10px;padding:16px 22px;border-top:1px solid #eef2f6;margin-top:16px}
.toast{position:absolute;right:28px;bottom:26px;display:flex;align-items:center;gap:12px;background:#0f172a;color:#fff;border-radius:10px;padding:12px 18px 12px 14px;box-shadow:0 10px 30px rgba(15,23,42,.35);min-width:300px}
.toast .ic{width:22px;height:22px;color:#4ade80}
.toast b{font-size:14px}
.toast div div{font-size:12.5px;color:#cbd5e1}
#cursor{position:fixed;left:0;top:0;width:22px;height:30px;pointer-events:none;z-index:100;filter:drop-shadow(0 1px 1.5px rgba(0,0,0,.45))}
#ripple{position:fixed;left:0;top:0;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;pointer-events:none;z-index:99;background:rgba(37,99,235,.22);border:2px solid rgba(37,99,235,.75)}
`;

const ts = (avatar: string, cls: string, name: string, time: string, body: string, tag = '') => `
  <div class="post"><div class="post-main"><div class="avatar ${cls}">${avatar}</div><div>
    <div class="post-head"><b>${name}</b>${tag ? `<span class="tag">${tag}</span>` : ''}<span class="time">${time}</span></div>${body}
  </div></div></div>`;

const TEAMSPACE = `
<section id="teamspace" class="app ts">
  <header class="ts-top"><div class="lights"><i></i><i></i><i></i></div><div class="ts-arrows">‹ ›</div>
    <div class="ts-search">${ICON.search}Search Northwind Eng</div><div class="avatar av-mc">MC</div></header>
  <div class="ts-body">
    <nav class="ts-rail"><div class="ws">NW</div>
      <div class="rail-item">${ICON.bell}<span>Activity</span></div>
      <div class="rail-item">${ICON.chat}<span>Chat</span></div>
      <div class="rail-item on">${ICON.home}<span>Channels</span></div>
      <div class="rail-item">${ICON.calendar}<span>Calendar</span></div>
      <div class="rail-item">${ICON.file}<span>Files</span></div></nav>
    <aside class="ts-side"><div class="ws-name">Northwind Eng ${ICON.down}</div>
      <div class="side-sec">${ICON.down}Channels</div>
      <a class="ch" data-ch="general"><span class="h">#</span>general</a>
      <a class="ch unread" id="ch-alerts" data-ch="build-alerts" data-t="ts-channel"><span class="h">#</span>build-alerts<span class="badge">1</span></a>
      <a class="ch" data-ch="deploys"><span class="h">#</span>deploys</a>
      <a class="ch" data-ch="incidents"><span class="h">#</span>incidents</a>
      <a class="ch" data-ch="platform-team"><span class="h">#</span>platform-team</a>
      <a class="ch" data-ch="random"><span class="h">#</span>random</a>
      <div class="side-sec">${ICON.down}Direct messages</div>
      <div class="dm"><div class="avatar av-ar">AR</div>Alex Rivera<i class="dot"></i></div>
      <div class="dm"><div class="avatar av-pn">PN</div>Priya Natarajan<i class="dot"></i></div>
      <div class="dm"><div class="avatar av-so">SO</div>Sam Okafor<i class="dot away"></i></div>
      <div class="dm"><div class="avatar av-jl">JL</div>Jordan Lee<i class="dot away"></i></div>
    </aside>
    <main class="ts-main">
      <div class="ts-head"><h1><span class="h">#</span><span id="ts-title">general</span></h1>
        <div class="ts-tabs"><span class="on">Posts</span><span>Files</span><span>Pins</span></div>
        <div class="topic" id="ts-topic"></div></div>
      <div class="feed" id="feed-general">
        <div class="day">Yesterday</div>
        ${ts('JL', 'av-jl', 'Jordan Lee', '4:52 PM', '<p>Reminder: sprint demo is Thursday at 2 PM. Add your items to the agenda doc by Wednesday.</p>')}
        <div class="day">Today</div>
        ${ts('SO', 'av-so', 'Sam Okafor', '9:40 AM', '<p>The order export endpoint is live in staging. Shout if the CSV columns look off.</p>')}
        ${ts('AR', 'av-ar', 'Alex Rivera', '10:02 AM', '<p>Morning all. I am shadowing Maya on build triage today before my on-call week.</p>')}
      </div>
      <div class="feed" id="feed-alerts" hidden>
        <div class="day">Today</div>
        ${ts('CI', 'av-ci', 'CI Bot', '9:02 AM', `<div class="ci"><div class="ci-title">${ICON.ok}Build #1839 passed on main</div><div class="ci-meta">web-app · 5m 48s · a91e0d4 “Add order export endpoint” · Sam Okafor</div></div>`, 'APP')}
        ${ts('CI', 'av-ci', 'CI Bot', '9:37 AM', `<div class="ci"><div class="ci-title">${ICON.ok}Build #1841 passed on release/2.4</div><div class="ci-meta">web-app · 6m 03s · 1d2e7b9 “Fix tax rounding for CA” · Jordan Lee</div></div>`, 'APP')}
        <div class="post"><div class="post-main"><div class="avatar av-ci">CI</div><div>
          <div class="post-head"><b>CI Bot</b><span class="tag">APP</span><span class="time">10:16 AM</span></div>
          <div class="ci bad"><div class="ci-title">${ICON.fail}<a class="ci-link" data-t="ts-alert">Build #1842 failed on main</a></div>
            <div class="ci-meta">web-app · integration-tests failed after 3m 51s</div>
            <div class="ci-meta">7f3c2a1 “Bump checkout SDK to 3.2” · Priya Natarajan</div></div>
        </div></div>
          <div class="thread">
            <div class="treply"><div class="avatar s av-pn">PN</div><div><div class="post-head"><b>Priya Natarajan</b><span class="time">10:17 AM</span></div><p>Is this my SDK bump? Unit tests were green locally.</p></div></div>
            <div class="treply" id="ts-mine" hidden><div class="avatar s av-mc">MC</div><div><div class="post-head"><b>Maya Chen</b><span class="time" id="ts-mine-time"></span></div><p id="ts-mine-text"></p></div></div>
          </div>
          <div class="reply-bar" id="ts-reply-bar"><span class="reply-link" data-t="ts-reply">${ICON.reply}Reply</span></div>
          <div class="editor" id="ts-editor" hidden><div class="editor-text" id="ts-editor-text"></div>
            <div class="editor-tools"><span class="fmt">B</span><span class="fmt"><i>I</i></span>${ICON.clip}${ICON.smile}
              <button class="send" data-t="ts-send">${ICON.send}Send</button></div></div>
        </div>
      </div>
    </main>
  </div>
</section>`;

const LOG_LINES: [string, string, string][] = [
  ['', '10:12:11', '$ npm ci --prefer-offline'],
  ['', '10:12:29', 'added 1312 packages in 18s'],
  ['', '10:12:31', '$ npm run test:integration -- --workers=8'],
  ['', '10:12:34', 'Starting integration suite: 214 tests on 8 workers'],
  ['pass', '10:13:02', '<span class="k">PASS</span>  checkout/promo-codes.spec.ts (31 tests)'],
  ['pass', '10:13:40', '<span class="k">PASS</span>  cart/guest-merge.spec.ts (18 tests)'],
  ['pass', '10:14:22', '<span class="k">PASS</span>  checkout/payment-sdk.spec.ts (12 tests)'],
  ['warn', '10:15:41', '<span class="k">WARN</span>  worker 3 memory usage 1987 MB of 2048 MB'],
  ['warn', '10:15:58', '<span class="k">WARN</span>  worker 3 memory usage 2046 MB of 2048 MB'],
  ['err', '10:16:02', '<span class="k">Killed</span>'],
  ['err', '10:16:02', '<span class="k">ERROR</span> container "integration-tests" was OOMKilled (exit code 137)'],
  ['err', '10:16:03', '<span class="k">ERROR</span> Job failed after 3m 51s · 153 tests did not run'],
];

const TESTS: { name: string; status: string; dur: string; owner: string; flaky?: boolean }[] = [
  { name: 'checkout › applies promo code at checkout', status: 'Passed', dur: '1.2 s', owner: 'Payments' },
  { name: 'cart › merges guest cart on login', status: 'Passed', dur: '0.9 s', owner: 'Payments' },
  { name: 'checkout › pays with saved card', status: 'Passed', dur: '2.4 s', owner: 'Payments' },
  { name: 'search › filters results by price', status: 'Not run', dur: '—', owner: 'Search', flaky: true },
  { name: 'orders › exports CSV report', status: 'Not run', dur: '—', owner: 'Orders' },
  { name: 'profile › updates shipping address', status: 'Not run', dur: '—', owner: 'Accounts' },
];

const testRow = (t: (typeof TESTS)[number]) => {
  const passed = t.status === 'Passed';
  const dt = (id: string) => (t.flaky ? ` data-t="${id}"` : '');
  return `<tr><td><div class="tname">${t.name}${t.flaky ? `<span class="flaky"${dt('bb-flaky')}>Flaky</span>` : ''}</div>${
    t.flaky ? '<div class="tsub">Failed 3 of the last 20 runs</div>' : ''
  }</td>
    <td><span class="st ${passed ? 'passed' : 'queued'}">${passed ? ICON.ok : ICON.skip}${t.status}</span></td><td class="muted">${t.dur}</td>
    <td><span${dt('bb-owner')}>${t.owner}</span></td>
    <td>${passed ? '' : `<div class="acts"><span class="btn sm"${dt('bb-quarantine')}>Quarantine</span><span class="btn sm"${dt('bb-assign')}>Assign to team</span></div>`}</td></tr>`;
};

const field = (label: string, value: string, opts: { id?: string; target?: string; help?: string; select?: boolean } = {}) => `
  <div class="field"><label>${label}</label>
    <div class="input${opts.select ? ' select' : ''}"${opts.id ? ` id="${opts.id}"` : ''}${opts.target ? ` data-t="${opts.target}"` : ''}>${value}${opts.select ? ICON.down : ''}</div>
    ${opts.help ? `<div class="help">${opts.help}</div>` : ''}</div>`;

const BUILDBOARD = `
<section id="buildboard" class="app bb">
  <header class="bb-top"><div class="lights"><i></i><i></i><i></i></div>
    <div class="logo"><span class="mark">${ICON.box}</span>BuildBoard</div>
    <nav class="bb-nav"><span>Pipelines</span><span class="on">Builds</span><span>Agents</span><span>Insights</span></nav>
    <div class="bb-search">${ICON.search}Search builds<kbd>⌘K</kbd></div>${ICON.bell}<div class="avatar av-mc">MC</div></header>
  <div class="bb-page">
    <div class="crumbs"><span>northwind</span>/<span>web-app</span>/<span>main</span>/<b>Build #1842</b></div>
    <div class="bb-head">
      <div class="status failed" id="bb-status"></div>
      <div class="bb-titles"><h1>Build #1842<span>Bump checkout SDK to 3.2</span></h1>
        <div class="meta"><span>${ICON.branch}main</span><span class="mono">${ICON.commit}7f3c2a1</span><span>${ICON.user}Priya Natarajan</span>
          <span id="bb-started"></span><span>${ICON.clock}<em id="bb-duration" style="font-style:normal"></em></span><span id="bb-attempt"></span></div></div>
      <div class="bb-actions"><span class="btn sq">${ICON.more}</span><span class="btn primary" data-t="bb-rerun">${ICON.refresh}Re-run</span></div>
    </div>
    <div class="tabs"><span class="tab" data-tab="summary" data-t="bb-tab-summary">Summary</span><span class="tab" data-tab="logs" data-t="bb-tab-logs">Logs</span><span class="tab" data-tab="tests" data-t="bb-tab-tests">Tests</span><span class="tab" data-tab="settings" data-t="bb-tab-settings">Settings</span></div>

    <div class="panel" id="panel-summary">
      <div class="card"><div class="card-h">Jobs<span class="sub">4 jobs · pipeline web-app / main</span></div>
        <table><thead><tr><th style="width:190px">Status</th><th style="width:300px">Job</th><th style="width:150px">Duration</th><th>Details</th></tr></thead><tbody id="bb-jobs"></tbody></table></div>
      <div class="annot" id="bb-annot-fail">${ICON.fail}<div><b>integration-tests failed</b>The container exited with code 137 (OOMKilled). 153 of 214 tests did not run.</div></div>
      <div class="annot good" id="bb-annot-ok" hidden>${ICON.ok}<div><b>All jobs passed</b>Attempt 2 finished in 8m 02s. 214 of 214 tests passed.</div></div>
    </div>

    <div class="panel logs" id="panel-logs" hidden>
      <div class="card joblist">
        <div class="jl"><span class="ok">${ICON.ok}</span>lint</div>
        <div class="jl"><span class="ok">${ICON.ok}</span>unit-tests</div>
        <div class="jl on"><span class="bad">${ICON.fail}</span>integration-tests</div>
        <div class="jl"><span class="skp">${ICON.skip}</span>deploy-preview</div></div>
      <div class="viewer"><div class="viewer-h"><b>integration-tests</b><span>· Run integration tests · 3m 51s</span><span class="r">${ICON.download}Raw log</span></div>
        <div class="loglines">${LOG_LINES.map(
          ([cls, time, text], i) => `<div class="ll ${cls}"><span class="n"${text.includes('OOMKilled') ? ' data-t="bb-log-error"' : ''}>${i + 41}</span><span class="lt">${time}</span>${text}</div>`,
        ).join('')}</div></div>
    </div>

    <div class="panel" id="panel-tests" hidden>
      <div class="note">${ICON.info}Test results for integration-tests, attempt 1</div>
      <div class="chips"><span class="chip on">All 214</span><span class="chip">Passed 61</span><span class="chip">Failed 0</span><span class="chip">Not run 153</span><span class="chip">Flaky 1</span></div>
      <div class="card"><table><thead><tr><th>Test</th><th style="width:130px">Status</th><th style="width:100px">Duration</th><th style="width:120px">Owner</th><th style="width:250px">Actions</th></tr></thead>
        <tbody>${TESTS.map(testRow).join('')}</tbody></table></div>
    </div>

    <div class="panel" id="panel-settings" hidden>
      <div class="card"><div class="card-h">Job settings<span class="sub">Changes apply to the next run of this job.</span></div>
        <div class="form">
          ${field('Job', 'integration-tests', { select: true })}
          ${field('Runner image', 'node:22-bookworm')}
          ${field('Memory limit (MB)', '', { id: 'bb-memory', target: 'bb-memory', help: 'Containers that use more memory than this are OOMKilled.' })}
          ${field('CPU cores', '2')}
          ${field('Timeout (minutes)', '30')}
          ${field('Parallel workers', '8')}
        </div>
        <div class="form-foot"><span class="btn">Cancel</span><span class="btn primary" data-t="bb-save">Save</span></div></div>
    </div>
    <div class="toast" id="bb-toast">${ICON.ok}<div><b>Saved</b><div>integration-tests settings updated</div></div></div>
  </div>
</section>`;

const CURSOR = `<svg id="cursor" viewBox="0 0 22 30"><path d="M2 2 L2 23.5 L7.6 18.2 L11.3 26.8 L14.9 25.2 L11.2 16.8 L18.8 16.8 Z" fill="#111" stroke="#fff" stroke-width="1.7" stroke-linejoin="round"/></svg>`;

/** Runs inside the page (serialised with toString), so it must not reference anything outside itself. */
function pageMain(icons: Record<string, string>): void {
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const caret = (on: boolean) => `<span class="caret${on ? '' : ' off'}"></span>`;
  const JOB_ICON: Record<string, string> = { passed: icons.ok ?? '', failed: icons.fail ?? '', running: icons.spin ?? '', queued: icons.queued ?? '', skipped: icons.skip ?? '' };
  const STATUS_TEXT: Record<string, string> = { failed: 'Failed', running: 'Running', passed: 'Passed' };
  const JOB_TEXT: Record<string, string> = { passed: 'Passed', failed: 'Failed', running: 'Running', queued: 'Queued', skipped: 'Skipped' };
  let hover: Element | null = null;
  const w = window as unknown as Record<string, unknown>;

  w.__render = (s: ScreenState) => {
    document.body.dataset.app = s.app;
    $('mb-app').textContent = s.app === 'teamspace' ? 'Teamspace' : 'BuildBoard';
    $('mb-clock').textContent = s.clock;

    for (const el of document.querySelectorAll<HTMLElement>('.ch')) el.classList.toggle('active', el.dataset.ch === s.ts.channel);
    $('ch-alerts').classList.toggle('unread', s.ts.unread);
    const alerts = s.ts.channel === 'build-alerts';
    $('ts-title').textContent = s.ts.channel;
    $('ts-topic').textContent = alerts ? 'CI notifications for main and release branches · 24 members' : 'Company-wide announcements · 61 members';
    $('feed-general').hidden = alerts;
    $('feed-alerts').hidden = !alerts;
    $('ts-reply-bar').hidden = s.ts.replyOpen;
    $('ts-editor').hidden = !s.ts.replyOpen;
    $('ts-editor-text').innerHTML = s.ts.replyText ? esc(s.ts.replyText) + caret(s.ts.caret) : caret(s.ts.caret) + '<span class="ph">Reply</span>';
    $('ts-mine').hidden = !s.ts.sent;
    $('ts-mine-time').textContent = s.ts.sentTime;
    $('ts-mine-text').textContent = 'Fixed: build #1842 was OOMKilled (exit code 137). I raised the memory limit to 4096 MB and re-ran it, it is green now.';

    for (const el of document.querySelectorAll<HTMLElement>('.tab')) el.classList.toggle('on', el.dataset.tab === s.bb.tab);
    for (const p of ['summary', 'logs', 'tests', 'settings']) $('panel-' + p).hidden = s.bb.tab !== p;
    const st = $('bb-status');
    st.className = 'status ' + s.bb.status;
    const icon = s.bb.status === 'running' ? (icons.spin ?? '').replace('<svg ', `<svg style="transform:rotate(${s.bb.spin}deg)" `) : s.bb.status === 'passed' ? icons.ok : icons.fail;
    st.innerHTML = (icon ?? '') + STATUS_TEXT[s.bb.status];
    document.querySelector('[data-t="bb-rerun"]')?.classList.toggle('busy', s.bb.status === 'running');
    $('bb-started').textContent = s.bb.started;
    $('bb-duration').textContent = s.bb.duration;
    $('bb-attempt').textContent = 'Attempt ' + s.bb.attempt;
    $('bb-jobs').innerHTML = s.bb.jobs
      .map((j, i) => {
        let details = '';
        if (j.state === 'failed') details = '<span style="color:#b91c1c">Exited with code 137 (OOMKilled)</span>';
        else if (j.state === 'running' && i === 2) details = `<span class="bar"><i style="width:${Math.round(s.bb.progress * 100)}%"></i></span><span class="muted">${Math.round(s.bb.progress * 214)} of 214 tests</span>`;
        else if (j.state === 'running') details = '<span class="muted">Running…</span>';
        else if (j.state === 'skipped') details = '<span class="muted">Skipped because integration-tests failed</span>';
        else if (j.state === 'queued') details = '<span class="muted">Waiting for an agent</span>';
        else if (i === 2) details = '<span class="muted">214 of 214 tests passed</span>';
        const ic = j.state === 'running' ? (JOB_ICON.running ?? '').replace('<svg ', `<svg style="transform:rotate(${s.bb.spin}deg)" `) : JOB_ICON[j.state];
        return `<tr><td><span class="st ${j.state}">${ic}${JOB_TEXT[j.state]}</span></td><td class="jobname">${j.name}</td><td class="muted">${j.duration}</td><td>${details}</td></tr>`;
      })
      .join('');
    $('bb-annot-fail').hidden = s.bb.status !== 'failed';
    $('bb-annot-ok').hidden = s.bb.status !== 'passed';
    const mem = $('bb-memory');
    mem.classList.toggle('focus', s.bb.memoryFocus);
    mem.innerHTML = s.bb.memorySelected ? `<span class="sel">${esc(s.bb.memory)}</span>` : esc(s.bb.memory) + (s.bb.memoryFocus ? caret(s.bb.caret) : '');
    const toast = $('bb-toast');
    toast.style.opacity = String(s.bb.toast);
    toast.hidden = s.bb.toast <= 0;

    $('cursor').style.transform = `translate(${s.cursor.x - 2}px,${s.cursor.y - 2}px)`;
    const rip = $('ripple');
    rip.hidden = !s.ripple;
    if (s.ripple) {
      rip.style.transform = `translate(${s.ripple.x}px,${s.ripple.y}px) scale(${0.35 + s.ripple.p * 0.9})`;
      rip.style.opacity = String(1 - s.ripple.p);
    }
    const under = document.elementFromPoint(s.cursor.x, s.cursor.y);
    const h = under ? under.closest('[data-t],.btn,.ch,.tab,.send,.reply-link,.ll.err') : null;
    if (h !== hover) {
      hover?.classList.remove('is-hover');
      h?.classList.add('is-hover');
      hover = h;
    }
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))));
  };

  w.__rect = (target: string) => {
    const el = document.querySelector(`[data-t="${target}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  };

  /** Every visible text on the current screen, one string per text block. */
  w.__texts = () => {
    const out = new Set<string>();
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const el = n as HTMLElement;
      if (el.id === 'cursor' || el.closest('script,style')) continue;
      if (!el.checkVisibility()) continue;
      const own = [...el.childNodes].filter((c) => c.nodeType === Node.TEXT_NODE).map((c) => c.textContent ?? '').join('').trim();
      if (own) out.add(own.replace(/\s+/g, ' '));
      if (el.matches('[data-t],.btn,.tab,.ch,.ci-title,.ll,.input,.chip,.status,.st,label,h1,.post-head,.toast b')) {
        const all = (el.innerText || '').replace(/\s+/g, ' ').trim();
        if (all && all.length <= 160) out.add(all);
      }
    }
    return [...out];
  };
}

export function screensHtml(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Lrny fixture</title><style>${CSS}</style></head>
<body data-app="teamspace">
<div id="menubar"><span class="apple">\uF8FF</span><b id="mb-app">Teamspace</b><span>File</span><span>Edit</span><span>View</span><span>Window</span><span>Help</span>
  <div class="r"><span class="share"><i></i>Sharing screen</span>${ICON.wifi}<span class="batt"></span><span id="mb-clock"></span></div></div>
${TEAMSPACE}
${BUILDBOARD}
<div id="ripple" hidden></div>
${CURSOR}
<script>(${pageMain.toString()})(${JSON.stringify(ICON)});</script>
</body></html>`;
}

/** Labels of every control on the two screens (what a verbatim step label may name). */
export const CONTROL_LABELS: readonly string[] = [
  '#build-alerts',
  '#general',
  'Build #1842 failed on main',
  'Reply',
  'Send',
  'Summary',
  'Logs',
  'Tests',
  'Settings',
  'Re-run',
  'Memory limit (MB)',
  'Save',
  'Cancel',
  'Quarantine',
  'Assign to team',
  'Flaky',
  'Owner',
  'Job settings',
  'Timeout (minutes)',
  'CPU cores',
  'Runner image',
  'Parallel workers',
  'Saved',
  'Passed',
  'Failed',
  'Running',
  'integration-tests',
  'OOMKilled',
  'Teamspace',
  'BuildBoard',
];
