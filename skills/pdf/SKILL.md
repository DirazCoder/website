---
name: pdf
description: Build and verify PDF summaries and reports inside the workspace.
---

Setup: `sudo apk add --no-cache python3 py3-pip`, then `python3 -m venv .venv && .venv/bin/pip install reportlab`.
Generate a real document with ReportLab, use headings and page breaks, then reopen or inspect page count before presenting.
