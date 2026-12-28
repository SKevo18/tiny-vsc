import './intellij.css';
import { registerBetterComments } from './betterComments';
import { registerBookmarks } from './bookmarks';
import { registerLocalHistory } from './localHistory';
import { registerScratchFiles } from './scratch';
import { registerTodoPanel, type TodoItem, workspaceTodos } from './todo';

/** The API other extensions get from `getExtensionExports('tiny-vsc.intellij')`. */
export interface IntellijApi {
    /** The TODO, FIXME, HACK, XXX and BUG comments of the workspace, scanning first when the list is out of date. */
    workspaceTodos(): Promise<TodoItem[]>;
}

export function activate(): IntellijApi {
    registerLocalHistory();
    registerTodoPanel();
    registerBetterComments();
    registerBookmarks();
    registerScratchFiles();
    return { workspaceTodos };
}
