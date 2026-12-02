# This read-only preflight also runs on fresh Ubuntu images without Python.
reject() { echo "$1" >&2; exit 1; }
check_path() {
    test ! -L "$1" || reject "Symlink at $1"
    if test -e "$1"; then
        test "$2" "$1" && test "$(stat -c %u "$1")" = 0 && test -z "$(find "$1" -maxdepth 0 -perm /022 -print)" ||
            reject "Unexpected type, owner or write permissions at $1"
    fi
}
keys=/etc/komodo/keys
root=/opt/wotb-worker
stage="$root/periphery/incoming/$revision"
for path in "$root" "$root/periphery" "$root/periphery/incoming" "$stage" "$stage/targets" "$stage/targets/$name" \
    "$root/alloy" "$root/alloy/data" /etc/komodo "$keys" /run/komodo /etc/systemd/system/periphery.service.d; do
    check_path "$path" -d
done
for path in "$root/.deploy.lock" /usr/local/bin/periphery /etc/komodo/periphery.config.toml \
    /etc/systemd/system/periphery.service /etc/systemd/system/periphery.service.d/worker-start.conf "$root/periphery/wait-enrolled.sh" \
    /etc/systemd/system/wotb-worker-alloy.service /etc/systemd/system/wotb-worker-canary.service \
    /etc/systemd/system/wotb-worker-canary.timer "$keys/periphery.key" "$keys/core.pub" "$keys/onboarding-complete"; do
    check_path "$path" -f
done
for file in lib.sh install.sh verify.sh periphery.release periphery.service periphery-x86_64; do
    check_path "$stage/$file" -f
done
for path in "$stage/targets/$name/target.env" "$stage/targets/$name/periphery.config.toml" "$root/alloy/config.alloy"; do
    check_path "$path" -f
done
public_key=
complete=false
if test -f "$keys/periphery.key"; then
    test "$(stat -c %a "$keys/periphery.key")" = 600 || reject 'Unsafe Periphery private key mode'
    # Only the DER public key travels to the controller.
    public_key=$(openssl pkey -in "$keys/periphery.key" -passin pass: -pubout -outform DER | base64 -w0)
    test -n "$public_key" || reject 'Invalid Periphery identity'
fi
if test -f "$keys/core.pub"; then
    actual=$(openssl pkey -pubin -in "$keys/core.pub" -pubout -outform DER | base64 -w0)
    expected=$(printf '%s\n' "$expected" | sed '/^-----/d' | tr -d '[:space:]')
    test -n "$actual" && test "$actual" = "$expected" || reject 'Core trust conflicts with the reviewed public key'
fi
if test -f "$keys/onboarding-complete"; then
    test "$(stat -c %a "$keys/onboarding-complete")" = 600 &&
        printf 'komodo-periphery-onboarding-v1\n' | cmp -s - "$keys/onboarding-complete" &&
        test -n "$public_key" && test -s "$keys/core.pub" || reject 'Corrupt Periphery marker or persistent identity'
    complete=true
fi
printf '{"public_key":"%s","complete":%s}\n' "$public_key" "$complete"
