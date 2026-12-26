#!/usr/bin/env bash
# Linux rehearsal. All mutations are confined to a fresh private origin.
set -Eeuo pipefail
umask 077
http_only=0
if [[ "${1:-}" == --http-only ]]; then
  http_only=1
  shift
fi
[[ $# == 4 ]] || { echo "usage: $0 [--http-only] <candidate> <agent-git-repo> <previous-pack> <supertest-pack|receipt>" >&2; exit 2; }
here="$(cd "$(dirname "$0")" && pwd)"
candidate="$(realpath "$1")"
agent="$(realpath "$2")"
work="$(mktemp -d)"
echo "隔离演练与审计记录: $work"
exec > >(tee "$work/rehearsal.log") 2>&1
export WOTB_ASSET_ROOT="$work/origin" ASSET_RELEASE_TOOL="$work/asset_release.py" PYTHON=python3
export no_proxy="127.0.0.1,localhost,::1${no_proxy:+,$no_proxy}"
export NO_PROXY="$no_proxy"
root="$WOTB_ASSET_ROOT"
mkdir -p "$root/releases"
touch "$root/.private-rehearsal"
pin="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["upstream"]["commit"])' "$here/../../tools/wg_assets.lock.json")"
git --no-replace-objects -C "$agent" cat-file blob "$pin:tools/asset_release.py" > "$ASSET_RELEASE_TOOL"
ds() { bash "$here/dataset.sh" "$@"; }
field() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])' "$1" "$2"; }
seed() {
  local pack="$1" id="$2" release="$3"
  shift 3
  python3 "$ASSET_RELEASE_TOOL" verify --pack "$pack" --full
  [[ "$release" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$ ]]
  mkdir "$root/releases/$release"
  # These fixtures are read-only. Use physical copies when a filesystem cannot hardlink them.
  cp -al "$pack"/. "$root/releases/$release/" 2>/dev/null || cp -a "$pack"/. "$root/releases/$release/"
  if [[ "$id" == wg-* && "${1:-}" == --default ]]; then
    # An already-installed WG baseline cannot be introduced by dataset.sh link.
    # Recreate its verified pointers only inside this fresh private fixture.
    [[ "$release" =~ ^wg-[0-9a-f]{64}$ && "$id" == "${release:0:35}" ]]
    mkdir "$root/datasets"
    ln -s "../releases/$release" "$root/datasets/$id"
    ln -s "datasets/$id" "$root/current"
    ds catalog --default "$id"
  else
    ds link --dataset "$id" --release "$release" "$@"
  fi
}
old="$(field "$3/version.json" dataset_id)"
old_release="$(field "$3/version.json" release)"
old_sha="$(field "$3/version.json" manifest_sha256)"
seed "$(realpath "$3")" "$old" "$old_release" --default
if (( ! http_only )); then
  xi="$(field "$4/version.json" dataset_id)"
  xi_release="$(field "$4/version.json" release)"
  seed "$(realpath "$4")" "$xi" "$xi_release"
fi
# An existing origin can serve its canonical default through a retired URL alias.
alias_id="rehearsal-previous-alias"
while [[ -L "$root/datasets/$alias_id" ]]; do alias_id+="-x"; done
ln -s "$old" "$root/datasets/$alias_id"
ln -sfn "datasets/$alias_id" "$root/current"
ds catalog --default "$old"
if ds unlink --dataset "$old"; then echo "removed the release selected through the current alias" >&2; exit 1; fi
id="$(field "$candidate/candidate.json" candidate_id)"
release="$(field "$candidate/candidate.json" release_id)"
sha="$(field "$candidate/pack/version.json" manifest_sha256)"
port="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')"
base="http://127.0.0.1:$port"
python3 - "$here/Caddyfile" "$work" "$base" <<'PY'
import sys
from pathlib import Path
src, work, base = sys.argv[1:]
config = Path(src).read_text().replace("assets.wotbtools.com {", base + " {\n\tbind 127.0.0.1")
for route in ("current", "datasets", "diffs", ""):
    root = "/srv/wotb-assets" + ("/" + route if route else "")
    config = config.replace("root * " + root + "\n", f'root * "{Path(work) / "origin" / route}"\n')
config = config.replace("/srv/wotb-downloads", str(Path(work) / "downloads"))
assert not any(line.strip().startswith("root * /srv/wotb-") for line in config.splitlines())
(Path(work) / "Caddyfile").write_text(config)
PY
export XDG_DATA_HOME="$work/caddy-data" XDG_CONFIG_HOME="$work/caddy-config"
"${CADDY:-caddy}" run --config "$work/Caddyfile" --adapter caddyfile >"$work/caddy.log" 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null || true; wait "$server" 2>/dev/null || true' EXIT
curl -fsS --retry 20 --retry-connrefused --retry-delay 1 "$base/versions.json" -o /dev/null
install=(install-candidate --candidate "$candidate" --origin "$base" --private-rehearsal)
if (( http_only )); then
  ds "${install[@]}"
  [[ "$(readlink "$root/current")" == "datasets/$alias_id" && ! -e "$root/.wg-operation.json" ]]
  op="$(field "$root/.wg-receipts/$id.verified.json" operation)"
  [[ "$op" =~ ^[0-9a-f]{32}$ ]]
  cp "$root/.wg-receipts/$op.json" "$4"
  exit 0
fi
link_tmp="$root/datasets/$id.new"
printf '%s\n' 'existing' > "$link_tmp"
if ds "${install[@]}" >"$work/existing-link-path.log" 2>&1; then
  echo "install overwrote an existing temporary path" >&2; exit 1
fi
grep -q '安装临时链接路径已存在' "$work/existing-link-path.log"
[[ "$(cat "$link_tmp")" == existing && ! -f "$root/.wg-operation.json" ]]
rm "$link_tmp"
# Hold the real rename so recovery runs with the journal and temporary link on disk.
mkdir "$work/interrupt-link"
cat > "$work/interrupt-link/mv" <<'SH'
#!/usr/bin/env bash
if [[ "$1" == -T && "$2" == "$WG_TEST_DATASET.new" && "$3" == "$WG_TEST_DATASET" ]]; then
  exec sleep 240
fi
exec "$WG_TEST_REAL_MV" "$@"
SH
chmod +x "$work/interrupt-link/mv"
python3 - "$here/dataset.sh" "$root" "$id" "$work/interrupt-link" "${install[@]}" <<'PY'
import os, shutil, signal, subprocess, sys, time
from pathlib import Path
script, root, name, wrapper = sys.argv[1:5]
root = Path(root)
link = root / "datasets" / name
staged = link.with_suffix(".new")
env = {**os.environ, "PATH": wrapper + os.pathsep + os.environ["PATH"],
       "WG_TEST_REAL_MV": shutil.which("mv"), "WG_TEST_DATASET": str(link)}
process = subprocess.Popen(["bash", script, *sys.argv[5:]], env=env, start_new_session=True)
try:
    deadline = time.monotonic() + 240
    while time.monotonic() < deadline and process.poll() is None:
        if (root / ".wg-operation.json").is_file() and staged.is_symlink():
            assert not link.is_symlink()
            break
        time.sleep(.025)
    else:
        raise RuntimeError("未到达 dataset 临时链接中断点")
finally:
    if process.poll() is None:
        os.killpg(process.pid, signal.SIGKILL)
    process.wait()
PY
install_op="$(field "$root/.wg-operation.json" operation)"
[[ "$(readlink "$link_tmp")" == "../releases/$release" ]]
ln -sfn "../releases/$old_release" "$link_tmp"
if ds recover-candidate --operation "$install_op" >"$work/link-conflict.log" 2>&1; then
  echo "recovery accepted a temporary link with unrelated content" >&2; exit 1
fi
grep -q 'rollback_conflict' "$work/link-conflict.log"
[[ "$(readlink "$link_tmp")" == "../releases/$old_release" && -f "$root/.wg-operation.json" ]]
ln -sfn "../releases/$release" "$link_tmp"
unrelated="$root/datasets/unrelated-rehearsal-alias"
ln -s "$old" "$unrelated"
if ds recover-candidate --operation "$install_op" >"$work/unrelated-link-conflict.log" 2>&1; then
  echo "recovery ignored an unrelated dataset link" >&2; exit 1
fi
grep -q 'rollback_conflict' "$work/unrelated-link-conflict.log"
[[ -L "$link_tmp" && -L "$unrelated" && -f "$root/.wg-operation.json" ]]
rm "$unrelated"
ds recover-candidate --operation "$install_op"
[[ ! -L "$link_tmp" && ! -e "$link_tmp" && ! -L "$root/datasets/$id" && ! -f "$root/.wg-operation.json" ]]
[[ "$(readlink "$root/current")" == "datasets/$alias_id" ]]
[[ "$(field "$root/.wg-receipts/$install_op.json" status)" == recovered ]]
[[ ! -e "$root/releases/$release" ]]
# Stop the real HTTP verification only after the new release and link exist.
mkdir "$work/reject-http"
cat > "$work/reject-http/curl" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
[[ -f "$WG_TEST_RELEASE/manifest.json" && -L "$WG_TEST_LINK" ]]
echo "injected HTTP failure after link" >&2
exit 22
SH
chmod +x "$work/reject-http/curl"
reject_http() {
  if PATH="$work/reject-http:$PATH" WG_TEST_RELEASE="$root/releases/$release" WG_TEST_LINK="$root/datasets/$id" \
      ds "${install[@]}" >"$work/reject-http.log" 2>&1; then
    echo "accepted failed HTTP verification" >&2; exit 1
  fi
  grep -q "injected HTTP failure after link" "$work/reject-http.log"
  [[ "$(readlink "$root/current")" == "datasets/$alias_id" && ! -e "$root/.wg-operation.json" ]]
  ! compgen -G "$root/.wg-discard-*" >/dev/null || exit 1
}
reject_http
[[ ! -e "$root/releases/$release" && ! -L "$root/datasets/$id" && ! -f "$root/.wg-receipts/$id.verified.json" ]]
ds "${install[@]}"
cmp "$root/current/manifest.json" "$3/manifest.json"
[[ "$(readlink "$root/current")" == "datasets/$alias_id" && "$(field "$root/versions.json" default)" == "$old" ]]
cp "$root/releases/$release/version.json" "$work/first-version.json"
reject_http
cmp "$work/first-version.json" "$root/releases/$release/version.json"
[[ -L "$root/datasets/$id" && -f "$root/.wg-receipts/$id.verified.json" ]]
ds install-candidate --candidate "$candidate" --origin "$base" --private-rehearsal
cmp "$work/first-version.json" "$root/releases/$release/version.json"
# Change one byte in the disposable origin's private copy to exercise the non-default HTTP and full-pack checks.
france="$root/releases/$release/research/modules/france.json"
cp -p "$france" "$work/france.original"
python3 - "$france" <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
b = p.read_bytes()
assert b
temp = p.with_suffix(".test-copy")
temp.write_bytes(bytes([b[0] ^ 1]) + b[1:])
temp.replace(p)
PY
if bash "$here/verify.sh" "$base" --dataset "$id" --expected-release "$release" --expected-manifest-sha256 "$sha"; then
  echo "same-length HTTP corruption accepted" >&2; exit 1
fi
cmp "$root/current/manifest.json" "$3/manifest.json"
mv "$work/france.original" "$france"
if ds link --dataset "$id" --release "$old_release"; then echo "mutable candidate" >&2; exit 1; fi
promote=(default --dataset "$id" --expected-release "$release" --expected-manifest-sha256 "$sha" --origin "$base"
  --expected-old-dataset "$old" --expected-old-release "$old_release" --expected-old-manifest-sha256 "$old_sha")
# Interrupt the real transaction after the pointer change, before its HTTP receipt is committed.
python3 - "$here/dataset.sh" "$root" "$id" "${promote[@]}" <<'PY'
import json, os, signal, subprocess, sys, time
from pathlib import Path
script, root, target = sys.argv[1:4]
root = Path(root)
process = subprocess.Popen(["bash", script, *sys.argv[4:]], start_new_session=True)
try:
    deadline = time.monotonic() + 240
    while time.monotonic() < deadline and process.poll() is None:
        if (root / ".wg-operation.json").is_file() and os.readlink(root / "current") == "datasets/" + target:
            break
        time.sleep(.025)
    else:
        raise RuntimeError("未到达已落盘的中断点")
finally:
    if process.poll() is None:
        os.killpg(process.pid, signal.SIGKILL)
    process.wait()
PY
op="$(field "$root/.wg-operation.json" operation)"
[[ "$(field "$root/.wg-operation.json" oldCurrent)" == "datasets/$alias_id" ]]
# A third pointer spelling can resolve to the old bytes without belonging to this transaction.
ln -sfn "datasets/$old" "$root/current"
if ds recover-candidate --operation "$op" >"$work/alias-conflict.log" 2>&1; then
  echo "recovery accepted a different current link" >&2; exit 1
fi
grep -q 'rollback_conflict' "$work/alias-conflict.log"
[[ "$(readlink "$root/current")" == "datasets/$old" && -f "$root/.wg-operation.json" ]]
ln -sfn "datasets/$id" "$root/current"
ds recover-candidate --operation "$op"
[[ "$(readlink "$root/current")" == "datasets/$alias_id" && "$(field "$root/versions.json" default)" == "$old" ]]
cmp "$root/current/manifest.json" "$3/manifest.json"
ds "${promote[@]}"
# Simulate the precise state after the verified receipt fsync, before journal unlink.
committed="$(python3 - "$root" "$id" <<'PY'
import json, sys
from pathlib import Path
root = Path(sys.argv[1])
ops = [json.loads(p.read_bytes()) for p in (root / ".wg-receipts").glob("*.json")]
op, = [r for r in ops if r.get("status") == "verified" and r["command"] == "default" and r["name"] == sys.argv[2]]
op["status"] = "pending"
(root / ".wg-operation.json").write_text(json.dumps(op))
print(op["operation"])
PY
)"
ds recover-candidate --operation "$committed"
[[ "$(readlink "$root/current")" == "datasets/$id" && ! -f "$root/.wg-operation.json" ]]
[[ "$(field "$root/.wg-receipts/$committed.json" status)" == verified ]]
if ds "${promote[@]}"; then echo "stale old identity accepted" >&2; exit 1; fi
ds default --dataset "$old" --origin "$base" --expected-release "$old_release" --expected-manifest-sha256 "$old_sha" \
  --expected-old-dataset "$id" --expected-old-release "$release" --expected-old-manifest-sha256 "$sha"
ds verify --full
cmp "$root/current/manifest.json" "$3/manifest.json"
cmp "$root/datasets/$xi/manifest.json" "$4/manifest.json"
echo "PASS: $id; evidence=$work; previous=$old; protected=$xi"
