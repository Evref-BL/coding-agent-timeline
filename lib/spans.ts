// The transcripts' calls as an agent host's OpenTelemetry spans, by the GenAI
// conventions: one trace per turn of a session's main agent, and one per
// subagent, each an `invoke_agent` span holding its `chat` (a model request)
// and `execute_tool` (a call) spans. OTLP JSON, one request per trace and
// line, as a host's own OpenTelemetry export would give them.
//
// Each agent is a session of its own (`session.id`): a subagent's calls run
// beside its parent's, and one sequence of both would mix them.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dumps, roundEven, show } from "./text.ts";
import { ESTIMATED, madeUp, responseName } from "./sources.ts";
import type { HostName } from "./sources.ts";
import type { Transcripts } from "./transcripts.ts";
import type { Prompt } from "./types.ts";

const SCOPE = "coding-agent-timeline";
/** Each host, as its own export names it: the service, and the provider of
 * its models. */
const HOSTS: Record<HostName, { service: string; provider: string } | undefined> = {
  claude: { service: "claude-code", provider: "anthropic" },
  codex: { service: "codex", provider: "openai" },
};
const FAIL_TYPES: Record<string, string> = {
  "input schema": "input_schema",
  "refused by the host": "refused_by_host",
  "exit code": "exit_code",
};

/** A span as collected: start, end, name, attributes and status. */
type Span = [
  start: number,
  end: number,
  name: string,
  attrs: Record<string, unknown>,
  status: { code?: number; message?: string },
];

/** A span as OTLP JSON writes it. */
interface OtlpSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: ReturnType<typeof attrs>;
  status?: Span[4];
}

/** What writeSpans reads: the sessions to write, the transcripts' sessions,
 * calls and usage, the prompts in order, the prompt a time in a session
 * belongs to, and a failure's class. */
export interface SpanInput extends Pick<Transcripts, "sessions" | "calls" | "results" | "usage" | "usageAgent"> {
  sids: string[];
  plist: Prompt[];
  promptAt: (sid: string, t: number) => number;
  failClass: (msg: string) => string;
}

const id = (parts: unknown[], n = 32) =>
  crypto.createHash("md5").update(parts.map(show).join("\0")).digest("hex").slice(0, n);

const value = (v: unknown) =>
  typeof v === "boolean" ? { boolValue: v } : Number.isInteger(v) ? { intValue: String(v) } : { stringValue: show(v) };

const attrs = (d: Record<string, unknown>) =>
  Object.entries(d)
    .filter(([, v]) => v != null && v !== "")
    .map(([key, v]) => ({ key, value: value(v) }));

function nanos(t: number): string {
  const x = t * 1e9;
  return BigInt(Number.isInteger(x) ? x : roundEven(x)).toString();
}

/** A call's tool as its server names it: Claude Code calls an MCP tool
 * mcp__<server>__<tool>. */
const toolName = (name: string): [tool: string, type: string] =>
  name.startsWith("mcp__") ? [name.split("__").at(-1)!, "extension"] : [name, "function"];

const least = (xs: number[]) => xs.reduce((m, x) => (x < m ? x : m), Infinity);

/** Writes the spans to `file`, and answers how many. */
export function writeSpans(
  file: string,
  { sids, sessions, plist, promptAt, calls, results, usage, usageAgent, failClass }: SpanInput,
): number {
  const known = new Set(sids);
  const traces = new Map<string, { sid: string; agent: string; turn: number; spans: Span[] }>(); // keyed by sid, agent and turn
  const add = (sid: string, agent: string, turn: number, span: Span) => {
    const key = JSON.stringify([sid, agent, turn]);
    let tr = traces.get(key);
    if (!tr) traces.set(key, (tr = { sid, agent, turn, spans: [] }));
    tr.spans.push(span);
  };
  for (const [cid, c] of calls) {
    if (!known.has(c.sid)) continue;
    const agent = c.agent ?? "";
    const turn = !agent ? promptAt(c.sid, c.t) : -1;
    const res = results.get(cid);
    const end = res ? Math.max(c.t, res[0]) : c.t;
    const [tool, kind] = toolName(c.name);
    const a: Record<string, unknown> = {
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.tool.name": tool,
      "gen_ai.tool.type": kind,
      "gen_ai.tool.call.id": c.id,
    };
    if (c.inp != null) a["gen_ai.tool.call.arguments"] = dumps(c.inp, { ascii: false });
    let status: Span[4] = {};
    if (res && res[1]) {
      const cls = failClass(res[2]!);
      a["error.type"] = FAIL_TYPES[cls] ?? cls;
      status = { code: 2, message: res[2]! };
    }
    add(c.sid, agent, turn, [c.t, end, `execute_tool ${tool}`, a, status]);
  }
  for (const [mid, [sid, t, i, o, cr, cw, , , model]] of usage) {
    // An estimate is no span: a span says what a host recorded.
    if (!known.has(sid) || !model || model.startsWith("<") || mid.startsWith(ESTIMATED)) continue;
    const agent = usageAgent.get(mid) ?? "";
    const turn = !agent ? promptAt(sid, t) : -1;
    const a = {
      "gen_ai.operation.name": "chat",
      "gen_ai.provider.name": HOSTS[sessions.get(sid)!.host]?.provider,
      "gen_ai.request.model": model,
      // Not an id the host made up.
      ...(!madeUp(mid) && { "gen_ai.response.id": responseName(mid) }),
      "gen_ai.usage.input_tokens": i + cr + cw,
      "gen_ai.usage.output_tokens": o,
      "gen_ai.usage.cache_read.input_tokens": cr,
      "gen_ai.usage.cache_creation.input_tokens": cw,
    };
    add(sid, agent, turn, [t, t, `chat ${model}`, a, {}]);
  }

  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp";
  const fd = fs.openSync(tmp, "w");
  let n = 0;
  try {
    const ordered = [...traces.values()].sort(
      (x, y) => least(x.spans.map((s) => s[0])) - least(y.spans.map((s) => s[0])),
    );
    for (const { sid, agent, turn, spans } of ordered) {
      const sessionId = !agent ? sid : `${sid}/${agent}`;
      const trace = id([sid, agent, turn]);
      const root = id([trace, "invoke_agent"], 16);
      const first = least(spans.map((s) => s[0]));
      const start = Math.min(turn >= 0 ? plist[turn].t : first, first);
      const end = spans.reduce((m, s) => (s[1] > m ? s[1] : m), -Infinity);
      const name = agent ? "subagent" : "main";
      const common = { "session.id": sessionId, "gen_ai.conversation.id": sid };
      const out: OtlpSpan[] = [
        {
          traceId: trace,
          spanId: root,
          name: `invoke_agent ${name}`,
          kind: 1,
          startTimeUnixNano: nanos(start),
          endTimeUnixNano: nanos(end),
          attributes: attrs({ "gen_ai.operation.name": "invoke_agent", "gen_ai.agent.name": name, ...common }),
        },
      ];
      [...spans]
        .sort((x, y) => x[0] - y[0])
        .forEach(([s, e, title, a, status], i) => {
          out.push({
            traceId: trace,
            spanId: id([trace, i], 16),
            parentSpanId: root,
            name: title,
            kind: title.startsWith("chat") ? 3 : 1,
            startTimeUnixNano: nanos(s),
            endTimeUnixNano: nanos(e),
            attributes: attrs({ ...a, ...common }),
            status,
          });
        });
      const v = sessions.get(sid)!;
      const resource = { "service.name": HOSTS[v.host]?.service ?? v.host, "service.version": v.version ?? null };
      fs.writeSync(
        fd,
        dumps(
          {
            resourceSpans: [
              { resource: { attributes: attrs(resource) }, scopeSpans: [{ scope: { name: SCOPE }, spans: out }] },
            ],
          },
          { ascii: false },
        ) + "\n",
      );
      n += out.length;
    }
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  return n;
}
