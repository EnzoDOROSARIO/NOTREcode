---
readme: plugins/artifacts/README.md
screenshots: apps/web/artifacts/desktop-attachments-01-composer.png, apps/web/artifacts/desktop-attachments-02-timeline.png, apps/web/artifacts/phone-attachments-02-timeline.png
recordings: apps/cli/artifacts/artifacts-list.txt, apps/cli/artifacts/chat-attach.txt
---

Files and images as content-addressed artifacts: message attachments, tool screenshots, size limits and retention; images reach vision models.

## Use cases

1. **Paste a screenshot of the bug**: attach it to a message; the agent's vision model sees it.
2. **Keep disk use bounded**: `artifacts.retentionDays` and `artifacts.maxTotalBytes` prune old blobs automatically.

## Key settings

1. `artifacts.retentionDays`: days an unreferenced artifact is kept before pruning.
2. `artifacts.maxBytes`: largest single file accepted.
