# Demo CRM

The controlled demo application for Milestone 1. Zero dependencies (`node:http`), in-memory resettable data (`POST /__reset`), main app on one port and a cross-origin help widget on the next.

Deliberate hard cases: random input IDs per load, open shadow root (`crm-stage-picker`), closed shadow root (`crm-theme-toggle`), cross-origin iframe, client-side validation, status toast, destructive "Delete account".

Run: `pnpm demo` → http://localhost:4310
