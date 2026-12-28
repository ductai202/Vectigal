# Web console

Angular application for administrators, in English and Vietnamese, with a light, a dark, and an automatic look. It covers tenants, projects, keys, limits, usage, members, routing with its versions, prompts with versions and percentage rollouts, evaluation uploads and comparisons, the audit log, and the lookup of one request ([design](../docs/architecture/console-and-prompts.md)).

It has no server of its own. The control plane serves its files and signs people in. No token ever reaches the browser ([ADR-0024](../docs/adr/0024-console-sign-in.md)).

## Try it

```sh
python deploy/compose/up.py
```

Then open `http://localhost:18090`. The accounts are in [`dex.yaml`](../deploy/compose/dex.yaml), and their password is in `deploy/compose/.console-password`.

## Work on it

You need the version of Node.js in [`package.json`](package.json).

| Command | What it does |
| --- | --- |
| `npm ci` | Installs the packages |
| `npm test` | Tests of functions and components, without a browser |
| `npm run build` | Writes `dist`, which the image of the control plane takes |
| `npm run format` | Formats the code. `npm run check` only looks |
| `npm run types` | Writes [`schema.d.ts`](src/app/api/schema.d.ts) from the [published contract](../contracts/openapi/admin.v1.json). CI fails if it is old |
| `python ../tests/console/run.py` | Starts the whole system, and uses the console in Chrome. First run `npm ci` in `tests/console` |

## Where things are

| Folder | Content |
| --- | --- |
| `src/app/api` | The only place that calls the server. Addresses, bodies, and answers have the types of the contract |
| `src/app/core` | Who is signed in, language, look, and lists with several pages |
| `src/app/pages` | One file for each screen, with its dialogs |
| `src/app/ui` | Parts that several screens use |
| `src/styles.css`, `src/tokens.css` | All styles. The [drawings](../docs/design/console/README.md) use the same tokens |

## Rules

- **No inline styles or scripts.** The security policy of the page refuses them.
- **Every text is in [`texts.ts`](src/app/core/texts.ts),** in both languages. A missing one stops the build.
- **Money is a whole number of micro-USD.** Only `Language.money` makes text of it.
- **A request is never repeated by itself.** A lost answer does not mean that nothing happened.
- **A conflict is shown.** After `412` the form keeps what was typed, and the person decides. New forms use [`Saving`](src/app/core/saving.ts) for this.
- **Hidden buttons are only comfort.** The server checks each request.
- **A new key is only in `KeyReady`,** and is gone with that dialog.

The fonts are Overpass and Overpass Mono, under the SIL Open Font License. Their license is in the build.
