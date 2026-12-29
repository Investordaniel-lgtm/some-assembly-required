# Some Assembly Required

An elf follows your README on a brand new computer and shows where it breaks.

READMEs rot. They work on the author's machine, which already has everything installed.
This agent runs the README's commands somewhere that doesn't, on every push.

Built for Fly.io Hack-mas 2026.

## What it does

1. You push to GitHub. A webhook wakes `elf-main`.
2. The elf reads the README through a Sprites GitHub connector.
3. It creates a brand new Sprite, runs each shell command in order, then deletes the Sprite.
4. It reports the first step that failed, the missing tool if there is one, and the last commit that passed.
5. If the repo is yours, it files a GitHub issue.

## How it is kept safe

- README commands never run on `elf-main`. They run on a temporary Sprite.
- Temporary Sprites are named `sar-run-...`. The GitHub connector only allows names starting with `elf-`, so README commands cannot use it.
- The GitHub credential stays in the connector, not on any Sprite.
- The Sprites API token is in a private file on `elf-main`. It is not in this repo.

## Check the code

```bash
node --version
node --check elf.mjs
```

## Run your own

You need a Fly.io account with Sprites, the `fly` CLI, and a GitHub connector limited to Sprite names starting with `elf-`.

1. Create the Sprite: `fly sprites create --skip-console elf-main`
2. In `elf.mjs`, replace the connector ID in `GH` with yours.
3. Put a Sprites API token in `/home/sprite/.elf-token` on `elf-main`. Never commit it.
4. Upload `elf.mjs` to `/home/sprite/`.
5. Start it, with your repo in place of `owner/repo`:

```powershell
fly sprites exec -s elf-main -- sprite-env services create elf --cmd node --args "/home/sprite/elf.mjs,watch,owner/repo" --http-port 8080
fly sprites config update --url-auth public -s elf-main
```

6. Add a GitHub webhook for push events pointing at `https://YOUR-SPRITE-URL/push`.

## Limits

- It only reads `bash`, `sh`, `shell` and `console` code blocks. It does not read instructions written in prose.
- It skips cloning its own repo and commands that start a server.
- "Brand new" means a new Sprite, with whatever the standard Sprite image already includes.
- A run is cut off after 4 minutes.
- Steps that need your own keys or accounts will fail.
- It files one open issue per repo and does not close it when you fix the README.
- The report page is public and shows command output. `POST /push` is not authenticated, but it only checks the listed repos and only tests new commits.
- It uses no AI model. It runs the commands and reports what happened.

## Related work

[README Check](https://github.com/Driedsandwich/readme-check) and
[readme-stranger](https://github.com/rogerwangdev/readme-stranger) also run README instructions in a clean environment.
This project is separate code, built around watching pushes, remembering the last passing commit and filing issues on Sprites.

Written with AI assistance (Claude).
