---
name: docx
description: Build and verify Word .docx documents inside the workspace.
---

Setup: `sudo apk add --no-cache python3 py3-pip`, then `python3 -m venv .venv && .venv/bin/pip install python-docx`.
Create real headings and styles with `python-docx`; reopen the file with `Document(...)` and verify paragraphs/tables before presenting.
