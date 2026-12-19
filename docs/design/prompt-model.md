# Prompt model

Upstream behavior that `src/prompt/` reproduces, so imported settings send what upstream sends:

- Upstream joins every @D entry of one depth and role into one message: `text-prompt.js` wraps them in one section per
  depth and role (`depth:<depth>:<role>`). Its prompt manager also keeps prompts of one depth with different injection
  orders apart: `chat-prompt.js` wraps per depth, order and role (`depth:<depth>:<order>:<role>`).
- On continue, upstream's text completion puts depth 0 one message up (`bumped`, `continuedShifted` in
  `text-prompt.js`), and its chat completion counts the message being continued (`depthShift` in `chat-prompt.js`).
- Upstream counts the CFG positive prompt's depth over everything rendered in history, not only messages
  (`fromEndRendered` for `guidance` in `text-prompt.js`).
