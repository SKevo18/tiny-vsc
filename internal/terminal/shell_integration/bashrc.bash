# Tiny VSC starts bash with this file in place of ~/.bashrc. It runs the startup files bash would have run, then marks
# each prompt and the exit code of each command with OSC 633 sequences, like VS Code's shell integration.
if [[ -n $TINY_VSC_SHELL_LOGIN ]]; then
    unset TINY_VSC_SHELL_LOGIN
    [[ -r /etc/profile ]] && builtin source /etc/profile
    for __tvsc_file in ~/.bash_profile ~/.bash_login ~/.profile; do
        if [[ -r $__tvsc_file ]]; then
            builtin source "$__tvsc_file"
            break
        fi
    done
    unset __tvsc_file
else
    [[ -r /etc/bash.bashrc ]] && builtin source /etc/bash.bashrc
    [[ -r ~/.bashrc ]] && builtin source ~/.bashrc
fi

__tvsc_prompt() {
    local code=$?
    builtin printf '\e]633;D;%s\a\e]633;A\a' "$code"
    return "$code"
}

PROMPT_COMMAND="__tvsc_prompt${PROMPT_COMMAND:+; $PROMPT_COMMAND}"
# PS0 shows once a command line was read, so a finished command is one that started. bash 4.4 and later have it.
PS0="${PS0}"$'\e]633;C\a'
