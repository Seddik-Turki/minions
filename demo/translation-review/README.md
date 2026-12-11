# Review translated UI strings with Minions

A build can pass every placeholder check while a button tells the user to delete a note instead of moving it. This example gives two workers separate locale files and the UI context that determines what each string means. Each locale contains three entries from the six-key English file.

From a Minions checkout with a verified worker, paste this into Codex or Claude Code:

```text
Use Minions to review the translated UI strings in demo/translation-review.
Start two background delegations. Give each worker en.json and just its own locale file, using the full project-relative paths. In these files each key identifies a UI message and its value is the displayed text. Keep this README out of the worker inputs.

French (fr.json): debug.block is the name of a variable scope in a debugger; note.move moves an existing note into a folder; chat.attach attaches the already selected file to a conversation.
Estonian (et.json): sidebar.notebooks labels collections of notes; sync.disable turns synchronization off; note.open opens the named note.

Ask each worker to review every key present in its locale file. Return the key, whether the meaning is preserved, changed or uncertain, and the reason. Quote both the English string and its translation, with the file and line for each. Preserve placeholders verbatim.
Collect both results. Check each quotation and line against the supplied files. Show the maintainer the changes and uncertainties for bilingual review. Identify any locale whose worker failed. Leave the translations unchanged.
```

<details>
<summary>Compare the results with the fixture</summary>

| Locale | Key | Expected review |
| --- | --- | --- |
| French | `debug.block` | Flag. “Bloquer” is the action of blocking. The UI names a scope. |
| French | `note.move` | Flag. “Supprimer” means delete. The source action moves the note. |
| French | `chat.attach` | Accept. The selected file is attached to the conversation. |
| Estonian | `sidebar.notebooks` | Flag. “Sülearvutid” means laptop computers. The heading refers to collections of notes. |
| Estonian | `sync.disable` | Flag. “Luba” enables synchronization. The source turns it off. |
| Estonian | `note.open` | Accept. The action and the `{name}` placeholder are preserved. |

</details>

## Review only selected keys

From the checkout, extract the same keys from the source and locale. Save the two outputs as UTF-8 JSON and give only those files to the worker.

```sh
node bin/free-sidekick.mjs locale-entries demo/translation-review/en.json debug.block note.move > source-packet.json
node bin/free-sidekick.mjs locale-entries demo/translation-review/fr.json debug.block note.move > french-packet.json
```

Each packet records the original file name, SHA-256 of its bytes, and the requested entries in order. Ask the worker to quote the values and use the original `keyLine`, `valueLine` and `endLine` fields for citations. For an array, `valueLine` locates the opening bracket and `formLines` locates each translated string in order. An absent key has `missing: true`. Dots in keys are literal. This command reads top-level JSON strings and arrays of translated forms locally. Pass just the filenames and keys you intend to share.

### Select a module in nested JSON

When several modules use a key such as `open`, select the containing object first. For example, from a VS Code localization checkout with Minions on your PATH:

```sh
free-sidekick locale-entries-in i18n/vscode-language-pack-fr/translations/main.i18n.json /contents/vs~1platform~1dialogs~1electron-main~1dialogMainService open
```

The object path uses JSON Pointer escaping: `~1` means a literal slash in a member name and `~0` means a tilde. Trailing arguments are literal message keys. The packet records the pointer, the original catalog digest and the original physical lines. An unknown module fails before printing a packet. A missing message inside a known module appears as `missing: true`. At the pinned revision, the dialog module’s `open` reads “Ouvrir” and a different module uses “&&Oui” for the same key. [Dialog module](https://github.com/microsoft/vscode-loc/blob/c5fead91906ffa561c9d217230da3217530f57bb/i18n/vscode-language-pack-fr/translations/main.i18n.json#L5294-L5295) · [App module](https://github.com/microsoft/vscode-loc/blob/c5fead91906ffa561c9d217230da3217530f57bb/i18n/vscode-language-pack-fr/translations/main.i18n.json#L13246-L13254)

### Select a gettext PO message

For a UTF-8 PO file, pass the exact English message ID. For example, from a Joplin checkout with Minions on your PATH, run:

```sh
free-sidekick po-entry packages/tools/locales/fr_FR.po "%d connection"
```

The output includes the source reference, comments and flags attached to the active entry, its context, singular and plural IDs, and each translation present in the file. Each field includes its decoded text and inclusive physical line range. The SHA-256 identifies the original file bytes. When several entries share an ID, add `--context "menu"` or `--no-context` for the entry without a context. Missing and ambiguous selections exit with an error before printing a packet. Review references and translator comments before sharing the packet. Keep your project's normal gettext validation in CI. [Pinned Joplin example](https://github.com/laurent22/joplin/blob/90c26416da4949c7d7fd4ada9c6018dc3ac9b117/packages/tools/locales/fr_FR.po#L148-L152)

**Try it on your project.** Pick a small set of changed keys, keep the source and locale files at the same revision, and replace the paths and UI descriptions in the prompt. Tell the worker how your catalog stores translations. In the Joplin example below, the key is the English message and the array contains translated forms. Run your existing key and placeholder checks first. Ask a bilingual reviewer to decide wording changes, especially when the worker lacks screen context. For private strings, request local-only delegation with `onlyRoute: "local"`.

For a real example, compare Joplin's English heading and Estonian string with the issue report. [Pinned locale entry](https://github.com/laurent22/joplin/blob/90c26416da4949c7d7fd4ada9c6018dc3ac9b117/packages/lib/locales/et_EE.json#L1947-L1949) · [Joplin issue](https://github.com/laurent22/joplin/issues/16832)
