using System.Net.Http;
using System.Security.Cryptography;
using System.Text.Json.Nodes;

sealed partial class Studio {
    readonly JsonArray catalog;
    readonly Dictionary<string,CancellationTokenSource> transfers = new();
    static readonly HttpClient modelClient = new(new HttpClientHandler { UseCookies=false }) { Timeout=TimeSpan.FromMinutes(5) };
    string ModelFolder => Path.Combine(home,"models");
    string ModelPath(JsonNode file) => Path.Combine(ModelFolder,Path.GetFileName(file["file"]!.ToString()));
    bool Installed(JsonNode model) => model["files"]!.AsArray().All(f => {
        var info = new FileInfo(ModelPath(f!));
        return info.Exists && info.Length==f!["size"]!.GetValue<long>();
    });
    void CatalogState() {
        var installed = catalog.Where(m=>Installed(m!)).Select(m=>m!["id"]!.ToString()).ToArray();
        var disk = new DriveInfo(Path.GetPathRoot(home)!);
        double storage = disk.AvailableFreeSpace / 1073741824d;
        var memory = new Microsoft.VisualBasic.Devices.ComputerInfo();
        double ram = memory.TotalPhysicalMemory / 1073741824d;
        double available = memory.AvailablePhysicalMemory / 1073741824d;
        Send("catalog",new {models=catalog,installed,ram,available,storage,budget=Math.Max(0,available-1),reserve=1});
    }
    async Task CatalogCommand(string op,string id) {
        var model = catalog.First(m=>m!["id"]!.ToString()==id)!;
        var assets = model["files"]!.AsArray();
        if (op=="cancel") {
            if (transfers.TryGetValue(id,out var task)) task.Cancel();
            return;
        }
        if (transfers.ContainsKey(id)) return;
        if (op=="delete") {
            try {
                foreach (var entry in assets) File.Delete(ModelPath(entry!));
            } finally { CatalogState(); Send("idle",true); }
            return;
        }
        if (op=="openCatalog") {
            if (!Installed(model)) throw new IOException("Vuelve a descargar el modelo.");
            await StartModel(ModelPath(assets[0]!),assets.Count>1 ? ModelPath(assets[1]!) : null,id);
            return;
        }
        using var cancel = new CancellationTokenSource();
        transfers[id] = cancel;
        try {
            Directory.CreateDirectory(ModelFolder);
            foreach (var asset in assets) await DownloadWeight(id,asset!,cancel.Token);
            Send("notice","Modelo descargado y verificado.");
        } catch (OperationCanceledException) when (cancel.IsCancellationRequested) {
            Send("notice","Descarga cancelada.");
        } finally {
            transfers.Remove(id);
            Send("download",new{id,status=16});
            CatalogState();
        }
    }
    async Task DownloadWeight(string id,JsonNode entry,CancellationToken ct) {
        string path=ModelPath(entry), file=Path.GetFileName(path);
        string temp=path+"."+Guid.NewGuid().ToString("N")+".part";
        long total=entry["size"]!.GetValue<long>(), bytes=0;
        void Progress(int status) => Send("download",new{id,file,status,bytes,total});
        Progress(1);
        try {
            using var response=await modelClient.GetAsync(entry["url"]!.ToString(),HttpCompletionOption.ResponseHeadersRead,ct);
            response.EnsureSuccessStatusCode();
            using var stream=await response.Content.ReadAsStreamAsync(ct);
            using var digest=IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            await using (var output=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None,131072,true)) {
                byte[] buffer=new byte[131072];
                long next=0;
                int n;
                while ((n=await stream.ReadAsync(buffer.AsMemory(),ct))>0) {
                    bytes+=n;
                    if (bytes>total) throw new IOException("Tamaño inesperado del modelo.");
                    digest.AppendData(buffer,0,n);
                    await output.WriteAsync(buffer.AsMemory(0,n),ct);
                    if (Environment.TickCount64>=next) { Progress(2); next=Environment.TickCount64+300; }
                }
            }
            Progress(8);
            if (bytes!=total || !Convert.ToHexString(digest.GetHashAndReset()).Equals(entry["sha256"]!.ToString(),StringComparison.OrdinalIgnoreCase))
                throw new IOException("El modelo descargado no coincide con el catálogo.");
            File.Move(temp,path,true);
        } finally { File.Delete(temp); }
    }
}
