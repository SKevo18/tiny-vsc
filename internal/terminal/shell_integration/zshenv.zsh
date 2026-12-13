# Tiny VSC points ZDOTDIR here, so zsh reads these startup files. Each one runs the user's file of the same name with
# the user's ZDOTDIR, then points ZDOTDIR back here for the next file.
__tvsc_dir=$ZDOTDIR

__tvsc_user_zdotdir() {
    if [[ -n $TINY_VSC_USER_ZDOTDIR ]]; then
        ZDOTDIR=$TINY_VSC_USER_ZDOTDIR
    else
        unset ZDOTDIR
    fi
}

__tvsc_source() {
    __tvsc_user_zdotdir
    [[ -f ${ZDOTDIR:-$HOME}/$1 ]] && builtin source "${ZDOTDIR:-$HOME}/$1"
    # A startup file may move ZDOTDIR, and zsh then reads the next ones from there.
    [[ -n $ZDOTDIR ]] && TINY_VSC_USER_ZDOTDIR=$ZDOTDIR
    ZDOTDIR=$__tvsc_dir
}

__tvsc_source .zshenv
