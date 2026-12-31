#!/bin/bash
# Turns on the commit hook for this clone. Every worktree shares the setting, so
# it names the main checkout's hooks: a linked worktree is removed after its merge.
set -eo pipefail

worktrees=$(git worktree list --porcelain)
main=${worktrees%%$'\n'*}
main=${main#worktree }
git config --replace-all core.hooksPath "$main/.beads/hooks"
