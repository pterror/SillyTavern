# Looks

- An `extensions.nameStyle` our parser can't read is stored as written (`nameStyleToStore`) and draws nothing: other
  tools may use that extension name, and their data isn't ours to rewrite.
- `text-decoration-style` allows only `solid`, `double` and `wavy` (`name-style.ts`): `dotted` and `dashed` are the
  trigger mark's styles, so no name can pass for a trigger mark.
- "Name Looks in Messages" off draws names in the texts of messages as plain text, still with their link and card. The
  rules of every look leave out names under a page tab that says so (`HAS_LOOK`), so switching it draws nothing anew.
  Names elsewhere keep their looks, and trigger marks have a style "none" of their own.
