# Scheduling and Resend Safety

The backend checkpoints the isolated workspace before a tool-bearing turn and restores that checkpoint when a turn is resent. Attachment reconciliation is applied only after restore and only for explicitly listed removals/upserts.

Chat runs are stored in memory for 30 minutes, owned by an `X-Session-Id`, resumable at `/api/chat/runs/:runId`, and cancelled through `DELETE /api/chat/runs/:runId`.
