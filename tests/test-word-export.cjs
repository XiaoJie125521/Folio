'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const AdmZip = require('adm-zip');
const word = require('../electron/lib/word-export');

const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const which = (name) => {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    for (const ext of exts) { const file = path.join(dir, name + ext); if (fs.existsSync(file)) return file; }
  }
  return '';
};

function crc32(buf) {
  let c = ~0;
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
  return ~c >>> 0;
}
/** A solid PNG of the given size. */
function png(width, height) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  const rows = Buffer.alloc((width * 3 + 1) * height, 0x80);
  for (let y = 0; y < height; y++) rows[y * (width * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
/** A one-page PDF, 72 × 36 pt, with a filled box. */
function pdf() {
  const content = '0 0 1 rg 6 6 60 24 re f';
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 72 36]/Contents 4 0 R>>', `<</Length ${content.length}>>\nstream\n${content}\nendstream`];
  let out = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => { const at = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  return out + `trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'folio-word-test-'));
  try {
    assert.deepEqual(word.groups('{a}{{b}{c}} tail').groups, ['a', '{b}{c}']);
    assert.equal(word.versionOk('3.0'), true);
    assert.equal(word.versionOk('3.12.1'), true);
    assert.equal(word.versionOk('2.19.2'), false);
    assert.equal(word.lua({ a: 'x"\n\\', b: [1, true, null] }), '{["a"]="x\\"\\n\\\\",["b"]={1,true,nil}}');

    // The build's own numbers: one \newlabel per label (cleveref copies skipped), \bibcite, and the
    // .aux of every \include.
    write(path.join(dir, 'main.aux'), String.raw`\relax
\bibcite{knuth}{1}
\bibcite{lamport}{2}
\newlabel{eq:a}{{1.1}{1}{}{equation.1.1}{}}
\newlabel{eq:a@cref}{{[equation][1][1]1.1}{1}}
\newlabel{lem:x}{{1.1}{1}{}{theorem.1.1}{}}
\newlabel{thm:main}{{1.2}{1}{}{theorem.1.2}{}}
\newlabel{tab:t}{{1}{1}{数据}{table.1}{}}
\newlabel{fig:p}{{\relax 1}{1}{点}{figure.1}{}}
\@input{chap.aux}
`);
    write(path.join(dir, 'chap.aux'), String.raw`\relax
\newlabel{sec:more}{{2}{3}{更多}{section.2}{}}
`);
    const aux = word.readAux(path.join(dir, 'main.aux'));
    assert.deepEqual(aux.cites, { knuth: '1', lamport: '2' });
    assert.deepEqual(aux.labels['eq:a'], { num: '1.1', page: '1', kind: 'equation' });
    assert.equal(aux.labels['fig:p'].num, '1');
    assert.equal(aux.labels['sec:more'].kind, 'section');
    assert.ok(!('eq:a@cref' in aux.labels));

    write(path.join(dir, 'main.bbl'), String.raw`\begin{thebibliography}{1}
\bibitem{knuth}
D.~E. Knuth.
\newblock {\em The \TeX book}.
\newblock Addison-Wesley, 1984.

\bibitem{lamport}
L.~Lamport.
\newblock {\em \LaTeX: A Document Preparation System}.
\newblock Addison-Wesley, 1994.
\end{thebibliography}
`);
    const bbl = word.readBbl(path.join(dir, 'main.bbl'));
    assert.deepEqual(bbl.map((b) => b.key), ['knuth', 'lamport']);
    assert.ok(!bbl[0].text.includes('newblock') && bbl[0].text.includes('Addison-Wesley, 1984.'));

    const info = word.describe(String.raw`\documentclass[12pt]{ctexbook}
\usepackage[super]{gbt7714}
\graphicspath{{fig/}{img/}}
\setcounter{secnumdepth}{2}
\numberwithin{equation}{section}
\newtheorem{theorem}{定理}[chapter]
\newtheorem{lemma}[theorem]{引理}`);
    assert.equal(info.book, true);
    assert.equal(info.lang, 'zh');
    assert.equal(info.citeSuper, true);
    assert.equal(info.secnumdepth, 2);
    assert.deepEqual(info.graphics, ['fig/', 'img/']);
    assert.deepEqual(info.within, { equation: 'section', figure: 'chapter', table: 'chapter' });
    assert.deepEqual(info.theorems, { theorem: { counter: 'theorem', within: 'chapter' }, lemma: { counter: 'theorem', within: 'chapter' } });
    assert.equal(word.describe('\\documentclass{article}\nHello').lang, 'en');

    // \input files are read in place, comments dropped, verbatim kept as written.
    write(path.join(dir, 'parts/intro.tex'), 'Intro text % a comment\n');
    write(path.join(dir, 'flat.tex'), '\\input{parts/intro}\n\\begin{verbatim}\n50% kept\n\\end{verbatim}\n');
    const flat = word.flatten(path.join(dir, 'flat.tex'));
    assert.ok(flat.includes('Intro text') && !flat.includes('a comment') && flat.includes('50% kept'));

    const styles = word.restyle('<w:styles><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Cambria"/></w:rPr></w:rPrDefault></w:docDefaults>'
      + '<w:style w:type="paragraph" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>', 'zh', false);
    assert.ok(styles.includes('宋体') && !styles.includes('Cambria'), 'Chinese body font');
    assert.equal((styles.match(/w:styleId="Normal"/g) || []).length, 1, 'Normal is replaced, not duplicated');
    assert.ok(/w:styleId="Table"[\s\S]*w:tblBorders/.test(styles), 'three-line table style');

    const pandoc = word.findPandoc();
    if (!pandoc) { console.log('PASS Word export helpers (pandoc not installed, conversion skipped)'); return; }

    // A whole export: numbers from the build, a numbered bibliography as the PDF shows it, a PNG and a
    // PDF figure, one TikZ drawing that renders and one that does not.
    fs.writeFileSync(path.join(dir, 'dot.png'), png(40, 20));
    fs.writeFileSync(path.join(dir, 'box.pdf'), pdf());
    fs.writeFileSync(path.join(dir, 'tikz.png'), png(60, 30));
    write(path.join(dir, 'main.tex'), String.raw`\documentclass{ctexart}
\usepackage{amsmath,graphicx,tikz}
\newtheorem{theorem}{定理}[section]
\newtheorem{lemma}[theorem]{引理}
\begin{document}
\section{引言}
见式~\eqref{eq:a}、表~\ref{tab:t}、定理~\ref{thm:main}、图~\ref{fig:p}，文献~\cite{knuth,lamport}。
\begin{equation}\label{eq:a}
E = mc^2
\end{equation}
\begin{lemma}\label{lem:x}
引理内容。
\end{lemma}
\begin{theorem}\label{thm:main}
定理内容。
\end{theorem}
\begin{table}[h]
\centering
\caption{数据}\label{tab:t}
\begin{tabular}{cc}
\hline
a & b \\
\hline
1 & 2 \\
\hline
\end{tabular}
\end{table}
\begin{figure}[h]
\centering
\includegraphics{dot}
\caption{点}\label{fig:p}
\end{figure}
\begin{figure}[h]
\centering
\includegraphics{box}
\caption{框}
\end{figure}
\begin{tikzpicture}
\draw (0,0) -- (1,1);
\end{tikzpicture}

\begin{tikzpicture}
\draw (0,0) circle (1);
\end{tikzpicture}
\bibliographystyle{plain}
\bibliography{refs}
\end{document}
`);
    const snippets = [];
    const exporter = new word.WordExport({
      project: { rootFile: path.join(dir, 'main.tex') },
      compiler: {
        cacheDir: () => path.join(dir, 'no-cache'),
        snippet: async (req) => { snippets.push(req); return snippets.length === 1 ? { ok: true, png: path.join(dir, 'tikz.png'), width: 576, dpi: 576 } : { ok: false }; }
      },
      tex: { get: (name) => which(name === 'mgs' ? (process.platform === 'win32' ? 'gswin64c' : 'gs') : name), env: {} },
      dataDir: path.join(dir, 'data')
    });
    const st = await exporter.status();
    assert.equal(st.ok, true);
    assert.equal(st.output, path.join(dir, 'main.docx'));
    assert.ok(st.builtAt > 0, 'the build is found next to the document');
    if (!st.pandoc.supported) { console.log(`PASS Word export helpers (pandoc ${st.pandoc.version} too old, conversion skipped)`); return; }

    const stages = [];
    const output = path.join(dir, 'out', 'main.docx');
    fs.mkdirSync(path.dirname(output));
    const res = await exporter.export({ output }, (s) => stages.push(s));
    assert.equal(res.ok, true, res.error);
    assert.equal(res.numbered, true);
    assert.equal(res.citations, 'build');
    assert.equal(res.tikz, 2);
    assert.equal(res.tikzFailed, 1);
    assert.deepEqual(stages, ['读取文档', '渲染 TikZ 图 1/2', '渲染 TikZ 图 2/2', '准备图片', '生成 Word']);
    assert.equal(snippets[0].kind, 'tikz');
    assert.match(snippets[0].code, /^\\begin\{tikzpicture\}/);

    const zip = new AdmZip(output);
    const xml = zip.readAsText('word/document.xml');
    const text = xml.replace(/<w:tab\/>/g, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');
    for (const want of ['(1.1)', '表 1', '定理 1.2', '图 1', '参考文献', 'Addison-Wesley, 1984.', '［TikZ 图未能渲染］']) {
      assert.ok(text.includes(want), `document has ${want}`);
    }
    assert.match(text, /\[1[,–]\s?2\]/, 'numeric citation from the build');
    assert.match(text, /引理\s*1\.1/);
    assert.match(text, /定理\s*1\.2/);
    assert.match(text, /1\s*引言/, 'numbered heading');
    assert.ok(!text.includes('??'), 'every reference resolved');
    const media = zip.getEntries().filter((e) => e.entryName.startsWith('word/media/'));
    const rendered = !!(which('pdftoppm') || which('pdftocairo') || which(process.platform === 'win32' ? 'gswin64c' : 'gs'));
    assert.equal(media.length, rendered ? 3 : 2, 'PNG figure, TikZ drawing and, with a renderer, the PDF figure');
    if (rendered) assert.ok(xml.includes('cx="914400"'), 'a 1 in wide PDF figure keeps its size');
    else assert.ok(res.warnings.some((w) => w.includes('box')), 'a PDF figure that cannot be rendered is reported');
    assert.ok(zip.readAsText('word/styles.xml').includes('宋体'), 'paper styles from the reference document');
    console.log('PASS Word export: build numbers and bibliography, theorems, figures, TikZ, paper styles');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((err) => { console.error(err); process.exit(1); });
