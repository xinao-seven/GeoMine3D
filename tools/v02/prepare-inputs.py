#!/usr/bin/env python3
"""二期 V02 E2E：把真实标准建模双表（.xlsx）转换成前端契约 CSV。

输入（默认）：
  E:/thesis/data/project_data/location/钻孔位置.xlsx
  E:/thesis/data/project_data/merge/J301-J1309钻孔地层统计_merged_standardized.xlsx

输出：
  <out>/location.csv   borehole_id,x,y,z
  <out>/strata.csv     borehole_id,layer_name,top_depth,bottom_depth

只用于验收取证，不修改任何生产代码。表头按字段名取值：
位置表 `钻孔名称,y,x,z`（列序 y 在 x 前）；层段表 `钻孔名称,地层名称,深度,厚度`
的语义是 深度=层底、厚度=层厚，因此 top = 深度 - 厚度。
"""
import argparse
import csv
import os
import sys

import openpyxl


def load_rows(path):
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    rows = []
    for ws in wb.worksheets:
        for row in ws.iter_rows(values_only=True):
            rows.append(row)
        # 只读第一个有数据的工作表；标准建模表在第二个 sheet 时跳到它
        if any(cell is not None for cell in row for row in rows):
            break
    wb.close()
    return rows


def find_header(rows, required):
    for index, row in enumerate(rows):
        values = [str(cell).strip() if cell is not None else '' for cell in row]
        if all(name in values for name in required):
            return index, values
    raise SystemExit(f'找不到表头 {required}')


def pick(values, header, name):
    return values[header.index(name)]


def convert_location(src, dst):
    wb = openpyxl.load_workbook(src, read_only=True, data_only=True)
    written = 0
    with open(dst, 'w', newline='', encoding='utf-8') as out:
        writer = csv.writer(out)
        writer.writerow(['borehole_id', 'x', 'y', 'z'])
        for ws in wb.worksheets:
            rows = list(ws.iter_rows(values_only=True))
            if not rows:
                continue
            try:
                index, header = find_header(rows, ['钻孔名称', 'x', 'y', 'z'])
            except SystemExit:
                continue
            for row in rows[index + 1:]:
                values = ['' if cell is None else cell for cell in row]
                name = values[header.index('钻孔名称')] if header.index('钻孔名称') < len(values) else ''
                if not name:
                    continue
                writer.writerow([
                    str(name).strip(),
                    pick(values, header, 'x'),
                    pick(values, header, 'y'),
                    pick(values, header, 'z'),
                ])
                written += 1
            break
    wb.close()
    return written


def convert_strata(src, dst):
    wb = openpyxl.load_workbook(src, read_only=True, data_only=True)
    written = 0
    with open(dst, 'w', newline='', encoding='utf-8') as out:
        writer = csv.writer(out)
        writer.writerow(['borehole_id', 'layer_name', 'top_depth', 'bottom_depth'])
        for ws in wb.worksheets:
            rows = list(ws.iter_rows(values_only=True))
            if not rows:
                continue
            try:
                index, header = find_header(rows, ['钻孔名称', '地层名称', '深度', '厚度'])
            except SystemExit:
                # 标准建模表可能不是第一个 sheet
                continue
            for row in rows[index + 1:]:
                values = ['' if cell is None else cell for cell in row]
                name = pick(values, header, '钻孔名称')
                if not name:
                    continue
                bottom = pick(values, header, '深度')
                thickness = pick(values, header, '厚度')
                top = float(bottom) - float(thickness)
                writer.writerow([
                    str(name).strip(),
                    pick(values, header, '地层名称'),
                    f'{top:.6f}'.rstrip('0').rstrip('.'),
                    f'{float(bottom):.6f}'.rstrip('0').rstrip('.'),
                ])
                written += 1
            break
    wb.close()
    return written


def clean_orphans(strata_csv, location_csv, strata_out, xlsx_out=None, source_xlsx=None):
    """剔除层段表里位置表不存在的孔（原始 J301-J1309 表有 J410/J706-1/J706-2 三个孤儿孔）。"""
    with open(location_csv, newline='', encoding='utf-8') as handle:
        holes = {row['borehole_id'] for row in csv.DictReader(handle)}
    kept, dropped = [], set()
    with open(strata_csv, newline='', encoding='utf-8') as handle:
        reader = csv.DictReader(handle)
        fields = reader.fieldnames
        for row in reader:
            if row['borehole_id'] in holes:
                kept.append(row)
            else:
                dropped.add(row['borehole_id'])
    with open(strata_out, 'w', newline='', encoding='utf-8') as handle:
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        writer.writerows(kept)
    written = 0
    if xlsx_out and source_xlsx:
        wb = openpyxl.load_workbook(source_xlsx, read_only=True, data_only=True)
        out = openpyxl.Workbook()
        ws_out = out.active
        ws_out.title = '标准建模表'
        for ws in wb.worksheets:
            rows = list(ws.iter_rows(values_only=True))
            if not rows:
                continue
            try:
                index, header = find_header(rows, ['钻孔名称', '地层名称', '深度', '厚度'])
            except SystemExit:
                continue
            ws_out.append(['钻孔名称', '地层名称', '深度', '厚度'])
            for row in rows[index + 1:]:
                values = ['' if cell is None else cell for cell in row]
                name = pick(values, header, '钻孔名称')
                if not name or str(name).strip() not in holes:
                    continue
                ws_out.append([
                    str(name).strip(),
                    pick(values, header, '地层名称'),
                    pick(values, header, '深度'),
                    pick(values, header, '厚度'),
                ])
                written += 1
            break
        wb.close()
        out.save(xlsx_out)
    return len(kept), dropped, written if xlsx_out else None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--location', default='E:/thesis/data/project_data/location/钻孔位置.xlsx')
    parser.add_argument('--strata',
                        default='E:/thesis/data/project_data/merge/'
                                'J301-J1309钻孔地层统计_merged_standardized.xlsx')
    parser.add_argument('--out', default=os.path.join(os.environ.get('TEMP', '/tmp'), 'v02-e2e-inputs'))
    args = parser.parse_args()

    os.makedirs(args.out, exist_ok=True)
    location_out = os.path.join(args.out, 'location.csv')
    strata_out = os.path.join(args.out, 'strata.csv')
    cleaned_out = os.path.join(args.out, 'strata.cleaned.csv')
    cleaned_xlsx = os.path.join(args.out, 'strata.cleaned.xlsx')
    holes = convert_location(args.location, location_out)
    rows = convert_strata(args.strata, strata_out)
    kept, dropped, xlsx_rows = clean_orphans(strata_out, location_out, cleaned_out,
                                             cleaned_xlsx, args.strata)
    print(f'location: {holes} holes -> {location_out}')
    print(f'strata:   {rows} rows  -> {strata_out}')
    print(f'cleaned:  {kept} rows  -> {cleaned_out}')
    print(f'xlsx:     {xlsx_rows} rows -> {cleaned_xlsx}')
    print(f'dropped orphan holes: {sorted(dropped)}')
    if not holes or not rows:
        sys.exit('转换结果为空，检查输入表头')


if __name__ == '__main__':
    main()
