#!/usr/bin/env python3
"""Builds timeline.html beside this script: every Claude Code session on
this machine (prompts, tool calls, tokens), the git commits, pull requests and
releases of the repositories they worked in, and what the plugins named in
config.json add, on one timeline.

Reads ~/.claude/projects, the git repositories under the sessions' folders,
GitHub through gh and GitLab through glab. Writes timeline.html and
.data.json, which hold the prompts: keep them on this machine.

    python3 build.py [--since 2026-10-01] [--no-github]
    python3 build.py --reuse      # the page again, from the last run's data
"""
import argparse
import base64
import bisect
import collections
import datetime as dt
import glob
import gzip
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.parse

HOME = os.path.expanduser("~")
PROJECTS = os.path.join(os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(HOME, ".claude"), "projects")
HERE = os.path.dirname(os.path.abspath(__file__))


def load_config():
    """config.json beside this script (config.example.json shows one): whose
    commits, which forges, which plugins."""
    path = os.path.join(HERE, "config.json")
    cfg = json.load(open(path, encoding="utf-8")) if os.path.exists(path) else {}
    shapes = dict(author=str, since=str, github=dict, gitlab=dict, plugins=list)
    for key, shape in shapes.items():
        if key in cfg and not isinstance(cfg[key], shape):
            sys.exit(f"config.json: `{key}` is to be a{'' if shape is str else 'n'} "
                     f"{dict(str='string', dict='object', list='array')[shape.__name__]}")
    for key, sub in (("github", "user"), ("gitlab", "host")):
        if not isinstance(cfg.get(key, {}).get(sub, ""), str):
            sys.exit(f"config.json: `{key}.{sub}` is to be a string")
    for name, v in (("author", cfg.get("author")), ("github.user", cfg.get("github", {}).get("user")),
                    ("gitlab.host", cfg.get("gitlab", {}).get("host"))):
        if isinstance(v, str) and v.startswith("<"):
            sys.exit(f"config.json: `{name}` still holds the example's {v}: put yours, or remove it")
    if "since" in cfg:
        try:
            dt.date.fromisoformat(cfg["since"])
        except ValueError:
            sys.exit(f"config.json: `since` is to be a day such as 2026-10-01, not {cfg['since']!r}")
    return cfg


def load_plugins(names):
    plugins = []
    for name in names:
        if not isinstance(name, str) or not re.fullmatch(r"[a-z][a-z0-9_]*", name):
            sys.exit(f"config.json: the plugin {name!r} is to be a plugin's file name in plugins/, such as \"pharo\"")
        path = os.path.join(HERE, "plugins", name + ".py")
        if not os.path.exists(path):
            sys.exit(f"config.json names the plugin {name!r}, and plugins/{name}.py does not exist")
        spec = importlib.util.spec_from_file_location("plugins." + name, path)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        if getattr(mod, "NAME", None) != name or not getattr(mod, "LABEL", None):
            sys.exit(f"plugins/{name}.py is to set NAME = {name!r} and a LABEL")
        if name in (p.NAME for p in plugins):
            sys.exit(f"config.json names the plugin {name!r} twice")
        plugins.append(mod)
    return plugins


CONFIG = load_config()
GH_USER = (CONFIG.get("github") or {}).get("user")
GITLAB_HOST = (CONFIG.get("gitlab") or {}).get("host")
PLUGINS = load_plugins(CONFIG.get("plugins", []))

# The base's kinds; the plugins' come before them in the page.
KINDS = [dict(n="Shell", c="k1"), dict(n="Files", c="k2"), dict(n="Agents", c="k3"),
         dict(n="Web", c="k4"), dict(n="Other", c="k5")]
SHELL = {"Bash", "BashOutput", "KillShell", "KillBash", "Monitor"}
FILES = {"Read", "Edit", "Write", "MultiEdit", "Grep", "Glob", "NotebookEdit", "NotebookRead", "LS"}
AGENTS = {"Agent", "Task", "Workflow", "SendMessage", "TaskStop", "TaskOutput", "ListAgents"}
WEB = {"WebFetch", "WebSearch"}

# git, with options such as -C <dir> or -c <key=value> before its command.
GIT_OPTS = r"\bgit(?:\s+(?:-[Cc]\s+\S+|--?[\w-]+(?:=\S+)?))*\s+"
GIT_COMMIT = re.compile(GIT_OPTS + r"commit\b")
COMMIT_OUT = re.compile(r"^\[([^\]\n]+?) ([0-9a-f]{7,40})\] ", re.M)
PR_URL = re.compile(r"https://github\.com/([\w.-]+/[\w.-]+)/pull/(\d+)")
# API list prices, $ per million tokens: input, output, cache read. Cache
# writes cost 1.25x input for five minutes, 2x for an hour; fast mode doubles
# everything. The first prefix that matches the model wins.
PRICES = [("claude-fable-5-2", 8, 40, .20), ("claude-mythos-5-2", 8, 40, .20),
          ("claude-fable-5-1", 10, 50, .25), ("claude-mythos-5-1", 10, 50, .25),
          ("claude-fable-5", 10, 50, 1), ("claude-mythos-5", 10, 50, 1),
          ("claude-opus-5-5", 4, 20, .20), ("claude-opus-5", 5, 25, .50), ("claude-opus-4-1", 15, 75, 1.5), ("claude-opus-4-2025", 15, 75, 1.5), ("claude-opus-4", 5, 25, .50),
          ("claude-sonnet-5-5", 2, 10, .10), ("claude-sonnet-5", 2, 10, .20), ("claude-sonnet-4", 3, 15, .30),
          ("claude-haiku-5-5", .10, .50, .01), ("claude-haiku-4-5", 1, 5, .10)]


def cost_of(model, i_, o_, cr, cw, cw1h, web, fast):
    p = next((x[1:] for x in PRICES if model.startswith(x[0])), None)
    if not p:
        return 0.0
    pin, pout, pread = p
    if model.startswith("claude-haiku-5-5") and i_ + cr + cw > 100_000:
        pin, pout, pread = pin * 5, pout * 5, pread * 5   # its long-prompt rate
    c = (i_ * pin + o_ * pout + cr * pread + max(0, cw - cw1h) * 1.25 * pin + cw1h * 2 * pin) / 1e6
    return c * (2 if fast else 1) + web * 0.01


MR_URL = re.compile(r"https://[\w.-]+/([\w./-]+?)/-/merge_requests/(\d+)")
UUIDISH = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-")


def when(s):
    return dt.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()


def kind_of(name):
    """The base's kind of a call; a plugin's kind, given in the page, wins."""
    n = name.lower()
    if name in SHELL or n.startswith("mcp__terminal__"):
        return 0
    if name in FILES:
        return 1
    if name in AGENTS or n.startswith("mcp__ccd_session"):
        return 2
    if name in WEB or "browser" in n or "chrome" in n:
        return 3
    return 4


def tool_label(name):
    if not name.startswith("mcp__"):
        return name
    parts = name.split("__")
    server, tool = parts[1], parts[-1]
    for p in PLUGINS:
        label = p.server_label(server) if hasattr(p, "server_label") else None
        if label:
            server = label
            break
    else:
        if UUIDISH.match(server):
            server = "connector"
        elif server.startswith("plugin_"):
            server = server.split("_")[-1]
    return f"{server} · {tool}"


def first_line(s, n=90):
    s = (s or "").strip().splitlines()[0] if (s or "").strip() else ""
    return s[:n]


def detail_of(name, inp):
    if not isinstance(inp, dict):
        return ""
    for p in PLUGINS:
        d = p.call_detail(name, inp) if hasattr(p, "call_detail") else None
        if d is not None:
            return d
    if name == "Bash":
        return first_line(inp.get("command"))
    if name in FILES:
        p = inp.get("file_path") or inp.get("path") or inp.get("pattern") or ""
        return os.path.basename(p) if "/" in p else p[:60]
    if name in ("Agent", "Task"):
        return first_line(inp.get("description"), 60)
    if name == "Skill":
        return inp.get("skill", "")
    if name == "WebFetch":
        return first_line(inp.get("url"), 70)
    if name == "WebSearch":
        return first_line(inp.get("query"), 70)
    # Any other tool, an MCP server's among them: the first of the arguments
    # that commonly say what a call acts on.
    for key in DETAIL_KEYS:
        v = inp.get(key)
        if isinstance(v, str) and v:
            return first_line(v, 60)
    return ""


DETAIL_KEYS = ("name", "className", "class", "classes", "path", "url", "query", "code", "source", "expression")


def plugin_fields(name, inp):
    """What each plugin keeps of a call, by plugin, or None."""
    got = {}
    for p in PLUGINS:
        f = p.call_fields(name, inp) if hasattr(p, "call_fields") else None
        if f is not None:
            got[p.NAME] = f
    return got or None


def text_of(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(x.get("text", "") for x in content if isinstance(x, dict) and x.get("type") == "text")
    return ""


# Why a call failed. The first five follow pharo-agent-analytics's error kinds
# where a call's text says which; the rest are what only the host sees.
FAIL_CLASSES = ["exception", "compilation", "input schema", "domain", "timeout", "unreachable",
                "refused by the host", "declined", "exit code", "other"]
FAIL_BASE = [
    ("declined", r"user doesn't want to proceed|user (?:rejected|declined|denied)|denied by the user|"
                 r"request interrupted by user|tool use was rejected|tool call interrupted", re.I),
    ("exit code", r"^Exit code \d+", 0),
    ("input schema", r"InputValidationError|invalid (?:method )?param|invalid arguments?\b|input schema|"
                     r"required (?:property|parameter|argument)|unexpected (?:property|argument)|"
                     r"must be (?:a|an|one of|of type)|MCPInvalidToolInput|is not of type|"
                     r"\b(?:is|are) required\b|also needs\b", re.I),
    ("refused by the host", r"^<tool_use_error>|hook error|denied by (?:a |the )?(?:built-in )?Claude Code|"
                            r"auto mode classifier|^Blocked:|has not been read yet|has been modified since|"
                            r"not approved for tool access", re.I),
    ("compilation", r"during compilation|unable to compile|compiled 0 of|syntax error|parse error|could not parse", re.I),
    ("timeout", r"timed? ?out|timeout|deadline exceeded|its time limit", re.I),
    ("unreachable", r"ECONNREFUSED|connection refused|fetch failed|not connected|socket hang up|"
                    r"could not connect|is not running|server .{0,40}(?:closed|crashed)|"
                    r"ConnectionClosed|ECONNRESET|stopped before answering", re.I),
    ("exception", r"during execution|failed \([A-Z]\w+\)|Internal JSON-RPC error|"
                  r"Traceback \(most recent|Exception:|\bError: ", re.I),
    ("domain", r"^No |\bno (?:such|registered|MCP tool|matching|method|class|repository|package)\b|"
               r"not found|does not exist|doesn't exist|already exists|unknown|cannot|can't|"
               r"did not|nothing to|no changes|refus|not (?:a|an) |is not|matches no|"
               r"verification failed|not installed|^Failed |^Unable to |requires at least|already registered|"
               r"^There is no |^Got \d+ of \d+", re.I),
]


def fail_rules():
    """The base's rules, each class's with what the plugins add to it."""
    extra = collections.defaultdict(list)
    for p in PLUGINS:
        for cls, pat in getattr(p, "FAIL_PATTERNS", {}).items():
            if cls not in (c for c, _, _ in FAIL_BASE):
                sys.exit(f"plugin {p.NAME} adds to the failure class {cls!r}, which does not exist")
            extra[cls].append(pat)
    return [(cls, re.compile("|".join([pat] + extra[cls]), flags)) for cls, pat, flags in FAIL_BASE]


FAIL_RULES = fail_rules()
FAIL_SUBS = [(re.compile(pat), repl) for p in PLUGINS for pat, repl in getattr(p, "FAIL_SUBS", [])]
FAIL_MSG_MAX = 300


def fail_message(content):
    """What a failed call answered, on one line: the first line that says
    something, the summary of a JSON answer, a shell's exit code with what it
    printed first."""
    text = text_of(content)
    if not text and isinstance(content, list):
        text = json.dumps(content)[:2000]
    raw = text.strip()
    host = raw.startswith("<tool_use_error>")
    raw = re.sub(r"</?tool_use_error>", "", raw).strip()
    if raw.startswith("{"):
        try:
            j = json.loads(raw)
            err = j.get("error") if isinstance(j, dict) else None
            raw = (j.get("summary") or (err.get("message") if isinstance(err, dict) else err) or
                   j.get("message") or raw) if isinstance(j, dict) else raw
            raw = raw if isinstance(raw, str) else json.dumps(raw)
        except ValueError:
            m = re.search(r'"(?:summary|message|error)"\s*:\s*"((?:[^"\\]|\\.){1,400})"', raw)
            if m:
                raw = m.group(1).replace('\\n', ' ').replace('\\"', '"')
    lines = [ln.strip() for ln in raw.splitlines() if ln.strip()]
    if not lines:
        return ("<tool_use_error>" if host else "") + "(no message)"
    msg = lines[0]
    if re.fullmatch(r"Exit code \d+", msg) and len(lines) > 1:
        msg += " · " + lines[1]
    elif msg.endswith(":") and len(lines) > 1:
        msg += " " + lines[1]
    # What the user typed when declining is theirs, like a prompt.
    msg = re.sub(r"(the user said:).*", r"\1 …", msg, flags=re.I | re.S)
    msg = re.sub(r"\s+", " ", msg)[:FAIL_MSG_MAX]
    return ("<tool_use_error>" if host else "") + msg


def fail_class(msg):
    for cls, rule in FAIL_RULES:
        if rule.search(msg):
            return cls
    return "other"


def fail_pattern(msg):
    """A failure's message with what varies from one call to the next taken
    out, so that the same trouble groups."""
    p = re.sub(r"^<tool_use_error>", "", msg)
    p = re.sub(r"\s*Signaler context:.*", "", p)
    p = re.sub(r"\"[^\"]{0,200}\"|'[^']{0,200}'|`[^`]{0,200}`|«[^»]{0,200}»", "…", p)
    p = re.sub(r"(?:~|\.{1,2})?/[\w.@~+-]+(?:/[\w.@~+-]*)+", "<path>", p)
    p = re.sub(r"\b[0-9a-f]{7,}\b", "<id>", p)
    p = re.sub(r"\d+(?:[.,:]\d+)*", "N", p)
    for rule, repl in FAIL_SUBS:
        p = rule.sub(repl, p)
    return p[:140]


# What the host puts before a prompt for the agent to read, not typed.
CONTEXT_BLOCK = re.compile(r"\s*<(system-reminder|artifact-view-context|ide_opened_file|ide_selection)\b[^>]*>.*?</\1>\s*", re.S)


def classify(o, text):
    """The prompt's kind and the text to show, or None for what is no prompt."""
    origin = o.get("origin")
    okind = origin.get("kind") if isinstance(origin, dict) else None
    turn = o.get("turnOrigin") if isinstance(o.get("turnOrigin"), str) else None
    s = text.lstrip()
    while True:
        m = CONTEXT_BLOCK.match(s)
        if not m:
            break
        s = s[m.end():]
    if not s or o.get("isCompactSummary") or s.startswith("This session is being continued"):
        return None
    if s.startswith("[Request interrupted by user"):
        return None
    if s.startswith("<task-notification") or okind == "task-notification" or turn == "task_notification":
        m = re.search(r"<summary>(.*?)</summary>", s, re.S)
        return "notification", (m.group(1) if m else s)[:400]
    if okind == "peer" or turn == "peer":
        return "peer", s[:4000]
    if s.startswith("<command-name>"):
        name = re.search(r"<command-name>(.*?)</command-name>", s, re.S)
        args = re.search(r"<command-args>(.*?)</command-args>", s, re.S)
        return "command", ((name.group(1) if name else "/?") + " " + (args.group(1) if args else "")).strip()[:4000]
    if s.startswith("<bash-input>"):
        m = re.search(r"<bash-input>(.*?)</bash-input>", s, re.S)
        return "shell", "! " + (m.group(1) if m else "")[:4000]
    if s.startswith("<side-sessions-event"):
        return "notification", re.sub(r"<[^>]+>", " ", s).strip()[:400]
    if s.startswith("<pasted_content"):
        return "human", re.sub(r"</?pasted_content\b[^>]*>", "", s).strip()[:4000]
    if re.match(r"<[A-Za-z]", s):
        return None   # what a command printed, and the host's other tags
    return "human", s[:4000]


def project_name(dirname, cwd):
    if "scratch-workspaces" in dirname or "/scratch-workspaces/" in cwd:
        m = re.search(r"scratch-(\d{4}-\d{2}-\d{2})", dirname + cwd)
        return "Chat scratch " + (m.group(1) if m else "")
    if dirname.startswith("-private-tmp"):
        return "Probe · " + (os.path.basename(cwd) if cwd else dirname[-20:])
    return os.path.basename(cwd.rstrip("/")) if cwd else dirname.split("-")[-1]


# With --spans: each call's arguments, long strings cut, and which agent made
# each call and model request ("" for a session's main agent).
KEEP_ARGS = False
USAGE_AGENT = {}


def clip(v, n=2000):
    if isinstance(v, str):
        return v if len(v) <= n else v[:n] + "…"
    if isinstance(v, dict):
        return {k: clip(x, n) for k, x in v.items()}
    if isinstance(v, list):
        return [clip(x, n) for x in v[:200]]
    return v


def created(paths):
    """When each transcript was created. A fork's file starts with copies of
    its parent's records, so the parent is read first. Linux's os.stat has
    no creation time; GNU stat gives it where the filesystem keeps one."""
    st = {p: os.stat(p) for p in paths}
    if all(hasattr(x, "st_birthtime") for x in st.values()):
        return {p: x.st_birthtime for p, x in st.items()}
    if os.name == "nt":
        return {p: x.st_ctime for p, x in st.items()}
    born = {}
    for k in range(0, len(paths), 500):
        try:
            out = subprocess.run(["stat", "-c", "%W\t%n", "--", *paths[k:k + 500]], capture_output=True, text=True,
                                 encoding="utf-8", errors="replace", timeout=60).stdout
        except (OSError, subprocess.SubprocessError):
            break
        for line in out.splitlines():
            w, _, name = line.partition("\t")
            if w.isdigit() and int(w) > 0:
                born[name] = float(w)
    if len(born) < len(paths):
        print(f"no creation time for {len(paths) - len(born)} transcripts: ordered by their last change, "
              "a fork resumed after its parent may take some of its parent's records", file=sys.stderr)
    return {p: born.get(p, x.st_mtime) for p, x in st.items()}


def read_transcripts():
    sessions = {}
    prompts = {}
    calls = {}
    results = {}
    usage = {}
    prlinks = []
    commit_links = {}
    pr_from_calls = {}
    uuid_owner = {}
    texts = {}     # the main agent's messages: uuid -> (session, time, order read, text)
    seq = 0
    mains = glob.glob(os.path.join(PROJECTS, "*", "*.jsonl"))
    born = created(mains)
    mains.sort(key=lambda p: born[p])
    for main in mains:
        pdir = os.path.basename(os.path.dirname(main))
        sid = file_sid = os.path.splitext(os.path.basename(main))[0]
        side = sorted(glob.glob(os.path.join(os.path.dirname(main), sid, "**", "*.jsonl"), recursive=True))
        # A fork starts its file with a copy of its parent's records, which
        # keep the parent's sessionId and uuids: each record belongs to the
        # session it names, and the last copied one before the fork's own is
        # where it forked.
        last_foreign = None
        for path in [main] + side:
            sidechain_file = path != main
            agent_id = os.path.splitext(os.path.basename(path))[0] if sidechain_file else ""
            for line in open(path, encoding="utf-8", errors="replace"):
                sid = file_sid
                seq += 1
                if line.startswith('{"type":"api-request') or line.startswith('{"type":"file-history'):
                    continue
                try:
                    o = json.loads(line)
                except ValueError:
                    continue
                typ = o.get("type")
                rsid = o.get("sessionId") or sid
                # Some forks rewrite the copied records' sessionId but keep
                # their uuids: the session that wrote a uuid first owns it.
                u = o.get("uuid")
                if u and typ in ("user", "assistant", "attachment"):
                    rsid = uuid_owner.setdefault(u, rsid)
                own = rsid == sid
                if typ == "attachment":
                    # A prompt sent while the agent works reaches it as an
                    # attachment within the turn, never as a user record. A
                    # notification that arrives so starts no turn of its own.
                    a = o.get("attachment")
                    if (isinstance(a, dict) and a.get("type") == "queued_command" and a.get("commandMode") == "prompt"
                            and o.get("timestamp") and not sidechain_file and not o.get("isSidechain") and u not in prompts):
                        origin = a.get("origin") if isinstance(a.get("origin"), dict) else {}
                        text = text_of(a.get("prompt"))
                        if not text and isinstance(a.get("prompt"), list):
                            text = "[image]"
                        got = None if a.get("isMeta") and origin.get("kind") != "peer" else classify(a, text)
                        if got and got[0] != "notification":
                            prompts[u or f"{rsid}:{o['timestamp']}"] = dict(
                                sid=rsid, t=when(o["timestamp"]), kind=got[0], text=got[1],
                                branch=o.get("gitBranch") or "", cwd=o.get("cwd") or "")
                    continue
                if typ == "custom-title":
                    # A copied title is the parent's name when it was forked.
                    sessions.setdefault(rsid, {})["title" if own else "copiedTitle"] = o.get("customTitle")
                    continue
                if typ == "agent-name" and not sidechain_file:
                    sessions.setdefault(rsid, {})["agentName" if own else "copiedAgentName"] = o.get("agentName")
                    continue
                if typ == "pr-link":
                    prlinks.append((rsid, o.get("prUrl"), o.get("timestamp")))
                    continue
                t = o.get("timestamp")
                if not t or typ not in ("user", "assistant"):
                    continue
                t = when(t)
                if not sidechain_file:
                    if not own:
                        last_foreign = (rsid, t)
                    elif last_foreign:
                        sessions.setdefault(sid, {}).setdefault("fork", last_foreign)
                        last_foreign = None
                sid = rsid
                s = sessions.setdefault(sid, {})
                s.setdefault("dir", pdir)
                s["start"] = min(s.get("start", t), t)
                s["end"] = max(s.get("end", t), t)
                if o.get("cwd") and not sidechain_file:
                    s.setdefault("cwd", o["cwd"])
                    s.setdefault("cwds", set()).add(o["cwd"])
                if o.get("entrypoint") and not sidechain_file:
                    s.setdefault("entry", o["entrypoint"])
                if o.get("version") and not sidechain_file:
                    s["version"] = o["version"]
                side_rec = sidechain_file or bool(o.get("isSidechain"))
                m = o.get("message") or {}
                content = m.get("content")
                if typ == "assistant":
                    if not side_rec:
                        s.setdefault("said", []).append(t)
                    mid = m.get("id") or o.get("requestId") or o.get("uuid")
                    u = m.get("usage")
                    if u:
                        # A message is written once per content block, each
                        # with the usage so far: keep the largest.
                        got = [u.get("input_tokens", 0) or 0, u.get("output_tokens", 0) or 0,
                               u.get("cache_read_input_tokens", 0) or 0, u.get("cache_creation_input_tokens", 0) or 0,
                               (u.get("cache_creation") or {}).get("ephemeral_1h_input_tokens", 0) or 0,
                               (u.get("server_tool_use") or {}).get("web_search_requests", 0) or 0]
                        fast = u.get("speed") == "fast"
                        old = usage.get(mid)
                        if old:
                            usage[mid] = old[:2] + tuple(max(x, y) for x, y in zip(old[2:8], got)) + (old[8], old[9] or fast)
                        else:
                            usage[mid] = (sid, t, *got, m.get("model", ""), fast)
                            USAGE_AGENT[mid] = agent_id or ("sidechain" if side_rec else "")
                    if isinstance(content, list):
                        if not side_rec and m.get("model") != "<synthetic>":
                            words = "\n\n".join(x["text"] for x in content if isinstance(x, dict) and x.get("type") == "text"
                                                and isinstance(x.get("text"), str) and x["text"].strip())
                            if words:
                                texts.setdefault(o.get("uuid") or f"{sid}:{t}", (sid, t, seq, words.strip()))
                        for x in content:
                            if isinstance(x, dict) and x.get("type") == "tool_use" and x.get("id") not in calls:
                                name, inp = x.get("name", "?"), x.get("input") or {}
                                calls[x["id"]] = dict(sid=sid, t=t, seq=seq, name=name, side=side_rec,
                                                      detail=detail_of(name, inp), plugins=plugin_fields(name, inp),
                                                      cmd=inp.get("command", "") if name == "Bash" and isinstance(inp, dict) else "",
                                                      agent=agent_id or ("sidechain" if side_rec else ""),
                                                      inp=clip(inp) if KEEP_ARGS else None)
                    continue
                # user
                if isinstance(content, list) and any(isinstance(x, dict) and x.get("type") == "tool_result" for x in content):
                    for x in content:
                        if not (isinstance(x, dict) and x.get("type") == "tool_result"):
                            continue
                        cid = x.get("tool_use_id")
                        if cid in results:
                            continue
                        err = bool(x.get("is_error"))
                        results[cid] = (t, err, fail_message(x.get("content")) if err else None)
                        c = calls.get(cid)
                        if c and c["name"] == "Bash" and (GIT_COMMIT.search(c["cmd"]) or "gh pr" in c["cmd"] or "glab mr create" in c["cmd"]):
                            out = text_of(x.get("content"))
                            if GIT_COMMIT.search(c["cmd"]):
                                for mm in COMMIT_OUT.finditer(out):
                                    commit_links.setdefault(mm.group(2)[:7], cid)
                            if "gh pr create" in c["cmd"]:
                                for mm in PR_URL.finditer(out):
                                    pr_from_calls.setdefault(f"{mm.group(1)}#{mm.group(2)}", cid)
                            if "glab mr create" in c["cmd"]:
                                for mm in MR_URL.finditer(out):
                                    pr_from_calls.setdefault(f"{short_repo(mm.group(1))}!{mm.group(2)}", cid)
                    continue
                origin = o.get("origin") if isinstance(o.get("origin"), dict) else {}
                if side_rec or (o.get("isMeta") and origin.get("kind") != "peer"):
                    continue
                text = text_of(content)
                if not text and isinstance(content, list) and any(isinstance(x, dict) and x.get("type") == "image" for x in content):
                    text = "[image]"
                got = classify(o, text)
                if not got:
                    continue
                uid = o.get("uuid") or f"{sid}:{t}"
                if uid in prompts:
                    continue
                prompts[uid] = dict(sid=sid, t=t, kind=got[0], text=got[1],
                                    branch=o.get("gitBranch") or "", cwd=o.get("cwd") or "")
    return sessions, prompts, calls, results, usage, prlinks, commit_links, pr_from_calls, texts


def git(args, cwd):
    try:
        return subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60).stdout
    except (OSError, subprocess.SubprocessError):
        return ""


def repo_name(cwd, depth=0):
    """owner/name from the origin remote, following a clone of a local clone."""
    url = git(["remote", "get-url", "origin"], cwd).strip()
    local = url[7:] if url.startswith("file://") else url
    if local.startswith("/") and os.path.isdir(local) and depth < 3:
        return repo_name(local, depth + 1)
    m = re.search(r"[:/]([\w.-]+/[\w.-]+?)(?:\.git)?/?$", url)
    return (m.group(1) if m else os.path.basename(cwd.rstrip("/"))), url


def commit_url(remote):
    """Where the forge of a remote shows a commit, the hash to append, or None:
    GitHub, or GitLab (the configured host, or one named so)."""
    # Neither the credentials nor a query string go into the link.
    m = re.match(r"^(?:[a-z+]+://)?(?:[^@/]+@)?([^/:?#]+)(?::\d+)?[:/]([\w.~/-]+?)(?:\.git)?/?(?:[?#].*)?$", remote)
    if not m:
        return None
    host, path = m.group(1).lower(), m.group(2)
    # SSH through port 443 has hosts of its own.
    host = {"ssh.github.com": "github.com", "altssh.gitlab.com": "gitlab.com"}.get(host, host)
    if host == "github.com":
        return f"https://{host}/{path}/commit/"
    if host == (GITLAB_HOST or "").lower() or "gitlab" in host:
        return f"https://{host}/{path}/-/commit/"
    return None


SKIP_DIRS = {"node_modules", "Library"}.union(*(getattr(p, "SKIP_DIRS", ()) for p in PLUGINS))


def find_repos(cwds):
    roots = set()
    for c in cwds:
        if os.path.isdir(c):
            roots.add(c)
    candidates = set()
    for r in roots:
        candidates.add(r)
        for dirpath, dirnames, filenames in os.walk(r):
            if ".git" in dirnames or ".git" in filenames:
                candidates.add(dirpath)
            depth = dirpath[len(r):].count(os.sep)
            dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS and not d.startswith(".")] if depth < 2 else []
    repos = {}
    for c in sorted(candidates):
        out = git(["rev-parse", "--show-toplevel", "--git-common-dir"], c).split("\n")
        if len(out) < 2 or not out[0]:
            continue
        top, common = out[0], os.path.normpath(os.path.join(c, out[1]))
        if common not in repos:
            repos[common] = top
    return repos


def author_pattern():
    """config.json's `author`, else git's own user.name and user.email."""
    pat = CONFIG.get("author")
    if not pat:
        names = [git(["config", key], HERE).strip() for key in ("user.name", "user.email")]
        if not any(names):
            sys.exit("config.json names no author, and git has no user.name or user.email")
        pat = "^(?:" + "|".join(re.escape(n) for n in names if n) + ")$"
    return re.compile(pat, re.I)


# Keys the page uses itself, which a resource type's key would collide with.
PAGE_KEYS = {"repos", "sessions", "groups", "sort", "prompts", "commits", "prs", "rels", "calls", "kinds", "tools"}


def check_resources(plugins):
    """A resource type's key keys its group, lanes, sort and search scope in
    the page: one of its own, unique, and no `/`; its items unique by project
    and name, which key their lanes."""
    seen = {}
    for name, p in plugins.items():
        for t in p["resources"]:
            key = t.get("key")
            if not isinstance(key, str) or not re.fullmatch(r"[A-Za-z][\w-]*", key) or key in PAGE_KEYS:
                sys.exit(f"plugin {name}: the resource key {key!r} is to be a word of its own, none of {sorted(PAGE_KEYS)}")
            if key in seen:
                sys.exit(f"plugins {seen[key]} and {name} both have the resource key {key!r}")
            seen[key] = name
            items = [(it["p"], it["n"]) for it in t["items"]]
            if len(set(items)) < len(items):
                sys.exit(f"plugin {name}: two {t['many']} share a project and a name")


def read_git(cwds, since):
    """The author's commits since `since`, once each, by repository: clones
    and worktrees of one repository count as one, named after its remote."""
    ME = author_pattern()
    repos = find_repos(cwds)
    names, nidx, commits, seen = [], {}, [], set()
    for common, top in repos.items():
        out = git(["log", "--exclude=refs/stash", "--all", f"--since={since}T00:00", "--format=%H%x1f%aI%x1f%cI%x1f%an%x1f%ae%x1f%s%x1e"], top)
        mine = []
        for rec in out.split("\x1e"):
            f = rec.strip("\n").split("\x1f")
            if len(f) < 6 or f[0] in seen:
                continue
            if not (ME.search(f[3]) or ME.search(f[4])):
                continue
            seen.add(f[0])
            mine.append((when(f[1]), when(f[2]), f[0], f[5][:160]))
        if not mine:
            continue
        name, url = repo_name(top)
        key = name.lower()
        if key not in nidx:
            nidx[key] = len(names)
            names.append(dict(name=name, path=top, url=url, dirs=set(), tops=set()))
        names[nidx[key]]["dirs"].add(os.path.basename(top))
        names[nidx[key]]["tops"].add(top)
        commits += [(t, ct, nidx[key], sha, subj) for t, ct, sha, subj in mine]
    return names, commits


def gh_env():
    env = dict(os.environ)
    try:
        tok = subprocess.run(["gh", "auth", "token", "--user", GH_USER], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30).stdout.strip()
        if tok:
            env["GH_TOKEN"] = tok
    except (OSError, subprocess.SubprocessError):
        pass
    return env


def read_github(since, local_repos):
    if not shutil.which("gh"):
        print("gh is not installed: GitHub's pull requests and releases skipped", file=sys.stderr)
        return [], []
    env = gh_env()
    prs = []
    # Search answers 1000 results at most: ask a week at a time.
    day = dt.date.fromisoformat(since)
    today = dt.date.today()
    while day <= today:
        end = min(day + dt.timedelta(days=6), today)
        prs += search_prs(env, f"author:{GH_USER} is:pr created:{day}..{end}")
        day = end + dt.timedelta(days=1)
    seen = set()
    prs = [p for p in prs if not (p["url"] in seen or seen.add(p["url"]))]
    repos = {p["repository"]["nameWithOwner"] for p in prs}
    repos |= {r["name"] for r in local_repos if "github.com" in r["url"]}
    releases = []
    for repo in sorted(repos):
        r = subprocess.run(["gh", "api", f"repos/{repo}/releases?per_page=100"], capture_output=True, text=True, encoding="utf-8", errors="replace", env=env, timeout=60)
        if r.returncode:
            continue
        for rel in json.loads(r.stdout):
            if rel.get("published_at") and rel["published_at"] >= since:
                releases.append(dict(repo=repo, tag=rel["tag_name"], t=when(rel["published_at"]),
                                     url=rel["html_url"], by=(rel.get("author") or {}).get("login", "")))
    return prs, releases


def short_repo(path):
    """A GitLab project named like repo_name names its clone: its last two segments."""
    return "/".join(path.strip("/").split("/")[-2:])


def gitlab_path(url):
    m = re.search(re.escape(GITLAB_HOST) + r"[:/](.+?)(?:\.git)?/?$", url or "")
    return m.group(1) if m else None


def glab_api(path, timeout=60):
    r = subprocess.run(["glab", "api", "--hostname", GITLAB_HOST, path], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)
    if r.returncode:
        raise RuntimeError((r.stderr or r.stdout).strip()[:200])
    return json.loads(r.stdout)


def read_gitlab(since, local_repos):
    """The user's merge requests and the GitLab projects' releases. When
    GitLab does not answer, as off a company network, the last answer it
    gave."""
    cache = os.path.join(HERE, ".gitlab.json")
    try:
        glab_api("version", timeout=20)
        mrs, page = [], 1
        while True:
            got = glab_api(f"merge_requests?scope=created_by_me&state=all&created_after={since}T00:00:00Z"
                           f"&per_page=100&page={page}")
            mrs += got
            if len(got) < 100:
                break
            page += 1
    except (OSError, subprocess.SubprocessError, RuntimeError, ValueError) as e:
        if os.path.exists(cache):
            got = json.load(open(cache, encoding="utf-8"))
            print(f"GitLab unreachable: the merge requests of {got['when']} again", file=sys.stderr)
            return got["mrs"], got["releases"]
        print(f"GitLab unreachable ({' '.join(str(e).split())[:80]}): merge requests skipped", file=sys.stderr)
        return [], []
    state = {"opened": "OPEN", "merged": "MERGED"}
    out = []
    for m in mrs:
        path = m["web_url"].split("/-/")[0].split(GITLAB_HOST + "/", 1)[-1]
        out.append(dict(repo=short_repo(path), number=m["iid"], title=m["title"], url=m["web_url"],
                        createdAt=m["created_at"], mergedAt=m.get("merged_at"),
                        closedAt=m.get("closed_at") or m.get("merged_at"),
                        state=state.get(m.get("state"), "CLOSED"), isDraft=bool(m.get("draft")), gitlab=True))
    paths = {m["web_url"].split("/-/")[0].split(GITLAB_HOST + "/", 1)[-1] for m in mrs}
    paths |= {gitlab_path(r["url"]) for r in local_repos} - {None}
    releases = []
    for path in sorted(paths):
        try:
            rels = glab_api(f"projects/{urllib.parse.quote(path, safe='')}/releases?per_page=100")
        except (OSError, subprocess.SubprocessError, RuntimeError, ValueError):
            continue
        for rel in rels:
            t = rel.get("released_at") or rel.get("created_at")
            if t and t >= since:
                releases.append(dict(repo=short_repo(path), tag=rel["tag_name"], t=t,
                                     url=f"https://{GITLAB_HOST}/{path}/-/releases/{rel['tag_name']}",
                                     by=(rel.get("author") or {}).get("username", "")))
    with open(cache, "w", encoding="utf-8") as f:
        json.dump(dict(when=dt.date.today().isoformat(), mrs=out, releases=releases), f)
    return out, releases


def search_prs(env, query):
    prs, after = [], None
    gql = """query($q:String!,$after:String){search(query:$q,type:ISSUE,first:100,after:$after){
      issueCount pageInfo{hasNextPage endCursor}
      nodes{... on PullRequest{number title url createdAt mergedAt closedAt state isDraft additions deletions
        headRefName repository{nameWithOwner}}}}}"""
    while True:
        args = ["gh", "api", "graphql", "-f", f"query={gql}", "-f", f"q={query}"]
        if after:
            args += ["-f", f"after={after}"]
        for attempt in range(4):
            r = subprocess.run(args, capture_output=True, text=True, encoding="utf-8", errors="replace", env=env, timeout=120)
            if not r.returncode or attempt == 3:
                break
            time.sleep(5 * (attempt + 1))
        if r.returncode:
            print(f"GitHub pull requests skipped ({query}):", r.stderr.strip()[:200], file=sys.stderr)
            break
        data = json.loads(r.stdout)["data"]["search"]
        if data["issueCount"] > 1000 and not after:
            print(f"more than 1000 pull requests for {query}: only 1000 kept", file=sys.stderr)
        prs += [n for n in data["nodes"] if n]
        if not data["pageInfo"]["hasNextPage"]:
            break
        after = data["pageInfo"]["endCursor"]
    return prs


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--since", help="read git and the forges from this day on (default: config.json's "
                                     "`since`, else the first session's day)")
    ap.add_argument("--no-github", action="store_true", help="skip GitHub and GitLab, even when config.json names them")
    ap.add_argument("--reuse", action="store_true", help="rebuild the page from the last run's data")
    ap.add_argument("--spans", action="store_true",
                    help="also write the calls as an agent host's OpenTelemetry spans, in spans/host.jsonl")
    a = ap.parse_args()
    a.since = a.since or CONFIG.get("since")
    global KEEP_ARGS
    KEEP_ARGS = a.spans
    cache = os.path.join(HERE, ".data.json")
    if a.since:
        try:
            dt.date.fromisoformat(a.since)
        except ValueError:
            sys.exit(f"--since is to be a day such as 2026-10-01, not {a.since!r}")
    if a.reuse:
        if not os.path.exists(cache):
            sys.exit("no data to reuse yet: run build.py without --reuse first")
        write_page(open(cache, encoding="utf-8").read())
        return
    author_pattern()   # before the long read, so that a missing author stops it

    sessions, prompts, calls, results, usage, prlinks, commit_links, pr_from_calls, texts = read_transcripts()
    print(f"transcripts: {len(sessions)} sessions, {len(prompts)} prompts, {len(calls)} tool calls", file=sys.stderr)

    # Sessions in order of their start, each fork right after its parent.
    started = sorted((s for s in sessions if "start" in sessions[s]), key=lambda s: sessions[s]["start"])
    parent = {s: sessions[s]["fork"][0] for s in started
              if sessions[s].get("fork") and "start" in sessions.get(sessions[s]["fork"][0], {})}
    children = collections.defaultdict(list)
    for s in started:
        if s in parent:
            children[parent[s]].append(s)
    sids, depth = [], {}
    def visit(s, d):
        sids.append(s); depth[s] = d
        for c in children[s]:
            visit(c, d + 1)
    for s in started:
        if s not in parent:
            visit(s, 0)
    if not sids:
        sys.exit(f"no Claude Code sessions in {PROJECTS}")
    t0 = int(min(sessions[s]["start"] for s in sids)) // 3600 * 3600
    a.since = a.since or dt.date.fromtimestamp(t0).isoformat()
    sidx = {s: i for i, s in enumerate(sids)}
    projects, pidx = [], {}
    out_sessions = []
    for s in sids:
        v = sessions[s]
        pname = project_name(v["dir"], v.get("cwd", ""))
        if pname not in pidx:
            pidx[pname] = len(projects)
            projects.append(pname)
        out = dict(id=s[:8], title=v.get("title") or v.get("agentName") or v.get("copiedTitle")
                   or v.get("copiedAgentName") or "", p=pidx[pname],
                   entry=v.get("entry", ""), a=int(v["start"] - t0), b=int(v["end"] - t0), cost=0.0)
        if s in parent:
            out.update(f=sidx[parent[s]], ft=int(v["fork"][1] - t0), d=depth[s])
        out_sessions.append(out)

    # Prompts, by session and time; every call and token count belongs to the
    # last prompt of its session before it.
    plist = sorted((p for p in prompts.values() if p["sid"] in sidx), key=lambda p: (sidx[p["sid"]], p["t"]))
    by_session = collections.defaultdict(list)
    for i, p in enumerate(plist):
        by_session[p["sid"]].append((p["t"], i))

    def prompt_at(sid, t):
        lst = by_session.get(sid)
        if not lst:
            return -1
        k = bisect.bisect_right(lst, (t, float("inf"))) - 1
        return lst[k][1] if k >= 0 else -1

    tokens = [[0, 0, 0, 0, 0] for _ in plist]
    costs = [0.0] * len(plist)
    models = [collections.Counter() for _ in plist]
    unpriced = collections.Counter()
    for sid, t, i_, o_, cr, cw, cw1h, web, model, fast in usage.values():
        if model and not model.startswith("<") and not any(model.startswith(x[0]) for x in PRICES):
            unpriced[model] += 1
        if sid in sidx:
            out_sessions[sidx[sid]]["cost"] += cost_of(model, i_, o_, cr, cw, cw1h, web, fast)
        k = prompt_at(sid, t)
        if k >= 0:
            tk = tokens[k]
            tk[0] += i_; tk[1] += o_; tk[2] += cr; tk[3] += cw; tk[4] += 1
            costs[k] += cost_of(model, i_, o_, cr, cw, cw1h, web, fast)
            if model and not model.startswith("<"):
                models[k][model] += 1

    if a.spans:
        import host_spans
        n = host_spans.write(os.path.join(HERE, "spans", "host.jsonl"), sids, sessions, plist, prompt_at,
                             calls, results, usage, USAGE_AGENT, fail_class)
        print(f"spans: {n:,} written to spans/host.jsonl", file=sys.stderr)

    # A turn ends with the main agent's last message before the next prompt,
    # which comes after its last call when it closes with some text.
    said = {sid: sorted(sessions[sid].get("said", [])) for sid in by_session}
    p_end = []
    for i, p in enumerate(plist):
        lst = by_session[p["sid"]]
        k = bisect.bisect_left(lst, (p["t"], i))
        nxt = lst[k + 1][0] if k + 1 < len(lst) else float("inf")
        ts = said[p["sid"]]
        j = bisect.bisect_left(ts, nxt) - 1
        p_end.append(ts[j] if j >= 0 and ts[j] > p["t"] else p["t"])

    # The main agent's messages in each turn, and its answer: what it wrote
    # after its last call, none when the turn ended on a call.
    last_call = [0] * len(plist)
    for c in calls.values():
        k = prompt_at(c["sid"], c["t"]) if not c["side"] and c["sid"] in sidx else -1
        if k >= 0:
            last_call[k] = max(last_call[k], c["seq"])
    messages = [[] for _ in plist]
    for sid, t, order, text in texts.values():
        k = prompt_at(sid, t)
        if k >= 0:
            messages[k].append((order, t, text))

    def answer(k):
        msgs = sorted(messages[k])
        ans = [m for m in msgs if m[0] > last_call[k]]
        at = lambda ms: sorted({int(m[1] - plist[k]["t"]) for m in ms})
        return "\n\n".join(m[2] for m in ans), at(m for m in msgs if m[0] <= last_call[k]), at(ans)

    kinds = {"human": 0, "command": 1, "shell": 2, "peer": 3, "notification": 4}
    out_prompts = []
    for i, p in enumerate(plist):
        out = dict(s=sidx[p["sid"]], t=int(p["t"] - t0), e=int(p_end[i] - t0), k=kinds[p["kind"]], x=p["text"],
                   br=p["branch"], tk=tokens[i], m=(models[i].most_common(1)[0][0] if models[i] else ""),
                   c=round(costs[i], 3))
        reply, am, aa = answer(i)
        out.update({key: v for key, v in (("a", reply), ("am", am), ("aa", aa)) if v})
        out_prompts.append(out)
    for o in out_sessions:
        o["cost"] = round(o["cost"], 2)
    if unpriced:
        print("no price for:", ", ".join(f"{m} ({n})" for m, n in unpriced.most_common()), file=sys.stderr)
    print(f"cost at API prices: ${sum(costs):,.0f}", file=sys.stderr)

    # Calls, flattened: start, duration in tenths of a second, the base's
    # kind, session, flags (1 subagent, 2 error, 4 no result), tool, detail,
    # prompt.
    tools, tidx, details, didx = [], {}, [""], {"": 0}
    flat = []
    # Failed calls: call, class, pattern and message, the last two by index.
    fails, fail_pats, fpidx, fail_msgs, fmidx = [], [], {}, [], {}
    ordered = sorted(((cid, c) for cid, c in calls.items() if c["sid"] in sidx), key=lambda x: x[1]["t"])
    # By plugin: the calls each of its kinds takes, and the calls it kept
    # fields of, which its resources are made from.
    pkinds = {p.NAME: [[] for _ in getattr(p, "KINDS", [])] for p in PLUGINS}
    pcalls = {p.NAME: [] for p in PLUGINS}
    for cid, c in ordered:
        res = results.get(cid)
        dur = max(0, res[0] - c["t"]) if res else 0
        flags = (1 if c["side"] else 0) | (2 if res and res[1] else 0) | (0 if res else 4)
        label = tool_label(c["name"])
        if label not in tidx:
            tidx[label] = len(tools)
            tools.append(label)
        d = c["detail"]
        if d not in didx:
            didx[d] = len(details)
            details.append(d)
        i = len(flat) // 8
        for p in PLUGINS:
            k = p.kind_of(c["name"]) if hasattr(p, "kind_of") else None
            if k is not None:
                if not 0 <= k < len(pkinds[p.NAME]):
                    sys.exit(f"plugin {p.NAME}: kind_of gave {k!r}, and it has {len(pkinds[p.NAME])} kinds")
                pkinds[p.NAME][k].append(i)
            f = (c["plugins"] or {}).get(p.NAME)
            if f is not None:
                pcalls[p.NAME].append(dict(i=i, t=c["t"], end=c["t"] + dur, name=c["name"], ok=bool(res and not res[1]),
                                           project=out_sessions[sidx[c["sid"]]]["p"],
                                           cwd=sessions[c["sid"]].get("cwd", ""), fields=f))
        k = prompt_at(c["sid"], c["t"])
        if res and res[1]:
            msg = res[2]
            pat = fail_pattern(msg)
            if pat not in fpidx:
                fpidx[pat] = len(fail_pats)
                fail_pats.append(pat)
            if msg not in fmidx:
                fmidx[msg] = len(fail_msgs)
                fail_msgs.append(msg)
            fails += [i, FAIL_CLASSES.index(fail_class(msg)), fpidx[pat], fmidx[msg]]
        flat += [int(c["t"] - t0), int(round(dur * 10)), kind_of(c["name"]), sidx[c["sid"]], flags,
                 tidx[label], didx[d], k]

    # What the plugins add: their kinds, with the calls each takes, and their
    # resources.
    out_plugins = {}
    for p in PLUGINS:
        out_plugins[p.NAME] = dict(
            label=p.LABEL,
            kinds=[dict(kd, calls=ix) for kd, ix in zip(getattr(p, "KINDS", []), pkinds[p.NAME])],
            resources=p.resources(pcalls[p.NAME], t0) if hasattr(p, "resources") else [])
    check_resources(out_plugins)

    # Git and GitHub.
    cwds = set()
    for v in sessions.values():
        cwds |= v.get("cwds", set())
    repos, commits = read_git(cwds, a.since)
    # A repository's projects: those of the sessions that worked in it, or in
    # a folder it was found under.
    def holds(cwd, top):
        cwd = cwd.rstrip(os.sep)
        return cwd == top or cwd.startswith(top + os.sep) or (top.startswith(cwd + os.sep) and top[len(cwd):].count(os.sep) <= 3)
    repo_projects = [sorted({out_sessions[sidx[s]]["p"] for s in sids
                             if any(holds(c, top) for c in sessions[s].get("cwds", ()) for top in r["tops"])}) for r in repos]
    # A commit belongs to the session whose git command ran when it was
    # committed: its hash when the command printed one, else its time (a
    # quiet commit prints nothing), preferring a command that names the
    # repository's folder.
    committing = sorted((c["t"], c["t"] + max(0, results[cid][0] - c["t"]) if cid in results else c["t"], cid)
                        for cid, c in calls.items()
                        if c["name"] == "Bash" and (GIT_COMMIT.search(c["cmd"]) or re.search(r"gh pr merge|" + GIT_OPTS + r"(?:merge|rebase|cherry-pick)\b", c["cmd"]))
                        and c["sid"] in sidx)
    starts = [x[0] for x in committing]

    def committed_at(when, dirs):
        near = []
        k = bisect.bisect_right(starts, when + 2)
        while k > 0 and starts[k - 1] >= when - 3600:
            k -= 1
            a_, b_, cand = committing[k]
            if a_ - 2 <= when <= b_ + 2:
                near.append(cand)
        named = [x for x in near if any(d in calls[x]["cmd"] for d in dirs)]
        return (named or near or [None])[0]

    commit_out = []
    for t, ct, r, sha, subj in sorted(commits):
        # A rebase, an amend or a cherry-pick keeps when the commit was
        # written and gives it a new hash and commit time. It is drawn where it
        # was written, so it belongs to the command that wrote it there, else
        # to the one that rewrote it.
        dirs = repos[r]["dirs"]
        if ct == t:
            cid = commit_links.get(sha[:7]) or committed_at(ct, dirs)
        else:
            cid = committed_at(t, dirs) or commit_links.get(sha[:7]) or committed_at(ct, dirs)
        c = calls.get(cid) if cid else None
        commit_out.append([int(t - t0), r, sha[:10], subj,
                           sidx.get(c["sid"], -1) if c else -1, prompt_at(c["sid"], c["t"]) if c else -1]
                          + ([int(ct - t0)] if abs(ct - t) > 60 else []))
    print(f"git: {len(repos)} repositories, {len(commits)} commits, {sum(1 for c in commit_out if c[4] >= 0)} tied to a session", file=sys.stderr)

    # Each forge is read when config.json names it.
    prs, releases = read_github(a.since, repos) if GH_USER and not a.no_github else ([], [])
    prs = [dict(repo=p["repository"]["nameWithOwner"], number=p["number"], title=p["title"], url=p["url"],
                createdAt=p["createdAt"], mergedAt=p.get("mergedAt"), closedAt=p.get("closedAt"), state=p["state"],
                isDraft=p["isDraft"], additions=p.get("additions", 0), deletions=p.get("deletions", 0)) for p in prs]
    releases = [dict(x, t=when(x["t"]) if isinstance(x["t"], str) else x["t"]) for x in releases]
    mrs, gl_releases = read_gitlab(a.since, repos) if GITLAB_HOST and not a.no_github else ([], [])
    prs += mrs
    releases += [dict(x, t=when(x["t"])) for x in gl_releases]
    link_by_url = {}
    for sid, url, t in prlinks:
        m = PR_URL.search(url or "")
        if m and sid in sidx:
            link_by_url.setdefault(f"{m.group(1)}#{m.group(2)}", (sid, when(t) if t else None))
    out_prs = []
    for p in prs:
        key = f"{p['repo']}{'!' if p.get('gitlab') else '#'}{p['number']}"
        cid = pr_from_calls.get(key)
        s, k = -1, -1
        if cid and cid in calls:
            c = calls[cid]
            s, k = sidx.get(c["sid"], -1), prompt_at(c["sid"], c["t"])
        elif key in link_by_url:
            s = sidx[link_by_url[key][0]]
        out = dict(r=p["repo"], n=p["number"], x=p["title"], u=p["url"],
                            a=int(when(p["createdAt"]) - t0),
                            m=int(when(p["mergedAt"]) - t0) if p.get("mergedAt") else None,
                            c=int(when(p["closedAt"]) - t0) if p.get("closedAt") else None,
                            st=p["state"], dr=p["isDraft"], s=s, k=k,
                            ad=p.get("additions", 0), de=p.get("deletions", 0))
        if p.get("gitlab"):
            out["gl"] = 1
        out_prs.append(out)
    out_rel = [dict(r=x["repo"], g=x["tag"], t=int(x["t"] - t0), u=x["url"], by=x["by"]) for x in releases]
    print(f"github and gitlab: {len(out_prs) - len(mrs)} pull requests, {len(mrs)} merge requests, {len(out_rel)} releases", file=sys.stderr)

    data = dict(v=2, t0=t0, built=dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
                kinds=KINDS, projects=projects, sessions=out_sessions, prompts=out_prompts,
                tools=tools, details=details, calls=flat,
                failClasses=FAIL_CLASSES, fails=fails, failPats=fail_pats, failMsgs=fail_msgs,
                repos=[r["name"] for r in repos], repoProjects=repo_projects, commitUrls={r["name"]: u for r in repos if (u := commit_url(r["url"]))},
                commits=commit_out, prs=out_prs, releases=out_rel,
                plugins=out_plugins)
    blob = json.dumps(data, separators=(",", ":"), ensure_ascii=False)
    with open(cache, "w", encoding="utf-8", errors="replace") as f:
        f.write(blob)
    write_page(blob)


def write_page(blob):
    if not blob.startswith('{"v":2,'):
        sys.exit(".data.json is from an older build: run build.py without --reuse")
    template = open(os.path.join(HERE, "template.html"), encoding="utf-8").read()
    out = os.path.join(HERE, "timeline.html")
    # The data packed: gzip, in base64, which the page unpacks as it opens. It
    # is about a third of its JSON, and no text in it can close its element.
    packed = base64.b64encode(gzip.compress(blob.encode("utf-8", "replace"), 9, mtime=0)).decode("ascii")
    assert template.count("/*DATA*/") == 1
    with open(out, "w", encoding="utf-8") as f:
        f.write(template.replace("/*DATA*/", packed))
    print(f"wrote {out} ({os.path.getsize(out) / 1e6:.1f} MB)", file=sys.stderr)


if __name__ == "__main__":
    main()
