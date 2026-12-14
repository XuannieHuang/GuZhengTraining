/* view-stocktake.js — 課本盤點
 *
 * 從設定頁的「📋 盤點」進來（不在導覽裡，跟事件修正同一個模式）。
 *
 * **沒有存檔這個動作。** 填一格，那本的數量當場就更新了 —— 跟核對頁改已上堂數
 * 同一套（樂觀更新、背景送、失敗顯示在進度列）。盤到一半隨時可以走，
 * 下次回來從還沒點的那邊接著點。進度存在資料庫不是記憶體：
 *
 *   books.counted_at     這一輪點過了沒（null＝還沒點）＝核對頁的 students.checked
 *   books.count_base     這一輪開始前的各區分布，差異拿它當基準
 *   books.counted_areas  這一輪點過哪些區
 *   books.by_area        各區數量，同時就是課本清單上顯示的位置
 *   books.count_move_id  這一輪那筆流水，重填時更新它而不是再寫一筆
 *
 * **基準是「這一區」不是總數。** 在書架分頁，灰字是「上次書架 6」而不是
 * 「上次總共 11」—— 不然你老實點到 6 本，會被算成 −5 並標黃。42 本裡那 7 本
 * 跨兩區以上的，走完三區之前每一本都會這樣叫。所以 count_base 要記整份分布。
 *
 * counted_areas 不能省：沒有它就分不出「這一區還沒點」和「這一區點出來是 0」。
 *
 * ± 從「這一區上次的數量」起算。從 0 起算的話按一下就跳到 0 或 1，等於白放。
 * 按錯了點列尾的 ✕，整本退回這一輪開始前。
 *
 * 「完成這一輪」不是存檔，是把進度清掉開新的一輪（＝核對頁的「清除·開始新一梯」），
 * 不按也不會掉資料。按下去先給一張回顧，看這一輪盤出什麼。
 *
 * 書架順序跟系統順序（照盤點表）對不起來，所以搜尋是主要的找法，不是備案。
 */

/* 同步狀態：待送幾筆、哪幾本沒送成功。
   核對頁失敗只跳一個 toast，連填幾十格時很容易錯過，所以這裡停在進度列上。 */
let STOCK_SYNC = { pending: 0, failed: [] };
const STOCK_SAVING = {};     // book_id -> 正在送
const STOCK_QUEUED = {};     // book_id -> 送完後還要再送一次（連打時只保留最後狀態）

function openStocktake(){
  ui.screen = 'stocktake';
  ui.stock = { area: BOOK_AREAS[0], q: '', view: 'count', round: null, fold: true };
  STOCK_SYNC = { pending: 0, failed: [] };
  loadBookPhotos().then(render);
  render();
}

/* ---------- 讀狀態 ---------- */
function stOn(b){ return !!b.countedAt; }                      // 這一輪碰過這本
function stDoneArea(b, area){ return stOn(b) && (b.countedAreas || []).indexOf(area) >= 0; }
/* 這一區上次幾本 —— ± 的起點、輸入框的灰字、差異的基準 */
function stBase(b, area){
  const src = stOn(b) ? b.countBase : b.byArea;
  return (src && src[area]) || 0;
}
function stAt(b, area){ return stDoneArea(b, area) ? (b.byArea[area] || 0) : null; }
function stDiff(b, area){
  const v = stAt(b, area);
  return v == null ? null : v - stBase(b, area);
}
/* 上次這一區有沒有書 —— 決定排在第 1 段還是收合起來的第 2 段 */
function stHere(b, area){ return stBase(b, area) > 0; }
function stDoneCount(){ return DB.books.filter(stOn).length; }
function stAreaCount(a){ return DB.books.filter(b=>stDoneArea(b, a)).length; }
function stPending(b){ return (b.byArea && b.byArea[BOOK_PENDING]) || 0; }
function stAreaNote(b){
  const by = b.byArea || {};
  return Object.keys(by).filter(k=>by[k]).map(k=>`${k} ${by[k]}`).join(' · ') || null;
}

/* ---------- 填一格 ---------- */
function setStockAt(id, area, v){
  const b = DB.books.find(x=>x.id === id);
  if(!b) return;
  const t = String(v == null ? '' : v).trim();

  // 這一輪第一次碰這本：把當下的分布整份記起來當基準
  if(!stOn(b)){
    b.countBase = Object.assign({}, b.byArea || {});
    b.countedAreas = [];
  }
  const by = Object.assign({}, b.byArea || {});
  const areas = (b.countedAreas || []).slice();

  if(t === ''){
    // 清掉這一區＝這一區回到還沒點的狀態，數量退回上次的值
    const i = areas.indexOf(area);
    if(i >= 0) areas.splice(i, 1);
    const old = (b.countBase && b.countBase[area]) || 0;
    if(old) by[area] = old; else delete by[area];
  }else{
    const n = parseInt(t, 10);
    by[area] = isNaN(n) ? 0 : Math.max(0, n);
    if(areas.indexOf(area) < 0) areas.push(area);
  }

  if(areas.length){
    b.byArea = by;
    b.countedAreas = areas;
    b.countedAt = new Date().toISOString();
  }else{
    // 三區都清掉了＝取消這本的盤點，整本退回這一輪開始前
    b.byArea = Object.keys(b.countBase || {}).length ? b.countBase : null;
    b.countedAreas = [];
    b.countedAt = null;
    b.countBase = null;
  }
  b.qty = areaSum(b.byArea);
  saveStock(b);
  renderStockBody();
}

function bumpStockAt(id, area, d){
  const b = DB.books.find(x=>x.id === id);
  if(!b) return;
  const cur = stAt(b, area);
  setStockAt(id, area, Math.max(0, (cur == null ? stBase(b, area) : cur) + d));
}

/* 取消一整本：三區全部清掉 */
function cancelStock(id){
  const b = DB.books.find(x=>x.id === id);
  if(!b || !stOn(b)) return;
  b.byArea = Object.keys(b.countBase || {}).length ? b.countBase : null;
  b.countedAreas = [];
  b.countedAt = null;
  b.countBase = null;
  b.qty = areaSum(b.byArea);
  saveStock(b);
  renderStockBody();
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
      // 取消這本：流水一起刪掉，不留一筆跟現況不符的紀錄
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
        qty_before:areaSum(b.countBase), qty_after:b.qty, note:stAreaNote(b)
      }).select('id').single();
      if(error) throw error;
      b.countMoveId = data.id;
    }
    const { error:e2 } = await sb.from('books').update({
      qty: b.qty, by_area: b.byArea, counted_at: b.countedAt,
      count_base: b.countBase, counted_areas: b.countedAreas,
      count_move_id: b.countMoveId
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
    changed: done.filter(b=>b.qty !== areaSum(b.countBase))
      .map(b=>({ name:b.name, from:areaSum(b.countBase), to:b.qty || 0 })),
    pending: DB.books.filter(b=>stPending(b)).map(b=>({ name:b.name, n:stPending(b) }))
  };
  ui.stock.view = 'review';
  render();
}

/* 回顧看完才真的清進度。數量早就寫進去了，這一步只是換新的一輪。 */
async function closeStockRound(){
  DB.books.filter(stOn).forEach(b=>{
    b.countedAt = null; b.countBase = null; b.countedAreas = []; b.countMoveId = null;
  });
  REPORTS.lastCount = today();
  ui.stock.view = 'count';
  ui.stock.round = null;
  render();
  const { error } = await sb.from('books')
    .update({ counted_at:null, count_base:null, counted_areas:null, count_move_id:null })
    .not('counted_at', 'is', null);
  if(error) toast('進度沒清乾淨，重新整理一次：' + error.message);
}

/* ---------- 畫面 ---------- */
/* 換一區就重新收合 —— 新的一區又是一批「不在這裡」的書 */
function setStockArea(a){ ui.stock.area = a; ui.stock.fold = true; render(); }
function toggleStockFold(){ ui.stock.fold = !ui.stock.fold; renderStockBody(); }
function setStockQ(v){ ui.stock.q = v.trim(); renderStockBody(); }

function stockRowHtml(b){
  const area = ui.stock.area;
  const v = stAt(b, area), d = stDiff(b, area), base = stBase(b, area);
  const cls = d == null || d === 0 ? 't-muted' : (d < 0 ? 't-red' : 't-primary');
  return `<div class="st-row ${d ? 'diff' : ''}">
    ${bookThumb(b)}
    <div class="name">${b.name}</div>
    <div class="st-stp">
      <button type="button" onclick="bumpStockAt('${b.id}','${area}',-1)" aria-label="減一">−</button>
      <input type="number" min="0" inputmode="numeric" placeholder="${base || '–'}"
        value="${v == null ? '' : v}" aria-label="${b.name} 在${area}點到幾本"
        data-act="stnum" data-id="${b.id}">
      <button type="button" onclick="bumpStockAt('${b.id}','${area}',1)" aria-label="加一">＋</button>
    </div>
    <div class="st-diff ${cls}">${d == null || d === 0 ? '—' : (d > 0 ? '+' + d : d)}</div>
    ${stOn(b) ? `<button class="st-x" onclick="cancelStock('${b.id}')"
        aria-label="取消這本" title="取消這本">✕</button>` : '<span></span>'}
  </div>`;
}

/* 三段：上次在這一區的（要找的就是這些）→ 不在這一區的（收合）→ 這一輪已點的。
   右教室只有 5 本、左教室 2 本，不這樣排就得從 42 本裡一路捲著撈。
   書架 40 本都在，所以第 1 段本來就是幾乎全部，看起來跟以前一樣。 */
function stocktakeBody(){
  if(!DB.books.length) return `<div class="empty">尚未建立課本</div>`;
  const area = ui.stock.area, q = ui.stock.q;

  // 搜尋時不分段 —— 跳著找本來就是搜尋的工作
  if(q){
    const hit = DB.books.filter(b=>b.name.indexOf(q) >= 0);
    return `<div class="chk-card">${hit.length
      ? `<div class="st-sub">符合「${q}」的 ${hit.length} 本</div>` + hit.map(stockRowHtml).join('')
      : `<div class="st-sub all">沒有符合「${q}」的課本</div>`}</div>`;
  }

  const done = DB.books.filter(b=> stDoneArea(b, area));
  const todo = DB.books.filter(b=>!stDoneArea(b, area));
  const here = todo.filter(b=> stHere(b, area));
  const away = todo.filter(b=>!stHere(b, area));

  let h;
  if(here.length)      h = here.map(stockRowHtml).join('');
  else if(done.length) h = `<div class="st-sub all">${area}這幾本都點過了 🎉</div>`;
  else                 h = `<div class="st-sub all">上次沒有書放在${area}</div>`;

  // 書會被移動，所以不能藏起來 —— 收合成一行，按一下展開
  if(away.length){
    h += `<button class="st-fold ${ui.stock.fold ? '' : 'open'}" type="button"
      onclick="toggleStockFold()" aria-expanded="${!ui.stock.fold}">
      <span class="car">▶</span>不在${area}<span class="cnt">${away.length} 本</span></button>`;
    if(!ui.stock.fold) h += away.map(stockRowHtml).join('');
  }
  if(done.length) h += `<div class="st-sub">${area}已點 ${done.length} 本</div>`
    + done.map(stockRowHtml).join('');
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
      ? `<div class="st-rvlist"><div class="st-rvsec">數量有變的 ${r.changed.length} 本</div>${
          r.changed.map(c=>{
            const d = c.to - c.from;
            return `<div class="st-rvrow"><span class="name">${c.name}</span>
              <span class="mv">${c.from} → <b>${c.to}</b></span>
              <span class="st-diff ${d < 0 ? 't-red' : 't-primary'}">${d > 0 ? '+' + d : d}</span></div>`;
          }).join('')}</div>`
      : `<div class="st-rvnote">點到的都跟這輪前一樣，沒有差異。</div>`}
    ${r.pending.length
      ? `<div class="st-warn"><b>這 ${r.pending.length} 本還掛著待上架</b>
          剛才盤的時候如果已經把它們數進去了，要去課本頁把待上架歸位，不然會多算。
          <ul>${r.pending.map(p=>`<li>${p.name}　${p.n} 本</li>`).join('')}</ul></div>`
      : ''}
    <div class="st-rvnote">數量在你填的當下就存好了，這張只是回顧。
      按「確認」清掉進度，下一輪從乾淨的開始。</div>
    <button class="btn primary block" onclick="closeStockRound()">確認</button>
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
