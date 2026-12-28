---
name: pptx
description: Build and verify PowerPoint .pptx presentations inside the workspace.
---

Setup: `sudo apk add --no-cache python3 py3-pip`, then `python3 -m venv .venv && .venv/bin/pip install python-pptx`.
Use explicit slide layouts and text styles, then reopen with `Presentation(...)` and verify slide count and text before presenting.
