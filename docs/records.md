# Records files

A records file holds one session of a coding agent, as JSON lines. The
timeline reads such files as it reads this machine's transcripts, so a tool
whose sessions the timeline does not know writes them, from whatever it has,
and gets the page and the commands:

```sh
coding-agent-timeline --records sessions/            # the timeline
coding-agent-timeline cost --records sessions/       # what an agent asks
coding-agent-timeline mcp --records sessions/        # the same, as MCP tools
```

`--records` names a folder, read with those under it, or one `.jsonl` file.
Its sessions are read instead of this machine's. The commands that answer an
agent, `page`, `mcp` and the timeline itself take it.

## A file

```json
{"type":"session","contract":"1.0","producer":{"name":"my-tool"},"host":"my-agent","id":"s1","project":"shop","covers":["message","call","result"]}
{"type":"message","t":1796119200,"role":"user","text":"Fix the price list"}
{"type":"call","t":1796119204.5,"id":"c1","name":"shell","input":{"command":"npm test"}}
{"type":"result","t":1796119209,"call":"c1","outcome":"ok"}
{"type":"message","t":1796119212,"role":"agent","text":"Fixed."}
```

The first line is the session. Each other line is a record, in the order
they were written: a `turn`, a `message`, a tool `call`, its `start` and its
`result`, a model request's `usage`, a `compaction`, an `api-error`, the `tools` it has, or a `link` to a pull
request. [`records.schema.json`](records.schema.json) describes the fields of
each line, and which are required.

- **What happened, not what it means.** A file holds no turn's cost, no
  count, and no pull request a call worked on: the timeline makes those of the
  records, the same way for every source.
- **What is not known is left out.** A field left out is unknown. `0`, `false`
  and `""` are what the source recorded.
- **`covers` names the types of record the source can tell of.** With `usage`
  in it and no `usage` record, the session made no model request. Without it,
  its cost is unknown, and the timeline says so.
- **`partial` names the types of record the file may hold only some of**, as
  `usage` where the host kept some requests' tokens to itself. Each stays
  unknown, though the file holds some, even where `covers` names it. Without
  `partial`, a type the file holds counts as told whole, whatever `covers`
  says. `partial` is in the contract since 1.3.
- **A session's id is its own**, whatever its host: two files whose sessions
  have one id are one session, and only the first is read. Where a host
  numbers its sessions, put its name before the number. It is made of letters,
  digits, `_` and `-`, and references name the session by it, as
  `my-agent:s1`.
- **The ids of records are the source's own.** A call without one, or with one
  that an earlier call has, is named by its line, as `my-agent:s1/line-3`. So
  is a record of `tools` without one. A reference can name an id made of letters, digits, `_`, `.` and `-`.
- **Times are in seconds since 1970**, with their fraction. Each record has
  one.
- **A request's `usage` comes before the calls the request made**, and each
  of those before the next request's `usage`: the timeline tells from that
  order which calls a request made. In a file of the host `codex` it comes
  after them, as Codex writes it.
- **A subagent's records** have its id in `agent`. The result of the call that
  started it names it in `subagent`. The result of a call that started a
  workflow names its `run`, as each of its agents does in the session's
  `subagents`.
- **A call's `start`** (since 1.4) says when its host noted that it started
  the call, which it names by its id in `call`. It may stand before the call's
  own line. `covers` proves nothing of it: how long a call without one waited
  is not known. The timeline writes no start that the session's records
  contradict. See [a call's start](agent-access.md#a-calls-start).
- **A record of `tools`** (since 1.5) says what the host told the agent of the
  tools it can call: those it has in `added`, which may name one told of
  before, those taken away in `removed`, and the servers not reached in
  `failed`. Where the file leaves out what the host had told an agent before,
  as a file of a part of a session or of a fork does, the agent's first such
  record gives it in `before`, all in one: without it, a tool that comes back
  reads as one the agent always had. See
  [the tools an agent lost](agent-access.md#the-tools-an-agent-lost).
- **A result whose host does not tell how its command ended**, as when the
  host stopped waiting for it, says `untold: true` (since 1.3): a check it
  ran is unclear.
- **A fork** names its session in `fork`, and holds its own records alone.
- **A file that holds part of a session** gives each of the person's prompts
  its number in the whole session, in `n`, so that a reference such as
  `my-agent:s1/#4` names the same prompt in it.
- **A request's tokens are counted once:** `input` holds those neither read
  from the cache nor written to it. A source whose input count includes them,
  as OpenAI's API and OpenTelemetry's conventions do, takes them out.

## What the timeline says of partial data

A page shows as not recorded each figure of a session that its source does not
tell, such as its cost or its failed calls. The commands name what is missing
in `lacks`, in their answer's `scope`: a type of record, such as `usage`, or a
field that none of a session's records has, such as `usage.cacheRead`.
`compare` counts in each measure only the work that has it. A filter on an
unknown number, such as `cost:<1`, keeps none of those sessions.

A cost needs each request's `model`, `input` and `output`. Where a source
tells those and nothing of the cache, the cost is counted from them, and
`lacks` names what it was counted without.

A file that holds no session is left, and so is a line that does not follow
the contract: `warnings` says which, and why.

## Writing this machine's sessions

```sh
coding-agent-timeline records --project shop --out sessions/
```

`records` writes the sessions in scope, one file each, as
`sessions/<host>/<id>.jsonl`: each session whole, or with `--since` and
`--until` only its records in that window. It takes the scope the other commands take:
`--all`, `--project`, `--session`, `--filter`, `--since` and `--until`. The
files give the pages and answers that the transcripts give, so sessions of
several machines can be gathered in one folder. Two things differ:

- `sessions` gives a session's last record as its `end`, not its transcript's
  last change.
- A title that a fork copied is its own.

They hold everything the transcripts hold, with nothing blanked: prompts,
answers, file contents and paths. Send them only to whom you would send the
transcripts.

## Names in OpenTelemetry

Where the [GenAI conventions](https://github.com/open-telemetry/semantic-conventions-genai), v0.1.0,
name the same thing:

| Record                                     | Attribute                                                                       |
| ------------------------------------------ | ------------------------------------------------------------------------------- |
| session `id`                               | `gen_ai.conversation.id`                                                        |
| `agent`                                    | `gen_ai.agent.id`                                                               |
| call `id`, `name`, `input`                 | `gen_ai.tool.call.id`, `gen_ai.tool.name`, `gen_ai.tool.call.arguments`         |
| result `content`                           | `gen_ai.tool.call.result`                                                       |
| usage `response`, `model`                  | `gen_ai.response.id`, `gen_ai.response.model`                                   |
| usage `input` + `cacheRead` + `cacheWrite` | `gen_ai.usage.input_tokens`                                                     |
| usage `cacheRead`, `cacheWrite`            | `gen_ai.usage.cache_read.input_tokens`, `gen_ai.usage.cache_write.input_tokens` |
| usage `output`, `reasoning`                | `gen_ai.usage.output_tokens`, `gen_ai.usage.reasoning.output_tokens`            |

## Versions

`contract` is the version a file follows, `MAJOR.MINOR`. A minor version only
adds: optional fields, types of record, values. The timeline reads any minor
version of the major version it knows, and counts what it does not know. Any
other change is a new major version, which an older timeline refuses, saying
so.
