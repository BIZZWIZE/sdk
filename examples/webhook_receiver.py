"""Minimal webhook receiver (standard library): verifies the signature and prints each new score.

Run:  BIZZWIZE_WEBHOOK_SECRET=... PYTHONPATH=python python3 examples/webhook_receiver.py
Put it behind HTTPS on port 443 and set its URL on the workspace page (Integration)."""
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer

from bizzwize import verify_webhook

SECRET = os.environ["BIZZWIZE_WEBHOOK_SECRET"]
SEEN = set()


class Hook(BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        if not verify_webhook(SECRET, self.headers.get("X-Bizzwize-Signature", ""), body):
            self.send_response(401)
            self.end_headers()
            return
        card = json.loads(body)["scorecard"]
        if card["id"] not in SEEN:  # deliveries can repeat: ignore duplicates by id
            SEEN.add(card["id"])
            print(card["domain"], card["score"], card["actions"][0]["title"] if card["actions"] else "")
        self.send_response(204)
        self.end_headers()


HTTPServer(("127.0.0.1", 8090), Hook).serve_forever()
