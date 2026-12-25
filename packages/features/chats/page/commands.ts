// Every name and alias of upstream's slash commands. Which of them do something here is said by the actions.
const NAMES = new Set(
    `/ # ? help abort abs add addglobalvar addswipe swipeadd addvar addchatvar api api-url server array-unwrap list-unwrap
    array-wrap list-wrap ask autobg bgauto beep ding bg background bgcol branch-create break breakpoint bubble bubbles
    buttons char-create char-delete char-duplicate dupe char-find findchar char-get char-data char-update chat-jump
    chat-scrollto floor-teleport chat-manager chat-history manage-chats chat-reload chat-render checkpoint-create
    checkpoint-get checkpoint-go checkpoint-list clipboard-get clipboard-set closechat closure-deserialize
    closure-serialize comment context continue cont cos createentry createlore createwi css-var cut decglobalvar decvar
    decchatvar del delete delmode delay wait sleep delchat delname cancel delswipe swipedel div echo findentry findlore
    findwi flat default flushglobalvar flushinject flushinjects flushvar flushchatvar forcesave fuzzy gen genraw
    getcharbook getcharlore getcharwi getchatbook getchatlore getchatwi getchatname getentryfield getlorefield getwifield
    getglobalbooks getgloballore getglobalwi getglobalvar getpersonabook getpersonalore getpersonawi getpromptentry
    getpromptentries getvar getchatvar go char hide if impersonate imp incglobalvar incvar incchatvar inject input prompt
    instruct instruct-off instruct-on instruct-state instruct-toggle is-mobile len length let listinjects listvar
    listchatvar loader-hide loader-show loader-stop loader-wrap lockbg bglock log lower lowercase to-lower match max
    member-add addmember memberadd member-count countmember membercount member-disable disable disablemember memberdisable
    member-down downmember memberdown member-enable enable enablemember memberenable member-get getmember memberget
    member-peek peek memberpeek peekmember member-remove removemember memberremove member-up upmember memberup
    message-name message-role messages message min mod model mul newchat note note-depth depth note-frequency freq
    note-freq note-position pos note-pos note-role panels togglepanels parser-flag pass return persona-create
    persona-delete persona-duplicate persona-get persona-data persona-lock lock bind persona-set persona name persona-sync
    sync persona-update pick-icon pm-render popup pow preset prompt-post-processing ppp proxy rand random
    reasoning-collapse collapse-reasoning reasoning-expand expand-reasoning reasoning-format format-reasoning
    reasoning-get get-reasoning reasoning-parse parse-reasoning reasoning-set set-reasoning reasoning-template
    reasoning-formatting reasoning-preset reasoning-toggle toggle-reasoning regenerate regen rename-char renamechat
    replace re reroll-pick round run call exec secret-delete secret-id secret-rotate secret-read secret-find secret-get
    secret-rename secret-write send sendas setentryfield setlorefield setwifield setglobalvar setinput setpromptentry
    setpromptentries setvar setchatvar sin single story sort sqrt start-reply-with stop generate-stop stop-strings
    stopping-strings custom-stopping-strings custom-stop-strings sub substr substring swipe swipe-go sys nar sysgen
    sysname sysprompt system-prompt sysprompt-off sysprompt-disable sysprompt-on sysprompt-enable sysprompt-state
    sysprompt-toggle tag-add tag-exists tag-import tag-list tag-remove tempchat test theme times tokenizer tokens
    tools-invoke tool-invoke tools-list tool-list tools-register tool-register tools-unregister tool-unregister trigger
    trimend trimstart trimtokens unhide unlockbg bgunlock upper uppercase to-upper var vn while wi-get-timed-effect
    wi-set-timed-effect world`.split(/\s+/),
);

/** The slash command `typed` begins with, and what comes after its name; null where it begins with none. */
export function commandIn(typed: string): { readonly name: string; readonly rest: string } | null {
    const found = /^\s*\/(\S+)([^]*)$/.exec(typed);
    const name = found?.[1]!.toLowerCase();
    return name !== undefined && NAMES.has(name) ? { name, rest: found![2]!.trim() } : null;
}
