---
name: xlsx
description: Build and verify spreadsheet .xlsx workbooks inside the workspace.
---

Setup: `sudo apk add --no-cache python3 py3-pip`, then `python3 -m venv .venv && .venv/bin/pip install openpyxl`.
Use formulas for calculated totals, real headers and styles, freeze panes where useful, and reopen with `load_workbook(..., data_only=False)` to verify formulas and values.
