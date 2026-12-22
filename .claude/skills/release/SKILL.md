---
name: release
description: Use when asked to release, publish, ship or tag a version of Exhibit, build the production Windows app or its installer, or upload a build to GitHub Releases.
---

# Release Exhibit for Windows

A release is one run of `scripts/release.ps1`. It turns a clean `main` into a tagged commit and a GitHub release that carries the installer, and stops at the first failure. The comment at the top of the script lists its steps; read the script itself when you need to debug or change one.

## 1. Get the tag first

The tag is a bare version, `x.y.z` (`0.0.2`, not `v0.0.2`), newer than every earlier tag. It also becomes the app's version.

**If the user did not give a tag, ask before doing anything else.** Read the latest tag first, so the question can offer real choices:

```bash
git fetch --tags -q && git tag --list | grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -1
```

Ask with AskUserQuestion. Offer the next patch first, then the next minor; the user can type another. If they give `v0.0.2`, use `0.0.2` and say so.

## 2. Clear the way

The script refuses to start until these hold:

- **The dev app is stopped:** `& scripts/dev.ps1 -Stop`.
- **No installed Exhibit is running,** including an `Exhibit.exe mcp` server that an agent started. Ask the user to close it. Never kill their copy.
- **The tree is clean and on `main`,** not behind `origin/main`. If it is not, tell the user what is uncommitted and stop. Never stash or commit their work to make room for a release.
- **Exhibit's own TMDB key is at hand,** in `EXHIBIT_TMDB_KEY` or the git-ignored file `tmdb-app-key`. A build without it would ask every owner for a key. Never print it.

## 3. Run it

Run in the background, because it compiles in release mode and takes minutes:

```powershell
& scripts/release.ps1 -Tag 0.0.2 -CommitTrailer "Co-Authored-By: <the attribution line for this session>"
```

`-DryRun` stops after the smoke test and puts the version files back. Use it when the user wants to try a release, or after you change the script.

The user asked for the release, so pushing the tag and creating the release is the request itself. Don't ask again before the publish step.

If anything fails before the release commit, the script puts the version files back. Fix the cause and run it again with the same tag.

## 4. Check the result

1. Open the smoke screenshot the script prints (`%TEMP%\exhibit-release-<tag>.jpg`) with Read. It must show the first-run screen ("Welcome to Exhibit") with its fonts and dark wall, not a blank or unstyled page or the intro's lone "E".
2. Confirm the release: `gh release view <tag> --json url,assets --jq '.url, (.assets[] | "\(.name) \(.size)")'`. It must list one asset, `Exhibit_<tag>_x64-setup.exe`, at several MiB.
3. Report the release URL, the installer and its size, and what the checks covered. Say that the installer itself was not run.

## When publishing fails partway

From the commit on, nothing is undone automatically. Find out how far it got with `git log -1 --oneline`, `git ls-remote --tags origin <tag>` and `gh release view <tag>`, then finish by hand. Never delete or move a tag or release that has already been pushed without asking the user.

| State | Finish with |
|---|---|
| Committed, no tag | `git tag -a <tag> -m "Exhibit <tag>"`, then push both as below |
| Tagged locally, not pushed | `git push origin HEAD:main` then `git push origin refs/tags/<tag>` |
| Tag pushed, no release | `gh release create <tag> target/release/bundle/nsis/Exhibit_<tag>_x64-setup.exe --title "Exhibit <tag>" --notes-file target/release/bundle/release-notes-<tag>.md --verify-tag` |
| Release made, the installer is missing | `gh release upload <tag> target/release/bundle/nsis/Exhibit_<tag>_x64-setup.exe` |

## Never

- Never start a release build on the owner's data dir or the `exhibit` or `exhibit-dev` keyrings. To start one by hand, set the same environment variables as the script's smoke test.
- Never run the installer on this machine as a check unless the user asks. It installs Exhibit for real.
- Never use `--force` on tags or pushes, and never `gh release delete`, unless the user asks.
- Never skip a failing check to get a release out. Report it instead.
