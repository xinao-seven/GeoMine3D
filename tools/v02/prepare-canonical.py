#!/usr/bin/env python3
"""二期 V02 E2E：从仓库内 12-04 论文 B 管线双表样例生成“可建模”输入。

背景：`E:/thesis/data/project_data` 的「标准建模表」只有煤3-1 一种煤层，
缺少 B 管线固定要求的 煤2-2 顶/底界面，引擎会以 CONTROLS_OBSERVED 拒绝。
仓库内 `modeling-engine/examples/input` 是 12-04 冻结口径的 182 孔双表（含煤2-2），
本脚本只做两件事：
  1. 把单行 `煤2-2` 拆成 `煤2-2顶` / `煤2-2底` 两条层段（同一物理层段的顶/底界面），
     以匹配 M03 未传 layer_mapping 时的 DEFAULT_ALIASES；
  2. 输出前端契约 CSV 与中文表头 xlsx（深度=层底、厚度=层厚）。

不修改生产代码；输出目录默认 %TEMP%/v02-e2e-inputs/valid。
"""
import argparse
import csv
import json
import os

import openpyxl

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
SOURCE = os.path.join(REPO, 'modeling-engine', 'examples', 'input')


def read_csv(name):
    with open(os.path.join(SOURCE, name), newline='', encoding='utf-8-sig') as handle:
        return list(csv.DictReader(handle))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--out', default=os.path.join(os.environ.get('TEMP', '/tmp'),
                                                      'v02-e2e-inputs', 'valid'))
    args = parser.parse_args()
    os.makedirs(args.out, exist_ok=True)

    location = read_csv('location.csv')
    strata = read_csv('strata.csv')

    location_csv = os.path.join(args.out, 'location.csv')
    strata_csv = os.path.join(args.out, 'strata.csv')
    with open(location_csv, 'w', newline='', encoding='utf-8') as handle:
        writer = csv.writer(handle)
        writer.writerow(['borehole_id', 'x', 'y', 'z'])
        for row in location:
            writer.writerow([row['name'], row['x'], row['y'], row['z']])

    intervals = []
    for row in strata:
        if row['layer'] == '煤2-2':
            intervals.append((row['hole'], '煤2-2顶', float(row['top_depth']), float(row['bottom_depth'])))
            intervals.append((row['hole'], '煤2-2底', float(row['top_depth']), float(row['bottom_depth'])))
        else:
            intervals.append((row['hole'], row['layer'], float(row['top_depth']), float(row['bottom_depth'])))

    with open(strata_csv, 'w', newline='', encoding='utf-8') as handle:
        writer = csv.writer(handle)
        writer.writerow(['borehole_id', 'layer_name', 'top_depth', 'bottom_depth'])
        for hole, layer, top, bottom in intervals:
            writer.writerow([hole, layer, top, bottom])

    # 中文表头 xlsx：位置表 钻孔名称,y,x,z；层段表 钻孔名称,地层名称,深度,厚度
    loc_xlsx = os.path.join(args.out, 'location.xlsx')
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = '钻孔位置'
    ws.append(['钻孔位置表（V02 验收，12-04 冻结双表）'])
    ws.append(['钻孔名称', 'y', 'x', 'z'])
    for row in location:
        ws.append([row['name'], float(row['y']), float(row['x']), float(row['z'])])
    wb.save(loc_xlsx)

    strata_xlsx = os.path.join(args.out, 'strata.xlsx')
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = '标准建模表'
    ws.append(['钻孔名称', '地层名称', '深度', '厚度'])
    for hole, layer, top, bottom in intervals:
        ws.append([hole, layer, bottom, bottom - top])
    wb.save(strata_xlsx)

    # V02 P1-3 复现样例：厚度按业务习惯四舍五入到 6 位小数，首层派生 top 会变成
    # -1.9539925233402755E-14 这类微小负值；M01 必须钳制为 0，而不是让导入失败。
    strata_rounded = os.path.join(args.out, 'strata-rounded.xlsx')
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = '标准建模表'
    ws.append(['钻孔名称', '地层名称', '深度', '厚度'])
    for hole, layer, top, bottom in intervals:
        ws.append([hole, layer, bottom, round(bottom - top, 6)])
    wb.save(strata_rounded)

    meta = {
        'source': 'modeling-engine/examples/input',
        'holes': len(location),
        'intervals': len(intervals),
        'transformation': '煤2-2 拆为 煤2-2顶/煤2-2底（同一层段顶、底界面）',
        'files': [os.path.basename(p) for p in
                  (location_csv, strata_csv, loc_xlsx, strata_xlsx, strata_rounded)],
    }
    with open(os.path.join(args.out, 'meta.json'), 'w', encoding='utf-8') as handle:
        json.dump(meta, handle, ensure_ascii=False, indent=2)
    print(json.dumps(meta, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
