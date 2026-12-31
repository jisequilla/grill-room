#!/bin/bash
# PostToolUse hook for Edit and Write: formats the edited file, then lints it,
# with the tools and the configuration of the checkout that holds the file.
# Exit code 2 sends the text on stderr to the agent.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE

PASS_LIMIT=10

report() {
  printf >&2 '%s\n' "$@"
  exit 2
}

command -v jq >/dev/null 2>&1 ||
  report "The edited file was not formatted or linted: jq is missing. Install jq."
file=$(jq -r '.tool_input.file_path // empty') || report "The edit hook could not read its input."

while [ -L "$file" ]; do
  target=$(readlink "$file")
  case "$target" in
    /*) file=$target ;;
    *) file=$(dirname "$file")/$target ;;
  esac
done
[ -f "$file" ] || exit 0
# Not the pwd of bash: on a disk that ignores case, it keeps the capitals it was given.
folder=$(cd "$(dirname "$file")" && /bin/pwd -P) || exit 0
file=$folder/$(basename "$file")
root=$(git -C "$folder" rev-parse --show-toplevel 2>/dev/null) || exit 0
app=$root/grill-room
case "$file" in "$app"/*) ;; *) exit 0 ;; esac
cd "$app" || exit 0
if git check-ignore -q -- "$file"; then exit 0; fi

name=${file#"$app"/}
if [ ! -x node_modules/.bin/oxfmt ] || [ ! -x node_modules/.bin/oxlint ]; then
  report "$name was not formatted or linted: node_modules is missing or incomplete." \
    "Fix: (cd $(printf %q "$app") && pnpm install --frozen-lockfile)"
fi

# oxfmt reads a leading "!" as an exclusion, also after "--".
argument=$name
case "$name" in '!'*) argument=./$name ;; esac

# oxfmt can need several passes over one file.
oxfmt=(node_modules/.bin/oxfmt -c .oxfmtrc.json --no-error-on-unmatched-pattern)
for ((pass = 1; pass <= PASS_LIMIT; pass++)); do
  before=$(cksum <"$file")
  output=$("${oxfmt[@]}" -- "$argument" 2>&1) || report "oxfmt could not format $name:" "$output"
  [ "$(cksum <"$file")" != "$before" ] || break
done
if [ "$pass" -gt "$PASS_LIMIT" ] && ! "${oxfmt[@]}" --list-different -- "$argument" >/dev/null 2>&1; then
  report "oxfmt still changes $name after $PASS_LIMIT passes."
fi

case "$name" in *.ts | *.tsx | *.mts | *.cts | *.js | *.jsx | *.mjs | *.cjs) ;; *) exit 0 ;; esac

# Without the generated types, this rule reports findings that are not real.
rules=()
[ -f .generated/action-types.d.ts ] || rules=(-A typescript/no-redundant-type-constituents)
output=$(node_modules/.bin/oxlint --type-aware "${rules[@]}" --format=unix --no-error-on-unmatched-pattern -- "$argument" 2>&1) && exit 0

# oxlint exits 1 for findings and for its own failures. Only findings are counted.
if printf '%s\n' "$output" | tail -n 1 | grep -Eq '^[0-9]+ problems?$'; then
  report "oxlint findings in $name:" "$output"
fi
report "oxlint could not check $name:" "$output"
