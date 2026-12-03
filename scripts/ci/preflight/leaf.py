"""CI dispatch before and after pnpm setup. The local planner reads the same argv."""
import json
import os
from pathlib import Path
import sys

here = Path(__file__).resolve().parent
cwd, *args = json.loads((here / "frontend.json").read_text())[sys.argv[1]]
if Path.cwd() != (here.parents[2] / cwd).resolve():
    raise SystemExit(f"Expected working-directory {cwd}")
args = [os.environ["BASE_SHA"] if arg == "@base" else arg for arg in args]
os.execvp(args[0], args)

