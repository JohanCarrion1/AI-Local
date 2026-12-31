using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using System.Diagnostics;
using System.IO.Compression;
using System.Net;
using System.Net.Sockets;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

static class Program {
    [STAThread]
    static int Main(string[] args) {
        bool test = args.Contains("--smoke");
        if (test) AppDomain.CurrentDomain.UnhandledException += (_,e) =>
            File.WriteAllText(Path.Combine(Path.GetTempPath(),"nexo-smoke.log"),e.ExceptionObject.ToString());
        ApplicationConfiguration.Initialize();
        string bundle = Path.Combine(Path.GetTempPath(),"Milo-"+Guid.NewGuid().ToString("N"));
        try {
            using var stream=Assembly.GetExecutingAssembly().GetManifestResourceStream("bundle.zip")!;
            ZipFile.ExtractToDirectory(stream,bundle);
            using var app=new Studio(bundle,test);
            Application.Run(app);
            return app.ExitStatus;
        } catch(Exception ex) { Error(ex,test); return 1; }
        finally {
            // Windows may briefly retain mapped engine files after process exit.
            for (int attempt=0;attempt<5 && Directory.Exists(bundle);attempt++) {
                try { Directory.Delete(bundle,true); break; }
                catch(Exception ex) when (ex is IOException or UnauthorizedAccessException) {
                    if (attempt<4) Thread.Sleep(100*(attempt+1));
                    else Trace.WriteLine(ex);
                }
            }
        }
    }
    internal static void Error(Exception ex,bool test) {
        if(test) File.WriteAllText(Path.Combine(Path.GetTempPath(),"nexo-smoke.log"),ex.ToString());
        else MessageBox.Show(ex.Message,"Milo",MessageBoxButtons.OK,MessageBoxIcon.Warning);
    }
}

sealed partial class Studio : Form {
    readonly WebView2 view=new(){Dock=DockStyle.Fill};
    readonly string home=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Nexo");
    readonly HttpClient http=new(new HttpClientHandler{AllowAutoRedirect=false,UseCookies=false}) {Timeout=TimeSpan.FromMinutes(5)};
    readonly string serverExe;
    readonly bool smoke;
    public int ExitStatus=1;
    Process? server;
    CancellationTokenSource? generation;
    string token="",login="";
    string Credential => Path.Combine(home,"account.bin");
    public Studio(string bundle,bool test) {
        smoke=test;
        catalog=JsonNode.Parse(File.ReadAllText(Path.Combine(bundle,"ui","models.json")))!.AsArray();
        Text="Milo Studio"; Width=1400; Height=930; MinimumSize=new Size(920,620);
        BackColor=Color.FromArgb(26,24,22); ForeColor=Color.WhiteSmoke;
        Icon=System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        Directory.CreateDirectory(home);
        serverExe=Directory.GetFiles(Path.Combine(bundle,"engine"),"llama-server.exe",SearchOption.AllDirectories).First();
        if(!test && File.Exists(Credential)) {
            try {
                var saved=Encoding.UTF8.GetString(ProtectedData.Unprotect(File.ReadAllBytes(Credential),null,DataProtectionScope.CurrentUser)).Split('\n');
                login=saved[0];token=saved[1];
            } catch(Exception) { login=token=""; }
        }
        SetupWorkspace();
        Shown+=async (_,_)=>{
            try {
                var env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(home,test?"Smoke":"WebView"));
                await view.EnsureCoreWebView2Async(env);
                var core=view.CoreWebView2;
                core.Settings.AreDevToolsEnabled=false;
                core.Settings.AreHostObjectsAllowed=false;
                core.SetVirtualHostNameToFolderMapping("nexo.example",Path.Combine(bundle,"ui"),CoreWebView2HostResourceAccessKind.DenyCors);
                core.NavigationStarting+=(_,e)=>{e.Cancel=e.Uri!="https://nexo.example/index.html";};
                core.NewWindowRequested+=(_,e)=>e.Handled=true;
                core.WebMessageReceived+=async (_,e)=>{
                    if(e.Source!="https://nexo.example/index.html") return;
                    var data=JsonNode.Parse(e.WebMessageAsJson)!.AsObject();
                    string op=Val(data,"action"); var p=data["data"]!.AsObject();
                    try {await HandleCommand(op,p);}
                    catch(Exception err) {
                        if(op=="chat") {Send("operationError",new{action="chat",message=err.Message});Send("done",false);}
                        else if(op=="serverModels") Send("serverError",err.Message);
                        else if(op=="api") Send("apiResult",new{id=Val(p,"id"),error=err.Message});
                        else if(op=="fs") Send("fsresult",new{id=Val(p,"id"),ok=false,error=err.Message});
                        else if(op=="connect") Send("githubError",new{action=op,message=err.Message});
                        else Send("error",err.Message);
                    }
                };
                core.NavigationCompleted+=async (_,e)=>{
                    if(!smoke) return;
                    try {
                        string ready=await core.ExecuteScriptAsync("typeof receive==='function' && !!document.querySelector('#serverUrl') && typeof deskCall==='function' && typeof Native.command==='function' && typeof openPicker==='function' && !!document.querySelector('#serverGroup button')");
                        CatalogState();
                        string loaded="false";
                        for (int attempt=0;attempt<40 && loaded!="true";attempt++) {
                            await Task.Delay(100);
                            loaded=await core.ExecuteScriptAsync("state.models.some(m=>m.kind==='code' && m.vision) && !!document.querySelector('[data-page=library]')");
                        }
                        if(loaded!="true") throw new Exception("No se recibió el catálogo de Windows.");
                        string settings=await core.ExecuteScriptAsync("openSettings('appearance'); document.querySelector('#settings').open && !document.querySelector('[data-settings-panel=appearance]').hidden && !document.querySelector('#settingsNav [data-target=resources]')");
                        if(settings!="true") throw new Exception("No se pudo abrir Apariencia en Windows.");
                        await core.ExecuteScriptAsync("""
                            showSettingsPanel('studio');
                            for(const id of ['editorWrap','editorTabs','showTree','showConsole','consoleWrap']) $(id).click();
                            for(const [id,value] of Object.entries({editorFont:'Courier New',editorSize:'14',studioTheme:'Claro',studioWidth:'Más chat'})){
                                $(id).value=value; $(id).dispatchEvent(new Event('change'));
                            }
                            """);
                        for(int attempt=0;attempt<40 && lastLayout!="Más chat";attempt++) await Task.Delay(100);
                        if(!editor.WordWrap || editor.AcceptsTab || !top.Panel1Collapsed || !left.Panel2Collapsed ||
                           console.WordWrap || !split.Panel1Collapsed || lastLayout!="Más chat" ||
                           editor.Font.Size!=14 || editor.Font.Name!="Courier New" || editor.BackColor.ToArgb()!=Color.White.ToArgb())
                            throw new Exception("Fallo de opciones de escritorio.");
                        await core.ExecuteScriptAsync("document.querySelector('#settings').close()");
                        if(!e.IsSuccess || ready!="true") throw new Exception("No se pudo iniciar la interfaz de escritorio. "+e.WebErrorStatus);
                        using (var doc = new ZipArchive(new MemoryStream(WordDocument("Prueba & <Milo>")))) {
                            if (doc.GetEntry("word/document.xml") == null) throw new Exception("DOCX incompleto");
                        }
                        string pdf = Path.Combine(bundle,"prueba.pdf");
                        await SavePdf(pdf,"Milo");
                        if (!File.ReadAllBytes(pdf).AsSpan().StartsWith("%PDF-"u8)) throw new Exception("PDF inválido");
                        using var proc=Process.Start(new ProcessStartInfo(serverExe,"--version"){UseShellExecute=false,CreateNoWindow=true})!;
                        await proc.WaitForExitAsync();
                        if(proc.ExitCode!=0) throw new Exception("llama-server --version failed: "+proc.ExitCode);
                        string fixture=Environment.GetEnvironmentVariable("MILO_TEST_GGUF")??"";
                        if(!File.Exists(fixture))throw new Exception("Missing GGUF fixture");
                        await StartModel(fixture);
                        await Chat(new JsonObject{
                            ["server"]=new JsonObject{["url"]=localOrigin+"/v1",["model"]=Path.GetFileNameWithoutExtension(fixture)},
                            ["messages"]=new JsonArray(new JsonObject{["role"]="user",["content"]="Reply with the number only: 2+2="}),
                            ["maxTokens"]=16
                        });
                        ExitStatus=0;
                    } catch(Exception ex){Program.Error(ex,true);}
                    Close();
                };
                core.Navigate("https://nexo.example/index.html");
            } catch(Exception ex){Program.Error(ex,smoke); Close();}
        };
        FormClosed+=(_,_)=>{generation?.Cancel();StopServer();StopTask();http.Dispose();};
    }

    static string Val(JsonObject p,string name)=>p[name]?.ToString()??"";
    void Send(string type,object data) {
        if(!IsDisposed && view.CoreWebView2!=null)
            view.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new {type,data}));
    }
    void State()=>Send("account",new{connected=token.Length>0,githubLogin=login});
    static Uri Endpoint(string address,string suffix) {
        var u=new Uri(address.Trim().TrimEnd('/'));
        if(u.UserInfo!="" || u.Query!="" || u.Fragment!="" ||
            !(u.Scheme=="https" || (u.Scheme=="http" && u.IsLoopback)))
            throw new Exception("Utiliza localhost o HTTPS, sin credenciales en la URL.");
        string url=u.AbsoluteUri.TrimEnd('/');
        foreach(string tail in new[]{"/chat/completions","/models"})
            if(url.EndsWith(tail)) url=url[..^tail.Length];
        return new Uri(url+(url.EndsWith("/v1")?"":"/v1")+suffix);
    }
    async Task Chat(JsonObject p) {
        if(generation!=null) throw new Exception("Ya hay una respuesta en curso.");
        using var cancel=new CancellationTokenSource(TimeSpan.FromMinutes(15));
        var ct=cancel.Token; generation=cancel;
        string reason="stop";
        try {
            var config=p["server"]!.AsObject();
            var uri=Endpoint(Val(config,"url"),"/chat/completions");
            if (Val(p,"imageId").Length>0) {
                if (localOrigin!=uri.GetLeftPart(UriPartial.Authority) || photoId!=Val(p,"imageId") || photoData=="")
                    throw new IOException("Vuelve a adjuntar la foto al modelo local.");
                var message=p["messages"]!.AsArray().Last(m=>m?["imageId"]?.ToString()==photoId)!;
                message["content"]=new JsonArray(
                    new JsonObject{["type"]="text",["text"]=message["content"]?.ToString()},
                    new JsonObject{["type"]="image_url",["image_url"]=new JsonObject{["url"]=photoData}});
            }
            var data=new {model=Val(config,"model"),messages=p["messages"],stream=true,max_tokens=p["maxTokens"],
                temperature=p["sampling"]?["temp"]?.GetValue<double>() ?? (Val(p,"creativity")=="precise"?0.2:Val(p,"creativity")=="creative"?1.0:0.7)};
            using var req=new HttpRequestMessage(HttpMethod.Post,uri){Content=new StringContent(JsonSerializer.Serialize(data),Encoding.UTF8,"application/json")};
            if(uri.GetLeftPart(UriPartial.Authority)==localOrigin)
                req.Headers.Authorization=new AuthenticationHeaderValue("Bearer",localKey);
            using var res=await http.SendAsync(req,HttpCompletionOption.ResponseHeadersRead,ct);
            res.EnsureSuccessStatusCode();
            using var reader=new StreamReader(await res.Content.ReadAsStreamAsync(ct));
            var output=new StringBuilder();var timer=Stopwatch.StartNew();
            bool thinking=false, answering=false;
            void AppendDelta(JsonNode? delta) {
                var thought=delta?["reasoning_content"] ?? delta?["reasoning"];
                if(!answering && thought is JsonValue value && value.TryGetValue<string>(out var part) && !string.IsNullOrEmpty(part)) {
                    if(!thinking) output.Append("<think>");
                    thinking=true;
                    output.Append(part);
                }
                var content=delta?["content"]?.ToString();
                if(string.IsNullOrEmpty(content))return;
                if(thinking)output.Append("</think>");
                thinking=false;
                answering=true;
                output.Append(content);
            }
            if(res.Content.Headers.ContentType?.MediaType=="application/json") {
                var choice=JsonNode.Parse(await reader.ReadToEndAsync(ct))!["choices"]![0]!;
                AppendDelta(choice["message"]);reason=choice["finish_reason"]?.ToString()??"stop";
            } else {
                while(await reader.ReadLineAsync(ct) is string line) {
                    if(!line.StartsWith("data:")) continue;
                    string part=line[5..].Trim();
                    if(part=="[DONE]")break;
                    var choices=JsonNode.Parse(part)?["choices"]?.AsArray();
                    if(choices==null || choices.Count==0)continue;
                    var choice=choices[0]!;
                    AppendDelta(choice["delta"]);
                    if(timer.ElapsedMilliseconds>55){Send("answer",output.ToString());timer.Restart();}
                    if(choice["finish_reason"]!=null){reason=choice["finish_reason"]!.ToString();break;}
                }
            }
            if(output.Length==0) throw new Exception("El servidor no devolvió texto.");
            Send("answer",output.ToString());
        } catch(OperationCanceledException) when(cancel.IsCancellationRequested){reason="cancelled";}
        finally {generation=null;}
        Send("metrics",new{finishReason=reason,tps=0,stopped=reason=="cancelled"});Send("done",true);
    }

    async Task<JsonNode> Git(string method,string path,JsonNode? body,string auth) {
        if(auth.Length==0)throw new Exception("Conecta GitHub desde el perfil.");
        if(!path.StartsWith("/search/code?") && !path.StartsWith("/repos/") && path!="/user" && !path.StartsWith("/user/repos"))
            throw new Exception("Ruta de GitHub no permitida.");
        using var req=new HttpRequestMessage(new HttpMethod(method),"https://api.github.com"+path);
        req.Headers.Authorization=new AuthenticationHeaderValue("Bearer",auth);
        req.Headers.UserAgent.ParseAdd("Milo-Studio/2.16.2");
        if(body!=null)req.Content=new StringContent(body.ToJsonString(),Encoding.UTF8,"application/json");
        using var res=await http.SendAsync(req);
        if(res.StatusCode==HttpStatusCode.NotFound)throw new Exception("GitHub no encontró la ruta. Comprueba la rama y los permisos.");
        if(!res.IsSuccessStatusCode)throw new Exception($"GitHub HTTP {(int)res.StatusCode}. Revisa permisos y cambios en la rama.");
        string raw=await res.Content.ReadAsStringAsync();
        return string.IsNullOrEmpty(raw)?new JsonObject():JsonNode.Parse(raw)!;
    }

    async Task HandleCommand(string op,JsonObject p) {
        switch(op) {
            case "state":State();CatalogState();break;
            case "settingsLayout":SettingsLayout(p["open"]!.GetValue<bool>());break;
            case "studioOptions":ApplyStudioOptions(p);break;
            case "image": PickPhoto(Val(p,"sessionId"));break;
            case "clearImage": photoData=photoId="";break;
            case "download": case "openCatalog": case "cancel": case "delete":
                await CatalogCommand(op,Val(p,"id")); break;
            case "serverModels": {
                var url=Endpoint(Val(p,"url"),"/models");
                using var cts=new CancellationTokenSource(15000);
                var json=JsonNode.Parse(await http.GetStringAsync(url,cts.Token))!;
                var models=json["data"]!.AsArray().Select(m=>m!["id"]!.ToString()).ToArray();
                if(models.Length==0)throw new Exception("No hay modelos activos.");
                Send("serverModels",new{url=url.AbsoluteUri[..^7],models});break;
            }
            case "chat":await Chat(p);break;
            case "stop":generation?.Cancel();break;
            case "connect": {
                string secret=Val(p,"token").Trim();
                var me=await Git("GET","/user",null,secret);
                string account=me["login"]!.ToString();
                File.WriteAllBytes(Credential,ProtectedData.Protect(Encoding.UTF8.GetBytes(account+"\n"+secret),null,DataProtectionScope.CurrentUser));
                token=secret;login=account;State();break;
            }
            case "disconnect":File.Delete(Credential);token=login="";State();break;
            case "api": {
                var response=await Git(Val(p,"method"),Val(p,"path"),p["body"],token);
                Send("apiResult",new{id=Val(p,"id"),result=response});break;
            }
            case "openLink":case "tokenHelp": {
                var u=new Uri(op=="tokenHelp"?"https://github.com/settings/personal-access-tokens/new":Val(p,"url"));
                if(u.Scheme=="https" || u.Scheme=="http")Process.Start(new ProcessStartInfo(u.AbsoluteUri){UseShellExecute=true});
                break;
            }
            case "draftEmail":
                Process.Start(new ProcessStartInfo("mailto:?body="+Uri.EscapeDataString(Val(p,"text"))){UseShellExecute=true});
                break;
            case "export": await SaveDocument(p); break;
            case "attachFile": {
                using var pick=new OpenFileDialog{Multiselect=true};
                if(pick.ShowDialog()==DialogResult.OK)foreach(string f in pick.FileNames)
                    AttachDocument(f,p);
                break;
            }
            case "folderPick":PickFolder(true);break;
            case "folderClear":allowAI=false;Send("folder",new{name=""});break;
            case "fs":FolderAction(p);break;
            case "pickGGUF":await LoadGGUF();break;
        }
    }
    void StopServer() {
        localOrigin=localKey="";
        using var child=server;
        server=null;
        if (child==null || child.HasExited) return;
        try { child.Kill(true); }
        catch (InvalidOperationException) when (child.HasExited) { return; }
        child.WaitForExit(5000);
    }
    string photoData="",photoId="";
    void PickPhoto(string sessionId) {
        using var picker=new OpenFileDialog{Filter="Fotos|*.png;*.jpg;*.jpeg;*.bmp"};
        if (picker.ShowDialog(this)!=DialogResult.OK) return;
        using var image=Image.FromFile(picker.FileName);
        string Preview(int max) {
            double ratio=Math.Min(1d,max/(double)Math.Max(image.Width,image.Height));
            using var scaled=new Bitmap(image,Math.Max(1,(int)(image.Width*ratio)),Math.Max(1,(int)(image.Height*ratio)));
            using var bytes=new MemoryStream();
            scaled.Save(bytes,System.Drawing.Imaging.ImageFormat.Jpeg);
            return "data:image/jpeg;base64,"+Convert.ToBase64String(bytes.ToArray());
        }
        photoData=Preview(1280);
        photoId=Guid.NewGuid().ToString("N");
        Send("image",new{status="ready",sessionId,id=photoId,name=Path.GetFileName(picker.FileName),
            width=image.Width,height=image.Height,thumbnail=Preview(160)});
    }
    async Task LoadGGUF() {
        if(generation!=null)return;
        using var picker=new OpenFileDialog{Filter="Modelos GGUF|*.gguf"};
        if(picker.ShowDialog()!=DialogResult.OK)return;
        await StartModel(picker.FileName);
    }
    async Task StartModel(string filename,string? projector=null,string? modelId=null) {
        StopServer();
        int port;
        using(var bind=new TcpListener(IPAddress.Loopback,0)){bind.Start();port=((IPEndPoint)bind.LocalEndpoint).Port;}
        string host="http://127.0.0.1:"+port;
        string key=Guid.NewGuid().ToString("N");
        var info=new ProcessStartInfo(serverExe){UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=Path.GetDirectoryName(serverExe)!};
        foreach(var arg in new[]{"--host","127.0.0.1","--port",port.ToString(),"-m",filename,"-c","4096","--alias",Path.GetFileNameWithoutExtension(filename),"--api-key",key})info.ArgumentList.Add(arg);
        if (projector!=null) {info.ArgumentList.Add("--mmproj");info.ArgumentList.Add(projector);}
        var child=Process.Start(info)!;server=child;
        Log("Cargando "+filename);
        for(int n=0;n<180;n++){
            await Task.Delay(1000);
            if(child!=server)return;
            if(child.HasExited)throw new Exception("No se pudo cargar el GGUF. Comprueba el archivo y la RAM.");
            try {
                using var req=new HttpRequestMessage(HttpMethod.Get,host+"/v1/models");
                req.Headers.Authorization=new AuthenticationHeaderValue("Bearer",key);
                using var res=await http.SendAsync(req);
                if(res.IsSuccessStatusCode) {
                    localOrigin=host;localKey=key;
                    Send("gguf",new{url=host+"/v1",model=Path.GetFileNameWithoutExtension(filename),modelId,vision=projector!=null});
                    Log("Modelo listo en "+host);return;
                }
            }catch(HttpRequestException){}
        }
        StopServer();throw new Exception("El modelo tardó demasiado en cargar.");
    }
    string localOrigin="",localKey="";
}
