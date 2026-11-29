#!/bin/sh
# A stand-in for `claude -p` in the chat tests (M28). It records how it was run, then answers the way
# the real one does with --output-format stream-json, or fails the way $dir/mode says.
dir=$(dirname "$0")
printf '%s\0' "$@" > "$dir/args.bin"
pwd > "$dir/cwd.txt"
echo $$ > "$dir/pid.txt"
cat > "$dir/stdin.txt"
mode=$(cat "$dir/mode" 2>/dev/null || echo ok)
case "$mode" in
  ok)
    echo '{"type":"system","subtype":"init","tools":[]}'
    echo '{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"What do you"}}}'
    echo '{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":" think a move does?"}}}'
    echo '{"type":"result","subtype":"success","is_error":false,"result":"What do you think a move does?"}'
    ;;
  auth)
    echo '{"type":"result","subtype":"success","is_error":true,"result":"Not logged in · Please run /login"}'
    exit 1
    ;;
  crash)
    echo 'something broke' >&2
    exit 2
    ;;
  slow)
    echo '{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Let me"}}}'
    exec sleep 30
    ;;
esac
