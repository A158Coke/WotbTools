"""Synthetic scrape target used only by the isolated production health CI drill."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import time


class Fixture(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        if self.path not in ("/busy", "/idle"):
            self.send_error(404)
            return
        self.server.busy = self.path == "/busy"
        self.send_response(204)
        self.end_headers()

    def do_GET(self):
        identity = self.server.identity
        if self.path == "/identity":
            payload = json.dumps(identity)
        elif self.path == "/metrics":
            labels = ",".join(f'{k}="{v}"' for k, v in identity.items() if k != "deployed_at")
            payload = (f"wotb_deployment_timestamp_seconds{{{labels}}} {identity['deployed_at']}\n"
                       f"wotb_ai_review_queue_depth {2 if self.server.busy else 0}\n"
                       f"wotb_ai_review_in_flight {int(self.server.busy)}\n")
        else:
            self.send_error(404)
            return
        body = payload.encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json" if self.path == "/identity"
                         else "text/plain; version=0.0.4")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    with HTTPServer(("", 9180), Fixture) as server:
        server.busy = False
        server.identity = dict(runtime_instance="123456789abc", revision="a" * 40,
                               digest="sha256:" + "b" * 64, source="running_container",
                               deployed_at=int(time.time()))
        server.serve_forever()
