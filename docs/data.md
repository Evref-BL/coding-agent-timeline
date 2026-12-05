# The page's data

A page of the timeline holds its data as JSON, packed (gzip, then base64) in
its `<script type="text/plain" id="data">` element. The build writes it, the
page reads it, an export writes it again for its own range, and `open` reads
it from a page someone sent.

## The contract

`lib/data.ts` is the data's contract: a [Zod](https://zod.dev) schema whose
descriptions say what each field means. The build's and the page's types are
read off it, and [`data.schema.json`](data.schema.json) is its JSON Schema,
which `npm run schema` writes from it.

Its shape, in short:

- `v` is the data's version, 2.
- Times are whole seconds from `t0`, itself in seconds since 1970.
- Strings that repeat are kept once, in a list, and named by their index in
  it: `projects`, `tools`, `details`, `failPats`, `failMsgs`, `repos`.
- A tool call is 8 integers in the flat list `calls`, a failure 4 in `fails`,
  and a call tied to a resource 3 in its resource's `calls`.
- An index that may point at nothing is -1.
- A plugin's data sits under its name in `plugins`: its kinds of call and its
  resources.
- A report adds `report`, `evidence`, `depth`, `span`, `id` and `left`; an
  export adds `span`, `id`, `left` and `init`, the view it opens on.

## What is checked

Beyond what the schema says, each index points inside its list, the flat
lists hold whole groups, a call's duration is 0 or more and its flags 0 to 15,
and each resource key is one plugin's.

- The build checks the data it made before it writes the page.
- `open` refuses a page whose data is not what the page reads, and names the
  first fields that are not, each with what was expected.
- `--reuse` says what is wrong with a `.data.json` that is not, before it
  writes the page.
- The page shows a message instead of drawing data of another version.

Fields the contract does not name are let through, and the page ignores them.
The build and the page write none: the tests check that what they write reads
back whole.

## Changing it

A field is added to the schema with its description, then `npm run schema`
rewrites `data.schema.json`. A field that pages built before it do not hold
is optional, and keeps the version. A change that the page of an earlier
version would read wrong takes a new version.
