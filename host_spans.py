"""The transcripts' calls as an agent host's OpenTelemetry spans, by the GenAI
conventions: one trace per turn of a session's main agent, and one per
subagent, each an `invoke_agent` span holding its `chat` (a model request)
and `execute_tool` (a call) spans. OTLP JSON, one request per trace and line,
as a host's own OpenTelemetry export would give them.

Each agent is a session of its own (`session.id`): a subagent's calls run
beside its parent's, and one sequence of both would mix them.
"""

import collections
import hashlib
import json
import os

SCOPE = "coding-agent-timeline"
FAIL_TYPES = {"input schema": "input_schema", "refused by the host": "refused_by_host", "exit code": "exit_code"}


def _id(*parts, n=32):
    return hashlib.md5("\0".join(map(str, parts)).encode()).hexdigest()[:n]


def _value(v):
    if isinstance(v, bool):
        return {"boolValue": v}
    if isinstance(v, int):
        return {"intValue": str(v)}
    return {"stringValue": str(v)}


def _attrs(d):
    return [{"key": k, "value": _value(v)} for k, v in d.items() if v is not None and v != ""]


def _ns(t):
    return str(int(round(t * 1e9)))


def tool_name(name):
    """A call's tool as its server names it: Claude Code calls an MCP tool
    mcp__<server>__<tool>."""
    if name.startswith("mcp__"):
        return name.split("__")[-1], "extension"
    return name, "function"


def write(path, sids, sessions, plist, prompt_at, calls, results, usage, usage_agent, fail_class):
    known = set(sids)
    traces = collections.defaultdict(list)   # (sid, agent, turn) -> [(start, end, kind, attrs, status)]
    for cid, c in calls.items():
        if c["sid"] not in known:
            continue
        agent = c.get("agent", "")
        turn = prompt_at(c["sid"], c["t"]) if not agent else -1
        res = results.get(cid)
        end = max(c["t"], res[0]) if res else c["t"]
        tool, kind = tool_name(c["name"])
        a = {"gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": tool, "gen_ai.tool.type": kind,
             "gen_ai.tool.call.id": cid}
        if c.get("inp") is not None:
            a["gen_ai.tool.call.arguments"] = json.dumps(c["inp"], ensure_ascii=False)
        status = {}
        if res and res[1]:
            cls = fail_class(res[2])
            a["error.type"] = FAIL_TYPES.get(cls, cls)
            status = {"code": 2, "message": res[2]}
        traces[(c["sid"], agent, turn)].append((c["t"], end, f"execute_tool {tool}", a, status))
    for mid, (sid, t, i_, o_, cr, cw, cw1h, web, model, fast) in usage.items():
        if sid not in known or not model or model.startswith("<"):
            continue
        agent = usage_agent.get(mid, "")
        turn = prompt_at(sid, t) if not agent else -1
        a = {"gen_ai.operation.name": "chat", "gen_ai.provider.name": "anthropic", "gen_ai.request.model": model,
             "gen_ai.response.id": mid, "gen_ai.usage.input_tokens": i_ + cr + cw, "gen_ai.usage.output_tokens": o_,
             "gen_ai.usage.cache_read.input_tokens": cr, "gen_ai.usage.cache_creation.input_tokens": cw}
        traces[(sid, agent, turn)].append((t, t, f"chat {model}", a, {}))

    os.makedirs(os.path.dirname(path), exist_ok=True)
    n = 0
    with open(path + ".tmp", "w", encoding="utf-8") as f:
        for (sid, agent, turn), spans in sorted(traces.items(), key=lambda kv: min(s[0] for s in kv[1])):
            session = sid if not agent else f"{sid}/{agent}"
            trace = _id(sid, agent, turn)
            root = _id(trace, "invoke_agent", n=16)
            start = plist[turn]["t"] if turn >= 0 else min(s[0] for s in spans)
            start = min(start, min(s[0] for s in spans))
            end = max(s[1] for s in spans)
            name = "subagent" if agent else "main"
            common = {"session.id": session, "gen_ai.conversation.id": sid}
            out = [{"traceId": trace, "spanId": root, "name": f"invoke_agent {name}", "kind": 1,
                    "startTimeUnixNano": _ns(start), "endTimeUnixNano": _ns(end),
                    "attributes": _attrs({"gen_ai.operation.name": "invoke_agent", "gen_ai.agent.name": name, **common})}]
            for i, (s, e, title, a, status) in enumerate(sorted(spans, key=lambda x: x[0])):
                out.append({"traceId": trace, "spanId": _id(trace, i, n=16), "parentSpanId": root, "name": title,
                            "kind": 3 if title.startswith("chat") else 1,
                            "startTimeUnixNano": _ns(s), "endTimeUnixNano": _ns(e),
                            "attributes": _attrs({**a, **common}), "status": status})
            resource = {"service.name": "claude-code", "service.version": sessions[sid].get("version")}
            f.write(json.dumps({"resourceSpans": [{"resource": {"attributes": _attrs(resource)},
                                                   "scopeSpans": [{"scope": {"name": SCOPE}, "spans": out}]}]},
                               ensure_ascii=False) + "\n")
            n += len(out)
    os.replace(path + ".tmp", path)
    return n
