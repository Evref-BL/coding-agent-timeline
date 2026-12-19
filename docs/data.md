# The page's data

A page of the timeline holds its data as JSON, packed in its
`<script type="text/plain" id="data">` element: gzip, seven bits a
character. The build writes it, the page reads it, an export writes it again
for its own range, and `open` reads it from a page someone sent, older
pages' gzip in base64 too.

## The contract

`lib/data.ts` is the data's contract: a [Zod](https://zod.dev) schema whose
descriptions say what each field means. The build's and the page's types are
read off it, and [`data.schema.json`](data.schema.json) is its JSON Schema,
which `npm run schema` writes from it. What the page checks itself, the
version and the shapes of ids and keys, is in `lib/data-rules.ts`, which the
contract and the page both import: the page holds none of Zod.

Its shape, in short:

- `v` is the data's version, 2.
- Times are whole seconds from `t0`, itself in seconds since 1970. Each is a
  date the page can show and draw: within 10^11 seconds of `t0`, about 3,000
  years, and a call's start within 2^31 - 1 seconds, as the page holds it in
  32 bits.
- Strings that repeat are kept once, in a list, and named by their index in
  it: `projects`, `tools`, `details`, `failPats`, `failMsgs`, `repos`.
- A tool call is 8 integers in the flat list `calls`, a failure 4 in `fails`,
  a file a call touched 3 in `touches`, its path in `details`, and a call
  tied to a resource 3 in its resource's `calls`.
- An index that may point at nothing is -1.
- A plugin's data sits under its name in `plugins`: its kinds of call and its
  resources.
- Elements keep the ids their sources give them, which references are made
  of: a session's whole id, `uid`, after its host, `host`, `codex`, `copilot`
  or `antigravity`, and none for Claude Code; a prompt's and a subagent's prompt's
  record id, `id`; a subagent's id, the third item of its `agents` entry; and,
  in a report and a page that `page` writes, each call's id, in `callIds`.
- A session's prompts its person sent are numbered from 1 in its whole
  transcript, whatever window the data shows of it: a prompt's `n`, and the
  session's `np`, how many it holds. A subagent's prompts are numbered from 1
  in their subagent.
- A report adds `report`, `evidence`, `depth`, `span`, `callIds`, `id` and
  `left`; an export adds `span`, `id`, `left` and `init`, the view it opens
  on, its markers with their anchors and comments. A page that `page` writes
  adds `span`, `id`, `callIds` and `init.markRefs`, the references it marks
  as it first opens, and `depth` with `--depth`.

## What is checked

Beyond what the schema says, each index points inside its list, a fork comes
after the session it came from, the flat lists hold whole groups, a call's
duration is 0 or more and its flags 0 to 2047, 0 to 15 where the data has
no `checkKinds`, a check's kind and result only with its check bit, and
each resource key is one plugin's.

The contract reads data two ways. Strictly, as the build writes it: the tests
check that the build's data and the page's exports keep to it, and the JSON
Schema is made from it. Leniently, as data from elsewhere: text that is only
shown, such as a title or a prompt, reads as empty when it is not a string;
what keeps the page whole (indexes, ids, URLs, keys, times) is as strict.

- The build checks the data it made, says what the page would read wrong in
  it, and writes the page all the same, as that data comes from records the
  user cannot fix. Text that is not a string is written empty.
- `--reuse` does the same with `.data.json`.
- `open` refuses a page whose data the page would read wrong, and names the
  first fields, each with what was expected. It says which text is not a
  string, and writes it empty. It writes the data as it read it: what the
  contract does not name is left out.
- A report that 0.2.0 or 0.3.0 made with `--from` or `--to` alone holds no
  time for the other end of its range: `open` gives it the session's start or
  end, with the margin the build gives.
- The page shows a message instead of drawing data of another version.

A reader of the JSON Schema lets through fields it does not name. The build
and the page write none: the tests check that what they write reads back
whole.

## Changing it

A field is added to the schema with its description, then `npm run schema`
rewrites `data.schema.json`. A field that pages built before it do not hold
is optional, and keeps the version. A change that the page of an earlier
version would read wrong takes a new version.
