using System.Diagnostics;
using System.Text;
using System.Text.Json.Nodes;

sealed partial class Studio {
    string root="",file="",original="";
    bool allowAI;
    Process? task;
    readonly TreeView files=new(){Dock=DockStyle.Fill,HideSelection=false,BorderStyle=BorderStyle.None};
    readonly RichTextBox editor=new(){Dock=DockStyle.Fill,AcceptsTab=true,WordWrap=false,DetectUrls=false,BorderStyle=BorderStyle.None};
    readonly RichTextBox console=new(){Dock=DockStyle.Fill,ReadOnly=true,DetectUrls=false,BorderStyle=BorderStyle.None};
    readonly Label caption=new(){Dock=DockStyle.Top,Height=28,Text="  Abre una carpeta para empezar",AutoEllipsis=true};
    readonly TextBox query=new(){Dock=DockStyle.Top,PlaceholderText="Buscar texto en el proyecto ↵"};
    readonly ComboBox build=new(){Width=305,DropDownStyle=ComboBoxStyle.DropDownList};
    void Log(string msg) {
        if(IsDisposed)return;
        if(console.TextLength>250000)console.Clear();
        console.AppendText(msg+Environment.NewLine);console.ScrollToCaret();
    }
    void SetupWorkspace() {
        var split=new SplitContainer{Dock=DockStyle.Fill,Width=1350,SplitterDistance=860,SplitterWidth=5};
        var left=new SplitContainer{Dock=DockStyle.Fill,Orientation=Orientation.Horizontal,Height=800,SplitterDistance=530};
        var top=new SplitContainer{Dock=DockStyle.Fill,Width=840,SplitterDistance=225};
        split.Panel1.Controls.Add(left);split.Panel2.Controls.Add(view);
        left.Panel1.Controls.Add(top); left.Panel2.Controls.Add(console);
        top.Panel1.Controls.Add(files);top.Panel1.Controls.Add(query);
        top.Panel2.Controls.Add(editor);top.Panel2.Controls.Add(caption);
        foreach(Control c in new Control[]{files,editor,console,query,caption}){
            c.BackColor=Color.FromArgb(22,30,30);c.ForeColor=Color.Gainsboro;
            c.Font=new Font("Consolas",10.5f);
        }
        editor.BackColor=Color.FromArgb(15,21,22);console.ForeColor=Color.FromArgb(141,235,189);
        caption.ForeColor=console.ForeColor;
        files.BeforeExpand+=(_,e)=>{if(e.Node?.Tag is string dir)Populate(e.Node.Nodes,dir);};
        files.NodeMouseDoubleClick+=(_,e)=>Guard(()=>{if(e.Node.Tag is string f && File.Exists(f))OpenText(f);});
        query.KeyDown+=async(_,e)=>{if(e.KeyCode==Keys.Enter){e.SuppressKeyPress=true;await Search();}};
        var menu=new MenuStrip{BackColor=Color.FromArgb(24,55,48),ForeColor=Color.White,Font=new Font("Segoe UI",10)};
        ToolStripMenuItem Group(string title) {var item=new ToolStripMenuItem(title);menu.Items.Add(item);return item;}
        void Add(ToolStripMenuItem group,string title,Action run,Keys shortcut=Keys.None){
            var item=new ToolStripMenuItem(title,null,(_,_)=>Guard(run)){ShortcutKeys=shortcut};
            group.DropDownItems.Add(item);
        }
        var project=Group("Proyecto");
        Add(project,"Abrir carpeta",()=>PickFolder(false),Keys.Control|Keys.O);
        Add(project,"Actualizar explorador",RefreshFiles,Keys.F5);
        Add(project,"Nuevo archivo",()=>{if(CanLeave()){file=original="";editor.Clear();caption.Text="  Nuevo archivo";}},Keys.Control|Keys.N);
        Add(project,"Guardar",Save,Keys.Control|Keys.S);
        Add(project,"Buscar en el proyecto",()=>query.Focus(),Keys.Control|Keys.Shift|Keys.F);
        Add(project,"Buscar siguiente en el editor",()=>{
            string term=Microsoft.VisualBasic.Interaction.InputBox("Texto a buscar","Buscar",editor.SelectedText);
            if(term.Length>0){if(editor.Find(term,editor.SelectionStart+editor.SelectionLength,RichTextBoxFinds.None)<0)editor.Find(term);editor.Focus();}
        },Keys.Control|Keys.F);
        Add(project,"Abrir en el Explorador",()=>Process.Start("explorer.exe","\""+Root()+"\""));
        Add(project,"Abrir PowerShell",()=>{var info=new ProcessStartInfo(SystemShell()){WorkingDirectory=Root(),UseShellExecute=true};info.ArgumentList.Add("-NoProfile");Process.Start(info);});
        var git=Group("Git");
        void Git(string label,params string[] args)=>Add(git,label,()=>RunGit(args));
        Git("Estado","status","--short","--branch");Git("Diferencias","diff");Git("Diferencias preparadas","diff","--cached");
        Git("Historial","log","-25","--oneline","--decorate","--graph");Git("Ramas","branch","-avv");
        Git("Inicializar aquí","init");Git("Actualizar referencias","fetch","--prune");
        Add(git,"Clonar desde GitHub",()=>{
            var url=Microsoft.VisualBasic.Interaction.InputBox("https://github.com/propietario/repositorio","Clonar");
            if(!System.Text.RegularExpressions.Regex.IsMatch(url,@"^https://github\.com/[\w.-]+/[\w.-]+$"))return;
            RunGit("clone",url);
        });
        Add(git,"Crear rama",()=>Branch(true));Add(git,"Cambiar rama",()=>Branch(false));
        Add(git,"Preparar archivo abierto",()=>RunGit("add","--",Relative()));
        Add(git,"Quitar archivo del índice",()=>RunGit("restore","--staged","--",Relative()));
        Add(git,"Commit de lo preparado",()=>{
            string msg=Microsoft.VisualBasic.Interaction.InputBox("Mensaje para los archivos preparados","Commit");
            if(!string.IsNullOrWhiteSpace(msg))RunGit("commit","-m",msg);
        });
        Git("Pull sin mezclar","pull","--ff-only");Git("Push a origin","push","-u","origin","HEAD");
        var tools=Group("Ejecutar");
        foreach(string preset in new[]{"dotnet build","dotnet test","npm run build","npm test","python -m pytest","cargo build","cargo test","gradlew.bat assembleDebug","gradlew.bat test","cmake --build build"})
            Add(tools,preset,()=>RunBuild(preset));
        Add(tools,"Detener proceso",StopTask);
        Add(tools,"Limpiar salida",()=>console.Clear());
        var ai=Group("Modelo");
        Add(ai,"Abrir GGUF local",async()=>{try{await LoadGGUF();}catch(Exception ex){Log(ex.Message);}});
        Add(ai,"Configurar llama.cpp",()=>Send("configure",new{}));
        Add(ai,"Compartir selección con el chat",()=>{
            string text=editor.SelectedText;
            if(text.Length==0)throw new Exception("Selecciona texto en el editor.");
            Send("attachment",new{status="ok",name=Path.GetFileName(file),text});
        });
        Add(ai,"Mostrar u ocultar editor",()=>split.Panel1Collapsed=!split.Panel1Collapsed,Keys.Control|Keys.E);
        Controls.Add(split);Controls.Add(menu);MainMenuStrip=menu;
        FormClosing+=(_,e)=>{if(!smoke&&!CanLeave())e.Cancel=true;};
        Log("NEXO STUDIO   /   Windows x64\nProyecto → Abrir carpeta    ·    Modelo → Abrir GGUF local o configurar llama.cpp\nGit usa las credenciales de Git para Windows. El perfil del chat usa la API de GitHub.");
    }
    void Guard(Action action){try{action();}catch(Exception e){Log(e.Message);}}
    bool Confirm(string message)=>MessageBox.Show(this,message,"Nexo Studio",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)==DialogResult.Yes;
    bool CanLeave()=>editor.Text==original || Confirm("¿Descartar los cambios sin guardar?");
    string Root()=>root.Length>0?root:throw new Exception("Abre primero una carpeta de proyecto.");
    string Relative()=>file.Length>0?Path.GetRelativePath(Root(),file):throw new Exception("Abre un archivo del proyecto.");
    void PickFolder(bool share) {
        if(!CanLeave())return;
        using var chooser=new FolderBrowserDialog{Description=share?"Compartir una carpeta con el asistente":"Abrir proyecto"};
        if(chooser.ShowDialog()!=DialogResult.OK)return;
        root=chooser.SelectedPath;file=original="";editor.Clear();caption.Text="  "+root;allowAI=share;
        Send("folder",new{name=share?Path.GetFileName(root):""});RefreshFiles();
    }
    static bool VisibleEntry(string f)=>!new[]{".git","node_modules",".gradle","bin","obj",".vs"}.Contains(Path.GetFileName(f),StringComparer.OrdinalIgnoreCase) && !File.GetAttributes(f).HasFlag(FileAttributes.ReparsePoint);
    void RefreshFiles()=>Populate(files.Nodes,Root());
    void Populate(TreeNodeCollection nodes,string dir) {
        nodes.Clear();
        try {
            foreach(string f in Directory.EnumerateFileSystemEntries(dir).Where(VisibleEntry).OrderByDescending(Directory.Exists).ThenBy(f=>f)){
                var node=nodes.Add(Path.GetFileName(f));node.Tag=f;
                if(Directory.Exists(f))node.Nodes.Add("…");
            }
        }catch(Exception e){Log(e.Message);}
    }
    static string ReadText(string f) {
        if(new FileInfo(f).Length>4000000)throw new Exception("Archivo de texto demasiado grande.");
        string s=File.ReadAllText(f,new UTF8Encoding(false,true));
        if(s.Contains('\0'))throw new Exception("Selecciona un archivo de texto.");
        return s;
    }
    string disk="";
    void OpenText(string f){
        if(!CanLeave())return;
        disk=ReadText(f);editor.Text=disk;original=editor.Text;file=f;caption.Text="  "+Relative();
    }
    void Save() {
        string target=file;
        if(target.Length==0){
            using var dlg=new SaveFileDialog{InitialDirectory=Root()};
            if(dlg.ShowDialog()!=DialogResult.OK)return;
            target=dlg.FileName;
        }else if(!File.Exists(target)||ReadText(target)!=disk)throw new Exception("El archivo cambió fuera del editor. Ábrelo de nuevo.");
        string next=disk.Contains("\r\n")?editor.Text.ReplaceLineEndings("\r\n"):editor.Text;
        File.WriteAllText(target,next);disk=next;file=target;original=editor.Text;caption.Text="  "+Relative();RefreshFiles();
        Log("Guardado · "+file);
    }
    async Task Search() {
        string word=query.Text.Trim(),start=root;
        if(word==""||start=="")return;
        try {
            var result=await Task.Run(()=>{
                var lines=new List<string>();var dirs=new Stack<string>();dirs.Push(start);
                while(dirs.Count>0 && lines.Count<250)foreach(string f in Directory.EnumerateFileSystemEntries(dirs.Pop()).Where(VisibleEntry)) {
                    if(Directory.Exists(f)){dirs.Push(f);continue;}
                    try {
                        int n=0;
                        foreach(string line in ReadText(f).Split('\n')) {
                            n++;
                            if(line.Contains(word,StringComparison.OrdinalIgnoreCase)) lines.Add($"{Path.GetRelativePath(start,f)}:{n}  {line[..Math.Min(line.Length,180)]}");
                            if(lines.Count>=250)return lines;
                        }
                    }catch(IOException){}catch(DecoderFallbackException){}catch(Exception){continue;}
                }
                return lines;
            });
            Log($"Búsqueda · {word} · {result.Count} coincidencias (hasta 250)\n"+string.Join("\n",result));
        }catch(Exception e){Log(e.Message);}
    }
    void Branch(bool create) {
        string name=Microsoft.VisualBasic.Interaction.InputBox("Nombre de la rama","Rama");
        if(!System.Text.RegularExpressions.Regex.IsMatch(name,@"^[a-zA-Z0-9][\w./-]*$"))return;
        RunGit(create?new[]{"switch","-c",name}:new[]{"switch",name});
    }
    static string SystemShell()=>Path.Combine(Environment.SystemDirectory,@"WindowsPowerShell\v1.0\powershell.exe");
    void RunBuild(string preset)=>Run(SystemShell(),new[]{"-NoProfile","-Command",preset.StartsWith("gradlew")?@".\"+preset:preset});
    void RunGit(params string[] args) {
        var exe=Environment.GetEnvironmentVariable("PATH")!.Split(';').Where(Path.IsPathFullyQualified)
            .Select(d=>Path.Combine(d,"git.exe")).FirstOrDefault(File.Exists)??throw new Exception("Instala Git para Windows y reinicia Nexo.");
        Run(exe,args);
    }
    void StopTask(){if(task is {HasExited:false})task.Kill(true);}
    async void Run(string exe,string[] args) {
        if(task!=null){Log("Hay un proceso en ejecución.");return;}
        try{
            string label=Path.GetFileName(exe)+" "+string.Join(" ",args);
            if(!Confirm("Ejecutar en "+Root()+"\n\n"+label+"\n\nUsa solo proyectos de confianza. Los scripts y hooks se ejecutan con tus permisos."))return;
            var info=new ProcessStartInfo(exe){WorkingDirectory=root,UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true};
            foreach(string arg in args)info.ArgumentList.Add(arg);
            Log("> "+label);
            using var child=Process.Start(info)!;task=child;
            async Task Drain(StreamReader reader){while(await reader.ReadLineAsync() is string line)Log(line);}
            await Task.WhenAll(Drain(child.StandardOutput),Drain(child.StandardError),child.WaitForExitAsync());
            Log("Salida · "+child.ExitCode);RefreshFiles();
        }catch(Exception e){Log(e.Message);}finally{task=null;}
    }
    void FolderAction(JsonObject p){
        if(!allowAI)throw new Exception("Selecciona una carpeta desde el chat.");
        string op=Val(p,"op"),rel=Val(p,"path"),path=Root();
        foreach(string part in rel.Replace('\\','/').Split('/')){
            if(part=="." || part=="")continue;
            if(part==".."||part.Contains(':')||part.EndsWith('.')||part.EndsWith(' ')||part.Equals(".git",StringComparison.OrdinalIgnoreCase))
                throw new Exception("Ruta no válida.");
            path=Path.Combine(path,part);
            if((File.Exists(path)||Directory.Exists(path)) && File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint))throw new Exception("Enlace no permitido.");
        }
        string result;
        switch(op){
            case "list":result=string.Join("\n",Directory.EnumerateFileSystemEntries(path).Where(VisibleEntry).Take(300).Select(Path.GetFileName));break;
            case "read":result=ReadText(path);break;
            case "mkdir":Directory.CreateDirectory(path);result="Carpeta creada";RefreshFiles();break;
            case "write":if(!Confirm("Guardar desde el chat en "+path+"?"))throw new Exception("Cancelado.");File.WriteAllText(path,Val(p,"content"));result="Guardado";RefreshFiles();break;
            default: throw new Exception("Operación no admitida.");
        }
        Send("fsresult",new{id=Val(p,"id"),op,path=rel,ok=true,result=result[..Math.Min(result.Length,32000)],truncated=result.Length>32000});
    }
}
