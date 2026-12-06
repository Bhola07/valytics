// PNG export for recap cards, using @resvg/resvg-js.
// If the package isn't installed, the app still runs and PNG downloads are hidden.

let Resvg = null;
try {
  ({ Resvg } = require('@resvg/resvg-js'));
} catch {
  Resvg = null;
}

function pngAvailable() {
  return Resvg !== null;
}

function svgToPng(svg) {
  if (!Resvg) throw new Error('PNG export is not available on this server');
  const renderer = new Resvg(svg, {
    fitTo: { mode: 'width', value: 1200 },
    font: { loadSystemFonts: true, defaultFontFamily: 'sans-serif' },
  });
  return renderer.render().asPng();
}

module.exports = { pngAvailable, svgToPng };
