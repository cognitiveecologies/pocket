import MarkdownToJsx from 'markdown-to-jsx';

/**
 * Renders Claude-authored text (extraction output, sort/lens notes,
 * constellation blurbs) as actual markdown instead of showing literal
 * asterisks — Claude writes bold text and lists by habit, and nothing was
 * ever turning that back into formatting.
 *
 * Deliberately NOT used for a scrap's plain pasted body — ordinary text
 * relies on `white-space: pre-wrap` to keep the line breaks the user typed,
 * and a stray `*` or `_` in real prose (dates, math, emphasis-by-typing)
 * would otherwise get silently reinterpreted as markdown. Only reach for
 * this where the text is known to have come out of a Claude call: an
 * extracted scrap body (`rawBody` is set), a lens group's note, a
 * constellation's blurb. Spacing for the tags this produces lives in
 * `.markdown` in styles.css, not inline, so it reads like the rest of the
 * stylesheet.
 */
export function Markdown({ text, className }: { text: string; className?: string }) {
  return (
    <MarkdownToJsx
      className={`markdown${className ? ` ${className}` : ''}`}
      options={{
        // This is model output, but it can still be quoting a pasted excerpt
        // that itself looked like HTML — never let that become real DOM.
        disableParsingRawHTML: true,
        forceBlock: true,
      }}
    >
      {text}
    </MarkdownToJsx>
  );
}
