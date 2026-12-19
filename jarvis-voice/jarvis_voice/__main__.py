"""CLI: `python -m jarvis_voice serve` / `python -m jarvis_voice call "..."`."""

from __future__ import annotations

import argparse
import logging
import os
import sys
from pathlib import Path

from . import phone
from .config import load_settings


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="jarvis_voice", description="Jarvis hands-free voice + phone calls")
    p.add_argument("--env-file", type=Path, default=None, help=".env path (default: ./.env)")
    sub = p.add_subparsers(dest="cmd", required=True)

    sv = sub.add_parser("serve", help="start the voice page and phone webhook")
    sv.add_argument("--phone-port", type=int, default=int(os.environ.get("TWILIO_WEBHOOK_PORT", 8766)))

    c = sub.add_parser("call", help="have Jarvis phone you")
    c.add_argument("reason", help="what Jarvis says first, e.g. '광고 집행 승인이 필요합니다.'")
    c.add_argument("--to", default=None, help="number to call (default: OWNER_PHONE_NUMBER)")
    c.add_argument("--force", action="store_true", help="ignore the daily/interval call limits")

    args = p.parse_args(argv)
    settings = load_settings(args.env_file)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    if args.cmd == "serve":
        from .server import serve

        serve(settings, args.phone_port)
        return 0
    try:
        result = phone.place_call(settings, args.reason, to=args.to, force=args.force)
    except phone.PhoneError as exc:
        print(f"전화 실패: {exc}", file=sys.stderr)
        return 1
    print(f"전화 거는 중... (call sid {result['sid']}, 상태 {result['status']})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
