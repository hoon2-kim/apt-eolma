"""PostToolUse(Edit|Write|MultiEdit) 훅: 안쪽 루프. 고친 파일 하나를 프로젝트의 check-file.sh로 바로 검사한다.
실패하면 출력을 stderr로 내고 exit 2 → Claude가 보고 고친다. check-file.sh가 없는 프로젝트에서는 아무것도 하지 않는다.
어떤 파일을 어떻게 검사할지(확장자, eslint·ruff 등)는 check-file.sh가 정한다."""
import json
import os
import subprocess
import sys
from pathlib import Path

root = Path(os.environ.get("CLAUDE_PROJECT_DIR") or os.getcwd()).resolve()
script = root / "check-file.sh"
if not script.is_file():
    sys.exit(0)

event = json.load(sys.stdin)
path = event.get("tool_input", {}).get("file_path")
if not path:
    sys.exit(0)
target = Path(path).resolve()
# 프로젝트 밖 파일(메모, 다른 레포)은 이 프로젝트의 규칙으로 검사하지 않는다
if root not in target.parents or not target.is_file():
    sys.exit(0)

run = subprocess.run(["./check-file.sh", str(target)], cwd=root, capture_output=True, text=True)
output = (run.stdout + run.stderr).strip()

if run.returncode != 0:
    print(f"check-file.sh가 {target.relative_to(root)}에서 실패했습니다. 고친 뒤 계속하세요.\n{output}", file=sys.stderr)
    sys.exit(2)
