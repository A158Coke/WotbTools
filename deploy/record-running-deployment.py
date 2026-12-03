"""Record the serving container after the deployment owner's readiness checks and under its lock."""

import argparse
from datetime import datetime, timezone
import os
from pathlib import Path
import re
import subprocess
import tempfile


def inspect(kind, identity, template):
    # Docker formats the allowlist in the daemon. Never return the full environment or metadata.
    return subprocess.check_output(
        ["docker", kind, "inspect", "--format", template, identity],
        text=True, timeout=10,
    ).strip()


def record(directory, service, container, revision, image_ref):
    if not re.fullmatch(r"[0-9a-f]{12,64}", container) or not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise ValueError("invalid deployment or container identity")
    repository, _, digest = image_ref.partition("@")
    if not repository or not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
        raise ValueError("expected an immutable repository digest")
    owner = '{{index .Config.Labels "com.docker.compose.service"}}'
    running, full_id, hostname, image, actual_service = inspect(
        "container", container, "{{.State.Running}} {{.Id}} {{.Config.Hostname}} {{.Image}} " + owner
    ).split()
    if (running != "true" or actual_service != service or not re.fullmatch(r"[0-9a-f]{64}", full_id)
            or not full_id.startswith(container) or hostname != full_id[:12]
            or not re.fullmatch(r"sha256:[0-9a-f]{64}", image)):
        raise ValueError("running instance identity differs from the deployment target")
    references = inspect("image", image, "{{range .RepoDigests}}{{println .}}{{end}}").splitlines()
    built = inspect("image", image,
                    '{{range .Config.Env}}{{if eq (index (split . "=") 0) "BUILD_COMMIT"}}{{println .}}{{end}}{{end}}')
    repository_refs = {ref for ref in references if ref.startswith(repository + "@")}
    if repository_refs != {image_ref} or built != "BUILD_COMMIT=" + revision:
        raise ValueError("running image differs from the frozen deployment identity")

    destination = directory / (hostname + ".properties")
    identity = (f"service={service}\ninstance={hostname}\nrevision={revision}\n"
                f"digest={digest}\nsource=running_container\n")
    if destination.exists():
        previous = destination.read_text(encoding="ascii")
        if previous.startswith(identity + "deployed_at="):
            # A container generation cannot acquire a different immutable image on restart.
            datetime.strptime(previous[len(identity + "deployed_at="):].strip(), "%Y-%m-%dT%H:%M:%S.%fZ")
            return
        raise ValueError("deployment record conflicts with this container generation")
    observed = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
    with tempfile.NamedTemporaryFile(dir=directory, mode="w", encoding="ascii", delete=False) as temporary:
        try:
            temporary.write(identity + f"deployed_at={observed}\n")
            temporary.flush()
            os.fsync(temporary.fileno())
            os.chmod(temporary.name, 0o444)
            temporary.close()
            os.replace(temporary.name, destination)
        finally:
            Path(temporary.name).unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("service", choices=["ai-service", "business-api"])
    parser.add_argument("container")
    parser.add_argument("revision")
    parser.add_argument("image_ref")
    args = parser.parse_args()
    record(**vars(args))
