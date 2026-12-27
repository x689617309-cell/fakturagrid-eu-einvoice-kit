# FakturaGrid — EU E-Invoice Batch Validator, Excel/DATEV Converter & XML Generator (2027 Ready)

**100% browser-private (zero server upload / GDPR & RODO safe)** batch validator, multi-sheet Excel/DATEV converter, and XML generator for Europe's mandatory B2B e-invoicing standards — plus a **hosted Apify Actor & MCP Server** for n8n, Make, Claude, and AI accounting agents.

- **Live Web App (Free Local, PL / DE / FR / EN):** https://fakturagrid-7gk.pages.dev/
- **Hosted API & MCP Server (Apify Store):** https://apify.com/gemini-worker/eu-einvoice-batch-validator-mcp

---

## Supported 2026–2028 European Standards
| Country / Region | Standard | Supported Capabilities |
| :--- | :--- | :--- |
| **Poland** *(Jan 1, 2027 KSeF micro-business & penalty deadline)* | **KSeF `FA(3)`** (`1-0E`, `2025/06/25/13775`) & `FA(2)` | Parse, Audit (NIP Mod-11, NRB/IBAN, math, duplicates), Excel/PDF, **Generate FA(3) XML (Form & Bulk CSV)** |
| **Germany** *(Jan 1, 2027 >€800k mandatory issuing)* | **XRechnung 3.0** (UBL & CII) & **ZUGFeRD 2.x** (PDF/A-3) | Extract XML from PDF/A-3, Audit (Leitweg-ID, USt-IdNr., IBAN), **DATEV CSV** & Excel, **Generate XRechnung 3.0 XML** |
| **France** *(Sept 2026 receiving / Sept 2027 SME issuing)* | **Factur-X** (PDF/A-3 & UN/CEFACT CII) | Extract embedded XML locally, Audit (SIREN/SIRET Luhn, TVA FR, IBAN, math), Excel/CSV |
| **EU / Belgium** *(Live Jan 2026)* | **Peppol BIS Billing 3.0** (UBL 2.1 Invoice & CreditNote) | Parse, Audit, 4-Sheet Excel, **Generate Peppol BIS 3.0 XML** |

---

## Why Deterministic Validation Instead of Raw LLMs?
Dropping 100 confidential XML/PDF-A3 invoices into a chatbot breaks GDPR/RODO rules and leads to hallucinated VAT totals, wrong NIP/IBAN checksums, and invalid XSD namespaces. FakturaGrid runs **100% deterministic rules**:
- **Zero Server Upload (Web):** All parsing, PDF/A-3 stream extraction, ZIP unpacking, auditing, and `.xlsx` creation run strictly inside your browser.
- **4-Sheet Accounting Excel (`.xlsx`):** `Invoices` (master ledger), `Line_Items`, `VAT_Summary` (grouped by currency & rate), and `Audit_Issues` (errors, warnings, duplicates).
- **DATEV-Friendly CSV Export:** Semicolon-delimited, German decimal commas, `DDMM` date format, UTF-8 BOM.
- **Batch Duplicate Detection:** Flags duplicate `(Seller Tax ID + Invoice Number)` pairs across entire monthly ZIP archives.

---

## Quick Automation with n8n / Make / AI Agents (MCP)
1. Import [`docs/n8n-einvoice-workflow.json`](./docs/n8n-einvoice-workflow.json) into **n8n**.
2. Connect your Apify token (`APIFY_TOKEN`) to call `gemini-worker~eu-einvoice-batch-validator-mcp` in either:
   - `mode: "validate"` → returns audited JSON + `MASTER_LEDGER.xlsx` + `DATEV_LEDGER.csv`
   - `mode: "generate"` → converts JSON or `csvText` into validated KSeF FA(3) / XRechnung 3.0 / Peppol XML + `GENERATED_XML_PACK.zip`
3. Or connect directly as an **MCP tool** from the Apify Store API menu: https://apify.com/gemini-worker/eu-einvoice-batch-validator-mcp

---

## Sample Files & Local Run
Test immediately with the official-format sample invoices in [`samples/`](./samples/) (including Poland KSeF FA(3), Germany XRechnung UBL, France Factur-X CII, Belgium Peppol BIS 3.0, and an intentionally defective KSeF invoice with invalid NIP/IBAN/math).

```bash
python3 scripts/sync_web.py
python3 tests/run_tests.py
python3 -m http.server 8080 --directory web
```
