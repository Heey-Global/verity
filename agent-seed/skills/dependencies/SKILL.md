---
name: dependencies
description: Use before installing project dependencies, including before running npm install or npm ci in a session worktree.
---

Run `verity dependencies status` first. When dependencies are missing or stale, run `verity dependencies install`: it prepares each dependency version once per project and activates it in this worktree, reusing compatible shared installations. Do not run `npm install` or `npm ci` merely to obtain dependencies in a session worktree; that gives every session its own full installation. Use `npm install <package>` only to change dependencies, then run `verity dependencies install`. Package files in `node_modules` may be read-only links shared with other sessions, even if you did not run an install, because storage collection converts unchanged copies. Before patching a package, run `verity dependencies install --private` to give this worktree its own writable copies. Never make a shared file writable in place, install incompatible dependencies into the shared tree, hardlink writable packages or remove local patches.

For a repository without a root package, run the command from the npm package directory. From the repository root, Verity selects a sole nested package with an npm lockfile. If there are several, pass `--package <repo-relative-path>` to both `status` and `install`. For an npm workspace, use the directory that owns the shared lockfile.
