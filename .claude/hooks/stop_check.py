"""Stop 훅: 프로젝트의 check.sh가 실패하면 응답 종료를 막고 이유를 돌려준다. 같은 응답에서 3번 막은 뒤에는 그냥 끝낸다.
check.sh가 없는 프로젝트에서는 아무것도 하지 않는다.
git 레포에서는 마지막 통과 때와 작업 폴더 내용이 같으면 check.sh를 돌리지 않고 끝낸다."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

MAX_RETRIES = 3

# 플러그인으로 설치되면 스크립트 위치가 프로젝트 밖이라, 프로젝트는 CLAUDE_PROJECT_DIR(없으면 현재 폴더)로 찾는다
root = Path(os.environ.get("CLAUDE_PROJECT_DIR") or os.getcwd())
if not (root / "check.sh").is_file():
    sys.exit(0)
(root / ".claude").mkdir(exist_ok=True)
state = root / ".claude" / "stop-retry.json"
passed = root / ".claude" / "stop-pass.txt"
OWN_FILES = ["stop-retry.json", "stop-pass.txt"]  # 훅이 스스로 쓰는 파일은 지문에서 뺀다


def fingerprint():
    """작업 폴더 내용(무시 파일 제외)의 git tree 해시. git 레포가 아니거나 실패하면 None."""
    def git(*args, env=None):
        r = subprocess.run(["git", *args], cwd=root, capture_output=True, text=True, env=env)
        return r.stdout.strip() if r.returncode == 0 else None

    index = git("rev-parse", "--git-path", "index")
    if index is None:
        return None
    with tempfile.TemporaryDirectory() as d:
        tmp_index = Path(d) / "index"
        # 진짜 index는 건드리지 않고, 복사본으로 stat 캐시만 빌려 써서 큰 레포에서도 빠르게
        if (root / index).is_file():
            shutil.copy(root / index, tmp_index)
        env = {**os.environ, "GIT_INDEX_FILE": str(tmp_index)}
        # 제외 패턴(:(exclude))은 그 파일이 .gitignore에 있으면 add가 오류로 끝나서, 담은 뒤 임시 index에서만 뺀다
        own = [f".claude/{n}" for n in OWN_FILES]
        if git("add", "-A", "--", ".", env=env) is None or git("rm", "-q", "--cached", "--ignore-unmatch", "--", *own, env=env) is None:
            return None
        return git("write-tree", env=env)


event = json.load(sys.stdin)
session = event.get("session_id", "")

# stop_hook_active가 false면 새 응답이므로 횟수를 0부터 센다
count = 0
if event.get("stop_hook_active"):
    try:
        saved = json.loads(state.read_text(encoding="utf-8"))
        if saved.get("session") == session:
            count = saved.get("count", 0)
    except (OSError, ValueError):
        pass

# check.sh를 돌리기 전 내용으로 지문을 잡는다. check.sh가 파일을 고치면(포매터 등) 다음 Stop에서 한 번 더 돈다
current = fingerprint()
if current and passed.is_file() and passed.read_text(encoding="utf-8").strip() == current:
    sys.exit(0)

run = subprocess.run(["./check.sh"], cwd=root, capture_output=True, text=True)
output = " ".join((run.stdout + run.stderr).split())
if run.returncode != 0:
    passed.unlink(missing_ok=True)  # 실패하면 지난 통과 기록을 지워 다음 Stop에서 꼭 다시 돌게 한다

if run.returncode == 0:
    state.unlink(missing_ok=True)
    if current:
        passed.write_text(current, encoding="utf-8")
elif count < MAX_RETRIES:
    count += 1
    state.write_text(json.dumps({"session": session, "count": count}), encoding="utf-8")
    print(json.dumps({
        "decision": "block",
        "reason": f"검사 명령(./check.sh)이 실패했습니다 (재시도 {count}/{MAX_RETRIES}). 원인을 고친 뒤 다시 끝내세요. 검사 출력: {output}",
    }, ensure_ascii=False))
else:
    # 막지는 않지만 실패한 채 끝난다는 사실은 사용자 화면에 남긴다
    print(json.dumps({"systemMessage": f"check.sh가 {MAX_RETRIES}번 고쳐도 실패해 그대로 끝냅니다: {output[:300]}"}, ensure_ascii=False))
    # 횟수를 남겨 둬서 같은 응답에서 다시 불려도 계속 종료를 허용한다
    state.write_text(json.dumps({"session": session, "count": count}), encoding="utf-8")
