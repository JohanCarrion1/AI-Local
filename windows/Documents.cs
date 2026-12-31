using System.IO.Compression;
using System.Net;
using System.Text;
using System.Text.Json.Nodes;
using System.Xml.Linq;
using System.Text.Json;

sealed partial class Studio {
    async Task SaveDocument(JsonObject p) {
        string format = Val(p,"format"), content = Val(p,"content");
        var invalid = Path.GetInvalidFileNameChars();
        string title = new string(Val(p,"title").Select(c => invalid.Contains(c) ? '_' : c).ToArray()).Trim(' ','.');
        if (title.Length == 0) title = "Milo";
        if (format != "raw") {
            if (format is not ("xlsx" or "pptx" or "pdf" or "docx" or "md" or "txt" or "html"))
                throw new ArgumentException("Formato no admitido");
            title += "." + format;
        }
        using var dlg = new SaveFileDialog { FileName=title, DefaultExt=Path.GetExtension(title).TrimStart('.') };
        if (dlg.ShowDialog(this) != DialogResult.OK) return;
        switch (format) {
            case "xlsx":
            case "pptx":
                File.WriteAllBytes(dlg.FileName,Convert.FromBase64String(content));
                break;
            case "pdf":
                await SavePdf(dlg.FileName,content);
                break;
            case "docx":
                File.WriteAllBytes(dlg.FileName,WordDocument(content));
                break;
            case "html":
                File.WriteAllText(dlg.FileName,DocumentHtml(content));
                break;
            default:
                File.WriteAllText(dlg.FileName,content);
                break;
        }
    }

    static string DocumentHtml(string text) =>
        "<!doctype html><meta charset=utf-8><style>body{white-space:pre-wrap;overflow-wrap:anywhere;font:12pt/1.5 Arial}</style><body>"
        + WebUtility.HtmlEncode(text) + "</body>";

    async Task SavePdf(string path,string content) {
        var core = view.CoreWebView2;
        string value = JsonSerializer.Serialize(content);
        string ready = await core.ExecuteScriptAsync("(() => {const node=document.createElement('pre'); node.id='printDocument'; node.textContent="+value+"; document.body.append(node); return true;})()");
        if (ready != "true") throw new IOException("No se pudo preparar el PDF.");
        try {
            if (!await core.PrintToPdfAsync(path)) throw new IOException("No se pudo generar el PDF.");
        } finally {
            await core.ExecuteScriptAsync("document.getElementById('printDocument')?.remove()");
        }
    }

    static byte[] WordDocument(string content) {
        using var output = new MemoryStream();
        using (var zip = new ZipArchive(output,ZipArchiveMode.Create,true)) {
            void Part(string name,string xml) {
                using var writer = new StreamWriter(zip.CreateEntry(name).Open(),new UTF8Encoding(false));
                writer.Write(xml);
            }
            Part("[Content_Types].xml","""
                <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
                  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
                  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
                </Types>
                """);
            Part("_rels/.rels","""
                <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
                  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
                </Relationships>
                """);
            XNamespace w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
            var paragraphs = content.ReplaceLineEndings("\n").Split('\n').Select(line =>
                new XElement(w+"p",new XElement(w+"r",new XElement(w+"t",new XAttribute(XNamespace.Xml+"space","preserve"),line))));
            Part("word/document.xml",new XElement(w+"document",new XAttribute(XNamespace.Xmlns+"w",w),
                new XElement(w+"body",paragraphs)).ToString(SaveOptions.DisableFormatting));
        }
        return output.ToArray();
    }
    void AttachDocument(string path, JsonObject request) {
        string purpose = Val(request,"purpose"), sessionId = Val(request,"sessionId");
        string name = Path.GetFileName(path), ext = Path.GetExtension(path).ToLowerInvariant();
        if (purpose.Length != 0 || ext is not (".xlsx" or ".pptx" or ".docx" or ".pdf")) {
            Send("attachment",new{name,text=ReadText(path),status="ok",purpose,sessionId});
            return;
        }
        if (ext == ".pdf") {
            if (new FileInfo(path).Length > 8*1024*1024) throw new IOException("El PDF supera los 8 MiB.");
            using var pdf = UglyToad.PdfPig.PdfDocument.Open(path);
            var text = new StringBuilder();
            foreach (var page in pdf.GetPages()) {
                text.AppendLine(UglyToad.PdfPig.DocumentLayoutAnalysis.TextExtractor.ContentOrderTextExtractor.GetText(page));
                if (text.Length > 24000) break;
            }
            if (string.IsNullOrWhiteSpace(text.ToString())) throw new IOException("PDF sin texto. Adjunta una captura con un modelo de visión.");
            Send("attachment",new{name,text=text.ToString(),status="ok",purpose,sessionId});
            return;
        }
        using var zip = ZipFile.OpenRead(path);
        var parts = new Dictionary<string,string>();
        long budget = 4*1024*1024;
        foreach (var entry in zip.Entries) {
            if (!System.Text.RegularExpressions.Regex.IsMatch(entry.FullName,@"^(word/document|xl/sharedStrings|xl/worksheets/sheet[0-9]+|ppt/slides/slide[0-9]+)\.xml$")) continue;
            budget -= entry.Length;
            if (budget<0) throw new IOException("El contenido XML supera 4 MiB.");
            using var reader = new StreamReader(entry.Open());
            parts[entry.FullName] = reader.ReadToEnd();
        }
        Send("attachment",new{name,parts,status="ok",purpose,sessionId});
    }
}
