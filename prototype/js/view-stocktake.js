/* view-stocktake.js — 課本盤點
 *
 * 從設定頁的「📋 盤點」進來（不在導覽裡，跟事件修正同一個模式）。
 *
 * **沒有存檔這個動作。** 填一格，那本的數量當場就更新了 —— 跟核對頁改已上堂數
 * 同一套（樂觀更新、背景送、失敗顯示在進度列）。所以盤到一半隨時可以走，
 * 下次回來從還沒點的那邊接著點。進度存在資料庫不是記憶體：
 *
 *   books.counted_at     這一輪點過了沒（null＝還沒點）＝核對頁的 students.checked
 *   books.count_base     這一輪開始前的數量，差異＝qty − count_base
 *   books.by_area        各區數量，同時就是課本清單上顯示的位置
 *   books.count_move_id  這一輪那筆流水，重填時更新它而不是再寫一筆
 *
 * count_base 一定要另外存：即時存之後 qty 馬上等於合計，沒有基準就看不出
 * 這一輪盤到什麼差異。
 *
 * 「完成這一輪」不是存檔，是把進度清掉開新的一輪（＝核對頁的「清除·開始新一梯」），
 * 不按也不會掉資料。按下去先給一張回顧，看這一輪盤出什麼。
 *
 * 一本書常常分散在好幾個地方，所以分三區走（BOOK_AREAS），系統自動加總。
 * 書架順序跟系統順序對不起來，所以搜尋是主要的找法，不是備案。
 */

/* 同步狀態：待送幾筆、哪幾本沒送成功。
   核對頁失敗只跳一個 toast，連填幾十格時很容易錯過，所以這裡停在進度列上。 */
let STOCK_SYNC = { pending: 0, failed: [] };
const STOCK_SAVING = {};     // book_id -> 正在送
const STOCK_QUEUED = {};     // book_id -> 送完後還要再送一次（連打時只保留最後狀態）

function openStocktake(){
  ui.screen = 'stocktake';
  ui.stock = { area: BOOK_AREAS[0], q: '', view: 'count', round: null };
  STOCK_SYNC = { pending: 0, failed: [] };
  loadBookPhotos().then(render);
  render();
}

/* ---------- 讀狀態 ---------- */
function stOn(b){ return !!b.countedAt; }                 // 這一輪點過了
function stBase(b){ return b.countBase == null ? (b.qty || 0) : b.countBase; }
function stDiff(b){ return stOn(b) ? (b.qty || 0) - stBase(b) : 0; }
/* 這一輪還沒點的，欄位一律留白 —— by_area 裡放的是上一輪的分布，
   直接顯示出來會變成「看起來已經點過了」。 */
function stAt(b, area){
  if(!stOn(b)) return null;
  return b.byArea && b.byArea[area] != null ? b.byArea[area] : null;
}
function stTouched(b, area){ return stAt(b, area) != null; }
function stDoneCount(){ return DB.books.filter(stOn).length; }
function stAreaCount(a){ return DB.books.filter(b=>stTouched(b, a)).length; }
function stAreaNote(b){
  const parts = BOOK_AREAS.filter(a=>stAt(b, a) != null).map(a=>`${a} ${stAt(b, a)}`);
  return parts.join(' · ') || null;
}

/* ---------- 填一格 ---------- */
function setStockAt(id, area, v){
  const b = DB.books.find(x=>x.id === id);
  if(!b) return;
  const t = String(v == null ? '' : v).trim();

  // 這一輪第一次碰這本：記下基準，並從空的分布重新算（不沿用上一輪）
  const first = !stOn(b);
  if(first){ b.countBase = b.qty || 0; }
  const by = first ? {} : Object.assign({}, b.byArea || {});

  if(t === '') delete by[area];
  else { const n = parseInt(t, 10); by[area] = isNaN(n) ? 0 : Math.max(0, n); }

  if(Object.keys(by).length){
    b.byArea = by;
    b.qty = BOOK_AREAS.reduce((n, a)=>n + (by[a] || 0), 0);
    b.countedAt = new Date().toISOString();
  }else{
    // 整本清空＝取消這一輪對這本的盤點，數量退回開始前。
    // 位置一起作廢 —— 留著半套（位置是新的、數量是舊的）只會誤導。
    b.qty = stBase(b);
    b.byArea = null;
    b.countedAt = null;
    b.countBase = null;
  }
  saveStock(b);
  renderStockBody();
}

function bumpStockAt(id, area, d){
  const b = DB.books.find(x=>x.id === id);
  if(!b) return;
  const cur = stAt(b, area);
  setStockAt(id, area, Math.max(0, (cur == null ? 0 : cur) + d));
}

/* ---------- 送出 ---------- */
/* 一本一本串行送，連打時後面的覆蓋前面的 —— 不然同一本會插出兩筆流水。 */
async function saveStock(b){
  if(STOCK_SAVING[b.id]){ STOCK_QUEUED[b.id] = true; return; }
  STOCK_SAVING[b.id] = true;
  STOCK_SYNC.pending++;
  renderStockBar();
  try{
    if(!stOn(b)){
      // 取消這本：流水一起刪掉，不留一筆 qty_after 跟現況不符的紀錄
      if(b.countMoveId){
        const { error } = await sb.from('book_moves').delete().eq('id', b.countMoveId);
        if(error) throw error;
        b.countMoveId = null;
      }
    }else if(b.countMoveId){
      const { error } = await sb.from('book_moves')
        .update({ qty_after:b.qty, note:stAreaNote(b) }).eq('id', b.countMoveId);
      if(error) throw error;
    }else{
      const { data, error } = await sb.from('book_moves').insert({
        book_id:b.id, kind:'盤點', move_date:today(),
        qty_before:stBase(b), qty_after:b.qty, note:stAreaNote(b)
      }).select('id').single();
      if(error) throw error;
      b.countMoveId = data.id;
    }
    const { error:e2 } = await sb.from('books').update({
      qty: b.qty, by_area: b.byArea, counted_at: b.countedAt,
      count_base: b.countBase, count_move_id: b.countMoveId
    }).eq('id', b.id);
    if(e2) throw e2;

    STOCK_SYNC.failed = STOCK_SYNC.failed.filter(x=>x !== b.id);
    if(stOn(b)) REPORTS.lastCount = today();
  }catch(e){
    if(STOCK_SYNC.failed.indexOf(b.id) < 0) STOCK_SYNC.failed.push(b.id);
  }finally{
    STOCK_SYNC.pending--;
    STOCK_SAVING[b.id] = false;
    renderStockBar();
    if(STOCK_QUEUED[b.id]){ delete STOCK_QUEUED[b.id]; saveStock(b); }
  }
}

function retryStock(){
  const ids = STOCK_SYNC.failed.slice();
  STOCK_SYNC.failed = [];
  renderStockBar();
  ids.forEach(id=>{ const b = DB.books.find(x=>x.id === id); if(b) saveStock(b); });
}

/* ---------- 完成這一輪 ---------- */
function finishStocktake(){
  const done = DB.books.filter(stOn);
  if(!done.length){ toast('這一輪還沒點任何一本'); return; }
  if(STOCK_SYNC.failed.length){
    toast(`還有 ${STOCK_SYNC.failed.length} 本沒存成功，先點進度列上的紅字重送`);
    return;
  }
  ui.stock.round = {
    n: done.length,
    rest: DB.books.length - done.length,
    changed: done.filter(b=>stDiff(b) !== 0)
      .map(b=>({ name:b.name, from:stBase(b), to:b.qty || 0 }))
  };
  ui.stock.view = 'review';
  render();
}

/* 回顧看完才真的清進度。數量早就寫進去了，這一步只是換新的一輪。 */
async function closeStockRound(){
  const done = DB.books.filter(stOn);
  done.forEach(b=>{ b.countedAt = null; b.countBase = null; b.countMoveId = null; });
  REPORTS.lastCount = today();
  ui.stock.view = 'count';
  ui.stock.round = null;
  render();
  const { error } = await sb.from('books')
    .update({ counted_at:null, count_base:null, count_move_id:null })
    .not('counted_at', 'is', null);
  if(error) toast('進度沒清乾淨，重新整理一次：' + error.message);
}

/* ---------- 畫面 ---------- */
function setStockArea(a){ ui.stock.area = a; render(); }
function setStockQ(v){ ui.stock.q = v.trim(); renderStockBody(); }

function stockRowHtml(b){
  const area = ui.stock.area, on = stOn(b);
  const v = stAt(b, area), d = stDiff(b);
  const cls = d < 0 ? 't-red' : (d > 0 ? 't-primary' : 't-muted');
  return `<div class="st-row ${on && d !== 0 ? 'diff' : ''}">
    ${bookThumb(b)}
    <div class="name">${b.name}</div>
    <div class="st-stp">
      <button type="button" onclick="bumpStockAt('${b.id}','${area}',-1)" aria-label="減一">−</button>
      <input type="number" min="0" inputmode="numeric" placeholder="–" value="${v == null ? '' : v}"
        aria-label="在${area}點到幾本" data-act="stnum" data-id="${b.id}">
      <button type="button" onclick="bumpStockAt('${b.id}','${area}',1)" aria-label="加一">＋</button>
    </div>
    <div class="st-sum"><b>合計 ${on ? (b.qty || 0) : '–'}</b>這輪前 ${stBase(b)}</div>
    <div class="st-diff ${cls}">${!on || d === 0 ? '—' : (d > 0 ? '+' + d : d)}</div>
  </div>`;
}

function stocktakeBody(){
  if(!DB.books.length) return `<div class="empty">尚未建立課本</div>`;
  const area = ui.stock.area, q = ui.stock.q;
  const shown = q ? DB.books.filter(b=>b.name.indexOf(q) >= 0) : DB.books;
  if(!shown.length) return `<div class="chk-card"><div class="st-sub all">沒有符合「${q}」的課本</div></div>`;
  const todo = shown.filter(b=>!stTouched(b, area));
  const done = shown.filter(b=> stTouched(b, area));
  const h = todo.length
    ? todo.map(stockRowHtml).join('')
      + (done.length ? `<div class="st-sub">${area}已點 ${done.length} 本</div>`
                       + done.map(stockRowHtml).join('') : '')
    : `<div class="st-sub all">${area}這些都點過了 🎉</div>` + done.map(stockRowHtml).join('');
  return `<div class="chk-card">${h}</div>`;
}

function stockChipsHtml(){
  return BOOK_AREAS.map(a=>
    `<button type="button" class="st-chip ${ui.stock.area === a ? 'on' : ''}" onclick="setStockArea('${a}')">
      <b>${a}</b><span>${stAreaCount(a)} / ${DB.books.length}</span></button>`).join('');
}

function stockBarHtml(){
  const n = stDoneCount(), total = DB.books.length;
  const pct = total ? Math.round(n / total * 100) : 0;
  const f = STOCK_SYNC.failed.length;
  const sync = f ? `<button type="button" class="st-sync bad" onclick="retryStock()">${f} 筆沒存成功</button>`
    : `<span class="st-sync${STOCK_SYNC.pending ? ' wait' : ''}">${
        STOCK_SYNC.pending ? '待同步 ' + STOCK_SYNC.pending : (n ? '已同步' : '尚未開始')}</span>`;
  return `<span class="st-cnt">${n} / ${total}</span>
    <span class="st-bar2"><i style="width:${pct}%"></i></span>${sync}`;
}

function stockReviewHtml(){
  const r = ui.stock.round;
  return `<div class="st-rv">
    <h4>這一輪盤點 · ${fmtDate2(today())}</h4>
    <div class="st-rvstat">
      <div><b>${r.n}</b><span>點了</span></div>
      <div class="${r.changed.length ? 'hi' : ''}"><b>${r.changed.length}</b><span>數量有變</span></div>
      <div><b>${r.rest}</b><span>沒碰，不動</span></div>
    </div>
    ${r.changed.length
      ? `<div class="st-rvlist">${r.changed.map(c=>{
          const d = c.to - c.from;
          return `<div class="st-rvrow"><span class="name">${c.name}</span>
            <span class="mv">${c.from} → <b>${c.to}</b></span>
            <span class="st-diff ${d < 0 ? 't-red' : 't-primary'}">${d > 0 ? '+' + d : d}</span></div>`;
        }).join('')}</div>`
      : `<div class="st-rvnote">點到的都跟這輪前一樣，沒有差異。</div>`}
    <div class="st-rvnote">數量在你填的當下就存好了，這張只是回顧。
      按「知道了」清掉進度，下一輪從乾淨的開始。</div>
    <button class="btn primary block" onclick="closeStockRound()">知道了</button>
  </div>`;
}

function stocktakeView(){
  if(ui.stock.view === 'review'){
    return `<div class="ev-top"><span class="ev-ttl">這一輪的結果</span></div>
      <div class="st-prog">${stockBarHtml()}</div>
      ${stockReviewHtml()}`;
  }
  return `<div class="ev-top">
      <button class="ev-back" onclick="go('setting')">‹ 返回設定</button>
    </div>
    <div class="st-prog" id="stbar">${stockBarHtml()}</div>
    <input class="inp st-srch" id="stq" placeholder="🔍 搜尋課本" value="${ui.stock.q}"
      aria-label="搜尋課本" oninput="setStockQ(this.value)">
    <div class="st-chips" id="stchips">${stockChipsHtml()}</div>
    <div id="stbody">${stocktakeBody()}</div>
    <div class="st-foot">
      <button class="btn primary block" onclick="finishStocktake()"
        ${stDoneCount() ? '' : 'disabled'}>完成這一輪 · 已點 ${stDoneCount()} 本</button>
    </div>`;
}

/* 只重畫清單，不動搜尋框 —— 整頁重繪會打斷打字（注音組字也會被切斷） */
function renderStockBody(){
  const body = document.getElementById('stbody');
  if(body){ body.innerHTML = stocktakeBody(); bindStock(); }
  const chips = document.getElementById('stchips');
  if(chips) chips.innerHTML = stockChipsHtml();
  renderStockBar();
  const btn = document.querySelector('.st-foot .btn');
  if(btn){
    const n = stDoneCount();
    btn.textContent = `完成這一輪 · 已點 ${n} 本`;
    btn.disabled = !n;
  }
}
function renderStockBar(){
  const bar = document.getElementById('stbar');
  if(bar) bar.innerHTML = stockBarHtml();
}

function bindStock(){
  const area = ui.stock.area;
  document.querySelectorAll('[data-act="stnum"]').forEach(el=>{
    el.onchange = ()=> setStockAt(el.getAttribute('data-id'), area, el.value);
    el.onfocus  = ()=> el.select();
  });
}
