#!/usr/bin/env python3
"""生成 U04 建模双表的 .xlsx 模板（与 `utils/modelingCsv.ts` 的 CSV 模板同内容）。

为什么用标准库手写 OOXML：前端不引入 SheetJS 等解析依赖，模板只是静态资产；
手工 zip 结构足够小且可复核。生成物位于 GeoMine3D/public/templates/modeling/，
Vite 会原样复制到 dist，开发服务器直接以 /templates/... 提供。

运行：
    python tools/generate-modeling-xlsx-templates.py
"""

from __future__ import annotations

import zipfile
from pathlib import Path
from xml.sax.saxutils import escape

ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "GeoMine3D" / "public" / "templates" / "modeling"

CONTENT_TYPES = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>
"""

ROOT_RELS = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>
"""

WORKBOOK = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="{sheet_name}" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>
"""

WORKBOOK_RELS = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>
"""

SHEET_HEAD = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
"""
SHEET_TAIL = """  </sheetData>
</worksheet>
"""

# 与 modelingCsv.ts 保持一致：契约英文表头 + 一份可直接改编的样例。
TEMPLATES = {
    "location": {
        "sheet": "钻孔位置",
        "rows": [
            ["borehole_id", "x", "y", "z"],
            ["J001", 37433000.360, 4300144.090, 1149.660],
            ["J002", 37433400.120, 4300520.400, 1151.200],
        ],
    },
    "strata": {
        "sheet": "层段",
        "rows": [
            ["borehole_id", "layer_name", "top_depth", "bottom_depth"],
            ["J001", "风积砂", 0, 12.5],
            ["J001", "2-2煤", 12.5, 18.2],
            ["J002", "风积砂", 0, 10.8],
            ["J002", "2-2煤", 10.8, 16.4],
        ],
    },
    "support": {
        "sheet": "外部修正支持点",
        "rows": [
            ["x", "y", "z"],
            [37433000.000, 4300144.000, 1150.000],
        ],
    },
}


def column_name(index: int) -> str:
    """0 → A, 25 → Z, 26 → AA；模板最多 4 列，仍按通用规则实现。"""
    name = ""
    index += 1
    while index:
        index, remainder = divmod(index - 1, 26)
        name = chr(ord("A") + remainder) + name
    return name


def render_cell(row_index: int, col_index: int, value) -> str:
    ref = f"{column_name(col_index)}{row_index + 1}"
    if isinstance(value, (int, float)):
        return f'<c r="{ref}"><v>{value}</v></c>'
    return f'<c r="{ref}" t="inlineStr"><is><t>{escape(str(value))}</t></is></c>'


def render_sheet(rows) -> str:
    parts = [SHEET_HEAD]
    for row_index, row in enumerate(rows):
        cells = "".join(render_cell(row_index, col_index, value)
                        for col_index, value in enumerate(row))
        parts.append(f'    <row r="{row_index + 1}">{cells}</row>\n')
    parts.append(SHEET_TAIL)
    return "".join(parts)


def write_template(name: str, sheet_name: str, rows) -> Path:
    target = OUT_DIR / f"{name}-template.xlsx"
    target.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", CONTENT_TYPES)
        archive.writestr("_rels/.rels", ROOT_RELS)
        archive.writestr("xl/workbook.xml", WORKBOOK.format(sheet_name=sheet_name))
        archive.writestr("xl/_rels/workbook.xml.rels", WORKBOOK_RELS)
        archive.writestr("xl/worksheets/sheet1.xml", render_sheet(rows))
    return target


def main() -> None:
    for name, spec in TEMPLATES.items():
        target = write_template(name, spec["sheet"], spec["rows"])
        print(f"wrote {target.relative_to(ROOT)} ({target.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
