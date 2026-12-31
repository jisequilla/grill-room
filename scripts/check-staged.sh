#!/bin/bash
# Checks the format and lint of the staged files under grill-room/, as they are
# staged. Called by .beads/hooks/pre-commit. It writes the index to a temporary
# folder and runs the tools there, so it changes no file and stages nothing.
set -o pipefail
export GIT_OPTIONAL_LOCKS=0

tmp=
tool_running=

# Each tool has its own process group, so this also ends what the tool started.
stop_tool() {
  local group=$! i
  kill -TERM -- "-$group" 2>/dev/null
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
    kill -0 -- "-$group" 2>/dev/null || break
    sleep 0.1
  done
  kill -KILL -- "-$group" 2>/dev/null
  wait "$group" 2>/dev/null
}
clean_up() {
  trap '' TERM INT HUP
  [ -z "$tool_running" ] || stop_tool
  [ -z "$tmp" ] || rm -rf "$tmp"
}
trap clean_up EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
trap 'exit 129' HUP

# In the background, because bash handles a signal only after a foreground
# command has ended. The output goes to $tmp/out and $tmp/err.
run_tool() {
  local code
  tool_running=yes
  set -m
  "$@" >"$tmp/out" 2>"$tmp/err" </dev/null &
  set +m
  wait $!
  code=$?
  tool_running=
  return $code
}

say() { echo >&2 "pre-commit: $*"; }

root=$(git rev-parse --show-toplevel) && cd "$root" || exit 1
app=$root/grill-room
tmp=$(mktemp -d "${TMPDIR:-/tmp}/check-staged.XXXXXX") || exit 1

list_staged() {
  git diff --cached --name-only -z --no-renames --diff-filter=ACMRT "$@" -- grill-room
}

# While a merge is being concluded, only a file that differs from every parent
# is checked. The others were checked when they were committed.
other_parents=()
merge_head=$(git rev-parse --git-path MERGE_HEAD) || exit 1
if [ -f "$merge_head" ]; then
  while read -r parent; do other_parents+=("$parent"); done <"$merge_head"
fi
list_staged >"$tmp/staged" || exit 1
for parent in "${other_parents[@]}"; do
  list_staged "$parent" >>"$tmp/staged" || exit 1
done
LC_ALL=C sort -z "$tmp/staged" >"$tmp/sorted" || exit 1

# oxfmt reads a leading "!" as an exclusion, also after "--".
staged=()
previous=
lists=0
while IFS= read -r -d '' path; do
  [ "$path" = "$previous" ] || lists=0
  previous=$path
  lists=$((lists + 1))
  [ "$lists" -gt "${#other_parents[@]}" ] || continue
  file=${path#grill-room/}
  case "$file" in '!'*) file=./$file ;; esac
  staged+=("$file")
done <"$tmp/sorted"
[ ${#staged[@]} -gt 0 ] || exit 0

if [ ! -x "$app/node_modules/.bin/oxfmt" ] || [ ! -x "$app/node_modules/.bin/oxlint" ]; then
  say "grill-room/node_modules is missing or incomplete, so the staged files cannot be checked."
  echo >&2 "Fix: (cd grill-room && pnpm install --frozen-lockfile)"
  exit 1
fi

tree=$tmp/tree/grill-room
git ls-files -z -- grill-room | git checkout-index -z --stdin --prefix="$tmp/tree/" || exit 1
for folder in node_modules .generated .react-router; do
  [ -e "$app/$folder" ] || continue
  rm -rf "${tree:?}/$folder"
  ln -s "$app/$folder" "$tree/$folder" || exit 1
done
cd "$tree" || exit 1

is_code() {
  case "$1" in *.ts | *.tsx | *.mts | *.cts | *.js | *.jsx | *.mjs | *.cjs) ;; *) return 1 ;; esac
}

# A symbolic link or a submodule has no content of its own to check.
files=()
has_code=
for file in "${staged[@]}"; do
  [ -f "$file" ] && [ ! -L "$file" ] || continue
  files+=("$file")
  if is_code "$file"; then has_code=yes; fi
done
[ ${#files[@]} -gt 0 ] || exit 0

if [ -n "$has_code" ] && [ ! -f "$app/.generated/action-types.d.ts" ]; then
  say "the generated types that lint reads are missing."
  echo >&2 "Fix: (cd grill-room && pnpm typecheck)"
  exit 1
fi

list_unformatted() {
  run_tool node_modules/.bin/oxfmt -c .oxfmtrc.json --list-different --no-error-on-unmatched-pattern -- "$@"
}
# What the tool printed, or its exit code when it printed nothing.
tool_output() {
  if [ -s "$tmp/err" ] || [ -s "$tmp/out" ]; then
    cat "$tmp/err" "$tmp/out"
  else
    echo "$1 exited with code $2 and printed nothing."
  fi
}

# Fills `unformatted` from the list that oxfmt printed for all files. Fails when
# the list cannot be matched to the files with certainty: a line break splits a
# name in two, and oxfmt prints a backslash as a slash.
read_unformatted() {
  local file
  [ -s "$tmp/out" ] && [ ! -s "$tmp/err" ] || return 1
  for file in "${files[@]}"; do
    case "$file" in *$'\n'* | *\\*) return 1 ;; esac
  done
  printf '%s\n' "${files[@]#./}" | LC_ALL=C sort >"$tmp/names" || return 1
  LC_ALL=C awk 1 "$tmp/out" | LC_ALL=C sort >"$tmp/listed" || return 1
  [ -z "$(LC_ALL=C comm -13 "$tmp/names" "$tmp/listed")" ] || return 1
  while IFS= read -r file; do
    case "$file" in '!'*) file=./$file ;; esac
    unformatted+=("$file")
  done <"$tmp/listed"
}

errors=
unformatted=()
refused=()
parsed=("${files[@]}")
list_unformatted "${files[@]}"
code=$?
if [ $code -eq 1 ] && read_unformatted; then
  refused=("${unformatted[@]}")
elif [ $code -ne 0 ]; then
  errors=$(tool_output oxfmt $code)
  # One file at a time, to tell a badly formatted file from one that does not
  # parse. oxfmt exits 2 for the second, and 1 when it cannot start at all.
  if [ $code -eq 2 ] || [ ! -s "$tmp/err" ]; then
    parsed=()
    file_errors=
    for file in "${files[@]}"; do
      list_unformatted "$file"
      code=$?
      if [ $code -eq 0 ]; then
        parsed+=("$file")
      elif [ $code -eq 1 ] && [ -s "$tmp/out" ] && [ ! -s "$tmp/err" ]; then
        parsed+=("$file")
        unformatted+=("$file")
        refused+=("$file")
      else
        file_errors+=$(tool_output oxfmt $code)$'\n'
        refused+=("$file")
      fi
    done
    if [ ${#refused[@]} -gt 0 ]; then errors=$file_errors; fi
  fi
fi

lintable=()
for file in "${parsed[@]}"; do
  if is_code "$file"; then lintable+=("$file"); fi
done

findings=
code=0
if [ ${#lintable[@]} -gt 0 ]; then
  run_tool node_modules/.bin/oxlint --type-aware --format=unix --no-error-on-unmatched-pattern -- "${lintable[@]}"
  code=$?
fi
if [ $code -ne 0 ]; then
  # oxlint exits 1 for findings and for its own failures. Only findings are counted.
  if tail -n 1 "$tmp/out" | grep -Eq '^[0-9]+ problems?$'; then
    findings=$(cat "$tmp/out")
    for file in "${lintable[@]}"; do
      case $'\n'$findings in *$'\n'"${file#./}:"*) refused+=("$file") ;; esac
    done
  else
    errors+=${errors:+$'\n'}$(tool_output oxlint $code)
  fi
fi

cd "$root" || exit 1
status=0
if [ -n "$errors" ]; then
  say "the staged files could not be checked:"
  echo >&2 "$errors"
  status=1
fi

# Quoted for the shell: a route file has a "$" in its name.
quoted() {
  local file
  for file in "$@"; do
    case "$file" in -*) file=./$file ;; esac
    printf ' %q' "$file"
  done
}
if [ ${#unformatted[@]} -gt 0 ]; then
  say "these staged files are not formatted:"
  for file in "${unformatted[@]}"; do printf >&2 '  %q\n' "$file"; done
  echo >&2 "Fix: (cd grill-room && pnpm fmt$(quoted "${unformatted[@]}")), then stage the result"
  status=1
fi
if [ -n "$findings" ]; then
  say "the staged files have lint findings:"
  echo >&2 "$findings"
  case "$findings" in *no-redundant-type-constituents*)
    echo >&2 "Out-of-date generated types can cause no-redundant-type-constituents. To write them again: (cd grill-room && pnpm typecheck)"
    ;;
  esac
  status=1
fi

partly_staged=()
for file in "${refused[@]}"; do
  git --literal-pathspecs diff --quiet -- "grill-room/$file" || partly_staged+=("grill-room/$file")
done
if [ ${#partly_staged[@]} -gt 0 ]; then
  echo >&2 "Only a part of these files is staged. Stage the fix alone: git add -p$(quoted "${partly_staged[@]}")"
fi
exit $status
