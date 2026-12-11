#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
BACKEND_DIR="$ROOT_DIR/backend"
FRONTEND_DIR="$ROOT_DIR/frontend"
ROOT_ENV_FILE="$ROOT_DIR/.env"
BACKEND_ENV_FILE="$BACKEND_DIR/.env"
FRONTEND_ENV_FILE="$FRONTEND_DIR/.env"
VITE_CLI="$FRONTEND_DIR/node_modules/vite/bin/vite.js"

MODE="${1:-start}"
if [[ $# -gt 1 || ( "$MODE" != start && "$MODE" != stop && "$MODE" != restart ) ]]; then
  echo "Usage: $0 [start|stop|restart]" >&2
  exit 2
fi

umask 077

# Parse dotenv-style KEY=VALUE lines without evaluating shell code. Existing
# process environment wins; backend/.env overrides the root .env for backend
# settings, while only VITE_* values are passed through to the frontend.
load_env_file() {
  local env_file="$1"
  local scope="$2"
  local line key value

  [[ -f "$env_file" ]] || return 0

  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    line="${line#"${line%%[![:space:]]*}"}"
    [[ -z "$line" || "$line" == \#* ]] && continue

    if [[ "$line" == export[[:space:]]* ]]; then
      line="${line#export}"
      line="${line#"${line%%[![:space:]]*}"}"
    fi
    [[ "$line" == *=* ]] || continue

    key="${line%%=*}"
    value="${line#*=}"
    key="${key#"${key%%[![:space:]]*}"}"
    key="${key%"${key##*[![:space:]]}"}"
    [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue

    case "$scope" in
      control)
        case "$key" in
          AGRIRENT_BACKEND_BIND_HOST|AGRIRENT_BACKEND_CONNECT_HOST|AGRIRENT_BACKEND_PORT|AGRIRENT_BACKEND_HEALTH_URL|AGRIRENT_BACKEND_ORIGIN|AGRIRENT_FRONTEND_BIND_HOST|AGRIRENT_FRONTEND_CONNECT_HOST|AGRIRENT_FRONTEND_PORT|AGRIRENT_FRONTEND_HEALTH_URL|AGRIRENT_START_TIMEOUT|AGRIRENT_STOP_TIMEOUT|AGRIRENT_PYTHON|AGRIRENT_NODE|AGRIRENT_PID_DIR|AGRIRENT_LOG_DIR) ;;
          *) continue ;;
        esac
        ;;
      backend)
        ;;
      frontend)
        [[ "$key" == VITE_* ]] || continue
        ;;
      *)
        return 2
        ;;
    esac

    # Preserve shell-provided values and the first matching env file's value.
    if printenv "$key" >/dev/null 2>&1; then
      continue
    fi

    value="${value#"${value%%[![:space:]]*}"}"
    value="${value%"${value##*[![:space:]]}"}"
    case "$value" in
      \"*\") value="${value#\"}"; value="${value%\"}" ;;
      \'*\') value="${value#\'}"; value="${value%\'}" ;;
    esac
    export "$key=$value"
  done < "$env_file"
}

# Shell environment > backend/.env > root .env.
load_env_file "$BACKEND_ENV_FILE" control
load_env_file "$ROOT_ENV_FILE" control

PID_DIR="${AGRIRENT_PID_DIR:-$ROOT_DIR/.pids}"
LOG_DIR="${AGRIRENT_LOG_DIR:-$ROOT_DIR/.logs}"
[[ "$PID_DIR" == /* ]] || PID_DIR="$ROOT_DIR/$PID_DIR"
[[ "$LOG_DIR" == /* ]] || LOG_DIR="$ROOT_DIR/$LOG_DIR"
BACKEND_PID_FILE="$PID_DIR/backend.pid"
FRONTEND_PID_FILE="$PID_DIR/frontend.pid"
WORKFLOW_WORKER_PID_FILE="$PID_DIR/workflow-worker.pid"
BACKEND_LOG="$LOG_DIR/backend.log"
FRONTEND_LOG="$LOG_DIR/frontend.log"
WORKFLOW_WORKER_LOG="$LOG_DIR/workflow-worker.log"
CONTROL_LOCK_DIR="$PID_DIR/.control.lock"
mkdir -p "$PID_DIR" "$LOG_DIR"
chmod 700 "$PID_DIR" "$LOG_DIR" 2>/dev/null || true

BACKEND_BIND_HOST="${AGRIRENT_BACKEND_BIND_HOST:-127.0.0.1}"
BACKEND_CONNECT_HOST="${AGRIRENT_BACKEND_CONNECT_HOST:-127.0.0.1}"
BACKEND_PORT="${AGRIRENT_BACKEND_PORT:-8000}"
FRONTEND_BIND_HOST="${AGRIRENT_FRONTEND_BIND_HOST:-0.0.0.0}"
FRONTEND_CONNECT_HOST="${AGRIRENT_FRONTEND_CONNECT_HOST:-127.0.0.1}"
FRONTEND_PORT="${AGRIRENT_FRONTEND_PORT:-5173}"
START_TIMEOUT="${AGRIRENT_START_TIMEOUT:-30}"
STOP_TIMEOUT="${AGRIRENT_STOP_TIMEOUT:-10}"

format_url_host() {
  case "$1" in
    *:*)
      if [[ "$1" == \[*\] ]]; then printf '%s' "$1"; else printf '[%s]' "$1"; fi
      ;;
    *) printf '%s' "$1" ;;
  esac
}

format_bind_address() {
  local host="$1"
  local port="$2"
  if [[ "$host" == *:* ]]; then
    host="${host#\[}"
    host="${host%\]}"
    printf '[%s]:%s' "$host" "$port"
  else
    printf '%s:%s' "$host" "$port"
  fi
}

BACKEND_CONNECT_URL_HOST="$(format_url_host "$BACKEND_CONNECT_HOST")"
FRONTEND_CONNECT_URL_HOST="$(format_url_host "$FRONTEND_CONNECT_HOST")"
BACKEND_BIND_ADDRESS="$(format_bind_address "$BACKEND_BIND_HOST" "$BACKEND_PORT")"
BACKEND_ORIGIN="${AGRIRENT_BACKEND_ORIGIN:-http://${BACKEND_CONNECT_URL_HOST}:${BACKEND_PORT}}"
BACKEND_ORIGIN="${BACKEND_ORIGIN%/}"
BACKEND_HEALTH_URL="${AGRIRENT_BACKEND_HEALTH_URL:-http://${BACKEND_CONNECT_URL_HOST}:${BACKEND_PORT}/api/health/}"
FRONTEND_HEALTH_URL="${AGRIRENT_FRONTEND_HEALTH_URL:-http://${FRONTEND_CONNECT_URL_HOST}:${FRONTEND_PORT}}"

valid_host() {
  [[ "$1" =~ ^[A-Za-z0-9._-]+$ || "$1" =~ ^[A-Fa-f0-9:.]+$ || "$1" =~ ^\[[A-Fa-f0-9:.]+\]$ ]]
}

valid_port() {
  local value="$1"
  [[ "$value" =~ ^[0-9]{1,5}$ ]] || return 1
  local number=$((10#$value))
  (( number >= 1 && number <= 65535 ))
}

valid_backend_origin() {
  local value="$1"
  local port
  [[ "$value" =~ ^https?://(\[[A-Fa-f0-9:.]+\]|[A-Za-z0-9._-]+)(:([0-9]{1,5}))?$ ]] || return 1
  port="${BASH_REMATCH[3]:-}"
  [[ -z "$port" ]] || valid_port "$port"
}

if [[ "$MODE" != stop ]]; then
  if ! valid_host "$BACKEND_BIND_HOST" || ! valid_host "$BACKEND_CONNECT_HOST"; then
    echo "Invalid backend host setting; use a hostname, IPv4 address, or bracketed/unbracketed IPv6 address." >&2
    exit 2
  fi
  if ! valid_host "$FRONTEND_BIND_HOST" || ! valid_host "$FRONTEND_CONNECT_HOST"; then
    echo "Invalid frontend host setting; use a hostname, IPv4 address, or bracketed/unbracketed IPv6 address." >&2
    exit 2
  fi
  if ! valid_backend_origin "$BACKEND_ORIGIN"; then
    echo "AGRIRENT_BACKEND_ORIGIN must be an HTTP(S) origin without credentials, path, query, or fragment." >&2
    exit 2
  fi
fi

valid_timeout() {
  local value="$1"
  [[ "$value" =~ ^[0-9]{1,3}$ ]] || return 1
  local number=$((10#$value))
  (( number >= 1 && number <= 300 ))
}

if ! valid_port "$BACKEND_PORT"; then
  echo "Invalid AGRIRENT_BACKEND_PORT; use a TCP port from 1 to 65535." >&2
  exit 2
fi
if ! valid_port "$FRONTEND_PORT"; then
  echo "Invalid AGRIRENT_FRONTEND_PORT; use a TCP port from 1 to 65535." >&2
  exit 2
fi
if ! valid_timeout "$START_TIMEOUT" || ! valid_timeout "$STOP_TIMEOUT"; then
  echo "AGRIRENT_START_TIMEOUT and AGRIRENT_STOP_TIMEOUT must be integers from 1 to 300." >&2
  exit 2
fi

process_start_token() {
  ps -p "$1" -o lstart= 2>/dev/null | awk '{$1=$1; print}' || true
}

process_is_alive() {
  local stat
  stat="$(ps -p "$1" -o stat= 2>/dev/null | awk '{print $1}' || true)"
  [[ -n "$stat" && "$stat" != Z* ]]
}

service_process_matches() {
  local service="$1"
  local pid="$2"
  local command_line
  command_line="$(ps -p "$pid" -o command= 2>/dev/null || true)"

  case "$service" in
    backend)
      [[ "$command_line" == *"$BACKEND_DIR/manage.py"* && "$command_line" == *runserver* && "$command_line" == *--noreload* ]]
      ;;
    frontend)
      [[ "$command_line" == *"$VITE_CLI"* && "$command_line" == *--strictPort* ]]
      ;;
    workflow-worker)
      [[ "$command_line" == *"$BACKEND_DIR/manage.py"* && "$command_line" == *run_workflow_worker* ]]
      ;;
    *) return 1 ;;
  esac
}

same_managed_process() {
  local service="$1"
  local pid="$2"
  local saved_start="$3"
  local current_start

  process_is_alive "$pid" || return 1
  service_process_matches "$service" "$pid" || return 1
  if [[ -n "$saved_start" ]]; then
    current_start="$(process_start_token "$pid")"
    [[ -n "$current_start" && "$current_start" == "$saved_start" ]] || return 1
  fi
  return 0
}

# Sets MANAGED_PID and MANAGED_START only after both the command and optional
# process start time match. A stale/reused PID is removed but never signaled.
load_managed_pid() {
  local service="$1"
  local pid_file="$PID_DIR/$service.pid"
  local pid saved_start current_start
  MANAGED_PID=""
  MANAGED_START=""

  [[ -f "$pid_file" ]] || return 1
  pid="$(sed -n '1p' "$pid_file" 2>/dev/null || true)"
  saved_start="$(sed -n '2p' "$pid_file" 2>/dev/null || true)"
  if [[ ! "$pid" =~ ^[1-9][0-9]*$ ]]; then
    rm -f "$pid_file"
    echo "Removed a malformed $service PID file; no process was signaled."
    return 1
  fi
  if ! process_is_alive "$pid" || ! service_process_matches "$service" "$pid"; then
    rm -f "$pid_file"
    echo "Removed a stale $service PID file; its process did not match this project, so it was left untouched."
    return 1
  fi
  if [[ -n "$saved_start" ]]; then
    current_start="$(process_start_token "$pid")"
    if [[ -z "$current_start" || "$current_start" != "$saved_start" ]]; then
      rm -f "$pid_file"
      echo "Removed a stale $service PID file after a PID reuse check; no process was signaled."
      return 1
    fi
  fi

  MANAGED_PID="$pid"
  MANAGED_START="$saved_start"
  return 0
}

write_pid_file() {
  local pid_file="$1"
  local pid="$2"
  local start_token="$3"
  local temp_file="${pid_file}.tmp.$$"
  printf '%s\n%s\n' "$pid" "$start_token" > "$temp_file"
  chmod 600 "$temp_file"
  mv -f "$temp_file" "$pid_file"
}

remove_pid_file_for_pid() {
  local pid_file="$1"
  local pid="$2"
  if [[ -f "$pid_file" && "$(sed -n '1p' "$pid_file" 2>/dev/null || true)" == "$pid" ]]; then
    rm -f "$pid_file"
  fi
}

resolve_executable() {
  local candidate="$1"
  if [[ "$candidate" == */* ]]; then
    [[ -x "$candidate" ]] || return 1
    printf '%s\n' "$candidate"
  else
    command -v "$candidate" 2>/dev/null || return 1
  fi
}

PORT_PROBE_PYTHON=""
resolve_port_probe_python() {
  local candidate resolved
  local -a candidates=(
    "${AGRIRENT_PYTHON:-}"
    "$ROOT_DIR/.venv/bin/python"
    "$ROOT_DIR/.venv/bin/python3"
    "$BACKEND_DIR/.venv/bin/python"
    "$BACKEND_DIR/.venv/bin/python3"
    "$BACKEND_DIR/venv/bin/python"
    "$ROOT_DIR/venv/bin/python"
    python3
    python
  )
  PORT_PROBE_PYTHON=""
  for candidate in "${candidates[@]}"; do
    [[ -n "$candidate" ]] || continue
    resolved="$(resolve_executable "$candidate" || true)"
    [[ -n "$resolved" ]] || continue
    if "$resolved" -c 'import socket' >/dev/null 2>&1; then
      PORT_PROBE_PYTHON="$resolved"
      return 0
    fi
  done
  return 1
}

# Return 0 when something is accepting connections at the service's local
# health-check host, 1 when not listening, and 2 when the safe probe is absent.
port_is_listening() {
  local port="$1"
  local connect_host="$2"
  [[ -n "$PORT_PROBE_PYTHON" ]] || resolve_port_probe_python || return 2
  local probe_python="$PORT_PROBE_PYTHON"
  if "$probe_python" - "$port" "$connect_host" >/dev/null 2>&1 <<'PY'
import socket
import sys

port = int(sys.argv[1])
configured_host = sys.argv[2].strip("[]")
hosts = []
if configured_host and configured_host not in ("0.0.0.0", "::", "*"):
    hosts.append(configured_host)
hosts.extend(("127.0.0.1", "::1"))

for host in dict.fromkeys(hosts):
    try:
        addresses = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except OSError:
        continue
    for family, socktype, proto, _canonname, address in addresses:
        try:
            with socket.socket(family, socktype, proto) as sock:
                sock.settimeout(0.25)
                if sock.connect_ex(address) == 0:
                    sys.exit(0)
        except OSError:
            pass
sys.exit(1)
PY
  then
    return 0
  fi
  return 1
}

# Check the exact bind address before launching; unlike a broad port scan this
# does not mistake a sandbox's forwarding listener on another interface for
# an AgriRent service. It never signals the process occupying the port.
port_is_bindable() {
  local port="$1"
  local bind_host="$2"
  [[ -n "$PORT_PROBE_PYTHON" ]] || resolve_port_probe_python || return 2
  local probe_python="$PORT_PROBE_PYTHON"
  if "$probe_python" - "$port" "$bind_host" >/dev/null 2>&1 <<'PY'
import errno
import socket
import sys

port = int(sys.argv[1])
host = sys.argv[2].strip("[]")
if host in ("", "*"):
    host = "0.0.0.0"
try:
    addresses = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM, flags=socket.AI_PASSIVE if host in ("0.0.0.0", "::") else 0)
except OSError:
    sys.exit(2)
if not addresses:
    sys.exit(2)

available = False
for family, socktype, proto, _canonname, address in addresses:
    try:
        with socket.socket(family, socktype, proto) as sock:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.bind(address)
            available = True
    except OSError as exc:
        if exc.errno == errno.EADDRINUSE:
            sys.exit(1)
sys.exit(0 if available else 2)
PY
  then
    return 0
  else
    local status=$?
    if (( status == 1 )); then return 1; fi
    return 2
  fi
}

backend_is_healthy() {
  local response
  command -v curl >/dev/null 2>&1 || return 1
  response="$(curl -fsS --connect-timeout 1 --max-time 3 "$BACKEND_HEALTH_URL" 2>/dev/null)" || return 1
  printf '%s' "$response" | grep -Eq '"status"[[:space:]]*:[[:space:]]*"healthy"' || return 1
  printf '%s' "$response" | grep -Eq '"service"[[:space:]]*:[[:space:]]*"AgriRent-Unified-Backend"'
}

frontend_is_healthy() {
  local base_url="${FRONTEND_HEALTH_URL%/}"
  command -v curl >/dev/null 2>&1 || return 1
  curl -fsS --connect-timeout 1 --max-time 3 "$base_url/" >/dev/null 2>&1 &&
    curl -fsS --connect-timeout 1 --max-time 3 "$base_url/@vite/client" >/dev/null 2>&1
}

service_is_healthy() {
  case "$1" in
    backend) backend_is_healthy ;;
    frontend) frontend_is_healthy ;;
    workflow-worker) load_managed_pid workflow-worker ;;
    *) return 1 ;;
  esac
}

service_label() {
  case "$1" in
    backend) printf 'Django backend' ;;
    frontend) printf 'Vite frontend' ;;
    workflow-worker) printf 'Django workflow worker' ;;
    *) printf 'AgriRent service' ;;
  esac
}

wait_for_service() {
  local service="$1"
  local pid="$2"
  local start_token="$3"
  local elapsed

  for ((elapsed = 0; elapsed < START_TIMEOUT; elapsed++)); do
    if service_is_healthy "$service"; then
      return 0
    fi
    same_managed_process "$service" "$pid" "$start_token" || return 1
    sleep 1
  done
  return 1
}

resolve_python() {
  local candidate resolved
  local -a candidates
  PYTHON_BIN=""

  if [[ -n "${AGRIRENT_PYTHON:-}" ]]; then
    resolved="$(resolve_executable "$AGRIRENT_PYTHON" || true)"
    if [[ -z "$resolved" ]]; then
      echo "AGRIRENT_PYTHON does not point to an executable." >&2
      return 1
    fi
    if ! "$resolved" -c 'import django' >/dev/null 2>&1; then
      echo "Django is unavailable in AGRIRENT_PYTHON ($resolved). Install backend/requirements.txt in that environment." >&2
      return 1
    fi
    PYTHON_BIN="$resolved"
    return 0
  fi

  candidates=(
    "$ROOT_DIR/.venv/bin/python"
    "$ROOT_DIR/.venv/bin/python3"
    "$BACKEND_DIR/.venv/bin/python"
    "$BACKEND_DIR/.venv/bin/python3"
    "$BACKEND_DIR/venv/bin/python"
    "$ROOT_DIR/venv/bin/python"
    python3
    python
  )
  for candidate in "${candidates[@]}"; do
    [[ -n "$candidate" ]] || continue
    resolved="$(resolve_executable "$candidate" || true)"
    [[ -n "$resolved" ]] || continue
    if "$resolved" -c 'import django' >/dev/null 2>&1; then
      PYTHON_BIN="$resolved"
      return 0
    fi
  done

  echo "Django was not found. Create backend/.venv, install backend/requirements.txt, or set AGRIRENT_PYTHON." >&2
  return 1
}

resolve_node() {
  local candidate resolved
  NODE_BIN=""
  for candidate in "${AGRIRENT_NODE:-}" node nodejs; do
    [[ -n "$candidate" ]] || continue
    resolved="$(resolve_executable "$candidate" || true)"
    [[ -n "$resolved" ]] || continue
    if "$resolved" --version >/dev/null 2>&1; then
      NODE_BIN="$resolved"
      return 0
    fi
  done
  echo "Node.js was not found. Install Node.js 20.19+ (or 22.12+) and npm." >&2
  return 1
}

acquire_control_lock() {
  local lock_pid lock_start current_start
  local lock_owner="$CONTROL_LOCK_DIR/owner"

  if mkdir "$CONTROL_LOCK_DIR" 2>/dev/null; then
    printf '%s\n%s\n' "$$" "$(process_start_token "$$")" > "$lock_owner.tmp.$$"
    mv -f "$lock_owner.tmp.$$" "$lock_owner"
    trap release_control_lock EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM
    return 0
  fi

  if [[ ! -f "$lock_owner" ]]; then
    sleep 0.1
  fi
  lock_pid="$(sed -n '1p' "$lock_owner" 2>/dev/null || true)"
  lock_start="$(sed -n '2p' "$lock_owner" 2>/dev/null || true)"
  if [[ "$lock_pid" =~ ^[1-9][0-9]*$ ]] && process_is_alive "$lock_pid"; then
    current_start="$(process_start_token "$lock_pid")"
    if [[ -n "$lock_start" && "$current_start" == "$lock_start" ]]; then
      echo "Another AgriRent start/stop/restart command is in progress (PID $lock_pid)." >&2
      return 1
    fi
  fi

  rm -f "$lock_owner" "$lock_owner.tmp."* 2>/dev/null || true
  if ! rmdir "$CONTROL_LOCK_DIR" 2>/dev/null; then
    echo "Could not safely recover the AgriRent control lock at $CONTROL_LOCK_DIR." >&2
    return 1
  fi
  if ! mkdir "$CONTROL_LOCK_DIR" 2>/dev/null; then
    echo "Another AgriRent control command acquired the lock; try again shortly." >&2
    return 1
  fi
  printf '%s\n%s\n' "$$" "$(process_start_token "$$")" > "$lock_owner.tmp.$$"
  mv -f "$lock_owner.tmp.$$" "$lock_owner"
  trap release_control_lock EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  return 0
}

release_control_lock() {
  local lock_pid
  lock_pid="$(sed -n '1p' "$CONTROL_LOCK_DIR/owner" 2>/dev/null || true)"
  if [[ "$lock_pid" == "$$" ]]; then
    rm -f "$CONTROL_LOCK_DIR/owner" "$CONTROL_LOCK_DIR/owner.tmp.$$" 2>/dev/null || true
    rmdir "$CONTROL_LOCK_DIR" 2>/dev/null || true
  fi
}

prepare_log() {
  local log_file="$1"
  printf '\n[%s] Starting %s\n' "$(date '+%Y-%m-%d %H:%M:%S %z')" "$2" >> "$log_file"
  chmod 600 "$log_file" 2>/dev/null || true
}

start_backend() {
  local port_state pid start_token attempt
  if load_managed_pid backend; then
    if backend_is_healthy; then
      echo "Django backend is already running and healthy (PID $MANAGED_PID)."
      return 0
    fi
    echo "Django backend process $MANAGED_PID is running but failed the configured health check; not starting a duplicate. Check $BACKEND_LOG." >&2
    return 1
  fi

  if port_is_bindable "$BACKEND_PORT" "$BACKEND_BIND_HOST"; then
    :
  else
    port_state=$?
    if (( port_state == 2 )); then
      echo "Cannot safely check whether backend port $BACKEND_PORT is available (Python socket probe unavailable)." >&2
      return 1
    fi
    if backend_is_healthy; then
      echo "Django backend responds at http://$BACKEND_CONNECT_URL_HOST:$BACKEND_PORT but has no valid AgriRent PID file; leaving it unmanaged."
      return 0
    fi
    echo "Cannot start the backend: port $BACKEND_PORT is occupied by an unrecognized or unhealthy listener. No process was signaled." >&2
    return 1
  fi

  if [[ ! -f "$BACKEND_DIR/manage.py" ]]; then
    echo "Backend entry point not found at $BACKEND_DIR/manage.py." >&2
    return 1
  fi
  if ! resolve_python; then
    return 1
  fi
  if ! command -v curl >/dev/null 2>&1; then
    echo "curl is required to verify that the backend becomes healthy." >&2
    return 1
  fi

  prepare_log "$BACKEND_LOG" "Django backend"
  (
    cd "$BACKEND_DIR"
    load_env_file "$BACKEND_ENV_FILE" backend
    load_env_file "$ROOT_ENV_FILE" backend
    export PYTHONDONTWRITEBYTECODE=1
    export PYTHONUNBUFFERED=1
    export AGRIRENT_BACKEND_ORIGIN="$BACKEND_ORIGIN"
    exec nohup "$PYTHON_BIN" "$BACKEND_DIR/manage.py" runserver --noreload "$BACKEND_BIND_ADDRESS"
  ) >> "$BACKEND_LOG" 2>&1 &
  pid=$!

  for ((attempt = 0; attempt < 20; attempt++)); do
    service_process_matches backend "$pid" && break
    process_is_alive "$pid" || break
    sleep 0.1
  done
  if ! service_process_matches backend "$pid"; then
    echo "Django did not start as the expected project process. Check $BACKEND_LOG; no unrelated process was signaled." >&2
    return 1
  fi

  start_token="$(process_start_token "$pid")"
  write_pid_file "$BACKEND_PID_FILE" "$pid" "$start_token"
  echo "Started Django backend (PID $pid); log: $BACKEND_LOG"
  if wait_for_service backend "$pid" "$start_token"; then
    echo "Django backend passed its configured health check."
    return 0
  fi

  if same_managed_process backend "$pid" "$start_token"; then
    echo "Django is still running but did not become healthy within ${START_TIMEOUT}s. Check $BACKEND_LOG." >&2
  else
    remove_pid_file_for_pid "$BACKEND_PID_FILE" "$pid"
    echo "Django exited before becoming healthy. Check $BACKEND_LOG." >&2
  fi
  return 1
}

start_workflow_worker() {
  local pid start_token attempt

  if load_managed_pid workflow-worker; then
    echo "Django workflow worker is already running (PID $MANAGED_PID)."
    return 0
  fi
  if ! resolve_python; then
    return 1
  fi
  if [[ ! -f "$BACKEND_DIR/manage.py" ]]; then
    echo "Backend entry point not found at $BACKEND_DIR/manage.py." >&2
    return 1
  fi

  prepare_log "$WORKFLOW_WORKER_LOG" "Django workflow worker"
  (
    cd "$BACKEND_DIR"
    load_env_file "$BACKEND_ENV_FILE" backend
    load_env_file "$ROOT_ENV_FILE" backend
    export PYTHONDONTWRITEBYTECODE=1
    export PYTHONUNBUFFERED=1
    export AGRIRENT_BACKEND_ORIGIN="$BACKEND_ORIGIN"
    exec nohup "$PYTHON_BIN" "$BACKEND_DIR/manage.py" run_workflow_worker --interval 15
  ) >> "$WORKFLOW_WORKER_LOG" 2>&1 &
  pid=$!

  for ((attempt = 0; attempt < 20; attempt++)); do
    service_process_matches workflow-worker "$pid" && break
    process_is_alive "$pid" || break
    sleep 0.1
  done
  if ! service_process_matches workflow-worker "$pid"; then
    echo "Django workflow worker did not start as the expected project process. Check $WORKFLOW_WORKER_LOG; no unrelated process was signaled." >&2
    return 1
  fi

  start_token="$(process_start_token "$pid")"
  write_pid_file "$WORKFLOW_WORKER_PID_FILE" "$pid" "$start_token"
  echo "Started Django workflow worker (PID $pid); log: $WORKFLOW_WORKER_LOG"
  if wait_for_service workflow-worker "$pid" "$start_token"; then
    echo "Django workflow worker passed its process check."
    return 0
  fi

  if same_managed_process workflow-worker "$pid" "$start_token"; then
    echo "Django workflow worker is still running but failed its process check. Check $WORKFLOW_WORKER_LOG." >&2
  else
    remove_pid_file_for_pid "$WORKFLOW_WORKER_PID_FILE" "$pid"
    echo "Django workflow worker exited before starting. Check $WORKFLOW_WORKER_LOG." >&2
  fi
  return 1
}

start_frontend() {
  local port_state pid start_token attempt vite_bind_host
  vite_bind_host="$FRONTEND_BIND_HOST"
  if [[ "$vite_bind_host" == \[*\] ]]; then
    vite_bind_host="${vite_bind_host#\[}"
    vite_bind_host="${vite_bind_host%\]}"
  fi

  if load_managed_pid frontend; then
    if frontend_is_healthy; then
      echo "Vite frontend is already running and healthy (PID $MANAGED_PID)."
      return 0
    fi
    echo "Vite process $MANAGED_PID is running but failed the configured health check; not starting a duplicate. Check $FRONTEND_LOG." >&2
    return 1
  fi

  if port_is_bindable "$FRONTEND_PORT" "$FRONTEND_BIND_HOST"; then
    :
  else
    port_state=$?
    if (( port_state == 2 )); then
      echo "Cannot safely check whether frontend port $FRONTEND_PORT is available (Python socket probe unavailable)." >&2
      return 1
    fi
    if frontend_is_healthy; then
      echo "A Vite frontend responds at http://$FRONTEND_CONNECT_URL_HOST:$FRONTEND_PORT but has no valid AgriRent PID file; leaving it unmanaged."
      return 0
    fi
    echo "Cannot start the frontend: port $FRONTEND_PORT is occupied by an unrecognized or unhealthy listener. No process was signaled." >&2
    return 1
  fi

  if [[ ! -f "$FRONTEND_DIR/package.json" ]]; then
    echo "Frontend package manifest not found at $FRONTEND_DIR/package.json." >&2
    return 1
  fi
  if ! resolve_node; then
    return 1
  fi
  if [[ ! -f "$VITE_CLI" ]]; then
    echo "Vite is not installed in $FRONTEND_DIR. Run npm ci from the frontend directory." >&2
    return 1
  fi
  if ! command -v curl >/dev/null 2>&1; then
    echo "curl is required to verify that the frontend becomes healthy." >&2
    return 1
  fi

  prepare_log "$FRONTEND_LOG" "Vite frontend"
  (
    cd "$FRONTEND_DIR"
    load_env_file "$FRONTEND_ENV_FILE" frontend
    load_env_file "$ROOT_ENV_FILE" frontend
    # The development server does not need backend-only credentials.
    unset DJANGO_SECRET_KEY SECRET_KEY DATABASE_URL DB_PASSWORD EMAIL_HOST_PASSWORD
    unset RAZORPAY_KEY_ID RAZORPAY_KEY_SECRET RAZORPAY_WEBHOOK_SECRET SUPABASE_SERVICE_ROLE_KEY
    export AGRIRENT_BACKEND_ORIGIN="$BACKEND_ORIGIN"
    export AGRIRENT_FRONTEND_BIND_HOST="$vite_bind_host"
    export AGRIRENT_FRONTEND_PORT="$FRONTEND_PORT"
    # Leave the browser API base unset by default so relative /api requests use
    # Vite's same-origin proxy. Users may explicitly set VITE_API_BASE_URL when
    # the API is hosted at a separate origin reachable from the browser.
    exec nohup "$NODE_BIN" "$VITE_CLI" --host "$vite_bind_host" --port "$FRONTEND_PORT" --strictPort
  ) >> "$FRONTEND_LOG" 2>&1 &
  pid=$!

  for ((attempt = 0; attempt < 20; attempt++)); do
    service_process_matches frontend "$pid" && break
    process_is_alive "$pid" || break
    sleep 0.1
  done
  if ! service_process_matches frontend "$pid"; then
    echo "Vite did not start as the expected project process. Check $FRONTEND_LOG; no unrelated process was signaled." >&2
    return 1
  fi

  start_token="$(process_start_token "$pid")"
  write_pid_file "$FRONTEND_PID_FILE" "$pid" "$start_token"
  echo "Started Vite frontend (PID $pid); log: $FRONTEND_LOG"
  if wait_for_service frontend "$pid" "$start_token"; then
    echo "Vite frontend is healthy at http://$FRONTEND_CONNECT_URL_HOST:$FRONTEND_PORT."
    return 0
  fi

  if same_managed_process frontend "$pid" "$start_token"; then
    echo "Vite is still running but did not become healthy within ${START_TIMEOUT}s. Check $FRONTEND_LOG." >&2
  else
    remove_pid_file_for_pid "$FRONTEND_PID_FILE" "$pid"
    echo "Vite exited before becoming healthy. Check $FRONTEND_LOG." >&2
  fi
  return 1
}

start_services() {
  local status=0
  echo "Starting AgriRent services from $ROOT_DIR..."
  if start_backend; then
    start_workflow_worker || status=1
  else
    status=1
  fi
  start_frontend || status=1

  if (( status != 0 )); then
    echo "AgriRent startup is incomplete. Review the service-specific logs in $LOG_DIR." >&2
    return 1
  fi
  echo "Backend, workflow worker, and frontend are running."
  echo "  Backend:  http://$BACKEND_CONNECT_URL_HOST:$BACKEND_PORT (health: /api/health/)"
  echo "  Frontend: http://$FRONTEND_CONNECT_URL_HOST:$FRONTEND_PORT"
  echo "  Worker:   polling dispatch and expiry every 15 seconds (log: $WORKFLOW_WORKER_LOG)"
  return 0
}

stop_service() {
  local service="$1"
  local port="$2"
  local connect_host="$3"
  local pid_file="$PID_DIR/$service.pid"
  local label="$(service_label "$service")"
  local pid start_token elapsed port_state

  if ! load_managed_pid "$service"; then
    if [[ "$service" == workflow-worker ]]; then
      echo "$label is not running (no valid managed PID file)."
      return 0
    fi
    if port_is_listening "$port" "$connect_host"; then
      if service_is_healthy "$service"; then
        echo "$label is responding on port $port, but has no verifiable AgriRent PID file; left untouched." >&2
        return 1
      fi
      echo "$label is not responding on port $port; an unrelated/unhealthy listener remains and was left untouched."
      return 0
    else
      port_state=$?
      if (( port_state == 2 )); then
        echo "No valid $service PID file exists, and the port state could not be checked safely." >&2
        return 1
      fi
    fi
    echo "$label is not running (no valid managed PID file)."
    return 0
  fi

  pid="$MANAGED_PID"
  start_token="$MANAGED_START"
  if ! same_managed_process "$service" "$pid" "$start_token"; then
    remove_pid_file_for_pid "$pid_file" "$pid"
    echo "$label exited before it could be stopped; removed its stale PID file."
    return 0
  fi

  if ! kill -TERM "$pid" 2>/dev/null; then
    if ! same_managed_process "$service" "$pid" "$start_token"; then
      remove_pid_file_for_pid "$pid_file" "$pid"
      echo "$label stopped before a signal was needed."
      return 0
    fi
    echo "Could not send SIGTERM to the verified $service process (PID $pid)." >&2
    return 1
  fi

  for ((elapsed = 0; elapsed < STOP_TIMEOUT; elapsed++)); do
    same_managed_process "$service" "$pid" "$start_token" || break
    sleep 1
  done

  if same_managed_process "$service" "$pid" "$start_token"; then
    echo "$label did not exit after ${STOP_TIMEOUT}s; sending SIGKILL only to the still-verified PID $pid." >&2
    if same_managed_process "$service" "$pid" "$start_token"; then
      kill -KILL "$pid" 2>/dev/null || true
    fi
    for ((elapsed = 0; elapsed < 5; elapsed++)); do
      same_managed_process "$service" "$pid" "$start_token" || break
      sleep 1
    done
  fi

  if same_managed_process "$service" "$pid" "$start_token"; then
    echo "Failed to stop verified $service process (PID $pid); PID file was preserved." >&2
    return 1
  fi
  remove_pid_file_for_pid "$pid_file" "$pid"

  if [[ "$service" != workflow-worker ]]; then
    if port_is_listening "$port" "$connect_host"; then
      if service_is_healthy "$service"; then
        echo "Stopped the managed $service process (PID $pid), but the service still responds on port $port; another listener may be active and was left untouched." >&2
        return 1
      fi
      echo "Stopped the managed $service process (PID $pid); port $port still has a listener that did not pass the service health check, so it was left untouched."
    else
      port_state=$?
      if (( port_state == 2 )); then
        echo "Stopped the managed $service process (PID $pid); unable to verify port $port afterwards." >&2
        return 1
      fi
    fi
  fi

  echo "Stopped $label (PID $pid)."
  return 0
}

stop_services() {
  local status=0
  stop_service workflow-worker "" "" || status=1
  stop_service frontend "$FRONTEND_PORT" "$FRONTEND_CONNECT_HOST" || status=1
  stop_service backend "$BACKEND_PORT" "$BACKEND_CONNECT_HOST" || status=1
  if (( status == 0 )); then
    echo "AgriRent managed services are stopped."
  fi
  return "$status"
}

if ! acquire_control_lock; then
  exit 1
fi

case "$MODE" in
  start)
    start_services
    ;;
  stop)
    stop_services
    ;;
  restart)
    if stop_services; then
      start_services
    else
      echo "Restart aborted: one or more services could not be stopped safely." >&2
      exit 1
    fi
    ;;
esac
