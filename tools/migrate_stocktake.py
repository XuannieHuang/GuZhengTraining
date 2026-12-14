# -*- coding: utf-8 -*-
"""一次性資料庫變更：盤點改成即時存 ＋ 課本清單顯示位置

    py tools/migrate_stocktake.py

books 加四個欄位：

    by_area         jsonb        各區數量 {"書架":6,"右教室":5}，盤點時順手寫
    counted_at      timestamptz  這一輪點過了沒（null＝還沒點，就是進度本身）
    count_base      int          這一輪開始前的數量，差異＝qty − count_base
    count_move_id   uuid         這一輪那筆 book_moves，重填時更新它而不是再寫一筆

為什麼需要這四個：盤點改成「填一格那本就存了」之後，進度不能再放在記憶體
（切頁、重整、換裝置就沒了）。進度就是 counted_at，跟核對頁的 students.checked
同一個道理。count_base 要另外存，否則即時存之後帳面馬上等於合計，就看不出
這一輪盤到什麼差異。

by_area 同時解決「找不到書放在哪」—— 那個數字本來就在盤點時算出來了，
以前只寫進紀錄的備註當線索，現在存成欄位讓清單直接顯示。

回填：既有 42 本的位置從最後一筆盤點紀錄的備註（「書架 6 · 右教室 5」）解析出來，
不用重盤一次。解析不出來的留 null，下次盤到就有了。

性質：
  - 全部冪等（IF NOT EXISTS），重複執行無害
  - 只加欄位，不改也不刪任何既有資料
  - 回填只寫 by_area 是 null 的那些，已經有值的不覆蓋
  - 要還原：ALTER TABLE books DROP COLUMN by_area, counted_at, count_base, count_move_id;

⚠️ 這支會寫資料庫。日常查詢一律走 tools/db_select.py（唯讀）。
⚠️ repo 是公開的：腳本不含任何書名、姓名等資料，全部從資料庫讀。
"""
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from db_select import connect, query

if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')

COLUMNS = [
    ('by_area',       'jsonb'),
    ('counted_at',    'timestamptz'),
    ('count_base',    'int'),
    ('count_move_id', 'uuid'),
]

# 備註長這樣：「書架 6 · 右教室 5」。分隔符號用過 ·，容錯也收 、和 ,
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
            return None                      # 有一段看不懂就整筆放棄，不猜
        out[m.group(1)] = int(m.group(2))
    return out or None


def main():
    print('盤點改版 — 加欄位並回填位置\n')

    with connect() as conn:                  # 這裡「不」設 read_only
        with conn.cursor() as cur:
            for name, typ in COLUMNS:
                cur.execute(
                    f'ALTER TABLE public.books ADD COLUMN IF NOT EXISTS {name} {typ}')
                print(f'  OK   加欄位 books.{name} ({typ})')
        conn.commit()

    # 每本書最後一筆盤點紀錄的備註
    _c, rows = query("""
        SELECT DISTINCT ON (m.book_id) m.book_id, m.note, m.qty_after
          FROM book_moves m
          JOIN books b ON b.id = m.book_id
         WHERE m.kind = '盤點' AND m.note IS NOT NULL
           AND b.deleted_at IS NULL AND b.by_area IS NULL
         ORDER BY m.book_id, m.move_date DESC, m.created_at DESC""")

    fills, skip, mismatch = [], 0, 0
    for book_id, note, qty_after in rows:
        area = parse_note(note)
        if not area:
            skip += 1
            continue
        if sum(area.values()) != (qty_after or 0):
            mismatch += 1               # 備註加總跟當時的數量對不上，不要硬填
            continue
        fills.append((json.dumps(area, ensure_ascii=False), book_id))

    print(f'\n回填位置')
    print(f'  可回填 {len(fills)} 本')
    if skip:
        print(f'  備註看不懂、跳過 {skip} 本')
    if mismatch:
        print(f'  備註加總跟當時數量對不上、跳過 {mismatch} 本')

    if fills:
        with connect() as conn:
            with conn.cursor() as cur:
                cur.executemany(
                    'UPDATE books SET by_area = %s::jsonb WHERE id = %s', fills)
            conn.commit()

    print('\n執行後確認')
    _c, r = query("""SELECT column_name, data_type FROM information_schema.columns
                     WHERE table_schema='public' AND table_name='books'
                       AND column_name IN ('by_area','counted_at','count_base','count_move_id')
                     ORDER BY 1""")
    print('  新欄位：', '、'.join(f'{a}({b})' for a, b in r) or '（沒有）')
    _c, r = query("""SELECT count(*) 總數, count(by_area) 有位置, count(counted_at) 盤點中
                       FROM books WHERE deleted_at IS NULL""")
    print(f'  課本 {r[0][0]} 本，其中 {r[0][1]} 本有位置、{r[0][2]} 本在這一輪點過')
    _c, r = query("""SELECT by_area::text FROM books
                      WHERE deleted_at IS NULL AND by_area IS NOT NULL
                      ORDER BY sort LIMIT 3""")
    print('  範例：')
    for (v,) in r:
        print('   ', v)


if __name__ == '__main__':
    main()
