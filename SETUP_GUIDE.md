# Google Credentials & Workspace Setup Guide

## 1. Prerequisites
- A Google Account with **Google Sheets** and **Gmail** enabled.
- A Gmail draft titled **"Guest Post Collaboration Opportunity"** in the connected Gmail account (optional—if omitted, the app automatically provides compliant English and Spanish starter templates).

## 2. Connecting Google Sheets & Gmail in OutreachDesk
1. Open the application and click **Sign in with Google** in the top bar (or inside **Settings**).
2. Grant permission for the requested Google Workspace capabilities:
   - **Google Sheets**: Reads your Column A URL list, preserves raw imports in the `Original Data` tab, updates `Outreach Master`, writes `Final Report`, and logs actions to `Activity Log`.
   - **Gmail**: Reads your `"Guest Post Collaboration Opportunity"` draft, sends approved outreach emails from your authorized address, and reads replies/bounces on outreach threads.
3. Click **Import / Sheet** to either:
   - Paste an existing Google Sheet URL/ID and select the source tab containing URLs in Column A, **or**
   - Click **Create Sheet** to generate a pre-formatted agency spreadsheet with all required tabs (`Outreach Master`, `Original Data`, `Final Report`, `Activity Log`).

## 3. Environment Variables (Server)
Copy `.env.example` to `.env` if running outside AI Studio:
- `GEMINI_API_KEY`: Used strictly on the server (`/api/research/site` and `/api/replies/classify`) to analyze fetched HTML excerpts and classify incoming Gmail replies. Never exposed to the browser.
- `PORT`: Defaults to `3000`.
