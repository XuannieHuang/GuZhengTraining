# -*- coding: utf-8 -*-
"""一次性資料庫變更：盤點基準改成「這一區」、進貨先入待上架

    py tools/migrate_stocktake2.py

做三件事：

1. **還原誤觸的那兩本**
   測試時按了 ± 就被記成盤點（± 從 0 起算是個 bug，見下），把數量改掉了。
   從 count_base 還原數量，從上一筆盤點紀錄的備註還原分布，刪掉那兩筆流水。

2. **count_base 從 int 改成 jsonb**
   基準從「上次總共幾本」改成「上次這一區幾本」。在書架分頁，灰字要是
   「上次書架 6」而不是「上次總共 11」—— 不然老實點到 6 本會被算成 −5，
   42 本裡那 7 本跨區的書，走完三區之前每一本都會這樣叫。
   所以要記住整份分布，不能只記一個總數。

3. **加 counted_areas**
   記這一輪點過哪些區。沒有它就分不出「這一區還沒點」和「這一區點出來是 0」。

待上架不用加欄位 —— 它是 by_area 裡的一個特殊鍵（'待上架'），
所以天然計入總數，qty 永遠等於 by_area 所有值相加。

性質：
  - 全部冪等，重複執行無害
  - 改型別前會先確認沒有人在盤點中（還原那一步會先把進度清掉）
  - 要還原：ALTER TABLE books ALTER COLUMN count_base TYPE int USING NULL;
            ALTER TABLE books DROP COLUMN counted_areas;

⚠️ 這支會寫資料庫。日常查詢一律走 tools/db_select.py（唯讀）。
⚠️ repo 是公開的：腳本不含任何書名，全部從資料庫讀。
"""
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from db_select import connect, query

if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')

SPLIT = re.compile(r'\s*[·、,]\s*')
SEG = re.compile(r'^(\S+?)\s+(\d+)$')


def parse_note(note):
    """「書架 6 · 右教室 5」→ {"書架":6,"右教室":5}；看不懂就回 None"""
    if not note:
        return None
    out = {}
    for part in SPLIT.split(note.strip()):
        m = SEG.match(part.strip())
        if not m:
            return None
        out[m.group(1)] = int(m.group(2))
    return out or None


def step1_revert(conn):
    """還原還停在盤點中的書"""
    _c, rows = query("""
        SELECT b.id, b.qty, b.count_base, b.count_move_id,
               (SELECT m.note FROM book_moves m
                 WHERE m.book_id = b.id AND m.kind = '盤點'
                   AND (b.count_move_id IS NULL OR m.id <> b.count_move_id)
                 ORDER BY m.move_date DESC, m.created_at DESC LIMIT 1) AS prev_note
          FROM books b
         WHERE b.counted_at IS NOT NULL""")
    if not rows:
        print('  沒有停在盤點中的書，跳過')
        return

    print(f'  有 {len(rows)} 本停在盤點中，還原：')
    for book_id, qty, base, move_id, prev_note in rows:
        area = parse_note(prev_note)
        back = base if base is not None else qty
        with conn.cursor() as cur:
            if move_id:
                cur.execute('DELETE FROM book_moves WHERE id = %s', (move_id,))
            cur.execute("""UPDATE books
                              SET qty = %s, by_area = %s::jsonb,
                                  counted_at = NULL, count_base = NULL, count_move_id = NULL
                            WHERE id = %s""",
                        (back, json.dumps(area, ensure_ascii=False) if area else None, book_id))
        conn.commit()
        print(f'    數量 {qty} → {back}，分布 → {area or "（清空）"}，流水已刪')


def main():
    print('盤點改版（基準改成這一區）\n')
    with connect() as conn:                    # 這裡「不」設 read_only
        print('1. 還原誤觸的盤點')
        step1_revert(conn)

        print('\n2. count_base 改成 jsonb')
        _c, r = query("SELECT count(*) FROM books WHERE count_base IS NOT NULL")
        if r[0][0]:
            print(f'  ⚠ 還有 {r[0][0]} 筆 count_base 有值，不動它，請先處理完再跑一次')
            return
        with conn.cursor() as cur:
            cur.execute("""SELECT data_type FROM information_schema.columns
                            WHERE table_schema='public' AND table_name='books'
                              AND column_name='count_base'""")
            cur_type = (cur.fetchone() or [None])[0]
            if cur_type == 'jsonb':
                print('  已經是 jsonb，跳過')
            else:
                cur.execute('ALTER TABLE public.books ALTER COLUMN count_base '
                            'TYPE jsonb USING NULL')
                print(f'  OK   {cur_type} → jsonb')
        conn.commit()

        print('\n3. 加 counted_areas')
        with conn.cursor() as cur:
            cur.execute('ALTER TABLE public.books '
                        'ADD COLUMN IF NOT EXISTS counted_areas text[]')
        conn.commit()
        print('  OK   books.counted_areas (text[])')

    print('\n執行後確認')
    _c, r = query("""SELECT column_name, data_type FROM information_schema.columns
                     WHERE table_schema='public' AND table_name='books'
                       AND column_name IN ('by_area','counted_at','count_base',
                                           'count_move_id','counted_areas')
                     ORDER BY 1""")
    for a, b in r:
        print(f'  {a:<15}{b}')
    _c, r = query("""SELECT count(*) 總數, count(counted_at) 盤點中,
                            count(by_area) 有位置, sum(qty) 總本數
                       FROM books WHERE deleted_at IS NULL""")
    print(f'\n  課本 {r[0][0]} 本，盤點中 {r[0][1]} 本，有位置 {r[0][2]} 本，共 {r[0][3]} 冊')


if __name__ == '__main__':
    main()
