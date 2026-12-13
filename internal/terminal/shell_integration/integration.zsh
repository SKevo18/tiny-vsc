# Marks each prompt and the exit code of each command with OSC 633 sequences, like VS Code's shell integration. The
# terminal shows the commands in its overview ruler.
__tvsc_ran=

__tvsc_command_finished() {
    local code=$?
    if [[ -n $__tvsc_ran ]]; then
        builtin printf '\e]633;D;%s\a' "$code"
        __tvsc_ran=
    fi
}

# Themes may build the prompt in their own precmd hooks, so this one runs last and marks the prompt they built.
__tvsc_mark_prompt() {
    [[ $PS1 == *$'\e]633;A\a'* ]] || PS1=$'%{\e]633;A\a%}'$PS1
}

__tvsc_command_started() {
    __tvsc_ran=1
    builtin printf '\e]633;C\a'
}

precmd_functions=(__tvsc_command_finished $precmd_functions __tvsc_mark_prompt)
preexec_functions+=(__tvsc_command_started)
