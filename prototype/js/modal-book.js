/* modal-book.js — 課本管理 modal（新增／編輯／進貨／紀錄）
 *
 * 版面沿用學生 modal 那一套：
 *   標題即課本名稱（可直接改），桌機分三頁 基本資料／記一筆進貨／紀錄。
 *
 * 數量的真相是各區的數量（books.by_area），qty 永遠等於它們相加 ——
 * Sortly、inFlow 這些做多地點庫存的都是這個模型。所以「數量」在基本資料裡唯讀，
 * 要改只能走進貨或盤點。
 *
 * 進貨不問放哪：書到了先入帳，數量一律進「待上架」，之後在基本資料那頁按「歸位」
 * 搬到實際的區。歸位只是換個位置記，總數不動。
 */
function openBook(id){
  const b = id ? DB.books.find(x=>x.id===id) : null;
  ui.bmodal = b ? Object.assign({}, b, { isNew:false, moves:null })
                : { isNew:true, id:null, name:'', price:null, qty:0, photo:'', note:'', moves:[] };
  document.body.classList.add('modal-open');
  renderBookModal();
  if(id){
    sb.from('book_moves').select('*').eq('book_id', id).then(({data,error})=>{
      if(ui.bmodal && ui.bmodal.id===id){
        ui.bmodal.moves = error ? [] : (data||[]).sort((a,b)=>
          (b.move_date||'').localeCompare(a.move_date||'') || (b.created_at||'').localeCompare(a.created_at||''));
        renderBookModal();
      }
    });
  }
}

function renderBookModal(){
  const m=ui.bmodal; if(!m) return;
  const host=modalHost('bov');
  const esc=(v)=>String(v==null?'':v).replace(/"/g,'&quot;');
  const htmlesc=(v)=>String(v==null?'':v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  const tabbed = (typeof isDesk==='function') && isDesk() && !m.isNew;
  if(tabbed && !m.pane) m.pane='data';
  const pane=(k)=> !tabbed || m.pane===k;

  if(!m.stockForm) m.stockForm = { n:1, date:today(), note:'' };
  const sf=m.stockForm;
  const stockFields=`
      <div class="field f-att"><label>進幾本</label>
        <input class="inp" type="number" inputmode="numeric" value="${sf.n}"
               oninput="ui.bmodal.stockForm.n=parseInt(this.value||'0',10);bStockTotal()"></div>
      <div class="field f-date"><label>進貨日</label>
        <input class="inp" type="date" value="${sf.date}" onchange="ui.bmodal.stockForm.date=this.value"></div>
      <div class="field f-note"><label>備註</label>
        <input class="inp" value="${esc(sf.note)}" oninput="ui.bmodal.stockForm.note=this.value"></div>
      <div class="summary"><span>進貨後數量</span><b id="b-total">${(m.qty||0)+(sf.n||0)}</b></div>`;

  let stockBox='';
  if(m.isNew){
    // 新增時填的數量就是第一筆進貨（跟「新增學生一併登記首期繳費」同一個模式）
    stockBox=`<div class="field f-att"><label>數量</label>
        <input class="inp" type="number" inputmode="numeric" value="${m.qty||0}"
               oninput="ui.bmodal.qty=parseInt(this.value||'0',10)">
        <div class="fieldhint">建檔時的現有本數，會記成第一筆進貨</div></div>`;
  }else if(tabbed){
    stockBox=`<div class="field paybox">${stockFields}
        <button class="btn primary block paybtn" onclick="stockIn()">確認進貨</button></div>`;
  }else{
    stockBox=`<div class="field paybox">
        <label class="paytoggle"><input type="checkbox" ${m.stockOn?'checked':''} onchange="toggleStockBox(this.checked)"> 📦 記一筆進貨</label>
        ${m.stockOn?`${stockFields}
        <button class="btn primary block paybtn" onclick="stockIn()">確認進貨</button>`:''}
      </div>`;
  }

  const movesHtml = m.moves===null ? '<div class="meta">載入中…</div>'
    : (m.moves.length ? m.moves.map(v=>{
        const d=(v.qty_after||0)-(v.qty_before||0);
        return `<div class="histrow pay">
          <span class="hleft"><span class="hdate">${fmtDate2(v.move_date)}</span>
            <span class="t-muted">${v.kind}${v.note?' · '+htmlesc(v.note):''}</span></span>
          <b class="${d<0?'t-red':'t-primary'}">${d>0?'+':''}${d}</b></div>`;
      }).join('')
      : '<div class="meta">尚無異動紀錄</div>');

  host.innerHTML=`<div class="overlay" onclick="if(event.target===this)closeBook()">
    <div class="sheet">
      <div class="handle"></div>
      <h3><span class="sheet-ttl">
        <span class="t"><input class="ttl-inp" value="${esc(m.name)}" placeholder="課本名稱" oninput="ui.bmodal.name=this.value"></span>
        <span class="s">${m.isNew?'新增課本':'編輯課本'}</span>
      </span><span class="sheet-acts"><button class="sheet-x" onclick="closeBook()" title="關閉" aria-label="關閉">✕</button></span></h3>
      ${tabbed?`<div class="sheet-tabs">
        <button class="${m.pane==='data'?'on':''}" onclick="bPane('data')">基本資料</button>
        <button class="${m.pane==='stock'?'on':''}" onclick="bPane('stock')">記一筆進貨</button>
        <button class="${m.pane==='log'?'on':''}" onclick="bPane('log')">紀錄${
          (m.moves&&m.moves.length)?`<span class="n">${m.moves.length}</span>`:''}</button>
      </div>`:''}
      ${pane('data')?`
      <div class="field f-amt"><label>售價</label>
        <input class="inp" type="number" inputmode="numeric" value="${m.price==null?'':m.price}"
               oninput="ui.bmodal.price=this.value===''?null:parseInt(this.value,10)"></div>
      <div class="field f-photo"><label>封面</label>
        <div class="bphoto">${bookThumb(m,'big')}
          <label class="bphoto-btn">${m.photo?'換一張':'拍照或從相簿選'}
            <input type="file" accept="image/*" onchange="pickBookPhoto(this)"></label>
          ${m.photo?`<button class="bphoto-del" onclick="bfield('photo','')">移除</button>`:''}
        </div></div>
      ${m.isNew?'':`<div class="field f-att"><label>放在哪</label>${bookAreaBox(m)}
        <div class="fieldhint">數量只能靠進貨或盤點改，這裡唯讀。
          「歸位」是把待上架搬到某一區，總數不變。</div></div>`}
      <div class="field f-note"><label>備註</label><textarea class="inp note-area" rows="2"
        oninput="ui.bmodal.note=this.value">${htmlesc(m.note)}</textarea></div>
      `:''}
      ${pane('stock')?stockBox:''}
      ${(m.isNew||!pane('log'))?'':`<div class="field f-hist"><label>紀錄</label>${movesHtml}</div>`}
      ${(m.isNew||!pane('data'))?'':`<div class="dz"><button class="dz-link" onclick="deleteBook()">刪除課本</button></div>`}
      <div class="actions">
        <button class="btn ghost" onclick="closeBook()">取消</button>
        <button class="btn primary" onclick="saveBook()">${m.isNew?'新增':'儲存'}</button>
      </div>
    </div></div>`;
}

/* 各區數量：唯讀的一張小表，待上架那行可以展開歸位。
   參考 inFlow 的做法 —— 數量 0 的區不顯示，清單只列真的有書的地方。 */
function bookAreaBox(m){
  const by = m.byArea || {};
  const rows = BOOK_AREAS.filter(a=>by[a]).map(a=>
    `<div class="qrow"><span class="a">${a}</span><span class="n">${by[a]}</span><span></span></div>`);
  const pend = by[BOOK_PENDING] || 0;
  if(pend) rows.push(`<div class="qrow pend"><span class="a">${BOOK_PENDING}</span>
      <span class="n">${pend}</span>
      <span class="act"><button class="qbtn" type="button" onclick="toggleMove()">${
        m.moveOn ? '收起' : '歸位'}</button></span></div>`);
  if(!rows.length) rows.push(`<div class="qrow"><span class="a t-muted">還沒盤過</span>
      <span class="n">—</span><span></span></div>`);
  return `<div class="qt">${rows.join('')}
      <div class="qfoot"><span>合計</span><span class="n">${m.qty||0}</span><span></span></div>
    </div>${m.moveOn ? moveBoxHtml(m) : ''}`;
}

function moveBoxHtml(m){
  const pend = (m.byArea || {})[BOOK_PENDING] || 0;
  const d = m.moveDraft || {};
  const used = BOOK_AREAS.reduce((n,a)=>n + (d[a] || 0), 0);
  const left = pend - used, over = left < 0;
  return `<div class="movebox">
    <h5>${BOOK_PENDING} ${pend} 本，要放到哪裡？</h5>
    ${BOOK_AREAS.map(a=>`<div class="mvrow"><span>${a}</span>
      <div class="st-stp">
        <button type="button" onclick="bumpMove('${a}',-1)" aria-label="${a} 減一">−</button>
        <input type="number" min="0" inputmode="numeric" value="${d[a] || 0}"
          aria-label="${a} 放幾本" onchange="setMove('${a}', this.value)">
        <button type="button" onclick="bumpMove('${a}',1)" aria-label="${a} 加一">＋</button>
      </div></div>`).join('')}
    <div class="mvleft ${over ? 'over' : ''}">
      <span>${over ? '超過待上架的本數' : '還沒分配'}</span><b>${left}</b></div>
    <button class="btn primary block" onclick="doMoveBook()"
      ${over || used === 0 ? 'disabled' : ''}>確認歸位</button>
  </div>`;
}

function toggleMove(){
  const m = ui.bmodal; if(!m) return;
  m.moveOn = !m.moveOn;
  // 預設全部放第一區，多數情況按一下就好
  m.moveDraft = m.moveOn ? { [BOOK_AREAS[0]]: (m.byArea || {})[BOOK_PENDING] || 0 } : {};
  renderBookModal();
}
function setMove(a, v){
  const m = ui.bmodal; if(!m) return;
  m.moveDraft = m.moveDraft || {};
  m.moveDraft[a] = Math.max(0, parseInt(v, 10) || 0);
  renderBookModal();
}
function bumpMove(a, s){
  const m = ui.bmodal; if(!m) return;
  setMove(a, ((m.moveDraft || {})[a] || 0) + s);
}

/* 歸位：待上架搬到實際的區。總數不動，所以不寫流水也不碰 qty。 */
async function doMoveBook(){
  const m = ui.bmodal; if(!m) return;
  const by = Object.assign({}, m.byArea || {});
  const pend = by[BOOK_PENDING] || 0;
  const d = m.moveDraft || {};
  const used = BOOK_AREAS.reduce((n,a)=>n + (d[a] || 0), 0);
  if(!used || used > pend) return;

  BOOK_AREAS.forEach(a=>{ if(d[a]) by[a] = (by[a] || 0) + d[a]; });
  const restPend = pend - used;
  if(restPend) by[BOOK_PENDING] = restPend; else delete by[BOOK_PENDING];

  const { error } = await sb.from('books').update({ by_area:by }).eq('id', m.id);
  if(error){ toast('歸位失敗：'+error.message); return; }
  m.byArea = by; m.moveOn = false; m.moveDraft = {};
  const b = DB.books.find(x=>x.id === m.id); if(b) b.byArea = by;
  renderBookModal();
  toast(restPend ? `已歸位 ${used} 本，還剩 ${restPend} 本待上架` : `已歸位 ${used} 本`);
}

function bfield(k,v){ ui.bmodal[k]=v; renderBookModal(); }
function bPane(v){ const m=ui.bmodal; if(!m) return; m.pane=v; renderBookModal(); }
function toggleStockBox(on){
  ui.bmodal.stockOn=on; renderBookModal();
  if(on){ const b=document.querySelector('#bov .paybox'); if(b) b.scrollIntoView({block:'nearest'}); }
}
/* 只換合計那個數字，不重繪整張表單（免得打字到一半被打斷） */
function bStockTotal(){
  const m=ui.bmodal, el=document.getElementById('b-total');
  if(el) el.textContent=(m.qty||0)+(m.stockForm.n||0);
}
function closeBook(){
  const h=document.getElementById('bov'); if(h) h.remove();
  ui.bmodal=null; document.body.classList.remove('modal-open'); render();
}

async function pickBookPhoto(input){
  const f=input.files && input.files[0]; if(!f) return;
  toast('上傳中…');
  try{
    const path=await uploadBookPhoto(f);
    await loadBookPhotos([path]);
    ui.bmodal.photo=path; renderBookModal(); toast('封面已更新');
  }catch(e){ toast('上傳失敗：'+(e.message||e)); }
}

/* 記一筆進貨：寫流水 ＋ 更新數量，兩邊一致 */
async function stockIn(){
  const m=ui.bmodal, f=m.stockForm;
  const n=f.n||0;
  if(!n){ toast('請輸入進貨本數'); return; }
  const before=m.qty||0, after=before+n;
  // 不問放哪 —— 一律進待上架，之後在基本資料那頁歸位
  const by=Object.assign({}, m.byArea||{});
  by[BOOK_PENDING]=(by[BOOK_PENDING]||0)+n;
  const { error }=await sb.from('book_moves').insert({
    book_id:m.id, kind:'進貨', move_date:f.date, qty_before:before, qty_after:after,
    note:(f.note||'').trim()||null });
  if(error){ toast('進貨失敗：'+error.message); return; }
  const { error:e2 }=await sb.from('books').update({ qty:after, by_area:by }).eq('id', m.id);
  if(e2){ toast('數量更新失敗：'+e2.message); return; }
  m.qty=after; m.byArea=by;
  const b=DB.books.find(x=>x.id===m.id); if(b){ b.qty=after; b.byArea=by; }
  m.stockForm=null; m.stockOn=false;
  toast(`已進貨 ${n} 本　數量 ${before} → ${after}`);
  sb.from('book_moves').select('*').eq('book_id',m.id).then(({data})=>{
    if(ui.bmodal&&ui.bmodal.id===m.id){
      ui.bmodal.moves=(data||[]).sort((a,b)=>(b.move_date||'').localeCompare(a.move_date||'')||(b.created_at||'').localeCompare(a.created_at||''));
      renderBookModal();
    }});
  renderBookModal();
}

async function saveBook(){
  const m=ui.bmodal;
  if(!m.name || !m.name.trim()){ toast('請輸入課本名稱'); return; }
  const rec={ name:m.name.trim(), price:m.price==null?null:m.price,
    photo_path:m.photo||null, note:(m.note||'').trim()||null };
  if(m.isNew){
    rec.qty=m.qty||0;
    // 建檔填的數量跟進貨一樣，先掛待上架
    if(rec.qty) rec.by_area={ [BOOK_PENDING]: rec.qty };
    // 排在現有清單最後面（順序本身是照盤點表匯入的，見 tools/import_books.py）
    rec.sort=DB.books.reduce((n,b)=>Math.max(n, b.sort||0), 0)+1;
    const { data, error }=await sb.from('books').insert(rec).select().single();
    if(error){ toast('新增失敗：'+error.message); return; }
    DB.books.push(mapBook(data));
    // 建檔的數量＝第一筆進貨，數量的來龍去脈才完整
    if(rec.qty){
      const { error:merr } = await sb.from('book_moves').insert({ book_id:data.id, kind:'進貨',
        move_date:today(), qty_before:0, qty_after:rec.qty, note:'建檔初始數量' });
      if(merr) toast('課本已新增，但初始數量沒記進紀錄：'+merr.message);
    }
  }else{
    const { error }=await sb.from('books').update(rec).eq('id',m.id);   // 不更新 qty
    if(error){ toast('儲存失敗：'+error.message); return; }
    const b=DB.books.find(x=>x.id===m.id);
    if(b) Object.assign(b,{ name:rec.name, price:rec.price,
      photo:rec.photo_path||'', note:rec.note||'' });
  }
  const created=m.isNew;
  closeBook();
  toast(created?'已新增課本':'已更新課本');
}

/* 刪除＝註記刪除。異動紀錄與封面檔案全部保留，跟學生的刪除一致。 */
async function deleteBook(){
  const m=ui.bmodal; if(!m||m.isNew) return;
  const n=(m.moves||[]).length;
  if(!confirm(`確定刪除課本「${m.name}」？\n\n`
    + (n?`・異動紀錄 ${n} 筆　保留\n`:'')
    + '・封面圖片　保留\n\n刪除後不再出現在 App 裡，無法在 App 內還原。')) return;
  const { error }=await sb.from('books').update({ deleted_at:new Date().toISOString() }).eq('id',m.id);
  if(error){ toast('刪除失敗：'+error.message); return; }
  DB.books=DB.books.filter(x=>x.id!==m.id);
  closeBook(); toast(`已刪除課本 ${m.name}`);
}
