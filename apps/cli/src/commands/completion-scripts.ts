import { Effect } from 'effect'
import { Output } from '../output.ts'

const shells = ['bash', 'zsh', 'fish'] as const
type Shell = (typeof shells)[number]

/**
 * Thin shims: the shell passes the words after `mao` (the last one is the word being completed) and prints what
 * `mao __complete` answers. Nothing is generated ahead of time, so a plugin's operation or a new thread id is
 * completable as soon as it exists.
 */
const scripts = {
  bash: `# mao completion for bash. Install: mao completions bash > ~/.local/share/bash-completion/completions/mao
_mao_complete() {
  local IFS=$'\\n'
  local words=("\${COMP_WORDS[@]:1:COMP_CWORD}")
  COMPREPLY=($(mao __complete -- "\${words[@]}" 2>/dev/null))
}
complete -o default -F _mao_complete mao
`,
  zsh: `#compdef mao
# mao completion for zsh. Install: mao completions zsh > "\${fpath[1]}/_mao" (or any directory on fpath)
_mao() {
  local -a candidates
  candidates=("\${(@f)$(mao __complete -- "\${(@)words[2,CURRENT]}" 2>/dev/null)}")
  if (( \${#candidates} )) && [[ -n "\${candidates[1]}" ]]; then
    compadd -Q -- "\${candidates[@]}"
  else
    _files
  fi
}
if [[ "\${funcstack[1]}" = "_mao" ]]; then
  _mao "$@"
else
  compdef _mao mao
fi
`,
  fish: `# mao completion for fish. Install: mao completions fish > ~/.config/fish/completions/mao.fish
function __mao_complete
  set -l words (commandline -opc)
  set -e words[1]
  mao __complete -- $words (commandline -ct) 2>/dev/null
end
complete -c mao -f -a '(__mao_complete)'
`,
} satisfies Readonly<Record<Shell, string>>

export const printScript = (shell: Shell) => Effect.flatMap(Output, out => out.write(scripts[shell]))
