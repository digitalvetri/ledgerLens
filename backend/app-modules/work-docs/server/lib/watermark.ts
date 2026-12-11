/**
 * The brand watermark on every paper Document formats produces: the PDF writers and the .docx.
 * The on-screen / printed page draws the same mark in ui/theme.css (.qdoc-page::after).
 */
import { brand } from '@ledgerlens/config/brand';
import { Header, ImportedXmlComponent, Paragraph, type ParagraphChild } from 'docx';

const ANGLE = -35;
const COLOR = '#808080';

/** Stamp every page. Needs `bufferPages: true`; call once, after all drawing and just before `doc.end()`. */
export function stampWatermark(doc: PDFKit.PDFDocument): void {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const { width, height } = doc.page;
    doc.save();
    doc.font('Helvetica-Bold');
    // Sized so the mark spans about 70% of the paper's shorter side, whatever the text.
    const size = (100 * Math.min(width, height) * 0.7) / doc.fontSize(100).widthOfString(brand.watermark);
    doc.fontSize(size).fillColor(COLOR).fillOpacity(0.12);
    doc.rotate(ANGLE, { origin: [width / 2, height / 2] });
    doc.text(brand.watermark, (width - doc.widthOfString(brand.watermark)) / 2, height / 2 - size * 0.36, { lineBreak: false });
    doc.fillOpacity(1);
    doc.restore();
  }
}

const xml = (name: string, attrs: Record<string, string>, ...children: ImportedXmlComponent[]): ImportedXmlComponent => {
  const el = new ImportedXmlComponent(name, attrs);
  children.forEach((c) => el.push(c));
  return el;
};

/** A page header holding the mark the way Word's own Design → Watermark stores it. */
export function watermarkHeader(): Header {
  const run = xml('w:r', {}, xml('w:pict', {},
    xml('v:shapetype', { id: '_x0000_t136', coordsize: '21600,21600', 'o:spt': '136', path: 'm@7,l@8,m@5,21600l@6,21600e' },
      xml('v:textpath', { on: 't', fitshape: 't' })),
    xml('v:shape', {
      id: 'PowerPlusWaterMarkObject1', type: '#_x0000_t136', 'o:allowincell': 'f', fillcolor: '#c0c0c0', stroked: 'f',
      style: `position:absolute;margin-left:0;margin-top:0;width:420pt;height:90pt;rotation:${360 + ANGLE};z-index:-251658752;`
        + 'mso-position-horizontal:center;mso-position-horizontal-relative:margin;'
        + 'mso-position-vertical:center;mso-position-vertical-relative:margin',
    },
    xml('v:fill', { opacity: '.5' }),
    xml('v:textpath', { style: "font-family:'Arial';font-size:1pt;font-weight:bold", string: brand.watermark }))));
  return new Header({ children: [new Paragraph({ children: [run as unknown as ParagraphChild] })] });
}
