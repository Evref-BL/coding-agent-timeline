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
{"scope":{…},"total":{"sessions":2,"turns":2,"calls":2,"failed":2,"secs":2,"starts":{"known":0,"unknown":2}},
 "rows":[{"calls":2,"failed":2,"secs":2,"starts":{"known":0,"unknown":2},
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
{"scope":{…},"total":{"sessions":2,"turns":2,"calls":3,"failed":0,"secs":277.6,
                      "starts":{"known":2,"unknown":1,"beforeStart":200.6,"afterStart":42}},
 "rows":[{"calls":2,"failed":0,"secs":77,"starts":{"known":1,"unknown":1,"beforeStart":0.2,"afterStart":41.8},
          "tool":"mcp__scales__weigh","example":"claude:5a1e0001-0000-4000-8000-000000000001/toolu_01pears"},
         {"calls":1,"failed":0,"secs":200.6,"starts":{"known":1,"unknown":0,"beforeStart":200.4,"afterStart":0.2},
          "tool":"mcp__scales__reset","example":"claude:5a1e0002-0000-4000-8000-000000000002/toolu_01reset"}]}
```

`example` is each tool's longest call. The two tools took long for different
reasons:

- `reset` waited 200.4 seconds before the host noted its start. Its result
  came 0.2 seconds after. A faster `reset` would save nothing. Open the turn
  with `show`, and look for what ran or was asked at that time.
- One `weigh` started at once, and its result came 41.8 seconds later. That
  is the tool's work, and what the host did around it.
- The start of the other `weigh` is not known. Do not count its 35 seconds on
  either side.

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
- **Seconds are added call by call.** Calls made at once overlap: their sum is
  not time on the clock.

## Now, and not before

These commands read what the hosts have written, so they tell of the past. To
see which calls run at this moment, open [the live page](live-page.md). To see
past sessions on a timeline, [`page`](agent-access.md#page) takes the same
homes.
