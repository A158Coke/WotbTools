"""Bounded, pinned OpenSSH transport for immutable Android staging artifacts."""
from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import os
from pathlib import Path
import re
import shlex
import signal
import subprocess
import tempfile
import time
from typing import NamedTuple

from delta_artifact import NAME, ReleaseIdentityError

REPLICAS = {
    "tx1": ("/opt/wotb-tx", "/opt/wotb-tx/android-release"),
    "tx2": ("/opt/wotb-tx2", "/opt/wotb-tx2/runtime-content/android-release"),
}
EVIDENCE_NAME = re.compile(r"wotbtools-android-v[0-9]+[.][0-9]+[.][0-9]+(?:[.]delta-[0-9]+)?[.]staging[.]json")
TSINGHUA_DOWNLOAD = "https://cloud.tsinghua.edu.cn/d/909496de42424204ae11/files/"
INSTALLER = Path("deploy/tx/install-staging-evidence.sh")
HOST_KEY = re.compile(r"ssh-ed25519 [A-Za-z0-9+/]+=*")


class CommandResult(NamedTuple):
    exit_code: int
    stdout: str
    stderr: str
    timed_out: bool
    started: str
    ended: str


def utc():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def run_bounded(arguments, deadline, *, stdin=None, env=None, redact=(), stdout_limit=4096):
    started = utc()
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        return CommandResult(124, "", "", True, started, utc())
    with tempfile.TemporaryFile() as err, tempfile.TemporaryFile() as out:
        with subprocess.Popen(arguments, stdin=stdin or subprocess.DEVNULL, stdout=out, stderr=err,
                              env=env, start_new_session=True) as child:
            timed_out = False
            try:
                rc = child.wait(timeout=remaining)
            except BaseException as error:
                try:
                    os.killpg(child.pid, signal.SIGTERM)
                    child.wait(timeout=1)
                except (ProcessLookupError, subprocess.TimeoutExpired):
                    pass
                try:
                    os.killpg(child.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                child.wait()
                if not isinstance(error, subprocess.TimeoutExpired):
                    raise
                rc, timed_out = 124, True
        err.seek(0)
        stderr = err.read(4096).decode("utf-8", errors="replace")
        for value in redact:
            if value:
                stderr = stderr.replace(value, "[redacted]")
        stderr = re.sub(r"(?i)(?:https?://\S+|\b(?:token|authorization)[:= ]+\S+)", "[redacted]", stderr)
        stderr = "".join(c for c in stderr if c in "\n\t" or c.isprintable())[:1024]
        out.seek(0)
        return CommandResult(rc, out.read(stdout_limit).decode("utf-8", errors="replace"), stderr, timed_out,
                             started, utc())


@contextmanager
def pinned_ssh(replica):
    env = replica.upper() + "_SSH_"
    host, user, port, key, host_key = (os.getenv(env + name, "") for name in ("HOST", "USER", "PORT", "KEY", "HOST_KEY"))
    if (not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9.:-]*", host)
            or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_.-]*", user)
            or not re.fullmatch(r"[0-9]{1,5}", port) or not 1 <= int(port) <= 65535 or not key
            or not HOST_KEY.fullmatch(host_key)):
        raise ValueError(f"missing or invalid pinned SSH configuration for {replica}")
    with tempfile.TemporaryDirectory(prefix=f"{replica}-identity-", dir=os.environ["RUNNER_TEMP"]) as tmp:
        identity, known_hosts = Path(tmp, "key"), Path(tmp, "known_hosts")
        identity.touch(mode=0o600)
        identity.write_text(key.rstrip() + "\n", encoding="utf-8")
        known_hosts.write_text(f"{replica}-android-origin {host_key}\n", encoding="utf-8")
        options = ["ssh", "-F", "/dev/null", "-T", "-p", port, "-l", user, "-i", str(identity),
                   "-o", "IdentitiesOnly=yes", "-o", "BatchMode=yes", "-o", "ForwardAgent=no",
                   "-o", "StrictHostKeyChecking=yes", "-o", f"HostKeyAlias={replica}-android-origin",
                   "-o", f"UserKnownHostsFile={known_hosts}", "-o", "GlobalKnownHostsFile=/dev/null",
                   "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=5", "-o", "ServerAliveCountMax=2",
                   "--", host]
        yield options, (host, user, key, str(identity), str(known_hosts))


def transfer(replica, path, sha, size, deadline):
    name = path.name
    match = NAME.fullmatch(name)
    if not (EVIDENCE_NAME.fullmatch(name) or (match and match[3] == sha)):
        raise ValueError("invalid TX artifact name")
    if not re.fullmatch(r"[0-9a-f]{64}", sha) or size <= 0 or path.is_symlink() or path.stat().st_size != size:
        raise ValueError("invalid local TX artifact identity")
    transfer_phase = "download" if match else "upload"
    run, attempt = (os.environ.get(key, "") for key in ("GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT"))
    if not all(re.fullmatch(r"[0-9]{1,18}", value) for value in (run, attempt)):
        raise ValueError("invalid Actions attempt identity")
    root, served = REPLICAS[replica]
    incoming = root + "/android-evidence.incoming"
    identity = hashlib.sha256(name.encode()).hexdigest()[:20]
    prefix = f"{incoming}/{run}-{attempt}-{replica}-{identity}."
    outcomes = {}
    working = None
    # Reserve time to release only the scratch directory returned by mktemp.
    work_deadline = deadline - 8
    with pinned_ssh(replica) as (ssh, redact):
        def call(phase, command, *, stdin=None, retry=False, cutoff=work_deadline):
            attempts = []
            for _ in range(2 if retry else 1):
                left = max(1, int(cutoff - time.monotonic()) - 2)
                if stdin is not None:
                    stdin.seek(0)
                args = ["timeout", "-k", "1", str(left), *command(left)]
                result = run_bounded([*ssh, shlex.join(args)], cutoff, stdin=stdin, redact=redact)
                attempts.append({
                    "startedAt": result.started, "endedAt": result.ended, "exitCode": result.exit_code,
                    "timedOut": result.timed_out or result.exit_code in (124, 137), "stderr": result.stderr,
                })
                if result.exit_code != 255 or time.monotonic() + 5 >= cutoff:
                    break
            outcomes[phase] = {"outcome": "success" if result.exit_code == 0 else "failure", "attempts": attempts}
            if phase in ("capacity", "install") and result.exit_code == 65:
                raise ReleaseIdentityError(f"immutable {replica} artifact conflicts with {name}")
            return result

        try:
            prepare = call("prepare", lambda _: ["bash", "-c",
                           'umask 077; mkdir -p -- "$1" && mktemp -d -- "$2"',
                           "android-scratch", incoming, prefix + "XXXXXXXX"])
            working = prepare.stdout.strip()
            if prepare.exit_code or not re.fullmatch(re.escape(prefix) + r"[A-Za-z0-9]{8}", working):
                working = None
                outcomes["prepare"]["outcome"] = "failure"
                return outcomes
            remote = f"{working}/{name}"

            def installer(left):
                return ["env", f"EVIDENCE_LOCK_WAIT_SEC={max(1, left - 4)}", "bash", "-s", "--",
                        "--source", remote, "--dest-dir", served, "--lock", root + "/.deploy.lock",
                        "--expect-sha", sha, "--expect-size", str(size)]

            with INSTALLER.open("rb") as script:
                if call("capacity", lambda left: [*installer(left), "--preflight"], stdin=script).exit_code:
                    outcomes[transfer_phase] = {"outcome": "skipped", "reason": "blocked_by_preflight"}
                    outcomes["install"] = {"outcome": "skipped", "reason": f"blocked_by_{transfer_phase}"}
                    return outcomes
            if match:
                url = f"{TSINGHUA_DOWNLOAD}?p=/{name}&dl=1"
                # Fetch into private scratch and leave time for the locked install.
                moved = call(transfer_phase, lambda left: [
                    "curl", "--disable", "--globoff", "-fsSL", "--proto", "=https", "--proto-redir", "=https",
                    "--max-redirs", "1", "--retry", "1", "--connect-timeout", "10",
                    "--max-time", str(left), "--max-filesize", str(size), "-o", remote, "--", url,
                ], retry=True, cutoff=work_deadline - 5)
            else:
                with path.open("rb") as source:
                    moved = call(transfer_phase,
                                 lambda _: ["bash", "-c", 'umask 077; cat > "$1"', "android-upload", remote],
                                 stdin=source, retry=True)
            if moved.exit_code:
                outcomes["install"] = {"outcome": "skipped", "reason": f"blocked_by_{transfer_phase}"}
                return outcomes
            with INSTALLER.open("rb") as script:
                call("install", installer, stdin=script)
            return outcomes
        finally:
            if working:
                call("cleanup", lambda _: ["rm", "-rf", "--", working], cutoff=deadline)
