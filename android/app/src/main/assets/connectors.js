"use strict";
const deskWait = new Map();
let endpoint = null, testedServer = "", stageTarget = "", probeInput = "";
try {
  const saved = JSON.parse(localStorage.getItem("nexo.server"));
  if (saved?.model && saved.url && /^https?:/.test(new URL(saved.url).protocol)) endpoint = saved;
} catch {}
function remoteModel() {
  if (window.MiloDesktop && endpoint?.modelId &&
      !modelAllowed(state.models.find(m=>m.id===endpoint.modelId))) return null;
  return endpoint;
}
function serverLabel() {
  $("serverStatus").textContent = endpoint ? "Activo · "+endpoint.model+" · "+endpoint.url : "Inferencia en el dispositivo";
}
function useDevice() {
  if (running) return toast("Espera a que termine la respuesta.");
  endpoint = null;
  localStorage.removeItem("nexo.server");
  serverLabel(); updateHeader(); renderChat();
}
function deskCall(op, args) {
  return new Promise((resolve,reject) => {
    const requestId = makeId();
    const timer = setTimeout(() => {
      deskWait.delete(requestId);
      reject(new Error("No llegó la confirmación. Comprueba GitHub antes de reintentar."));
    },180000);
    deskWait.set(requestId, data => {
      clearTimeout(timer); deskWait.delete(requestId);
      if (data.error) reject(new Error(data.error)); else resolve(data);
    });
    command("gitDesk",{...args,op,requestId});
  });
}
function connectorEvent(type,data) {
  if (type==="serverError" || type==="serverModels") {
    $("probeServer").disabled=false;
    if ($("serverUrl").value.trim()!==probeInput) return true;
    if (type==="serverError") $("serverStatus").textContent=data;
    else {
      testedServer=data.url;
      $("serverModel").replaceChildren(...data.models.map(id=>new Option(id,id)));
      $("useServer").disabled=false;
      $("serverStatus").textContent="Conexión correcta. Selecciona el modelo y pulsa Usar servidor.";
    }
    return true;
  }
  if (type==="gitDesk") { deskWait.get(data.requestId)?.(data); return true; }
  if (type==="attachment" && data?.purpose==="push") {
    if (data.status!=="ok" || data.truncated || /\.docx$/i.test(data.name))
      $("pushStatus").textContent=data.error || "Se omitió "+data.name+". Selecciona texto completo.";
    else if (data.sessionId===targetKey()) stageFile(data.name,data.text);
    else toast("El repositorio cambió. Vuelve a seleccionar los archivos.",true);
    return true;
  }
  if(type==="state" && (!data.connected || state.githubLogin!==data.githubLogin)) {
    $("stagedFiles").replaceChildren(); $("deskOutput").replaceChildren(); stageTarget="";
  }
  return false;
}
function gitTarget() {
  const repo=$("repoSelect").value, branch=$("branch").value.trim();
  if(!repo || !branch) throw new Error("Selecciona repositorio y rama.");
  return {repo,branch};
}
function targetKey() { return [state.githubLogin,$("repoSelect").value,$("branch").value.trim()].join("|"); }
function stageFile(path="",text="",sha,remove=false) {
  const root=$("stagedFiles");
  if (!$("repoSelect").value) return toast("Selecciona un repositorio.",true);
  if (root.children.length && targetKey()!==stageTarget)
    return toast("Termina o quita los cambios del destino anterior.",true);
  stageTarget=targetKey();
  const row=el("article"), name=el("input"), area=el("textarea"), drop=el("button","quiet","Quitar de la lista");
  name.value=path; name.placeholder="src/archivo.txt"; name.readOnly=!!sha;
  area.value=text; area.spellcheck=false;
  if(remove) { area.hidden=true;row.append(el("strong","","Eliminar del repositorio")); }
  drop.onclick=()=>row.remove();
  row.append(name,area,drop);
  row.file=()=>({path:name.value.trim(),text:area.value,sha,remove});
  root.append(row); $("pushPanel").open=true;
  $("pushStatus").textContent="Destino · "+stageTarget.split("|").slice(1).join(" · ");
}
function deskResult(data) {
  const root=$("deskOutput");
  root.replaceChildren();
  for (const item of data.rows || [{title:data.message,url:data.url}]) {
    const b=el(item.url || data.branches ? "button":"p","",item.title);
    if(data.branches) b.onclick=()=>{ $("branch").value=item.title; };
    else if(item.url) b.onclick=()=>command("openLink",{url:item.url});
    root.append(b);
  }
  if(!root.childElementCount) root.textContent="Sin resultados.";
}
function bindDesk(button,fn) {
  button.onclick=async()=>{
    button.disabled=true;
    try { await fn(); }
    catch(e) { $("deskOutput").textContent=e.message; toast(e.message,true); }
    finally { button.disabled=false; }
  };
}
function reviewDesk(title,summary,fn) {
  return new Promise(resolve=>{
    const dialog=$("confirm");
    let accepted=false;
    dialog.addEventListener("close",()=>{ if(!accepted) resolve(); },{once:true});
    confirmAction(title,summary,()=>{ accepted=true;resolve(fn()); },"Confirmar");
  });
}
async function pushBatch(target,files,message,approve) {
  if(!message || !files.length || files.some(f=>!f.path)) throw new Error("Añade archivos, rutas y mensaje de commit.");
  const payload={...target,files,message};
  const review=await deskCall("review",payload);
  const summary=[target.repo+" · "+target.branch,review.parent.slice(0,7),message,...review.review];
  return approve(summary,()=>deskCall("push",{...payload,parent:review.parent}));
}
document.addEventListener("DOMContentLoaded",()=>{
  $("serverUrl").value=endpoint?.url || "http://127.0.0.1:8080";
  if(endpoint) $("serverModel").add(new Option(endpoint.model,endpoint.model));
  serverLabel();
  $("serverUrl").oninput=()=>{ testedServer="";$("useServer").disabled=true;$("serverModel").replaceChildren(); };
  $("probeServer").onclick=()=>{
    probeInput=$("serverUrl").value.trim();
    $("serverUrl").oninput();
    $("probeServer").disabled=true;
    $("serverStatus").textContent="Buscando modelos…";
    command("serverModels",{url:probeInput});
  };
  $("useServer").onclick=()=>{
    if(running || !testedServer || !$("serverModel").value) return toast("Prueba la conexión cuando el chat esté libre.");
    endpoint={url:testedServer,model:$("serverModel").value};
    localStorage.setItem("nexo.server",JSON.stringify(endpoint));
    serverLabel();updateHeader();renderChat();
  };
  $("usePhone").onclick=useDevice;
  for(const b of document.querySelectorAll("[data-inspect]"))
    bindDesk(b,async()=>{ const op=b.dataset.inspect; deskResult({...await deskCall(op,gitTarget()),branches:op==="branches"}); });
  bindDesk($("makeRepo"),async()=>{
    const args={name:$("newRepoName").value.trim(),private:$("privateRepo").checked};
    if(!args.name) throw new Error("Escribe un nombre.");
    await reviewDesk("Crear repositorio",args.name+" · "+(args.private?"Privado":"Público"),async()=>{
      deskResult(await deskCall("create",args)); command("repos");
    });
  });
  bindDesk($("makeBranch"),async()=>{
    const {repo,branch}=gitTarget(),name=$("nextBranch").value.trim();
    if(!name) throw new Error("Falta el nombre de rama.");
    await reviewDesk("Crear rama",repo+" · "+branch+" → "+name,async()=>{
      const r=await ghCall("branch",{repo,name,from:branch});
      if(!r.ok) throw new Error(r.error);
      $("branch").value=name;deskResult({message:"Rama creada · "+name});
    });
  });
  bindDesk($("makePr"),async()=>{
    const {repo,branch}=gitTarget(),base=$("prTarget").value.trim(),title=$("prTitle").value.trim();
    if(!title || !base || branch===base) throw new Error("Usa ramas distintas y escribe un título.");
    await reviewDesk("Abrir pull request",repo+" · "+branch+" → "+base+"\n"+title,async()=>{
      const r=await ghCall("pr",{repo,head:branch,base,title});
      if(!r.ok) throw new Error(r.error);
      deskResult({message:"Pull request #"+r.data.number,url:r.data.url});
    });
  });
  bindDesk($("dispatchFlow"),async()=>{
    const args={...gitTarget(),workflow:$("flowFile").value.trim(),inputs:JSON.parse($("flowInputs").value.trim()||"{}")};
    if(!args.workflow || !args.inputs || Array.isArray(args.inputs) || typeof args.inputs!=="object")
      throw new Error("Revisa el flujo y los parámetros.");
    await reviewDesk("Ejecutar Actions",args.repo+" · "+args.branch+"\n"+args.workflow+"\n"+JSON.stringify(args.inputs),
      async()=>deskResult(await deskCall("dispatch",args)));
  });
  $("pickPush").onclick=()=>command("attachFile",{purpose:"push",sessionId:targetKey(),limit:524288});
  $("newPush").onclick=()=>stageFile();
  for(const id of ["stageEditor","stageDelete"]) $(id).onclick=()=>{
    const t=gitTarget();
    if(!opened || !fileSha || opened.repo!==t.repo || opened.branch!==t.branch) return toast("Abre el archivo de esa rama.",true);
    stageFile(opened.path,$("editor").value,fileSha,id==="stageDelete");
    $("pushPanel").scrollIntoView();
  };
  bindDesk($("reviewPush"),async()=>{
    const t=gitTarget();
    if(stageTarget!==targetKey()) throw new Error("La selección cambió. Vuelve al destino de los archivos.");
    const rows=[...$("stagedFiles").children],files=rows.map(r=>r.file());
    const message=$("pushMessage").value.trim();
    $("pushStatus").textContent="Revisando…";
    try {
      const result=await pushBatch(t,files,message,(summary,send)=>reviewDesk("Confirmar push",summary.join("\n"),send));
      if(!result) { $("pushStatus").textContent="Envío cancelado.";return; }
      rows.forEach((row,i)=>{ if(JSON.stringify(row.file())===JSON.stringify(files[i]))row.remove(); });
      $("pushStatus").textContent=result.message; deskResult(result);
    } catch(e) { $("pushStatus").textContent=e.message;throw e; }
  });
});
