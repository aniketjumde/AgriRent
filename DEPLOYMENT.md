# AgriRent Local Development & Deployment Guide

This document provides complete instructions for running AgriRent entirely on your local machine using standard Django REST Framework and Vite (React).

---

## 1. System Architecture

AgriRent is structured into two main components:
- **Backend**: Django 5.0 REST Framework with SQLite (default) or local PostgreSQL.
  - Authentication: JWT (SimpleJWT) with access and refresh tokens.
  - Razorpay payment gateway integration for equipment rentals.
  - Machine learning & AI algorithms: Equipment recommendations, dynamic price quotes, and operator matching.
  - Media & image storage: Django's default local file storage (`MEDIA_ROOT = backend/media/`).
- **Frontend**: React 19 SPA built with Vite, Tailwind CSS, Leaflet, and Lucide React.
  - Uses same-origin `/api` requests by default; the Vite development server proxies them to Django. Set `VITE_API_BASE_URL` only when the API is hosted at a separate browser-reachable origin.

---

## 2. Quick Local Setup

### Prerequisites
- Python 3.10+
- Node.js 18+ and npm

### Backend Setup
1. Open a terminal and navigate to the backend:
   ```bash
   cd backend
   ```
2. Create and activate a virtual environment:
   ```bash
   python3 -m venv venv
   source venv/bin/activate  # On Windows: venv\Scripts\activate
   ```
3. Install dependencies:
   ```bash
   pip install -r requirements.txt
   ```
4. Run migrations:
   ```bash
   python manage.py migrate
   ```
5. Seed demo accounts (optional):
   ```bash
   AGRIRENT_USE_DEMO_DB=1 DEBUG=True python manage.py migrate
   AGRIRENT_USE_DEMO_DB=1 DEBUG=True python manage.py reset_seed_pune_demo --confirm-reset-demo  # destructive: isolated demo DB only; see DEMO_ACCOUNTS_GUIDE.md
   ```
6. Start the Django development server:
   ```bash
   python manage.py runserver 127.0.0.1:8000
   ```
   The backend API is now accessible at `http://127.0.0.1:8000/api/` (Health check: `http://127.0.0.1:8000/api/health/`).

### Frontend Setup
1. In a separate terminal, navigate to the frontend:
   ```bash
   cd frontend
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Configure environment (optional; leave the API base empty to use the Vite `/api` proxy, or set a separate API origin reachable by the browser):
   ```bash
   cp .env.example .env
   ```
4. Start Vite development server:
   ```bash
   npm run dev
   ```
   The application will be live at `http://localhost:5173`.

---

## 3. Docker Compose (Alternative Local Setup)

To run the entire stack with containerized PostgreSQL, Django, and frontend:
```bash
docker compose up --build
```
- Frontend: `http://localhost:80`
- Backend API: `http://localhost:8000/api/`
- Local PostgreSQL: `localhost:5432` (user: `agrirent_user`, database: `agrirent`)

### Scheduled booking and operator maintenance

After reviewing and applying Django migrations (including 0028), run the supervised Compose `workflow-worker` or arrange for a trusted external scheduler to run both `python manage.py expire_prepaid_bookings` and `python manage.py process_operator_dispatch` frequently (for example, once per minute). The worker sweeps every 15 seconds by default; web requests alone do not guarantee retries. Monitor exit codes, batch backlogs and payment refund reconciliation; both management commands process bounded batches. Configure the comma-separated `OPERATOR_SEARCH_RADII_KM` (defaults `5,10,20,35`), `OPERATOR_OFFER_MINUTES` (4), and `OPERATOR_REOFFER_COOLDOWN_MINUTES` (60) to suit operational policy. For Compose, set `OPERATOR_OFFER_MINUTES` in the project `.env` or shell; both Django services receive the override. Automatic matching sends one nearest eligible operator an offer at a time; rejection or expiry moves to the next eligible candidate. The operator command does not resolve ambiguous completed/closed historical assignment mismatches; use the separate audit command and human review. The expiry command remains necessary for refund processing even where availability reads recognize an expired hold.
