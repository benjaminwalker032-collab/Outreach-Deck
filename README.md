# OutreachDesk — Guest Post & Link-Insertion Outreach Manager

End-to-end agency outreach platform operating on **Asia/Karachi (PKT, UTC+05:00)** with Google Sheets as the source of truth, live website research, Gmail draft integration, supervised approval queues, reply classification, and automated reporting.

## Daily Workflow & Limits

1. **Import & Deduplicate (Step 1)**
   - Import website URLs from Google Sheet Column A, an uploaded `.xlsx`/`.csv` file, or batch paste.
   - URLs are normalized (stripping `http://`, `https://`, `www.`) and deduplicated by root domain.
   - Raw inputs are preserved untouched in the **`Original Data`** tab with `Unique`, `Duplicate`, or `Invalid URL` flags.

2. **Website Research (Step 2 — 100 sites/day PKT)**
   - Fetches each site's homepage plus discovered `About`, `Contact`, `Advertise`, `Write for Us`, `Guest Post`, `Editorial`, and `Aviso Legal / Imprint` pages.
   - Prioritizes editorial/advertising addresses (`publicidad@`, `redaccion@`, `marketing@`, `colaboraciones@`) and stores secondary addresses separately.
   - Records `Country` only when explicitly confirmed in legal/address/about text (otherwise `Unknown`).
   - Records missing emails as `Not Found` (`Needs Manual Research`) and unreachable sites as `Website Inaccessible`.
   - Flags `High-Fit` (explicitly accepts guest posts/sponsored posts) vs `Low-Fit` (shops/agencies) and writes results to Google Sheets before any outreach email is generated.

3. **Supervised Test Mode (Default First Run — 5 Sites)**
   - On first run, research and drafting are capped to the **first 5 sites**.
   - Every email opens as an editable preview with **Approve / Edit / Skip** buttons, EN/ES language switching, and recipient business-hours status.
   - Nothing is sent without explicit confirmation. After completing the 5-site test, review the summary to enable **Full Automation**.

4. **Email Outreach & Compliance (Step 3 — 30 emails/day PKT)**
   - Loads your Gmail draft `"Guest Post Collaboration Opportunity"` (with compliant EN and ES templates signed **Benjamin Walker**).
   - Skips and marks `Skipped — No Email` or `Skipped — Invalid Email` automatically.
   - Prevents emailing the same contact or domain twice.
   - Paced sending spreads approved emails with **2–6 minute random gaps** during recipient business hours.
   - Marks `Sent` **only** after Gmail confirms the message ID. Automatically pauses sending if bounce rate exceeds **5%**.
   - Every B2B email includes sender identity and a simple opt-out instruction for GDPR and Spanish LSSI-CE compliance.

5. **Replies, Follow-Ups & Final Report (Steps 4 & 5)**
   - Syncs Gmail outreach threads to classify responses (`Interested`, `Declined`, `Price Quoted`, `Out-of-Office`, `Bounced`) and extract quoted prices and terms.
   - Displays a **Negotiation Queue** sorted by price and fit score.
   - Suggests follow-ups at **5 days** and **10 days** (maximum 2 per site, approval-gated).
   - Writes the **`Final Report`** tab directly to Google Sheets and exports multi-tab `.xlsx` and `.csv` reports.
