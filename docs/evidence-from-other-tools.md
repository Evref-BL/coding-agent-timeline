# Evidence from other tools

A session's report says what the machine runs: the system, the processor and
the agent's version. A tool that ran in the session knows more of itself,
such as its version, what it made and its logs, and gives it to the report as
evidence. The timeline names no tool: it takes what it is given, under the
name of the tool that gives it.

## The evidence

Evidence is JSON: the tool's name, and sections, each a title with either
facts, label and value, or a log's text.

```json
{
  "source": "lab-tools",
  "sections": [
    { "title": "Versions", "facts": [["lab-tools", "2.0.1"], ["Runtime", "22.15.0"]] },
    { "title": "Debug log", "text": "Error: …" }
  ]
}
```

The report blanks it as it blanks the rest: the home folder reads `~`, and
strings shaped like secrets, emails, the user's name and the machine's are
blanked. Facts are always in the report. Logs are the `logs` part, which the
export leaves out until it is ticked, since a log can print the user's data:
put a log where it says what went wrong, cut to the entries that tell it.

## From the command line

`--evidence FILE` reads the evidence from a file, and may be given again:

```sh
npx @evref-bl/coding-agent-timeline report --session latest --evidence lab-tools.json
```

Use it for what a tool knows without knowing the session, such as its
versions.

## As a tool's own report command

A Node tool gives evidence about the session itself, such as the logs it
wrote while the session ran, through the package's `report` function. It is
the report command, with the tool's name for it and the tool's evidence:

```js
import { report } from "@evref-bl/coding-agent-timeline";

process.exitCode = await report(process.argv.slice(2), {
  command: "lab-tools report",
  evidence: async ({ cwd, start, end }) => ({
    source: "lab-tools",
    sections: [{ title: "Debug log", text: await logsBetween(cwd, start, end) }],
  }),
});
```

- `argv` takes the same options as `coding-agent-timeline report`, and
  `--help` and its messages name the command `command`.
- `evidence` is evidence, or a function answering it, or a list of either. A
  function is called once the session is picked, with the folder it ran in,
  its range, `start` and `end` in seconds since the epoch, narrowed by
  `--from` and `--to`, and `resources`: what the session's calls used, by
  plugin and kind, such as `{ pharo: { images: ["dev"] } }`. One that
  throws, or answers what is not evidence, leaves why in the report, and the
  report is still written.
- `plugins` names the timeline's plugins to build in when `--plugin` names
  none, such as `["pharo"]`. Your command reads no `config.json`: the folder
  it runs in may hold another tool's.
- `folder` names the folder the page is written to, as `report-<id>.html`,
  instead of the current one, which may be the user's checkout: the page
  holds their prompts. It is made if missing. `--out FILE` still writes the
  page there.
- It answers the exit status: 0, 1 when the report could not be built, 2 for
  a mistake in the arguments. It rejects only on an error nobody foresaw,
  which is a bug to report.

To check what a report holds, such as in the tool's tests, `pageData` reads
the data of a report or page file as the page does. It reads every packing a
page of the same data version holds, and throws an error that says why a
file is not read:

```js
import { pageData } from "@evref-bl/coding-agent-timeline";

const { evidence } = pageData("report-aaaa1111.html");
```

The data follows [the page's contract](data.md); `evidence` holds the
report's sections, its own first.

A page holds its texts as they were written. To show them to someone else,
blank them first as a report's are, with `redacted`:

```js
import { pageData, redacted } from "@evref-bl/coding-agent-timeline";

const { prompts } = redacted(pageData("timeline.html"));
```

## Sharing by a link

A tool can share what it shows as the page does: `share` encrypts it, has a
service keep it, and answers a link. The service's page opens it with `opened`:

```js
import { share, stopSharing } from "@evref-bl/coding-agent-timeline/share";

const { link, stop } = await share("https://shares.example.org", { calls });
await stopSharing({ link, stop });
```

The service is `@evref-bl/coding-agent-timeline/share/service`, a Cloudflare
Worker that you deploy with a page of your own:
[share/](../share/README.md#with-a-page-of-your-own) says how. `share` blanks
nothing: blank what you give it first.
