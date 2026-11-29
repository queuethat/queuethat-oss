import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * Renders `children` inside a same-origin frame with the page's stylesheets, so a full-screen
 * view (the TV board) can be shown small: its viewport units and its light or dark theme apply to
 * the frame, not to the page around it. `width` and `height` are the frame's size in CSS pixels.
 */
export function PreviewFrame({
  title,
  width,
  height,
  children,
}: {
  title: string;
  width: number;
  height: number;
  children: ReactNode;
}) {
  const [doc, setDoc] = useState<Document | null>(null);

  useEffect(() => {
    if (!doc) return;
    // The frame is a blank same-origin page; copy in the page's styles (their reset clears the
    // body margin) and keep them current, as Vite adds styles while chunks load.
    const copy = () => {
      doc.head.replaceChildren(
        ...Array.from(document.head.querySelectorAll('link[rel="stylesheet"], style'), (node) =>
          node.cloneNode(true),
        ),
      );
    };
    copy();
    const watch = new MutationObserver(copy);
    watch.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => watch.disconnect();
  }, [doc]);

  return (
    <iframe
      title={title}
      srcDoc="<!doctype html><html><head></head><body></body></html>"
      onLoad={(event) => setDoc(event.currentTarget.contentDocument)}
      width={width}
      height={height}
      className="block max-w-full rounded-card border border-border"
      style={{ width, height }}
    >
      {doc ? createPortal(children, doc.body) : null}
    </iframe>
  );
}
