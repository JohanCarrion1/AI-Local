"use strict";
// Offline only. The PptxGenJS 4.0.1 browser bundle includes JSZip 3.10.1.
const Office = (() => {
  let loading;
  function load() {
    if (!loading) loading = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "vendor/pptxgen.bundle.js";
      script.onload = resolve;
      script.onerror = () => { loading = null; reject(new Error("No se pudo abrir el exportador.")); };
      document.head.append(script);
    });
    return loading;
  }

  function table(text) {
    const lines = text.trim().split(/\r?\n/);
    const pipes = lines.filter(line => /^\s*\|.*\|\s*$/.test(line));
    if (pipes.length >= 2) return pipes.map(line => line.trim().slice(1,-1).split("|").map(c => c.trim()))
      .filter(row => !row.every(c => /^:?-{2,}:?$/.test(c)));
    const first = lines[0].replace(/"(?:[^"]|"")*"/g,"");
    const sep = ["\t",";",",","|"].find(c => first.includes(c)) || ",";
    const rows = [];
    let row = [], field = "", quoted = false;
    const data = lines.join("\n");
    for (let i=0; i<data.length; i++) {
      const c = data[i];
      if (c === '"' && (quoted || !field)) {
        if (quoted && data[i+1] === '"') { field += '"'; i++; }
        else quoted = !quoted;
      } else if (!quoted && (c === sep || c === "\n")) {
        row.push(field);
        field = "";
        if (c === "\n") { rows.push(row); row = []; }
      } else field += c;
    }
    row.push(field);
    rows.push(row);
    return rows;
  }
  function xml(value) {
    return value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,"").replaceAll("&","&amp;")
      .replaceAll("<","&lt;").replaceAll(">","&gt;");
  }
  async function workbook(text) {
    const zip = new JSZip();
    const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    const sheets = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    const rel = (kind,target) => '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="'+office+'/'+kind+'" Target="'+target+'"/></Relationships>';
    zip.file("[Content_Types].xml",`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
    </Types>`);
    zip.file("_rels/.rels",rel("officeDocument","xl/workbook.xml"));
    zip.file("xl/_rels/workbook.xml.rels",rel("worksheet","worksheets/sheet1.xml"));
    zip.file("xl/workbook.xml",`<workbook xmlns="${sheets}" xmlns:r="${office}"><sheets><sheet name="Datos" sheetId="1" r:id="rId1"/></sheets></workbook>`);
    const rows = table(text);
    const width = rows.reduce((n,row) => Math.max(n,row.length),1);
    if (width > 16384 || rows.length > 1048576) throw new Error("La tabla supera el tamaño de una hoja de Excel.");
    const cells = rows.map((row,i) => '<row r="'+(i+1)+'">'+row.map(value => {
      if (value.length > 32767) throw new Error("Una celda supera los 32 767 caracteres de Excel.");
      // Preserve leading zeroes and treat formulas from model output as literal text.
      if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(value) && value.length <= 15)
        return '<c t="n"><v>'+value+'</v></c>';
      return '<c t="inlineStr"><is><t xml:space="preserve">'+xml(value)+'</t></is></c>';
    }).join("")+"</row>").join("");
    zip.file("xl/worksheets/sheet1.xml",`<worksheet xmlns="${sheets}"><cols><col min="1" max="${width}" width="24" customWidth="1"/></cols><sheetData>${cells}</sheetData></worksheet>`);
    return zip.generateAsync({type:"base64",compression:"DEFLATE"});
  }
  async function slides(text) {
    const deck = new PptxGenJS();
    deck.layout = "LAYOUT_WIDE";
    deck.author = "Milo";
    const parts = text.trim().split(/^\s*---+\s*$/m);
    const groups = parts.length > 1 ? parts : text.split(/\n(?=#{1,2} )/);
    for (const part of groups.filter(p => p.trim())) {
      const [first,...lines] = part.trim().split(/\r?\n/);
      const slide = deck.addSlide();
      slide.background = {color:"201D1C"};
      slide.addShape(deck.ShapeType.rect,{x:0.8,y:0.65,w:1.1,h:0.07,fill:{color:"FF995E"},line:{transparency:100}});
      const style = {x:0.8,w:11.7,fontFace:"Aptos",margin:0,fit:"shrink",valign:"top"};
      slide.addText(first.replace(/^#+\s*/,""),{...style,y:1,h:1.25,bold:true,fontSize:35,color:"FFAC78"});
      slide.addText(lines.join("\n").trim(),{...style,y:2.45,h:4.35,fontSize:23,color:"FFF8F1",paraSpaceAfter:10});
    }
    return deck.write({outputType:"base64",compression:true});
  }
  return { async encode(format,text) {
    await load();
    return format === "xlsx" ? workbook(text) : slides(text);
  }};
})();

// Native readers only pass bounded XML parts. Never display attachment markup as HTML.
function officeText(parts) {
  function read(path) {
    const xml = parts[path];
    if (/<!DOCTYPE/i.test(xml)) throw new Error("XML no permitido.");
    const doc = new DOMParser().parseFromString(xml,"application/xml");
    if (doc.querySelector("parsererror")) throw new Error("Documento dañado.");
    return doc;
  }
  const nodes = (parent,tag) => Array.from(parent.getElementsByTagNameNS("*",tag));
  const text = node => nodes(node,"t").map(t=>t.textContent).join("");
  const shared = "xl/sharedStrings.xml";
  const strings = parts[shared] ? nodes(read(shared),"si").map(text) : [];
  const output = [];
  for (const path of Object.keys(parts).sort((a,b)=>a.localeCompare(b,"en",{numeric:true}))) {
    if (path===shared) continue;
    const doc=read(path);
    if (path.startsWith("xl/")) {
      output.push(path.split("/").pop().split(".")[0]);
      for (const row of nodes(doc,"row")) {
        const cells = nodes(row,"c").map(c=>{
          const v = nodes(c,"v")[0]?.textContent ?? text(c);
          const value = c.getAttribute("t")==="s" ? strings[Number(v)] : v;
          const ref = c.getAttribute("r");
          return (ref ? ref+"=" : "") + (value || nodes(c,"f")[0]?.textContent || "");
        });
        output.push(cells.join("\t"));
      }
    } else {
      if (path.startsWith("ppt/")) output.push("Diapositiva " + path.match(/\d+/)[0]);
      for (const p of nodes(doc,"p")) output.push(text(p));
    }
  }
  return output.join("\n").trim();
}
