__tvsc_user_zdotdir
# /etc/zshrc chose the history file while ZDOTDIR still pointed here.
[[ $HISTFILE == "$__tvsc_dir/.zsh_history" ]] && HISTFILE=${ZDOTDIR:-$HOME}/.zsh_history
[[ -f ${ZDOTDIR:-$HOME}/.zshrc ]] && builtin source "${ZDOTDIR:-$HOME}/.zshrc"
# zsh reads .zlogin from the user's ZDOTDIR next, and commands started in this shell inherit it.
[[ -n $ZDOTDIR ]] && export ZDOTDIR
builtin source "$__tvsc_dir/integration.zsh"
unset __tvsc_dir TINY_VSC_USER_ZDOTDIR
unfunction __tvsc_user_zdotdir __tvsc_source
