# Looks

- An `extensions.nameStyle` our parser can't read is stored as written (`nameStyleToStore`) and draws nothing: other
  tools may use that extension name, and their data isn't ours to rewrite.
- `text-decoration-style` allows only `solid`, `double` and `wavy` (`name-style.ts`): `dotted` and `dashed` are the
  trigger mark's styles, so no name can pass for a trigger mark.
