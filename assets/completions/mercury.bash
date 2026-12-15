_mercury_completions() {
  local cur prev
  cur="${COMP_WORDS[COMP_CWORD]}"
  prev="${COMP_WORDS[1]}"
  local subcommands="acp auth bridge cloud daemon extension-api extensions godot health help host image install lsp mcp mcp-server models roster run runner sessions trust tune update upgrade usage version"
  local root_opts="--advise --agent --agent-defs --allow-sovereign --allowed-tools --backup-model --block-tools --brief --brief-add --budget --chat --code-mode --concourse-off --concourse-on --config --config-layers --continue --debug --default-brief --effort --ephemeral --extension --fork --format --help --input --lean --log-file --max-time --mcp --mode --model --multiplex --no-commands --only-mcp --partial --pr --project --provider-preview --resume --schema --session-id --sovereign --title --toolset --version --worktree"
  case "$prev" in
    acp)
      COMPREPLY=( $(compgen -W "--login" -- "$cur") )
      return 0
      ;;
    auth)
      COMPREPLY=( $(compgen -W "--help" -- "$cur") )
      return 0
      ;;
    bridge)
      COMPREPLY=( $(compgen -W "--help" -- "$cur") )
      return 0
      ;;
    cloud)
      COMPREPLY=( $(compgen -W "--also-model --cache-volume --cap-usd --idle-seconds --image --json --max-calls --max-network-usd --max-seconds --model --model-budget --parallel --runtime --save --setup --shards --target" -- "$cur") )
      return 0
      ;;
    daemon)
      COMPREPLY=( $(compgen -W "" -- "$cur") )
      return 0
      ;;
    extension-api)
      COMPREPLY=( $(compgen -W "--help --json" -- "$cur") )
      return 0
      ;;
    extensions)
      COMPREPLY=( $(compgen -W "--help --previous --source --yes" -- "$cur") )
      return 0
      ;;
    godot)
      COMPREPLY=( $(compgen -W "--help" -- "$cur") )
      return 0
      ;;
    health)
      COMPREPLY=( $(compgen -W "--deep --end-stale --fix --help --json --only --yes" -- "$cur") )
      return 0
      ;;
    help)
      COMPREPLY=( $(compgen -W "--help" -- "$cur") )
      return 0
      ;;
    host)
      COMPREPLY=( $(compgen -W "--download --os --ssh --yes" -- "$cur") )
      return 0
      ;;
    image)
      COMPREPLY=( $(compgen -W "--cols --help --protocol" -- "$cur") )
      return 0
      ;;
    install)
      COMPREPLY=( $(compgen -W "--allow-unsigned --dry-run --force --help --json --uninstall" -- "$cur") )
      return 0
      ;;
    lsp)
      COMPREPLY=( $(compgen -W "--help" -- "$cur") )
      return 0
      ;;
    mcp)
      COMPREPLY=( $(compgen -W "--help" -- "$cur") )
      return 0
      ;;
    mcp-server)
      COMPREPLY=( $(compgen -W "--allow-sovereign --bind --client --effort --help --lead --max-mode --model --origin --port --token-file --transport" -- "$cur") )
      return 0
      ;;
    models)
      COMPREPLY=( $(compgen -W "--help --json" -- "$cur") )
      return 0
      ;;
    roster)
      COMPREPLY=( $(compgen -W "--config-layers --help" -- "$cur") )
      return 0
      ;;
    run)
      COMPREPLY=( $(compgen -W "--advise --agent --agent-defs --allow-sovereign --allowed-tools --backup-model --block-tools --brief --brief-add --budget --code-mode --config --config-layers --continue --debug --default-brief --effort --ephemeral --extension --fork --format --help --input --lean --log-file --max-time --mcp --mode --model --no-commands --only-mcp --partial --project --provider-preview --resume --schema --session-id --sovereign --title --toolset --version --worktree" -- "$cur") )
      return 0
      ;;
    runner)
      COMPREPLY=( $(compgen -W "--advise --agent --agent-defs --allow-sovereign --allowed-tools --backup-model --block-tools --brief --brief-add --budget --code-mode --config --config-layers --continue --debug --default-brief --effort --ephemeral --extension --fork --help --lean --log-file --max-time --mcp --mode --model --no-commands --only-mcp --project --provider-preview --resume --schema --session-id --sovereign --title --toolset --version --worktree" -- "$cur") )
      return 0
      ;;
    sessions)
      COMPREPLY=( $(compgen -W "--all --help --limit" -- "$cur") )
      return 0
      ;;
    trust)
      COMPREPLY=( $(compgen -W "--help --yes" -- "$cur") )
      return 0
      ;;
    tune)
      COMPREPLY=( $(compgen -W "--help --repository --update" -- "$cur") )
      return 0
      ;;
    update)
      COMPREPLY=( $(compgen -W "--allow-unsigned --check --help --json --rollback --status --yes" -- "$cur") )
      return 0
      ;;
    upgrade)
      COMPREPLY=( $(compgen -W "--allow-unsigned --check --help --json --rollback --status --yes" -- "$cur") )
      return 0
      ;;
    usage)
      COMPREPLY=( $(compgen -W "--days --help --history --json --project" -- "$cur") )
      return 0
      ;;
    version)
      COMPREPLY=( $(compgen -W "--help --version" -- "$cur") )
      return 0
      ;;
  esac
  if [[ "$cur" == -* ]]; then
    COMPREPLY=( $(compgen -W "$root_opts" -- "$cur") )
  else
    COMPREPLY=( $(compgen -W "$subcommands" -- "$cur") )
  fi
  return 0
}
complete -F _mercury_completions mercury
