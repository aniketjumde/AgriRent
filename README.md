# AgriRent

AgriRent is a React/Vite frontend backed by a Django REST API. It uses SQLite when no database connection is configured, and can be configured for PostgreSQL. The frontend development server proxies same-origin `/api` requests to Django.

## Windows quick start (VS Code PowerShell)

From the repository root, run:

```powershell
.\start.ps1
```

The first run checks for Python and Node.js, creates a Python virtual environment, installs backend and frontend dependencies, configures local environment files when they are missing, runs Django checks and local database migrations, then starts Django, the workflow worker, and Vite. The worker runs operator-dispatch and prepaid-expiry sweeps every 15 seconds. If Python or Node.js is missing, setup offers to install Python 3.11 and Node.js LTS with `winget`. To accept the installer flow without a prompt, use `.\start.ps1 -InstallMissingTools` (winget may request installer/elevation approval). You can also run setup explicitly:

```powershell
.\setup.ps1
```

Open the frontend at **http://localhost:5173**. The API is proxied to **http://127.0.0.1:8000** by Vite. Startup checks all three services and prevents duplicate managed processes. If a later service fails to start, it attempts to stop only services started by that invocation; previously running and unmanaged processes remain untouched.

Stop or restart the services from the repository root:

```powershell
.\stop.ps1
.\restart.ps1
```

`restart.ps1` stops the current services before starting them again. The scripts validate process identity and leave unrelated or unverifiable listeners untouched. Runtime process records are kept in `.pids\`; standard output/error logs, including `workflow-worker.log`, are in `.logs\`.

### Windows prerequisites and behavior

- Windows 10/11 with VS Code's integrated PowerShell terminal; PowerShell 5.1 or PowerShell 7+.
- Python 3.10–3.12 (3.11 is installed by the optional winget flow) and Node.js 20.19+ or 22.12+ (Node.js LTS recommended). `winget` is optional if both runtimes are already installed.
- Git to clone the repository. No WSL, Linux shell, or Git Bash is used by the `.ps1` scripts.
- Paths containing spaces are supported. Python is run from the local virtual environment; frontend install uses **`npm.cmd`**, not `npm.ps1`, so npm is not blocked by PowerShell's script execution policy.
- If PowerShell blocks the project scripts, allow them for the current terminal session only:

  ```powershell
  Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force
  ```

  This does not change the machine or user execution policy. Do not set a permanent unrestricted policy just to run the project scripts.

### Database and environment configuration

- With no database variables configured, Django uses SQLite at `backend/db.sqlite3`; setup applies migrations to that local database.
- `setup.ps1` creates `backend/.env` from `backend/.env.example` only if the file is absent. A fresh local secret is generated in that case. Existing environment files are never overwritten or printed.
- Environment values are read as data (the scripts do not execute `.env` files). Existing PowerShell process environment variables take precedence, followed by `backend/.env` and then the repository-root `.env` for backend/control settings. Frontend `VITE_*` values are read from `frontend/.env` and then root `.env`.
- For safety, a configured non-local database is **not migrated automatically**. After verifying that it is a development/staging database, explicitly opt in with `.\setup.ps1 -AllowRemoteDatabaseMigrations` or `.\start.ps1 -AllowRemoteDatabaseMigrations`. `start.ps1` still checks database connectivity through the backend health endpoint. Keep credentials private; do not use a production database for local development.
- If your local checkout already has a `backend/.env` file, review it privately before use and rotate any credentials that may have been exposed. Environment files are local and ignored by Git; use `backend/.env.example` as the template for private local configuration. Do not copy secret values into issues, logs, or documentation.
- Control settings can be supplied through the PowerShell environment or `.env` files. Common options include `AGRIRENT_BACKEND_PORT` (default `8000`), `AGRIRENT_FRONTEND_PORT` (default `5173`), `AGRIRENT_BACKEND_BIND_HOST`, `AGRIRENT_FRONTEND_BIND_HOST`, `AGRIRENT_BACKEND_ORIGIN`, `AGRIRENT_START_TIMEOUT`, `AGRIRENT_STOP_TIMEOUT`, `AGRIRENT_PYTHON`, `AGRIRENT_NODE`, `AGRIRENT_PID_DIR`, and `AGRIRENT_LOG_DIR`. For example:

  ```powershell
  $env:AGRIRENT_BACKEND_PORT = '8001'
  .\start.ps1
  ```

  Clear a temporary override with `Remove-Item Env:AGRIRENT_BACKEND_PORT`.

### Useful commands

```powershell
# Re-run dependency/configuration checks
.\setup.ps1

# Opt in to installing missing system runtimes with winget
.\setup.ps1 -InstallMissingTools

# Start/restart while explicitly allowing migrations to a configured remote dev database
.\start.ps1 -AllowRemoteDatabaseMigrations
.\restart.ps1 -AllowRemoteDatabaseMigrations

# Run backend tests after setup
Push-Location backend
.\.venv\Scripts\python.exe manage.py test api --noinput
Pop-Location

# Build the frontend
Push-Location frontend
npm.cmd run build
Pop-Location
```

## Linux and macOS

The Bash lifecycle scripts are also available on Linux and macOS:

```bash
./start.sh
./stop.sh
./restart.sh
```

See [`ProjectStructuredReadme.md`](ProjectStructuredReadme.md) for the architecture, environment variables, API surface, local-development details, and operational/security checklist. See [`DEPLOYMENT.md`](DEPLOYMENT.md) for the backend/frontend setup and Docker notes.
