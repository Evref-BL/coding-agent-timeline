"""Pharo: the calls to Pharo's tools as a kind of their own, and the images
those calls made and ran as resources.

A plugin is a module of this folder, named in config.json's `plugins`. The
build reads these names from it, each optional but NAME and LABEL:

- NAME, LABEL: its key in the page's data, and how the page names it.
- KINDS, kind_of(name): the kinds it gives calls, [{n, c}] with a colour
  token, and the index of the one a tool takes, or None.
- server_label(server): what an MCP server reads as in tool labels, or None.
- FAIL_PATTERNS: {failure class: regex} added to the base's rules for that
  class; FAIL_SUBS: [(regex, replacement)] that a failure's pattern goes
  through after the base's.
- SKIP_DIRS: folders not searched for repositories.
- call_detail(name, arguments): the detail a call shows, what it acts on,
  or None to leave it to the base's rule.
- call_fields(name, arguments): what it keeps of a call as the transcripts
  are read, or None for a call it has nothing to do with.
- resources(calls, t0): its resource types (see the note on the timeline's
  data), from the calls it kept fields of, in order: each {i, t, end, name,
  ok, project, cwd, fields}.
"""
import collections
import json
import os
import re
import sys

NAME = "pharo"
LABEL = "Pharo"
KINDS = [{"n": "Pharo", "c": "k0"}]


def kind_of(name):
    return 0 if "pharo" in name.lower() else None


def server_label(server):
    """Every Pharo server reads `pharo`, whichever plugin or project names it."""
    return "pharo" if "pharo" in server else None


FAIL_PATTERNS = {
    "compilation": r"OCCompilationError|OCCodeError|SyntaxErrorNotification|undeclared variable",
    "unreachable": r"no image is running",
    "exception": r"\b(?:MessageNotUnderstood|ZeroDivide|SubscriptOutOfBounds|KeyNotFound|NotFound|"
                 r"AssertionFailure|PrimitiveFailed|SubclassResponsibility|UndefinedObject|NonBooleanReceiver|"
                 r"Error class)\b|doesNotUnderstand|did not understand|\w>>\w",
    "domain": r"\bno image\b",
}
# A method's class, in `Class>>selector`, varies like a name.
FAIL_SUBS = [(r"(?<=[ (])[A-Z][A-Za-z0-9]+(?=>>)", "<Class>")]
SKIP_DIRS = {"pharo-local", "images"}

HOME = os.path.expanduser("~")
LIFECYCLE = {"image_create": "create", "image_add": "create", "image_start": "start",
             "image_stop": "stop", "image_delete": "delete"}


def listing(items, width=60):
    """Names joined to fit the width, the rest counted: `A, B +3`."""
    items = [str(x) for x in (items if isinstance(items, list) else [items]) if x]
    out = ""
    for k, item in enumerate(items):
        more = f" +{len(items) - k}" if k else ""
        if out and len(out) + 2 + len(item) + len(f" +{len(items) - k - 1}") > width:
            return out + more
        out = f"{out}, {item}" if out else item[:width]
    return out[:width]


METHOD_HEAD = re.compile(r"\s*[A-Z]\w*(?:\s+class)?\s*>>\s*")
KEYWORD = re.compile(r"\s*([A-Za-z_]\w*:)\s*[A-Za-z_]\w*")
BINARY = re.compile(r"\s*([-+*/\\<>=~@%|&?,]+)\s*[A-Za-z_]\w*")
UNARY = re.compile(r"\s*([A-Za-z_]\w*)")


def selector_of(source):
    """A method's selector, from its source's pattern: `at:put:`, `+`, `size`."""
    if not isinstance(source, str):
        return ""
    s = METHOD_HEAD.sub("", source, count=1) if METHOD_HEAD.match(source) else source
    keywords = []
    while (m := KEYWORD.match(s)):
        keywords.append(m.group(1))
        s = s[m.end():]
    if keywords:
        return "".join(keywords)
    m = BINARY.match(s) or UNARY.match(s)
    return m.group(1) if m else ""


TEMPS = re.compile(r'\s*(?:\|[^|]*\||"[^"]*")\s*')


def first_statement(code):
    """The first line of code past its temporaries and comments."""
    if not isinstance(code, str):
        return ""
    while (m := TEMPS.match(code)) and m.end():
        code = code[m.end():]
    return next((line.strip() for line in code.splitlines() if line.strip()), "")


def methods(cls, side, selectors):
    """`Class>>selector` for each, or the bare selectors without a class."""
    owner = f"{cls} class" if cls and side == "class" else cls
    return [f"{owner}>>{s}" if owner else s for s in selectors if s]


def scoped(scope):
    """What a scope argument names: its first value that is a name or names."""
    if isinstance(scope, dict):
        return next((v for v in scope.values() if v and isinstance(v, (str, list))), [])
    return scope if isinstance(scope, (str, list)) else []


def call_detail(name, inp):
    """What a Pharo call acts on: `Class>>selector`, the tests it ran, the
    image it started, its code's first statement. None for the base's rule."""
    if "pharo" not in name.lower() or not isinstance(inp, dict):
        return None
    tool = name.split("__")[-1]
    cls = inp.get("class") or inp.get("className")
    side = inp.get("side")
    if tool in ("evaluate", "image_evaluate"):
        return first_statement(inp.get("code") or inp.get("expression"))[:60]
    if tool == "method_compile":
        sources = inp.get("source")
        return listing(methods(cls, side, [selector_of(s) for s in (sources if isinstance(sources, list) else [sources])]))
    if tool in ("method_get", "method_remove"):
        selectors = inp.get("selector") or inp.get("selectors")
        return listing(methods(cls, side, selectors if isinstance(selectors, list) else [selectors])) or None
    if tool == "test_run":
        return listing(inp.get("methods") or inp.get("classes") or inp.get("packages") or []) or None
    if tool == "critique_run":
        return listing(inp.get("classes") or scoped(inp.get("scope"))) or None
    if tool.startswith("image_"):
        return listing(inp.get("image") or inp.get("name") or inp.get("id") or inp.get("template") or []) or None
    if tool.startswith("repository_"):
        return listing(inp.get("repository") or []) or None
    if tool.startswith("class_"):
        return listing(inp.get("name") or inp.get("classes") or inp.get("query") or []) or None
    if tool.startswith("method_"):
        given = inp.get("selector") or inp.get("filter") or inp.get("query") or inp.get("name") or inp.get("protocol")
        return listing(given or scoped(inp.get("scope"))) or None
    return None


def call_fields(name, inp):
    """The image a Pharo call names, and whether it stops all of them."""
    if "pharo" not in name.lower() or not isinstance(inp, dict):
        return None
    tool = name.split("__")[-1]
    v = inp.get("image")
    if not v and tool.startswith("image_"):
        v = inp.get("name") or inp.get("id")
    return dict(image=v if isinstance(v, str) and v else None, all=bool(inp.get("all")))


_defaults = {}


def default_image(cwd):
    """The image a Pharo call naming none goes to: the default the pharo-agent
    plugin's settings name in the session's folder or one above it."""
    if cwd not in _defaults:
        found, d = None, cwd
        while d and d.startswith(HOME) and d != HOME:
            path = os.path.join(d, ".pharo-agent", "config.json")
            if os.path.exists(path):
                try:
                    found = json.load(open(path, encoding="utf-8")).get("defaultImage")
                except (OSError, ValueError):
                    pass
                break
            d = os.path.dirname(d)
        _defaults[cwd] = found if isinstance(found, str) and found else None
    return _defaults[cwd]


def resources(calls, t0):
    """The images, from their lifecycle calls and the calls they took. A call
    is tied to the image it names (how 0); through the pharo-agent plugin,
    naming none, to the project's default image (1); else to the project's
    one image up then (2)."""
    images, iidx, tied = [], {}, []
    events = collections.defaultdict(list)
    unnamed = []   # calls naming no image: (start, end, project, call)
    for c in calls:
        f, tool = c["fields"], c["name"].split("__")[-1]
        name, how = f["image"], 0
        if not name and c["name"].startswith("mcp__plugin_pharo-agent_") and not tool.startswith("image_"):
            name, how = default_image(c["cwd"]), 1
        img = -1
        if name:
            key = (c["project"], name)
            if key not in iidx:
                iidx[key] = len(images)
                images.append(dict(n=name, p=c["project"]))
            img = iidx[key]
            tied.append([c["i"], img, how])
        if tool in LIFECYCLE:
            if c["ok"]:
                if f["image"]:
                    events[img].append((c["t"], LIFECYCLE[tool], c["end"]))
                elif tool == "image_stop" and f["all"]:
                    events[("all", c["project"])].append((c["t"], "stop", c["end"]))
        elif img >= 0 and (not tool.startswith("image_") or tool == "image_evaluate"):
            # Listing an image says nothing of whether it runs.
            events[img].append((c["t"], "call", c["end"]))
        elif not tool.startswith("image_") or tool == "image_evaluate":
            unnamed.append((c["t"], c["end"], c["project"], c["i"]))

    # A call that names no image goes to its project's one image up then
    # (created, started or called, and neither stopped nor deleted since, nor
    # idle for half a day), if only one.
    stream = collections.defaultdict(list)
    for key, evs in events.items():
        project = key[1] if isinstance(key, tuple) else images[key]["p"]
        stream[project] += [(t, what, key) for t, what, _ in evs]
    for t, end, project, i in unnamed:
        stream[project].append((t, "unnamed", (end, i)))
    inferred, none_up, several_up = 0, 0, 0
    for evs in stream.values():
        up = {}
        for t, what, x in sorted(evs, key=lambda e: e[0]):
            if what == "unnamed":
                live = [img for img, seen in up.items() if t - seen <= 12 * 3600]
                if len(live) == 1:
                    img, (end, i) = live[0], x
                    tied.append([i, img, 2])
                    events[img].append((t, "call", end))
                    up[img] = t
                    inferred += 1
                else:
                    none_up += not live
                    several_up += len(live) > 1
            elif isinstance(x, tuple):      # every image of the project stopped
                up.clear()
            elif what in ("stop", "delete"):
                up.pop(x, None)
            else:
                up[x] = t
    print(f"images: {inferred:,} of {len(unnamed):,} Pharo calls naming no image given to the one image up "
          f"({none_up:,} with none up, {several_up:,} with several)", file=sys.stderr)

    # When each image ran: from a create, start or call to a stop or delete.
    for i, im in enumerate(images):
        own = events.get(i, [])
        if not own:
            im.update(c=None, d=None, r=[], l=None)
            continue
        first = min(e[0] for e in own)
        evs = sorted(own + [e for e in events.get(("all", im["p"]), []) if e[0] >= first])
        runs, start, last, created, deleted = [], None, None, None, None
        for t, what, end in evs:
            if what in ("create", "start", "call") and start is None:
                start = t
            if what == "create" and created is None:
                created = t
            if what in ("stop", "delete") and start is not None:
                runs.append([int(start - t0), int(end - t0)])
                start = None
            if what == "delete":
                deleted = end
            last = max(last or end, end)
        if start is not None:
            runs.append([int(start - t0), int(last - t0), 1])
        im.update(c=int((created or first) - t0), d=int(deleted - t0) if deleted else None,
                  r=runs, l=int(last - t0))

    tied.sort()
    return [dict(key="images", name="Pharo images", one="image", many="images",
                 how=["", "the project's default", "the one running"],
                 items=images, calls=[x for t in tied for x in t])]
