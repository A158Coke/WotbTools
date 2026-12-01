# Sourced by release steps. The release decision never depends on the recorder.
delta_diag() {
  if [[ -n ${DELTA_DIAGNOSTICS:-} ]]; then
    python3 scripts/android-release/delta_diagnostics.py "$@" || echo "::warning::Android delta diagnostic command failed" >&2
  fi
  return 0
}

delta_diag_exit() {
  local step="$1" rc="$2"
  local reason=()
  if [[ -n ${3:-} ]]; then reason=(--reason "$3"); fi
  case "$rc" in
    0) delta_diag record "$step" success ;;
    124|130|137|143) delta_diag record "$step" cancelled --reason interrupted_unknown --exit-code "$rc" ;;
    *) delta_diag record "$step" failure "${reason[@]}" --exit-code "$rc" ;;
  esac
}

# Release shell steps finish before the final summary. Capture their duration
# and original exit status here, including guards which exit explicitly.
delta_diag_step() {
  [[ -n ${DELTA_DIAGNOSTICS:-} ]] || return 0
  delta_step_name=$1
  delta_failure_reason=$2
  delta_diag record "$delta_step_name" started
  trap 'delta_diag_exit "$delta_step_name" "$?" "$delta_failure_reason"' EXIT
}
