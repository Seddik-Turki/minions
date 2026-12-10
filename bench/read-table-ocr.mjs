// Run with a directory containing the pinned Tesseract.js and English data packages.
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const requireOCR = createRequire(path.resolve(process.argv[2], 'package.json'));
const {createWorker, PSM} = requireOCR('tesseract.js');
const langPath = path.join(path.dirname(requireOCR.resolve('@tesseract.js-data/eng')), '4.0.0_best_int');
const worker = await createWorker('eng', 1, {langPath, cacheMethod:'none'});
const trials = [];
try {
  await worker.setParameters({tessedit_pageseg_mode:PSM.SPARSE_TEXT});
  const prepared = process.argv[3];
  const variants = prepared ? ['enlarged', 'straightened', 'both'] : ['clean', 'degraded'];
  for (const variant of variants) {
    for (const page of [1, 2]) {
      const name = variant === 'clean' ? 'grouped-table-' : 'grouped-table-degraded-';
      const png = prepared ? path.join(prepared, variant+'-'+page+'.png') : fileURLToPath(new URL('./fixtures/'+name+page+'.png', import.meta.url));
      const {data} = await worker.recognize(png, {}, {blocks:true});
      const cells = Array.from({length:8}, () => Array.from({length:4}, () => []));
      for (const block of data.blocks || []) for (const paragraph of block.paragraphs) {
        for (const line of paragraph.lines) for (const word of line.words) {
          let x=(word.bbox.x0+word.bbox.x1)/2, y=(word.bbox.y0+word.bbox.y1)/2;
          if (variant === 'enlarged' || variant === 'both') {
            x /= 3;
            y /= 3;
          }
          if (variant === 'both' || variant === 'straightened') {
            x *= 2;
            y *= 2;
          } else if (variant === 'degraded' || variant === 'enlarged') {
            const dx=x-180, dy=y-100, radians=2*Math.PI/180;
            x=2*(180+dx*Math.cos(radians)-dy*Math.sin(radians));
            y=2*(100+dx*Math.sin(radians)+dy*Math.cos(radians));
          }
          const row=Math.round((y-101)/38), column=Math.floor((x-145)/135);
          if(row>=0 && row<8 && column>=0 && column<4) cells[row][column].push(word.text);
        }
      }
      trials.push({variant,page,cells:cells.map(row=>row.map(parts=>parts.join(' ') || null))});
    }
  }
} finally {
  await worker.terminate();
}
console.log(JSON.stringify(trials));
