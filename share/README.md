# The service behind Copy a link

It keeps what the page's **Copy a link** shares, encrypted, and serves the page
that opens the links. It is a [Cloudflare Worker](https://developers.cloudflare.com/workers/),
which the free plan can run.

- `service.ts` keeps each thing shared under a name, for 90 days or until it is
  stopped. The link holds the key after its `#`, which browsers do not send, so
  the service cannot read what it keeps.
- `site/` is the page that reads the link, gets what it names and shows it.
- `../browser/share.ts` is the other side, in the page: it encrypts, sends and
  stops.

## Run your own

You need Node.js 22.19 or later, and a Cloudflare account. Install the packages
of the repository, then those of this folder:

```sh
npm ci
cd share
npm ci
```

Try it on your machine, then deploy it:

```sh
npm start
npx wrangler login
npm run deploy
```

`npm run deploy` runs the tests first, and prints the service's address. Put
that address in the `config.json` of your page:

```json
{ "share": "https://timeline.<your subdomain>.workers.dev" }
```

`wrangler.jsonc` holds the service's name, which starts its address, and how
much an address may share in a minute.

## Deploy it with each release

The page of the service is the viewer of the release that deployed it. A link
made by a newer page may hold what an older viewer does not know, such as a
film. So this repository deploys its service again after npm publishes each
release, in `publish.yml`. For that, the repository has:

- a repository variable `CLOUDFLARE_ACCOUNT_ID`, the account's ID, which
  `npx wrangler whoami` prints;
- an environment `share` that allows only tags `v*`, with a secret
  `CLOUDFLARE_API_TOKEN`: a Cloudflare API token from the "Edit Cloudflare
  Workers" template, for that account only.

## Stop a link that someone reports

Make a secret, keep it in your password manager, and give it to the service
once. It then stops any link:

```sh
node -p "crypto.randomUUID()"
npx wrangler secret put OPERATOR
OPERATOR=<the secret> npm run remove -- <the link>
```

## With a page of your own

A tool that shares something else runs the same service with its own page.

- `service.ts`: `export { default, Kept } from "@evref-bl/coding-agent-timeline/share/service";`
- `wrangler.jsonc`: as here, with another `name` and another `namespace_id`.
- The page: `opened(location.hash.slice(1))`, from
  `@evref-bl/coding-agent-timeline/share`, answers what was shared. Anyone can
  share something, so check it before you show it.
