"""Extract the single verified APK signer from supported Android build-tools output."""
import re
import subprocess
import sys

# Older build-tools group certificates by signer number. Newer versions label
# the signing scheme (for example "V2 Signer:"). Ignore public-key/MD5/SHA-1
# digests and require every reported package signing scheme to agree.
SIGNER = re.compile(r"(?:Signer #([0-9]+)|V[1-4](?:\.1)? Signer:) certificate SHA-256 digest: ([0-9A-Fa-f]{64})")


def signer_fingerprint(output):
    digests = set()
    for line in output.splitlines():
        if " certificate SHA-256 digest:" not in line:
            continue
        match = SIGNER.fullmatch(line.strip())
        if not match or match[1] not in (None, "1"):
            raise ValueError("ambiguous or unsupported APK signer")
        digests.add(match[2].lower())
    if len(digests) != 1:
        raise ValueError("missing or inconsistent APK signer")
    return digests.pop()


def check_signature(tool, apk):
    result = subprocess.run([tool, "verify", "--print-certs", apk], capture_output=True,
                            text=True, errors="replace", check=True)
    return signer_fingerprint(result.stdout)


if __name__ == "__main__":
    try:
        print(check_signature(sys.argv[1], sys.argv[2]))
    except (OSError, subprocess.CalledProcessError, ValueError):
        sys.exit("Could not verify an unambiguous APK signing certificate")
