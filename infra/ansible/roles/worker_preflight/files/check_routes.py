"""Check kernel route data without requiring Python on the target."""

import ipaddress
import json
import sys


def check_routes(routes, management, source, address, peer, endpoint):
    management = ipaddress.IPv4Network(management)
    source = ipaddress.IPv4Address(source)
    if source not in management:
        raise ValueError(f"SSH source {source} is outside {management}")
    overlays = [ipaddress.IPv4Network(address), ipaddress.IPv4Network(peer)]
    if any(net.overlaps(management) or ipaddress.IPv4Address(endpoint) in net for net in overlays):
        raise ValueError("overlay conflicts with SSH management or UDP endpoint")
    # Docker's default bridge will be created after preflight on a fresh worker.
    occupied = [("default Docker bridge", ipaddress.IPv4Network("172.17.0.0/16"))]
    for route in routes:
        dst = route.get("dst", "default")
        if dst == "default" or route.get("dev") == "wg-worker":
            continue
        occupied.append((route.get("dev", "kernel route"), ipaddress.IPv4Network(dst, strict=False)))
    for interface, subnet in occupied:
        if any(net.overlaps(subnet) for net in overlays):
            raise ValueError(f"overlay conflicts with {interface} route {subnet}")


if __name__ == "__main__":
    try:
        check_routes(json.load(sys.stdin), *sys.argv[1:])
    except ValueError as error:
        sys.exit(str(error))
