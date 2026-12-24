'use strict';

// Pure pdf-lib object construction, shared by the browser and the chat
// writer. The caller supplies a PDFHexString, never user text in operators.
function makeHighlight(context, pageRef, rect, color, contents) {
  const [left, bottom, right, top] = rect;
  const shape = [0, 0, right - left, top - bottom];
  const draw = shape.map(value => context.obj(value).toString()).join(' ');
  const appearance = context.flateStream('q /GS gs ' + color.join(' ') + ' rg ' + draw + ' re f Q\n', {
    Type: 'XObject', Subtype: 'Form', BBox: shape,
    Resources: { ExtGState: { GS: { Type: 'ExtGState', BM: 'Multiply', ca: .45, CA: .45 } } },
  });
  return context.register(context.obj({
    Type: 'Annot', Subtype: 'Highlight', P: pageRef, F: 4, C: color, CA: .45,
    Rect: rect, QuadPoints: [left, top, right, top, left, bottom, right, bottom],
    Contents: contents, AP: { N: context.register(appearance) },
  }));
}

module.exports = { makeHighlight };
