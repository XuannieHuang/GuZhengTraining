/* view-report.js — 報表（現況總覽 + 月營收 + 繳費明細） */
function monthLabel(ym){ const [y,m]=ym.split('-'); return `${y} 年 ${parseInt(m,10)} 月`; }
function setReportMonth(delta){
  const [y,m]=REPORTS.month.split('-').map(Number);
  const d=new Date(y, m-1+delta, 1);
  REPORTS.month=d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0');
  render();
}
function payTotal(p){ return (p.amount||0)*(p.periods||1); }
async function resumeStudent(id){
  const s=DB.students.find(x=>x.id===id); if(!s) return;
  if(!confirm(`確定將「${s.name}」復課（狀態改回「在學」）？`)) return;
  const { error } = await sb.from('students').update({status:'在學', stopped_at:null}).eq('id',id);
  if(error){ toast('復課失敗：'+error.message); return; }
  s.status='在學'; s.stopped=null;
  render(); toast(`${s.name} 已復課（在學）`);
}

function reportView(){
  if(!REPORTS.month) REPORTS.month=today().slice(0,7);
  // ── 現況總覽（即時由目前資料算） ──
  const inschool = DB.students.filter(isActive).length;
  const newbie   = DB.students.filter(s=>s.status==='新生').length;
  const dueCnt   = DB.students.filter(isDue).length;
  const rActive  = DB.rentals.filter(r=>r.status==='租賃中').length;
  const rOver    = DB.rentals.filter(r=>rentalState(r)==='overdue').length;
  const rSoon    = DB.rentals.filter(r=>rentalState(r)==='soon').length;

  // 數字照主題分塊：學生／器材／盤點／營收。
  // 分塊之後每塊的卡片數自己決定版面 —— 奇數張時最後一張用 CSS 規則
  // 自動填滿整列（見 report.css），以後增減卡片都不用再調。
  // 顏色不拿來分主題（主題是標題的色條），只分「要不要注意」：
  // 綠＝一般、黃＝本月到期、紅＝逾期／即將完課，跟租借頁用同一套。
  let html = `<div class="addbar"><button class="addstu" onclick="openEvents()">✎ 事件修正（補登／改錯／退費）</button></div>`;

  // ── 學生 ──
  html += `${rptHead('學生', 's', '待辦', "go('todo')")}
    <div class="stat-grid">
      ${rptCard(inschool, `在學中${newbie?`（新生 ${newbie}）`:''}`, '', "go('check')")}
      ${rptCard(dueCnt, '即將完課', dueCnt?'red':'', "go('todo')")}
    </div>`;
  // 授課老師學生數：加起來就是「在學中」，攤開等於同一個數字講兩次 —— 收合起來
  html += `<button class="rpt-fold${ui.rptFold?'':' open'}" type="button" onclick="toggleRptFold()"
      aria-expanded="${!ui.rptFold}">
      <span class="car">▶</span>授課老師學生數<span class="cnt">${activeTeachers().length} 位老師</span></button>`;
  if(!ui.rptFold){
    html += `<table class="dtable rpt-t1"><colgroup><col><col></colgroup>
      <thead><tr><th>老師</th><th class="c">在學人數</th></tr></thead><tbody>`;
    activeTeachers().forEach(t=>{
      const n=DB.students.filter(s=>s.t===t.id && isActive(s)).length;
      html+=`<tr><td class="sname">${t.name}${t.role}</td><td class="c rpt-count">${n}</td></tr>`;
    });
    html+=`</tbody></table>`;
  }

  // ── 器材 ──
  html += `${rptHead('器材', 'e', '租借', "go('rental')")}
    <div class="stat-grid">
      ${rptCard(rActive, '租賃中', '', "go('rental')")}
      ${rptCard(rSoon, '本月到期', rSoon?'amber':'', "go('rental')")}
      ${rptCard(rOver, '逾期', rOver?'red':'', "go('rental')")}
    </div>`;

  // ── 盤點 ──
  html += bookBlock();

  // ── 月營收 ──
  html += `${rptHead('營收', 'm')}
    <div class="month-nav">
      <button onclick="setReportMonth(-1)">‹</button>
      <span class="ml">${monthLabel(REPORTS.month)}</span>
      <button onclick="setReportMonth(1)">›</button>
    </div>`;

  if(REPORTS.payments===null){
    html += `<div class="empty">載入繳費紀錄中…</div>`;
    return html;
  }

  const pays = REPORTS.payments.filter(p=>(p.pay_date||'').slice(0,7)===REPORTS.month);
  const total = pays.reduce((s,p)=>s+payTotal(p),0);
  html += `<div class="card rev-card"><div class="rev-big">$${total.toLocaleString()}</div>
    <div class="meta">本月 ${pays.length} 筆繳費</div></div>`;

  if(pays.length){
    // 依繳別
    const byBill={};
    pays.forEach(p=>{ const b=p.billing||'其他'; byBill[b]=byBill[b]||{amt:0,n:0}; byBill[b].amt+=payTotal(p); byBill[b].n++; });
    html+=`<table class="dtable rpt-t2"><colgroup><col><col><col></colgroup>
      <thead><tr><th>繳別</th><th class="c">筆數</th><th class="c">金額</th></tr></thead><tbody>`;
    Object.keys(byBill).forEach(b=>{ html+=`<tr><td class="sname">${b}</td><td class="c">${byBill[b].n}</td><td class="c rpt-amt">$${byBill[b].amt.toLocaleString()}</td></tr>`; });
    html+=`</tbody></table>`;

    // 依老師
    const byT={};
    pays.forEach(p=>{ const s=DB.students.find(x=>x.id===p.student_id); const tn=s?(teacherName(s.t)||'未指定'):'未連結';
      byT[tn]=byT[tn]||{amt:0,n:0}; byT[tn].amt+=payTotal(p); byT[tn].n++; });
    html+=`<div class="section-title">依老師</div><table class="dtable rpt-t2"><colgroup><col><col><col></colgroup>
      <thead><tr><th>老師</th><th class="c">筆數</th><th class="c">金額</th></tr></thead><tbody>`;
    Object.keys(byT).forEach(tn=>{ html+=`<tr><td class="sname">${tn}</td><td class="c">${byT[tn].n}</td><td class="c rpt-amt">$${byT[tn].amt.toLocaleString()}</td></tr>`; });
    html+=`</tbody></table>`;

    // 明細
    html+=`<div class="section-title">本月繳費明細</div><table class="dtable rpt-t4">
      <colgroup><col><col><col><col></colgroup>
      <thead><tr><th class="c">日期</th><th>學生</th><th class="c">方案</th><th class="c">金額</th></tr></thead><tbody>`;
    pays.slice().sort((a,b)=>(b.pay_date||'').localeCompare(a.pay_date||'')).forEach(p=>{
      const s=DB.students.find(x=>x.id===p.student_id);
      const amt=payTotal(p);
      html+=`<tr class="clickable" onclick="openPayEvent('${p.id}')"><td class="c">${fmtDate(p.pay_date)}</td><td class="sname">${s?s.name:'—'}</td>
        <td class="c">${p.billing||''}${p.periods>1?'×'+p.periods:''}</td>
        <td class="c rpt-amt-r ${amt<0?'t-red':''}">$${amt.toLocaleString()}</td></tr>`;
    });
    html+=`</tbody></table>`;
  } else {
    html+=`<div class="empty pad20">這個月還沒有繳費紀錄<br><span class="note-sub">（用 App 記的繳費會累積到這裡）</span></div>`;
  }

  // ── 已停課（流失）名單 ──
  // 停課日由近到遠；舊資料沒有停課日（系統以前沒記），排在後面、再依最後繳費日由近到遠
  const stopped = DB.students.filter(s=>s.status==='停課')
    .sort((a,b)=>{
      if(a.stopped && b.stopped) return b.stopped.localeCompare(a.stopped);
      if(a.stopped) return -1;
      if(b.stopped) return 1;
      return (b.pay||'').localeCompare(a.pay||'');
    });
  html += `<div class="section-title">🚪 已停課名單（${stopped.length}）</div>`;
  if(!stopped.length){
    html += `<div class="empty pad16">目前沒有停課學生</div>`;
  } else {
    html += `<table class="dtable rpt-t5">
      <colgroup><col><col><col><col><col></colgroup>
      <thead><tr><th>姓名</th><th>老師</th><th class="c">停課日</th><th class="c">最後繳費</th><th class="c">操作</th></tr></thead><tbody>`;
    stopped.forEach(s=>{
      html += `<tr><td class="sname">${s.name}</td><td>${teacherName(s.t)||'—'}</td>
        <td class="c">${s.stopped?fmtDate(s.stopped.slice(0,10)):'—'}</td><td class="c">${fmtDate(s.pay)}</td>
        <td class="c"><button class="resume-btn" onclick="resumeStudent('${s.id}')">↩ 復課</button></td></tr>`;
    });
    html += `</tbody></table>`;
  }

  // ── 資料匯出（CSV） ──
  html += `<div class="section-title">📥 資料匯出（CSV）</div>
    <div class="exp-row">
      <button class="exp-btn" onclick="exportPayments()">⬇ 繳費明細</button>
      <button class="exp-btn" onclick="exportRentals()">⬇ 租借清單</button>
    </div>
    <div class="meta set-note">匯出含全部紀錄；用 Excel／Google 試算表開即可。</div>`;
  return html;
}

/* 現況總覽的課本卡：庫存本數 ＋ 最後盤點日。
   超過一個月沒盤點變琥珀色提醒；完全沒建課本就不顯示這張卡。 */
/* 區塊標題：一條細色條 ＋ 區名，右邊一個入口。
   色條比 emoji 安靜，四塊各一個顏色，捲動時知道換主題了。 */
function rptHead(name, tone, goLabel, goFn){
  return `<div class="rpt-sec s-${tone}"><span class="bar"></span>${name}${
    goLabel ? `<button class="go" type="button" onclick="${goFn}">${goLabel} ›</button>` : ''}</div>`;
}
/* 卡片：大數字 ＋ 一行說明 ＋ 可點的箭頭。tone 空＝一般（綠），amber／red＝要注意 */
function rptCard(v, label, tone, fn){
  return `<button class="stat${tone?' '+tone:''}" type="button" onclick="${fn}">
    <span class="v">${v}</span><span class="l">${label}</span></button>`;
}
function toggleRptFold(){ ui.rptFold = !ui.rptFold; render(); }

/* 盤點那一塊：庫存總數 ＋ 最後盤點日。太久沒盤點才變琥珀。 */
function bookBlock(){
  if(!DB.books.length) return '';
  const total = DB.books.reduce((s,b)=>s+(b.qty||0),0);
  const last  = REPORTS.lastCount;            // undefined = 還沒載，null = 沒盤過
  let when = '—', tone = 'amber';
  if(last){
    const days = Math.round((Date.now() - new Date(last).getTime()) / 86400000);
    tone = days > 31 ? 'amber' : '';
    when = fmtDate(last);
  }else if(last === undefined){ when = '…'; tone = ''; }
  return `${rptHead('盤點', 'b', '盤點', 'openStocktake()')}
    <div class="stat-grid">
      ${rptCard(total, '課本庫存', '', "go('setting')")}
      ${rptCard(when, '最後盤點日', tone, 'openStocktake()')}
    </div>`;
}
