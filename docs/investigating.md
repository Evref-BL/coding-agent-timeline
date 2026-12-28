# Finding what failed and what took long

This page follows one investigation, on invented sessions of an invented
shop. The person uses two profiles of Claude Code, each with a home of its
own: `~/.claude` and `~/.claude-shop`. They ask an agent: which tools failed
us, and where did the time go? [Agent access](agent-access.md) describes each
command.

## 1. Choose the sessions

```sh
coding-agent-timeline sessions --claude-home ~/.claude --claude-home ~/.claude-shop --claude-home ~/.claude-old
```

```json
{"scope":{"dir":"/Users/x/work/shop","sessions":2,
          "homes":[{"home":"/Users/x/.claude","sessions":1},
                   {"home":"/Users/x/.claude-old","sessions":0,"error":"absent: there is no such folder"},
                   {"home":"/Users/x/.claude-shop","sessions":1}]},
 "sessions":[{"ref":"claude:5a1e0002-0000-4000-8000-000000000002","project":"shop","title":"Clear the scales", …},
             {"ref":"claude:5a1e0001-0000-4000-8000-000000000001","project":"shop","title":"Weigh the pears and save the total", …}],
 "more":0}
```

Read `scope` before the rest. It says which sessions the answer is about:

- `homes` names each home of Claude Code that was read, with its sessions,
  whatever their folder. `error` says why a home, or a part of it, was not
  read: here, the third one does not exist.
- Without `--claude-home`, only the home Claude Code uses here is read, and
  `scope` has no `homes`. The work of another profile is then missing, and
  nothing says so.
- Give the same homes, `--since` and `--until` to each command. The next
  commands leave the homes out to be short.

## 2. Find what failed

```sh
coding-agent-timeline calls --failed --by pattern --by tool
```

```json
{"scope":{…},"total":{"sessions":2,"turns":2,"calls":2,"failed":2,"secs":2,"ran":2,
                      "starts":{"known":0,"unknown":2,"overlapped":0,"alone":2,"aloneSecs":2}},
 "rows":[{"calls":2,"failed":2,"secs":2,"ran":2,"starts":{"known":0,"unknown":2,"overlapped":0,"alone":2,"aloneSecs":2},
          "pattern":"Error: no such field: total","tool":"mcp__scales__save",
          "example":"claude:5a1e0002-0000-4000-8000-000000000002/toolu_01save"}]}
```

One failure came twice, once in each profile. `example` is its newest call:

```sh
coding-agent-timeline show claude:5a1e0002-0000-4000-8000-000000000002/toolu_01save
```

`show` gives the turn around the call. The item with `"at":true` is the call:

```json
{"ref":"toolu_01save","t":"10:04:00","who":"agent","call":"mcp__scales__save","args":"{\"total\": 0}",
 "result":"Error: no such field: total","error":true,"secs":1,"at":true}
```

The agent gave a field that the tool does not have. `resolve`, with the same
reference, gives the transcript's file and line, to read the record itself.

## 3. Find what took long

```sh
coding-agent-timeline calls --slow --by tool
```

```json
{"scope":{…},"total":{"sessions":2,"turns":2,"calls":3,"failed":0,"secs":277.6,"ran":46,
                      "starts":{"known":2,"unknown":1,"beforeStart":200.6,"afterStart":42,
                                "overlapped":31,"alone":0,"aloneSecs":0}},
 "rows":[{"calls":2,"failed":0,"secs":77,"ran":45.8,
          "starts":{"known":1,"unknown":1,"beforeStart":0.2,"afterStart":41.8,"overlapped":31,"alone":0,"aloneSecs":0},
          "tool":"mcp__scales__weigh","example":"claude:5a1e0001-0000-4000-8000-000000000001/toolu_01pears"},
         {"calls":1,"failed":0,"secs":200.6,"ran":0.2,
          "starts":{"known":1,"unknown":0,"beforeStart":200.4,"afterStart":0.2},
          "tool":"mcp__scales__reset","example":"claude:5a1e0002-0000-4000-8000-000000000002/toolu_01reset"}]}
```

Read `ran` to say which tool is slow, not `secs`: the rows come in its order.
`secs` holds what the calls waited for, and `ran` only the time they ran.
`example` is the call of each row that ran longest. The two tools took long
for different reasons:

- `reset` waited 200.4 seconds before the host noted its start. Its result
  came 0.2 seconds after. A faster `reset` would save nothing. Open the turn
  with `show`, and look for what ran or was asked at that time.
- One `weigh` started at once, and its result came 41.8 seconds later. That
  is the tool's work, and what the host did around it.
- The start of the other `weigh` is not known. Other calls of its session
  overlap 31 of its 35 seconds, so these may be their work, not its own. Its
  `ran` counts the other 4.

To leave out the calls that only waited, ask with `--ran` in place of
`--slow`. To see the calls of one tool, the one that ran longest first, list
them:

```sh
coding-agent-timeline calls --ran --tool mcp__scales__weigh --order ran
```

To find who waited, rank by the whole time instead, with `--slow --order secs`.

## Find what fills the context

Ask how large each tool's answers were:

```sh
coding-agent-timeline calls --sizes --by tool --limit 1
```

```json
{"scope":{…},"total":{"sessions":2,"turns":2,"calls":14,"failed":0,"secs":31.2,"ran":31.2,
                      "sizes":{"answers":14,"median":310,"max":48210,"sum":61044}},
 "rows":[{"calls":9,"failed":0,"secs":20.4,"ran":20.4,"sizes":{"answers":9,"median":290,"max":48210,"sum":52100},
          "tool":"mcp__scales__weigh","example":"claude:5a1e0001-0000-4000-8000-000000000001/toolu_01pears"}],"more":3}
```

Sizes are in characters of text. `example` is the call with the largest
answer. Here one call of `weigh` answered most of what the tool answered.

Before any call, the context already holds the host's instructions, the
tools' descriptions and the prompt. The first request of a session says how
many tokens they take, in `context`:

```sh
coding-agent-timeline cost --session REF --by request --order time --limit 1
```

To follow the use of a skill or of an MCP server over time, count its calls:

```sh
coding-agent-timeline calls --tool Skill --args pear-tasting --by day
coding-agent-timeline calls --tool 'mcp__scales__*' --by week
```

## Find a command you ran before

An agent often needs a command it ran earlier, as it was. Ask for the calls
whose arguments hold its words:

```sh
coding-agent-timeline calls --tool Bash --args "weigh pears" --limit 5
```

```json
{"scope":{…},"total":{"sessions":1,"turns":1,"calls":1,"failed":0,"secs":3.2,"ran":3.2},
 "calls":[{"ref":"claude:5a1e0001-0000-4000-8000-000000000001/toolu_01run","t":"2026-12-14T09:20:00+00:00",
           "tool":"Bash","about":"Weigh the pears on the test scales",
           "args":"…=/work/shop/scales ./weigh.sh --kind pears --unit gram --out $S/pears.json | tail -5","secs":3.2}]}
```

`about` is what the agent said the call is for, and `args` shows the command
around the words. `show` gives the command whole, in `input`:

```sh
coding-agent-timeline show claude:5a1e0001-0000-4000-8000-000000000001/toolu_01run
```

```json
{"ref":"toolu_01run","t":"09:20:00","who":"agent","call":"Bash","args":"S=/work/shop/scratch; cd $S && …",
 "input":{"command":"S=/work/shop/scratch; cd $S && SCALES=/work/shop/scales ./weigh.sh --kind pears --unit gram --out $S/pears.json | tail -5",
          "description":"Weigh the pears on the test scales"},
 "result":"pears: 1240 g\n","secs":3.2,"at":true}
```

- Where the command is longer than the answer allows, it is cut, and
  `left.size` is the `--size` that shows it whole.
- To see how large a tool's answers were, or which tools a session lost, see
  [`calls`](agent-access.md#calls) and [`events`](agent-access.md#events).
- Add `--all`, or `--project NAME`, where the command ran in another folder.

## Find when the tools went away

An agent may stop using a tool because the host took it away. Ask which
sessions lost it:

```sh
coding-agent-timeline events --kind tools-lost --tool "mcp__scales__*" --by session
```

```json
{"total":3,"rows":[{"events":2,"session":"claude:5a1e0002-0000-4000-8000-000000000002",
                    "example":"claude:5a1e0002-0000-4000-8000-000000000002/5a1e0002-u024"},
                   {"events":1,"session":"claude:5a1e0001-0000-4000-8000-000000000001",
                    "example":"claude:5a1e0001-0000-4000-8000-000000000001/5a1e0001-u040"}]}
```

`example` is each session's newest loss. `show` opens it, with what the agent
did next, and `events --session REF` lists when the tools went and came back.
See [the tools an agent lost](agent-access.md#the-tools-an-agent-lost).

## What the times cannot say

- **A call's seconds run from its request to its result.** `beforeStart` and
  `afterStart` split them at the start that the host noted.
- **No record says what a call waited for.** It may be the person's
  permission, another call, or the host itself.
- **The start is the host's note, not the server's.** The records do not say
  when a server received the call, nor how long it worked.
- **A start that is not known is not a wait of 0.** Only Claude Code notes
  starts, only in its recent versions, and not of every call. A note that
  contradicts the call's other records proves nothing, and counts as unknown.
  `starts` counts both, so say how many calls a claim rests on.
- **`overlapped` is not a wait.** It says that another call of the session was
  open at the same time. The two may have worked side by side, or one after
  the other.
- **Seconds are added call by call.** Calls made at once overlap: their sum is
  not time on the clock.

## Now, and not before

These commands read what the hosts have written, so they tell of the past. To
see which calls run at this moment, open [the live page](live-page.md). To see
past sessions on a timeline, [`page`](agent-access.md#page) takes the same
homes.
