# KLINORBIS

**Enterprise Hospital Operations, Cross-Unit Workflow & Compliance Platform**  
[Türkçe Dokümantasyon](README.md)

Klinorbis manages the non-clinical operational backbone of a hospital in one unified workspace — from bed turnover, independent cleaning inspection, and patient transport to biomedical asset tracking, SKS periodic facility checks, medical waste timers, color codes, and cross-unit service requests.

Every request is tracked end-to-end across units with clear ownership: who received it, who routed it, who accepted it, who approved or rejected it (with mandatory reason), and which unit owns the next step.

> **Product boundary:** Klinorbis does not provide clinical decision support, diagnosis, symptom triage, or treatment recommendations, and is not a medical device.

---

## Core Capabilities

- **Cross-Unit Request & Handoff Tracking (`/izleme`):** Guided non-clinical intake across phone, web, and QR channels with full hop-by-hop auditability, SLA deadlines, and explicit Approve / Reject with Reason / Transfer to Next Unit controls.
- **Bed Turnover, Cleaning (EVS) & Transport (`/yatak`, `/temizlik`, `/tasima`):** Discharge-to-clean chains with separation-of-duties inspection (cleaners cannot inspect their own work), admission timers, and mobile-first field queues.
- **Biomedical Assets & Maintenance (`/varliklar`):** Device registry, printable QR labels, signed custody receipts, and automated maintenance/calibration due alerts.
- **SKS Periodic Checks, Medical Waste & Quality (`/sks-kalite`):** Medical gas, water chlorine, and building tour checks; 48-hour / +4 °C 7-day medical waste storage timers; separation-of-duties quality document approvals; incident, complaint, HAP drill, and supply tracking.
- **Emergency Color Codes (`/kodlar`):** Paging, acknowledgment, arrival, and closure timestamps with strict drill vs. real event separation.
- **On-Premise / In-Country Core (`core/`):** PostgreSQL schema with Row-Level Security (RLS), envelope-encrypted identity vault, read-only HL7 v2 / FHIR ADT bridge, and KVKK retention/disposal services.

## Architecture & Security

- **Stack:** Next.js (`vinext`), React 19, TypeScript, Drizzle ORM, Cloudflare Workers / D1, and PostgreSQL (`core/`).
- **Security controls:** Role & unit-level isolation, separation of duties on all approval/inspection gates, PII redaction before storage, CSRF/origin validation, rate limiting, and HMAC hash-chained audit logs.

## Local Verification

```bash
npm ci --ignore-scripts
npm run lint
npx tsc --noEmit
npm test

npm --prefix core ci --ignore-scripts
npm --prefix core run typecheck
npm --prefix core test
```
