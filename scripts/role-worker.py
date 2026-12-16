#!/usr/bin/env python3
"""执梦园角色 worker：由 garden-roles.socket（Accept=yes）按连接启动，一连接一进程。

协议：stdin 一行 JSON（<=1024 字节，必须以换行结束）→ stdout 一行 JSON。
只接受白名单字段：v=1、topic 枚举、其余为 0-999 整数；多余/缺失字段直接拒绝，错误不回显输入。
- office：把计数合成为匿名事项，经固定命令交给本地子进程内 office.py 规则引擎估算容量。
- review：用预定义类型 + 计数拼出脱敏验收/反方问题，经固定 SSH 命令交给远端 Claude（工具全关）。
每端只调用一次，不重试；模型输出仅作为不受信文本返回。仅标准库。
"""
import concurrent.futures
import datetime as dt
import json
import os
import pwd
import re
import signal
import subprocess
import sys

MAX_REQ = 1024
READ_TIMEOUT = 5
TOTAL_TIMEOUT = 150
OFFICE_TIMEOUT = 20
REVIEW_TIMEOUT = 120
MAX_TEXT = 1500
MAX_CHILD_OUT = 262144

TOPICS = {
    "dev": ("开发交付", "代码改动上线：关注测试覆盖、线上版本核对、回滚路径"),
    "drive_delivery": ("网盘交付", "网盘文件交付：关注文件完整性、链接权限与有效期、接收方能否打开"),
    "business_payment": ("业务回款", "回款核对：关注银行流水号、发票与到账的区分、重复入账"),
    "design_demo": ("设计演示", "设计演示：关注受众目标、关键画面、演示设备与离线备份"),
    "mobile_assistant": ("手机助手", "手机助手功能：关注系统权限、通知打扰、离线与隐私"),
    "research": ("研究", "研究调研：关注来源可靠性、样本与统计口径、反例"),
    "creative": ("创作", "创作稿件：关注目标读者、风格一致性、素材版权"),
    "general": ("通用事务", "一般事务交付：关注完成标准是否可检查"),
}
INT_KEYS = ("protected", "open", "urgent", "pending", "active", "stale", "evidence", "missing",
            "repeats", "crossRepeats", "corrections", "handoffs")
KEYS = {"v", "topic", *INT_KEYS}
EST = {"紧急": 45, "待验收": 20, "其他": 30}  # 固定估算口径（分钟），非实测

OFFICE_ARGV = [sys.executable, "-I", "-B", "-c"]
SSH_ARGV = ["ssh", "-o", "BatchMode=yes", "-o", "UpdateHostKeys=no", "-o", "ConnectTimeout=10", "review-host",
            'mkdir -p -m 700 "$HOME/.garden-review" && cd "$HOME/.garden-review" && export PATH="$HOME/.local/bin:$PATH" && '
            'exec claude -p --no-session-persistence --strict-mcp-config --tools "" --output-format json']
CTRL_RE = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")


class RequestError(ValueError):
    pass


class Timeout(Exception):
    pass


def _run(argv, data, timeout, env):
    try:
        p = subprocess.run(argv, input=data, capture_output=True, timeout=timeout, env=env, check=False)
    except subprocess.TimeoutExpired:
        raise Timeout() from None
    except OSError:
        return 127, b"", b""
    return p.returncode, p.stdout[:MAX_CHILD_OUT], p.stderr[:4096]


RUNNER = _run  # 测试替换为假实现；生产不可配置


def _home():
    return pwd.getpwuid(os.getuid()).pw_dir


def _base_env():
    return {"PATH": "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", "HOME": _home(), "LANG": "C.UTF-8"}


def validate(line):
    try:
        req = json.loads(line)
    except (ValueError, UnicodeDecodeError):
        raise RequestError("请求不是合法 JSON") from None
    if not isinstance(req, dict) or set(req) != KEYS:
        raise RequestError("字段集合不符合白名单")
    if type(req["v"]) is not int or req["v"] != 1:
        raise RequestError("v 须为 1")
    if not isinstance(req["topic"], str) or req["topic"] not in TOPICS:
        raise RequestError("topic 不在枚举内")
    for k in INT_KEYS:
        v = req[k]
        if isinstance(v, bool) or not isinstance(v, int) or not 0 <= v <= 999:
            raise RequestError(f"{k} 须为 0-999 整数")
    if req["protected"] not in (0, 1):
        raise RequestError("protected 须为 0 或 1")
    return req


def office_payload(req, today):
    total = min(req["open"], 200)
    u = min(req["urgent"], total)
    p = min(max(req["pending"] - u, 0), total - u)
    rest = max(total - u - p - req["active"], 0)
    stale = min(req["stale"], p)
    tasks = []
    for i in range(u):
        tasks.append({"id": f"u{i + 1}", "title": f"匿名事项-紧急-{i + 1}", "due": today.isoformat(),
                      "urgent": True, "minutes": EST["紧急"]})
    for i in range(p):
        due = today - dt.timedelta(days=1) if i < stale else today + dt.timedelta(days=3)
        tasks.append({"id": f"p{i + 1}", "title": f"匿名事项-待验收-{i + 1}", "due": due.isoformat(),
                      "minutes": EST["待验收"]})
    for i in range(rest):
        tasks.append({"id": f"o{i + 1}", "title": f"匿名事项-其他-{i + 1}", "minutes": EST["其他"]})
    return {"tasks": tasks, "date": today.isoformat(), "protected": bool(req["protected"])}


def consult_office(req):
    via = "本地子进程  · office.py 规则引擎"
    src_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "office.py")
    try:
        with open(src_path, encoding="utf-8") as f:
            src = f.read()
    except OSError:
        return {"ok": False, "text": "办事台规则引擎文件缺失，未调用本地子进程", "via": via}
    payload = office_payload(req, dt.date.today())
    data = json.dumps(payload, ensure_ascii=False).encode()
    try:
        code, out, _err = RUNNER(OFFICE_ARGV + [src], data, OFFICE_TIMEOUT, _base_env())
    except Timeout:
        return {"ok": False, "text": f"本地子进程超时（{OFFICE_TIMEOUT} 秒），未重发", "via": via}
    if code != 0:
        return {"ok": False, "text": f"本地子进程不可用或拒绝（退出码 {code}），未重发", "via": via}
    try:
        res = json.loads(out.decode("utf-8"))
        if res.get("ok") is not True:
            raise ValueError
        cap, used = int(res["capacity_minutes"]), int(res["planned_minutes"])
        n_today, n_over = len(res["today"]), len(res["overflow"])
        n_overdue, n_dec = len(res["overdue"]), len(res["decisions"]) + int(res.get("decisions_hidden", 0))
    except Exception:  # noqa: BLE001 - 任何解析失败都按不可用处理
        return {"ok": False, "text": "本地子进程返回格式无效", "via": via}
    text = (f"估算口径：紧急每项 {EST['紧急']} 分钟、待验收每项 {EST['待验收']} 分钟、其他每项 {EST['其他']} 分钟"
            f"（固定估算，非实测时长；运行中的 {req['active']} 项不计人工时间）。"
            f"今日可用 {cap} 分钟{'（已保留半天留白）' if req['protected'] else ''}；"
            f"共 {len(payload['tasks'])} 项匿名事项，可排 {n_today} 项共 {used} 分钟，溢出 {n_over} 项；"
            f"逾期 {n_overdue} 项；需你拍板 {n_dec} 件。")
    return {"ok": True, "text": text, "via": via}


def review_prompt(req):
    label, focus = TOPICS[req["topic"]]
    return (
        "你是独立验收员兼反方审查者。只根据以下脱敏信息回答，不要索要更多细节，不要使用任何工具。\n"
        f"类型：{label}（{focus}）\n"
        f"已附证据 {req['evidence']} 条，缺口 {req['missing']} 项；同一对话重复要求 {req['repeats']} 次，"
        f"跨对话相似请求 {req['crossRepeats']} 个；修正 {req['corrections']} 次，切换模型 {req['handoffs']} 次。\n"
        "请输出：A. 3 条针对该类型、10 分钟内可执行的验收检查（写明检查动作与通过标准）；"
        "B. 2 条反方质疑（最可能被忽略的失败方式）。中文，每条一行，总计不超过 400 字。\n"
    )


def _clean(text):
    t = CTRL_RE.sub("", str(text)).strip()
    return t[:MAX_TEXT] + ("…" if len(t) > MAX_TEXT else "")


def consult_review(req):
    via = "远端 Claude CLI（工具全关、无会话持久化）"
    env = dict(_base_env(), SHELL="/bin/bash")
    try:
        code, out, _err = RUNNER(list(SSH_ARGV), review_prompt(req).encode(), REVIEW_TIMEOUT, env)
    except Timeout:
        return {"ok": False, "text": f"远端 Claude 超时（{REVIEW_TIMEOUT} 秒），未重发", "via": via}
    if code != 0:
        return {"ok": False, "text": f"远端 SSH/Claude 不可用（退出码 {code}），未重发", "via": via}
    try:
        res = json.loads(out.decode("utf-8"))
        result = res.get("result")
        if res.get("is_error") is not False or not isinstance(result, str) or not result.strip():
            raise ValueError
    except Exception:  # noqa: BLE001
        return {"ok": False, "text": "远端 Claude 返回格式无效或报错", "via": via}
    return {"ok": True, "text": "（模型建议，未经验证，仅供参考）\n" + _clean(result), "via": via}


def _write(out, obj):
    out.write((json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n").encode())
    out.flush()


def serve(inp, out, after_read=None):
    line = inp.readline(MAX_REQ + 1)
    if after_read:
        after_read()
    try:
        if len(line) > MAX_REQ or not line.endswith(b"\n"):
            raise RequestError(f"请求须为单行且不超过 {MAX_REQ} 字节")
        req = validate(line.decode("utf-8"))
    except (RequestError, UnicodeDecodeError) as e:
        msg = str(e) if isinstance(e, RequestError) else "请求不是 UTF-8"
        _write(out, {"v": 1, "ok": False, "error": msg})
        return 2
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as ex:
        fo, fr = ex.submit(consult_office, req), ex.submit(consult_review, req)
        office, review = fo.result(), fr.result()
    _write(out, {"v": 1, "ok": True, "office": office, "review": review})
    return 0


def _on_alarm(_sig, _frm):
    try:
        _write(sys.stdout.buffer, {"v": 1, "ok": False, "error": "worker 超时退出"})
    finally:
        os._exit(3)


def main():
    signal.signal(signal.SIGALRM, _on_alarm)
    signal.alarm(READ_TIMEOUT)  # 读请求限时；读完后切换为总时限
    return serve(sys.stdin.buffer, sys.stdout.buffer, after_read=lambda: signal.alarm(TOTAL_TIMEOUT))


if __name__ == "__main__":
    sys.exit(main())
