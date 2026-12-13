"""CI dispatch before and after pnpm setup. The local planner reads the same argv."""
import json
import os
from pathlib import Path
import sys

here = Path(__file__).resolve().parent
check = sys.argv[1]
catalog = here.parent / "business-api.json" if check in ("maven-verify", "api-runtime") else here / "frontend.json"
cwd, *args = json.loads(catalog.read_text())[check]
if Path.cwd() != (here.parents[2] / cwd).resolve():
    raise SystemExit(f"Expected working-directory {cwd}")
args = [os.environ["BASE_SHA"] if arg == "@base" else arg for arg in args]
os.execvp(args[0], args)
