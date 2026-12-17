/**
 * The app-wide part of the FX layer, mounted once in AppLayout: the page's reading line under the
 * top bar (a scroll-driven animation, no script) and the grain. Both are decoration: aria-hidden,
 * pointer-events none, gone under html[data-fx="off"] (styles/fx.css).
 */
export function FxLayer() {
  return (
    <>
      <div aria-hidden="true" className="fx-progress" />
      <div aria-hidden="true" className="fx-grain" />
    </>
  );
}
