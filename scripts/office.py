#!/usr/bin/env python3
"""办事台：规则引擎（无模型调用）。可导入，也可 stdin JSON -> stdout JSON。
不依赖其他文件、不写文件、无网络、无推送、不写日历。私有信息只留本地。
错误信息只给字段位置，不回显输入内容。"""
import datetime as dt
import json
import re
import sys
from decimal import Decimal

ENGINE = "rules-v1（规则计算，无模型调用）"
WORKDAY_MIN, PROTECT_MIN, MAX_DECISIONS, MAX_TASKS, MAX_RECORDS = 480, 240, 3, 200, 1000
ID_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}")
MONEY_RE = re.compile(r"(0|[1-9]\d{0,11})(\.\d{1,2})?")
TASK_KEYS = {"id", "title", "due", "urgent", "minutes"}
ORDER_KEYS = {"id", "amount"}
RECORD_KEYS, RECORD_REQUIRED = {"order_id", "amount", "kind", "ref"}, {"order_id", "amount", "kind"}
PAY_KINDS = {"bank_credit": "银行到账", "invoice": "发票", "delivery_receipt": "送货回执"}


class InputError(ValueError):
    """输入错误或冲突：拒绝而不是猜。"""


def _date(v, field):
    if not isinstance(v, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", v):
        raise InputError(f"{field} 须为 YYYY-MM-DD")
    try:
        return dt.date.fromisoformat(v)
    except ValueError:
        raise InputError(f"{field} 不是有效日期") from None


def _id(v, field):
    if not isinstance(v, str) or not ID_RE.fullmatch(v):
        raise InputError(f"{field} 只能含字母数字_-，最长64")
    return v


def _task(raw, i):
    f = f"第{i}个任务"
    if not isinstance(raw, dict):
        raise InputError(f"{f} 须为对象")
    if set(raw) - TASK_KEYS or "id" not in raw or "minutes" not in raw or "title" not in raw:
        raise InputError(f"{f} 字段须为 id/title/minutes[/due/urgent]，不接受其他字段")
    tid = _id(raw["id"], f"{f} id")
    title = raw["title"]
    if not isinstance(title, str) or not title.strip() or len(title) > 200:
        raise InputError(f"{f} 标题须为1-200字")
    due = raw.get("due")
    if due is not None:
        _date(due, f"{f} due")
    urgent = raw.get("urgent", False)
    if not isinstance(urgent, bool):
        raise InputError(f"{f} urgent 须为 true/false")
    m = raw["minutes"]
    if isinstance(m, bool) or not isinstance(m, int) or not 1 <= m <= WORKDAY_MIN:
        raise InputError(f"{f} minutes 须为 1-{WORKDAY_MIN} 的整数")
    return {"id": tid, "title": title.strip(), "due": due, "urgent": urgent, "minutes": m}


def _bucket(t, today):
    if t["due"] is None:
        return (5 if not t["urgent"] else 2), None
    left = (dt.date.fromisoformat(t["due"]) - today).days
    if left < 0:
        return 0, left
    if left == 0:
        return 1, left
    if t["urgent"]:
        return 2, left
    return (3 if left <= 3 else 4), left


LABEL = {0: "已逾期", 1: "今日到期", 2: "紧急", 3: "3天内到期", 4: "较远", 5: "无期限"}


def _money(v, field):
    """正数、最多两位小数、不做任何舍入；类型不对直接拒绝。"""
    if isinstance(v, bool) or not isinstance(v, (str, int, float)):
        raise InputError(f"{field} 须为字符串或数字，如 \"100.50\"")
    s = v if isinstance(v, str) else repr(v)
    if not MONEY_RE.fullmatch(s):
        raise InputError(f"{field} 须为正数且最多两位小数（不舍入，不接受科学计数法）")
    d = Decimal(s)
    if d <= 0:
        raise InputError(f"{field} 须大于 0")
    return d


def _list(p, key, limit):
    v = p.get(key, [])
    if not isinstance(v, list) or len(v) > limit:
        raise InputError(f"payments.{key} 须为列表且不超过 {limit} 条")
    return v


def reconcile(p):
    """只按银行流水判断到账：bank_credit 须带流水号 ref，同一 ref 只计一次，同 ref 不同订单/金额拒绝；
    缺流水号不算已收；没有银行到账时一律「待核实」，发票/送货回执不能决定是否到账。不推算收入。"""
    if not isinstance(p, dict) or set(p) - {"orders", "records"}:
        raise InputError("payments 须为 {orders, records}")
    orders = {}
    for i, o in enumerate(_list(p, "orders", MAX_RECORDS), 1):
        if not isinstance(o, dict) or set(o) != ORDER_KEYS:
            raise InputError(f"第{i}个订单须为 {{id, amount}}")
        oid, amt = _id(o["id"], f"第{i}个订单 id"), _money(o["amount"], f"第{i}个订单金额")
        if oid in orders and orders[oid] != amt:
            raise InputError(f"第{i}个订单与前面同号订单金额冲突")
        orders[oid] = amt
    credit = {k: Decimal("0") for k in orders}
    refs = {k: [] for k in orders}
    papers = {k: [] for k in orders}
    no_ref = {k: 0 for k in orders}
    seen, unmatched, missing_ref, duplicates = {}, [], [], []
    for i, r in enumerate(_list(p, "records", MAX_RECORDS), 1):
        f = f"第{i}条记录"
        if not isinstance(r, dict) or set(r) - RECORD_KEYS or RECORD_REQUIRED - set(r):
            raise InputError(f"{f} 字段须为 order_id/amount/kind[/ref]")
        kind = r["kind"]
        if not isinstance(kind, str) or kind not in PAY_KINDS:
            raise InputError(f"{f} kind 须为 {sorted(PAY_KINDS)} 之一")
        oid, amt = _id(r["order_id"], f"{f} order_id"), _money(r["amount"], f"{f} 金额")
        ref = None if r.get("ref") is None else _id(r["ref"], f"{f} ref")
        if kind != "bank_credit":
            if oid not in orders:
                unmatched.append({"record": i, "order_id": oid, "kind": kind, "note": "未匹配订单"})
            elif PAY_KINDS[kind] not in papers[oid]:
                papers[oid].append(PAY_KINDS[kind])
            continue
        if ref is None:
            missing_ref.append({"record": i, "order_id": oid, "amount": str(amt), "note": "银行记录缺流水号，不算已收"})
            if oid in orders:
                no_ref[oid] += 1
            continue
        if ref in seen:
            first, (o0, a0) = seen[ref]
            if (o0, a0) != (oid, amt):
                raise InputError(f"{f} 与第{first}条记录流水号相同但订单或金额不同，拒绝")
            duplicates.append({"record": i, "same_as_record": first, "ref": ref, "note": "同一流水重复提交，只计一次"})
            continue
        seen[ref] = (i, (oid, amt))
        if oid not in orders:
            unmatched.append({"record": i, "order_id": oid, "amount": str(amt), "kind": kind, "ref": ref,
                              "note": "未匹配订单，不算已收"})
            continue
        credit[oid] += amt
        refs[oid].append(ref)
    out = []
    for oid, amt in orders.items():
        got = credit[oid]
        if got == amt:
            st = "已收"
        elif got == 0:
            why = ["无带流水号的银行到账，不能判断是否已收"]
            if papers[oid]:
                why.append("有" + "/".join(papers[oid]) + "，不能代替到账")
            if no_ref[oid]:
                why.append("有缺流水号的银行记录，不算已收")
            st = "待核实（" + "；".join(why) + "）"
        elif got < amt:
            st = "部分到账，未算已收"
        else:
            st = "超额到账，需人工核对"
        out.append({"order_id": oid, "amount": str(amt), "credited": str(got), "bank_refs": refs[oid], "status": st})
    return {"orders": out, "unmatched": unmatched, "missing_ref": missing_ref, "duplicates": duplicates,
            "note": "只按带流水号的银行到账判断；不推算真实收入"}


def plan(data):
    if not isinstance(data, dict):
        raise InputError("输入须为 JSON 对象")
    extra = set(data) - {"tasks", "date", "protected", "payments"}
    if extra:
        raise InputError(f"含 {len(extra)} 个未知字段（只接受 tasks/date/protected/payments）")
    today = _date(data.get("date"), "date")
    protected = data.get("protected", True)
    if not isinstance(protected, bool):
        raise InputError("protected 须为 true/false")
    raw = data.get("tasks", [])
    if not isinstance(raw, list) or len(raw) > MAX_TASKS:
        raise InputError(f"tasks 须为列表且不超过 {MAX_TASKS} 条")
    seen, keys, uniq, deduped, dup_conflicts = {}, {}, [], [], []
    for i, r in enumerate(raw, 1):
        t = _task(r, i)
        if t["id"] in seen:
            if seen[t["id"]] != t:
                raise InputError(f"第{i}个任务与前面同 id 任务内容不同，拒绝")
            deduped.append({"id": t["id"], "reason": "重复提交"})
            continue
        seen[t["id"]] = t
        k = (t["title"].casefold(), t["due"])
        first = keys.get(k)
        if first is not None:
            if (first["minutes"], first["urgent"]) == (t["minutes"], t["urgent"]):
                deduped.append({"id": t["id"], "same_as": first["id"], "reason": "同名同期限且工时、紧急标记相同"})
                continue
            dup_conflicts.append({"id": t["id"], "same_as": first["id"],
                                  "reason": "同名同期限但工时或紧急标记不同：两条都保留，需你确认"})
        else:
            keys[k] = t
        uniq.append(t)
    for t in uniq:
        t["bucket"], t["days_left"] = _bucket(t, today)
        t["priority"] = LABEL[t["bucket"]]
    uniq.sort(key=lambda t: (t["bucket"], 9999 if t["days_left"] is None else t["days_left"],
                             not t["urgent"], t["minutes"], t["id"]))
    cap = WORKDAY_MIN - (PROTECT_MIN if protected else 0)
    used, today_list, overflow = 0, [], []
    for t in uniq:
        if used + t["minutes"] <= cap:
            used += t["minutes"]
            today_list.append(t)
        else:
            overflow.append(dict(t, defer_to=(today + dt.timedelta(days=1)).isoformat(),
                                 reason=f"超出今日可用 {cap} 分钟，延期待你确认"))
    must = sum(t["minutes"] for t in uniq if t["bucket"] <= 1)
    conflicts = []
    if must > cap:
        conflicts.append(f"逾期+今日到期共 {must} 分钟，超过可用 {cap} 分钟"
                         + ("；不建议占用保护的半天，需你决定" if protected else ""))
    conflicts += [f"任务 {c['id']} 与 {c['same_as']} 同名同期限但工时或紧急标记不同，已都保留，需你确认是否重复"
                  for c in dup_conflicts]
    cands = [dict(id=t["id"], title=t["title"], question=f"{t['priority']}但放不下：延期、砍掉还是占用保护时间？")
             for t in overflow if t["bucket"] <= 2]
    cands += [dict(id=t["id"], title=t["title"], question="已逾期：是否仍要做？还是告知对方改期？")
              for t in today_list if t["bucket"] == 0]
    return {
        "ok": True, "engine": ENGINE, "date": today.isoformat(),
        "capacity_minutes": cap, "planned_minutes": used,
        "protected_block": {"minutes": PROTECT_MIN, "label": "保留半天空白，不排任务"} if protected else None,
        "today": today_list, "overflow": overflow,
        "overdue": [t["id"] for t in uniq if t["bucket"] == 0],
        "conflicts": conflicts, "deduped": deduped, "dedupe_conflicts": dup_conflicts,
        "decisions": cands[:MAX_DECISIONS], "decisions_hidden": max(0, len(cands) - MAX_DECISIONS),
        "payments": reconcile(data["payments"]) if "payments" in data else None,
        "side_effects": "无推送、不写日历、不写文件、无网络",
        "privacy": "仅本地，含私有标题，勿公开",
    }


def main():
    try:
        res = plan(json.loads(sys.stdin.read()))
        code = 0
    except (InputError, json.JSONDecodeError) as e:
        res, code = {"ok": False, "engine": ENGINE, "error": str(e)}, 2
    sys.stdout.write(json.dumps(res, ensure_ascii=False, indent=2) + "\n")
    return code


if __name__ == "__main__":
    sys.exit(main())
